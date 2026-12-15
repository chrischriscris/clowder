// Which worktrees are serving, worked out on demand from git and the OS, with nothing running
// in between: the worktree list says what exists, the listening sockets say what is up, and
// the folder each listening process runs in says which worktree it belongs to.
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { worktrees } from "./repo.mjs";
import { HOME, envValue, portIn, readJson, run, slug } from "./util.mjs";

export const PORTS_FILE = path.join(HOME, "ports.json");

// One look at the listening sockets serves every repo for a moment; lsof walks every process.
let socketCache = { at: 0, list: [], pending: null };

export async function listeners({ maxAge = 1500 } = {}) {
  if (Date.now() - socketCache.at < maxAge) return socketCache.list;
  socketCache.pending ??= (async () => {
    let list = await fromLsof();
    if (list === null && process.platform === "linux") list = await fromSs();
    // The hub is never a worktree's app, even when it was started inside one.
    const hubPid = readJson(path.join(HOME, "hub.json"))?.pid;
    list = (list ?? []).filter((s) => s.pid !== process.pid && s.pid !== hubPid);
    for (const key of answered.keys()) if (!list.some((s) => `${s.pid}:${s.port}` === key)) answered.delete(key);
    socketCache = { at: Date.now(), list, pending: null };
    return socketCache.list;
  })();
  return socketCache.pending;
}

// [{ pid, port, host, cwd }] from lsof, or null when lsof isn't installed.
async function fromLsof() {
  let out;
  try {
    ({ stdout: out } = await run("lsof", ["-nP", "-iTCP", "-sTCP:LISTEN", "-Fpn"]));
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
  const pids = [...new Set(rows.map((r) => r.pid))];
  const cwdOf = new Map();
  if (pids.length) {
    let cwds;
    try {
      ({ stdout: cwds } = await run("lsof", ["-a", "-d", "cwd", "-Fn", "-p", pids.join(",")]));
    } catch (err) {
      cwds = err.stdout ?? "";
    }
    for (const line of cwds.split("\n")) {
      if (line.startsWith("p")) pid = Number(line.slice(1));
      else if (line.startsWith("n")) cwdOf.set(pid, line.slice(1));
    }
  }
  return rows.map((r) => ({ ...r, cwd: cwdOf.get(r.pid) ?? null }));
}

// The same from ss and /proc, for Linux machines without lsof.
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
  const check = new Promise((resolve) => {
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

// Last commit and uncommitted changes, for the hub page only. git status costs real time on a
// big repo, so this is kept for half a minute.
const detailCache = new Map();
async function gitDetail(dir) {
  const hit = detailCache.get(dir);
  if (hit && Date.now() - hit.at < 30_000) return hit.value;
  const value = await Promise.all([
    run("git", ["-C", dir, "log", "-1", "--format=%s%x1f%cr%x1f%h"]).then(
      ({ stdout }) => {
        const [subject, when, sha] = stdout.trim().split("\x1f");
        return { subject, when, sha };
      },
      () => null,
    ),
    run("git", ["-C", dir, "status", "--porcelain"]).then(
      ({ stdout }) => stdout.split("\n").filter(Boolean).length,
      () => null,
    ),
  ]).then(([commit, changes]) => ({ commit, changes }));
  detailCache.set(dir, { at: Date.now(), value });
  return value;
}

export async function discover(repo, { detail = false, maxAge } = {}) {
  const [trees, sockets] = await Promise.all([worktrees(repo.root), listeners({ maxAge })]);
  const checkouts = trees.filter((t) => !t.bare);
  const paths = checkouts.map((t) => t.path);
  const owner = (s) => owningCheckout(s.cwd, paths);
  const assigned = readJson(PORTS_FILE, {});
  const mainPath = trees[0] && !trees[0].bare ? trees[0].path : null;
  const taken = new Set(["main"]);

  return Promise.all(
    checkouts.map(async (tree) => {
      const isMain = tree.path === mainPath;
      let name = "main";
      if (!isMain) {
        // Two worktrees can share a folder name in different places; the first keeps the address.
        name = slug(path.basename(tree.path));
        if (!name || taken.has(name)) name = null;
        else taken.add(name);
      }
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
      return {
        name,
        path: tree.path,
        branch: tree.branch,
        isMain,
        port,
        running,
        portHeldBy: portHeldBy === tree.path ? null : portHeldBy,
        host: connectHost(serving),
        pids: [...new Set(serving.map((s) => s.pid))],
        ...(detail ? await gitDetail(tree.path) : {}),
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
