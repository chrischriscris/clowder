// Starting and stopping a worktree's app. A job is a file under .git/clowder/jobs, so the hub and
// the CLI see the same state and nothing has to stay running to keep track of it.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { PORTS_FILE, listeners } from "./discover.mjs";
import { alive, readJson, writeJson } from "./util.mjs";

const files = (repo, inst) => ({
  job: path.join(repo.stateDir, "jobs", `${inst.name}.json`),
  exit: path.join(repo.stateDir, "jobs", `${inst.name}.exit`),
  log: path.join(repo.stateDir, "logs", `${inst.name}.log`),
});

// A port that stays with the worktree from one start to the next, so its address and cookies
// don't move. Only used when the repo doesn't declare ports itself.
async function assignPort(inst) {
  const ports = readJson(PORTS_FILE, {});
  if (ports[inst.path]) return ports[inst.path];
  const used = new Set([...Object.values(ports), ...(await listeners({ maxAge: 0 })).map((s) => s.port)]);
  let port = inst.isMain ? 3000 : 3001;
  while (used.has(port)) port++;
  ports[inst.path] = port;
  writeJson(PORTS_FILE, ports);
  return port;
}

function readExit(file) {
  try {
    return Number(fs.readFileSync(file, "utf8").trim());
  } catch {
    return null;
  }
}

// Runs a repo command in the worktree, detached and logged, and records it as the job.
async function launch(repo, inst, action, command) {
  const f = files(repo, inst);
  fs.mkdirSync(path.dirname(f.job), { recursive: true });
  fs.mkdirSync(path.dirname(f.log), { recursive: true });
  fs.rmSync(f.exit, { force: true });
  const port = action === "up" && repo.config.port == null ? await assignPort(inst) : inst.port;
  const out = fs.openSync(f.log, action === "up" ? "w" : "a");
  fs.writeSync(out, `== clowder ${action}: ${command} (${new Date().toISOString()})\n`);
  // The shell records the exit code, so whoever looks later knows how it ended.
  const script = `${command}\ncode=$?\necho $code > "$CLOWDER_EXIT_FILE"\nexit $code\n`;
  const env = { ...process.env, CLOWDER_EXIT_FILE: f.exit, CLOWDER_WORKTREE: inst.name };
  if (port) env.PORT = String(port);
  const child = spawn("/bin/sh", ["-c", script], { cwd: inst.path, detached: true, stdio: ["ignore", out, out], env });
  fs.closeSync(out);
  child.unref();
  writeJson(f.job, { action, pid: child.pid, startedAt: Date.now(), port: port ?? null });
}

export async function up(repo, inst) {
  if (!repo.config.up) throw new Error(`${repo.name} has no start command: add "up" to clowder.json or a "dev" script to package.json`);
  if (inst.running) return;
  await launch(repo, inst, "up", repo.config.up);
}

export async function down(repo, inst) {
  if (repo.config.down) return launch(repo, inst, "down", repo.config.down);
  const f = files(repo, inst);
  const job = readJson(f.job);
  // Stop what clowder started (the whole process group), or else whatever serves the port.
  const targets = job?.action === "up" && alive(job.pid) ? [-job.pid] : inst.pids;
  writeJson(f.job, { action: "down", pid: null, startedAt: Date.now(), port: inst.port });
  for (const pid of targets) {
    try {
      process.kill(pid, "SIGTERM");
    } catch {}
  }
  for (let i = 0; i < 50 && targets.some((p) => alive(Math.abs(p))); i++) await new Promise((r) => setTimeout(r, 100));
  for (const pid of targets) {
    try {
      if (alive(Math.abs(pid))) process.kill(pid, "SIGKILL");
    } catch {}
  }
}

// The last job as recorded, with its exit code (null while it runs).
export function lastJob(repo, inst) {
  const f = files(repo, inst);
  const job = readJson(f.job);
  return job && { ...job, exit: readExit(f.exit) };
}

// What the last job is doing now: { action, state: "busy" | "failed" } or null when there is
// nothing to show. An up job counts as done once the app serves; a start command that exits
// with 0 (one that starts a daemon) gets a minute and a half to get there.
export function jobState(repo, inst) {
  const f = files(repo, inst);
  const job = readJson(f.job);
  if (!job) return null;
  const age = Date.now() - job.startedAt;
  const exit = readExit(f.exit);
  const busy = job.pid ? alive(job.pid) : false;
  if (job.action === "up") {
    if (inst.running) {
      if (!job.served) writeJson(f.job, { ...job, served: true });
      return null;
    }
    if (job.served) return null; // it served, then stopped
    if (busy || (exit === 0 && age < 90_000)) return { action: "up", state: "busy" };
    if (exit === null) return null; // stopped before it served
    return { action: "up", state: "failed", exit };
  }
  if (busy || (inst.running && age < 10_000)) return { action: "down", state: "busy" };
  if (exit !== null && exit !== 0) return { action: "down", state: "failed", exit };
  return null;
}

// The end of the job log and of any app logs the repo lists in clowder.json.
export function logs(repo, inst, lines = 200) {
  // Reads only the end of the file: a dev server's log can grow large.
  const tail = (file) => {
    let fd;
    try {
      fd = fs.openSync(file, "r");
      const size = fs.fstatSync(fd).size;
      const len = Math.min(size, 256 * 1024);
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, size - len);
      let text = buf.toString("utf8");
      if (len < size) text = text.slice(text.indexOf("\n") + 1); // drop the partial first line
      return text.split("\n").slice(-lines).join("\n");
    } catch {
      return null;
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
  };
  const parts = [];
  const own = tail(files(repo, inst).log);
  if (own) parts.push(own);
  for (const rel of repo.config.logs) {
    const text = tail(path.join(inst.path, rel));
    if (text) parts.push(`== ${rel}\n${text}`);
  }
  return parts.join("\n\n");
}
