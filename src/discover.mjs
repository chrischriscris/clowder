// Which worktrees are serving, worked out on demand from git and the OS, with nothing running
// in between: the worktree list says what exists, the listening sockets say what is up, and
// the folder each listening process runs in says which worktree it belongs to.
import fs from "node:fs";
import path from "node:path";
import { worktrees } from "./repo.mjs";
import { HOME, envValue, portIn, readJson, run, slug } from "./util.mjs";

export const PORTS_FILE = path.join(HOME, "ports.json");

// One look at the listening sockets serves every repo for a moment; lsof walks every process.
let socketCache = { at: 0, list: [], pending: null };

export async function listeners({ maxAge = 1500 } = {}) {
  if (Date.now() - socketCache.at < maxAge) return socketCache.list;
  socketCache.pending ??= (async () => {
    // On Linux, ss and /proc are much cheaper than lsof, which walks every process's files.
    let list = process.platform === "linux" ? await fromSs() : null;
    list ??= await fromLsof();
    // The hub is never a worktree's app, even when it was started inside one.
    const hubPid = readJson(path.join(HOME, "hub.json"))?.pid;
    list = (list ?? []).filter((s) => s.pid !== process.pid && s.pid !== hubPid);
    for (const key of answered.keys()) if (!list.some((s) => `${s.pid}:${s.port}` === key)) answered.delete(key);
    socketCache = { at: Date.now(), list, pending: null };
    return socketCache.list;
  })();
  return socketCache.pending;
}

// -b skips the kernel calls that can block (macOS lists the same sockets three times faster
// with it); on Linux it would hide the folders, which come from readlink there.
const LSOF = process.platform === "darwin" ? ["-b", "-w"] : ["-w"];

// The folder of each listening process, looked up once while it listens: a process doesn't
// move after it starts serving, and this saves the second lsof on most looks.
const cwdOf = new Map(); // pid -> folder or null

// [{ pid, port, host, cwd }] from lsof, or null when lsof isn't installed.
async function fromLsof() {
  let out;
  try {
    ({ stdout: out } = await run("lsof", [...LSOF, "-nP", "-iTCP", "-sTCP:LISTEN", "-Fpn"]));
  } catch (err) {
    if (err.code === "ENOENT") return null;
    out = err.stdout ?? ""; // lsof exits 1 when it finds nothing
  }
  const rows = [];
  let pid;
  for (const line of out.split("\n")) {
    if (line.startsWith("p")) pid = Number(line.slice(1));
    else if (line.startsWith("n")) {
      const at = line.lastIndexOf(":");
      const port = Number(line.slice(at + 1));
      if (port) rows.push({ pid, port, host: line.slice(1, at).replace(/^\[|\]$/g, "") });
    }
  }
  const pids = new Set(rows.map((r) => r.pid));
  for (const known of cwdOf.keys()) if (!pids.has(known)) cwdOf.delete(known);
  const unknown = [...pids].filter((p) => !cwdOf.has(p));
  if (unknown.length) {
    let cwds;
    try {
      ({ stdout: cwds } = await run("lsof", [...LSOF, "-a", "-d", "cwd", "-Fn", "-p", unknown.join(",")]));
    } catch (err) {
      cwds = err.stdout ?? "";
    }
    for (const p of unknown) cwdOf.set(p, null);
    for (const line of cwds.split("\n")) {
      if (line.startsWith("p")) pid = Number(line.slice(1));
      else if (line.startsWith("n")) cwdOf.set(pid, line.slice(1));
    }
  }
  return rows.map((r) => ({ ...r, cwd: cwdOf.get(r.pid) ?? null }));
}

// The same from ss and /proc, on Linux.
async function fromSs() {
  let out;
  try {
    ({ stdout: out } = await run("ss", ["-ltnpH"]));
  } catch {
    return null;
  }
  const rows = [];
  for (const line of out.split("\n")) {
    const cols = line.trim().split(/\s+/);
    const local = cols[3];
    if (!local) continue;
    const at = local.lastIndexOf(":");
    const port = Number(local.slice(at + 1));
    const host = local.slice(0, at).replace(/^\[|\]$/g, "").replace(/%.*$/, "");
    for (const m of line.matchAll(/pid=(\d+)/g)) {
      const pid = Number(m[1]);
      let cwd = null;
      try {
        cwd = fs.readlinkSync(`/proc/${pid}/cwd`);
      } catch {}
      if (port) rows.push({ pid, port, host, cwd });
    }
  }
  return rows;
}

// The address to reach a port on: IPv4 loopback when the server listens there or everywhere,
// else IPv6 loopback, which is where Vite ends up on machines where localhost means ::1.
export function connectHost(sockets) {
  const hosts = new Set(sockets.map((s) => s.host));
  if (hosts.has("127.0.0.1") || hosts.has("*") || hosts.has("0.0.0.0")) return "127.0.0.1";
  if (hosts.has("::1") || hosts.has("::")) return "::1";
  return sockets[0]?.host ?? "127.0.0.1";
}

// The worktree a folder belongs to: the longest worktree path containing it, since worktrees
// often live inside the main checkout.
export function owningCheckout(dir, checkouts) {
  if (!dir) return null;
  let best = null;
  for (const c of checkouts) {
    if ((dir === c || dir.startsWith(c + path.sep)) && (!best || c.length > best.length)) best = c;
  }
  return best;
}

// A worktree can have several listening processes (a dev server, an inspector, a database it
// started), so without a configured port the first that answers HTTP is the app. A socket that
// answers, or that speaks something else, is remembered while it listens. One that takes too
// long (a dev server compiling its first page) is asked again next time, not written off.
const answered = new Map(); // "pid:port" -> Promise<boolean>
function answersHttp(socket) {
  const key = `${socket.pid}:${socket.port}`;
  if (answered.has(key)) return answered.get(key);
  const check = new Promise(async (resolve) => {
    const { default: http } = await import("node:http"); // only when needed, so most CLI commands skip loading it
    let slow = false;
    const req = http.get({ host: connectHost([socket]), port: socket.port, path: "/", timeout: 800 }, (res) => {
      res.destroy();
      resolve(true);
    });
    req.on("timeout", () => {
      slow = true;
      req.destroy();
    });
    req.on("error", () => {
      if (slow) answered.delete(key);
      resolve(false);
    });
  });
  answered.set(key, check);
  return check;
}

// The port a worktree declares through clowder.json's "port": a number, or { env, key } to read
// it from a dotenv file in the worktree. undefined when the repo doesn't declare ports; null when
// this worktree has no port yet (its env file is missing).
export function declaredPort(spec, dir) {
  if (spec == null) return undefined;
  if (typeof spec === "number") return spec;
  if (spec.env) {
    const file = path.join(dir, spec.env);
    if (!fs.existsSync(file)) return null;
    return portIn(envValue(file, spec.key ?? "PORT")) ?? spec.default ?? null;
  }
  return null;
}

// Last commit and uncommitted changes, for the hub page only.
//
// Commits are looked up by the HEAD each worktree already reports, all in one git call, and
// kept by hash: a commit never changes, so only new HEADs cost anything.
const commits = new Map(); // full hash -> { subject, time, sha }
async function commitsOf(root, heads) {
  const missing = [...new Set(heads.filter((h) => h && !commits.has(h)))];
  if (missing.length) {
    if (commits.size > 1000) commits.clear();
    try {
      const { stdout } = await run("git", ["-C", root, "log", "--no-walk=unsorted", "--format=%H%x1f%s%x1f%ct%x1f%h", ...missing]);
      for (const line of stdout.split("\n").filter(Boolean)) {
        const [hash, subject, time, sha] = line.split("\x1f");
        commits.set(hash, { subject, time: Number(time), sha });
      }
    } catch {}
  }
}

// "3 hours ago", as git's %cr would say it, from a commit time.
function ago(time) {
  const s = Math.max(0, Math.round(Date.now() / 1000 - time));
  const units = [["year", 31_536_000], ["month", 2_592_000], ["week", 604_800], ["day", 86_400], ["hour", 3600], ["minute", 60]];
  for (const [unit, size] of units) {
    const n = Math.floor(s / size);
    if (n >= 1) return `${n} ${unit}${n > 1 ? "s" : ""} ago`;
  }
  return `${s} second${s === 1 ? "" : "s"} ago`;
}

// git status costs real time on a big repo, so it is kept for half a minute and run a few at a
// time. --no-optional-locks keeps it from taking the index lock while an agent commits.
const statusCache = new Map(); // folder -> { at, value }
let statusRunning = 0;
const statusQueue = [];
async function changesIn(dir) {
  const hit = statusCache.get(dir);
  if (hit && Date.now() - hit.at < 30_000) return hit.value;
  if (statusRunning >= 4) await new Promise((r) => statusQueue.push(r));
  statusRunning++;
  let value = null;
  try {
    const { stdout } = await run("git", ["--no-optional-locks", "-C", dir, "status", "--porcelain"]);
    value = stdout.split("\n").filter(Boolean).length;
  } catch {
  } finally {
    statusRunning--;
    statusQueue.shift()?.();
  }
  statusCache.set(dir, { at: Date.now(), value });
  return value;
}

// The checkouts of a repo with their addresses' names: "main" for the first, the folder name for
// the others. Two worktrees can share a folder name in different places; the first keeps it.
export function named(trees) {
  const mainPath = trees[0] && !trees[0].bare ? trees[0].path : null;
  const taken = new Set(["main"]);
  return trees
    .filter((t) => !t.bare)
    .map((tree) => {
      const isMain = tree.path === mainPath;
      let name = "main";
      if (!isMain) {
        name = slug(path.basename(tree.path));
        if (!name || taken.has(name)) name = null;
        else taken.add(name);
      }
      return { name, path: tree.path, branch: tree.branch, head: tree.head, isMain };
    });
}

// Only the worktrees and their names, with no look at sockets: enough for an address or the logs.
export async function checkouts(repo) {
  return named(await worktrees(repo.root));
}

export async function discover(repo, { detail = false, maxAge } = {}) {
  const [trees, sockets] = await Promise.all([worktrees(repo.root), listeners({ maxAge })]);
  const list = named(trees);
  const paths = list.map((t) => t.path);
  const owner = (s) => owningCheckout(s.cwd, paths);
  const assigned = readJson(PORTS_FILE, {});
  if (detail) await commitsOf(repo.root, list.map((t) => t.head));

  return Promise.all(
    list.map(async (tree) => {
      const heldBy = (port) => {
        const on = sockets.filter((s) => s.port === port);
        return on.length ? (owner(on[0]) ?? "another program") : null;
      };

      let port = null;
      let running = false;
      let portHeldBy = null;
      const declared = declaredPort(repo.config.port, tree.path);
      if (declared !== undefined) {
        port = declared;
        if (port) {
          running = sockets.some((s) => s.port === port && owner(s) === tree.path);
          if (!running) portHeldBy = heldBy(port);
        }
      } else {
        const mine = sockets.filter((s) => owner(s) === tree.path);
        const preferred = assigned[tree.path];
        const candidates = [...new Set(mine.map((s) => s.port))].sort((a, b) => (b === preferred) - (a === preferred) || a - b);
        for (const p of candidates) {
          if (await answersHttp(mine.find((s) => s.port === p))) {
            port = p;
            running = true;
            break;
          }
        }
        if (!running && preferred) {
          port = preferred;
          portHeldBy = heldBy(port);
        }
      }

      const serving = sockets.filter((s) => s.port === port && owner(s) === tree.path);
      const commit = commits.get(tree.head);
      return {
        name: tree.name,
        path: tree.path,
        branch: tree.branch,
        isMain: tree.isMain,
        port,
        running,
        portHeldBy: portHeldBy === tree.path ? null : portHeldBy,
        host: connectHost(serving),
        pids: [...new Set(serving.map((s) => s.pid))],
        ...(detail
          ? { commit: commit ? { subject: commit.subject, when: ago(commit.time), sha: commit.sha } : null, changes: await changesIn(tree.path) }
          : {}),
      };
    }),
  );
}

// Other local services a repo lists in clowder.json, up or down.
export async function services(repo) {
  const sockets = await listeners();
  return repo.config.services.map((s) => {
    const port = typeof s.port === "number" ? s.port : declaredPort(s.port, repo.root);
    return { name: String(s.name ?? port), url: s.url ?? null, running: Boolean(port) && sockets.some((x) => x.port === port) };
  });
}
