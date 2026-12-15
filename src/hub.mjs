// The hub: one local address per worktree, a page listing them all, and the switcher added to
// every page it serves. It does nothing between requests: no timers, no watchers, no polling.
//
//   clowder.localhost               the hub page
//   <repo>.localhost               the repo's main checkout
//   <worktree>.<repo>.localhost    one of its worktrees
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { discover } from "./discover.mjs";
import { down, logs, up } from "./jobs.mjs";
import { forgetRepo } from "./repo.mjs";
import { HUB_FILE, HUB_NAME, describe, hubInfo, loadRepos, origin } from "./state.mjs";
import { HOME, alive, esc, writeJson } from "./util.mjs";

const UI = path.join(path.dirname(fileURLToPath(import.meta.url)), "ui");
const page = (file) => fs.readFileSync(path.join(UI, file), "utf8");
const HUB_HTML = page("hub.html");
const DOWN_HTML = page("down.html");
const OVERLAY_JS = page("overlay.js");
// In the script's URL, so a new overlay reaches pages at once despite its cache time.
const OVERLAY_V = crypto.createHash("sha1").update(OVERLAY_JS).digest("hex").slice(0, 8);
const LOGO_SVG = page("logo.svg");
const FAVICON = fs.readFileSync(path.join(UI, "favicon.png"));

const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
const HUB_HOSTS = new Set([`${HUB_NAME}.localhost`, "localhost", "127.0.0.1", "[::1]"]);
const LABEL = /^[a-z0-9-]+$/;

let hubPort;

// clowder.localhost (or plain localhost) is the hub, <repo>.localhost a main checkout and
// <worktree>.<repo>.localhost a worktree. Any other Host is refused, so a site that points its
// own domain at 127.0.0.1 can't reach the hub.
export function parseHost(hostHeader = "") {
  const host = hostHeader.toLowerCase().replace(/:\d+$/, "");
  if (HUB_HOSTS.has(host)) return { hub: true };
  if (!host.endsWith(".localhost")) return null;
  const labels = host.slice(0, -".localhost".length).split(".");
  if (!labels.every((l) => LABEL.test(l))) return null;
  if (labels.length === 1) return { repo: labels[0], instance: "main" };
  if (labels.length === 2) return { repo: labels[1], instance: labels[0] };
  return null;
}

// Registered repos, reread at most every two seconds; a name that isn't there forces a reread
// (at most once a second), so a repo registered a moment ago by the CLI is reachable at once.
let repoCache = { at: 0, list: [], pending: null };
async function repos({ fresh = false } = {}) {
  const age = Date.now() - repoCache.at;
  if (age > 2000 || (fresh && age > 1000)) {
    repoCache.pending ??= loadRepos()
      .then((list) => (repoCache = { at: Date.now(), list, pending: null }))
      .catch(() => (repoCache = { ...repoCache, pending: null }));
    await repoCache.pending;
  }
  return repoCache.list;
}
async function findRepo(name) {
  return (await repos()).find((r) => r.name === name) ?? (await repos({ fresh: true })).find((r) => r.name === name) ?? null;
}

// The same for each repo's worktrees, which every proxied request needs.
const instanceCache = new Map();
async function instances(repo, maxAge) {
  const hit = instanceCache.get(repo.root) ?? { at: 0, list: [], pending: null };
  if (Date.now() - hit.at > maxAge) {
    hit.pending ??= discover(repo).then(
      (list) => instanceCache.set(repo.root, { at: Date.now(), list, pending: null }),
      () => instanceCache.set(repo.root, { ...hit, pending: null }),
    );
    instanceCache.set(repo.root, hit);
    await hit.pending;
  }
  return instanceCache.get(repo.root).list;
}
// A worktree by name. One that is running is trusted for a minute while its process is alive,
// so browsing an app doesn't look at git and the sockets every couple of seconds; anything else
// (stopped, its process gone, a name not seen yet) is looked up again after a second.
async function findInstance(repo, name) {
  const byName = (list) => list.find((i) => i.name === name) ?? null;
  const known = byName(await instances(repo, 60_000));
  if (known?.running && known.pids.some(alive)) return known;
  return byName(await instances(repo, 1000));
}

function send(res, status, type, body, cache = "no-store") {
  res.writeHead(status, { "content-type": type, "cache-control": cache });
  res.end(body);
}
const json = (res, status, value) => send(res, status, "application/json", JSON.stringify(value));

async function api(req, res, url) {
  const p = url.pathname;
  if (p === "/__clowder/health") return json(res, 200, { service: "clowder", url: origin(hubPort, HUB_NAME) });
  if (p === "/__clowder/overlay.js") return send(res, 200, "text/javascript; charset=utf-8", OVERLAY_JS, "max-age=300");
  if (p === "/__clowder/logo.svg") return send(res, 200, "image/svg+xml", LOGO_SVG, "max-age=300");
  if (p === "/__clowder/favicon.png") return send(res, 200, "image/png", FAVICON, "max-age=300");
  if (p === "/__clowder/api/state") {
    const only = url.searchParams.get("repo");
    const detail = url.searchParams.has("detail");
    const list = (await repos()).filter((r) => !only || r.name === only);
    const described = await Promise.all(list.map((r) => describe(r, { port: hubPort, detail })));
    return json(res, 200, { hub: origin(hubPort, HUB_NAME), repos: described });
  }
  let m = p.match(/^\/__clowder\/logs\/([a-z0-9-]+)\/([a-z0-9-]+)$/);
  if (m) {
    const repo = await findRepo(m[1]);
    const inst = repo && (await findInstance(repo, m[2]));
    if (!inst) return send(res, 404, "text/plain", "no such worktree");
    return send(res, 200, "text/plain; charset=utf-8", logs(repo, inst) || "No logs yet.");
  }
  if (req.method !== "POST") return send(res, 404, "text/plain", "not found");
  // A custom header can't be sent cross-origin without a CORS preflight, which the hub never
  // answers, so other sites can't start, stop or forget anything.
  if (req.headers["x-clowder"] !== "1") return send(res, 403, "text/plain", "missing x-clowder header");
  m = p.match(/^\/__clowder\/api\/(up|down)\/([a-z0-9-]+)\/([a-z0-9-]+)$/);
  if (m) {
    const repo = await findRepo(m[2]);
    const inst = repo && (await findInstance(repo, m[3]));
    if (!inst) return send(res, 404, "text/plain", "no such worktree");
    try {
      await (m[1] === "up" ? up(repo, inst) : down(repo, inst));
    } catch (err) {
      return send(res, 400, "text/plain", err.message);
    }
    instanceCache.delete(repo.root);
    return json(res, 202, {});
  }
  m = p.match(/^\/__clowder\/api\/forget\/([a-z0-9-]+)$/);
  if (m) {
    const repo = await findRepo(m[1]);
    if (!repo) return send(res, 404, "text/plain", "no such repo");
    forgetRepo(repo.root);
    repoCache.at = 0;
    return json(res, 200, {});
  }
  return send(res, 404, "text/plain", "not found");
}

// Next.js refuses its dev endpoints (/_next, HMR, /__nextjs_*) to origins other than localhost
// and *.localhost, which doesn't cover a.repo.localhost. The proxy drops Origin there, but only
// when it is one of this hub's own pages: any other site's Origin goes through and Next still
// refuses it.
function ownOrigin(value) {
  if (!value) return false;
  try {
    const u = new URL(value);
    const target = u.protocol === "http:" ? parseHost(u.host) : null;
    return Boolean(target?.repo && repoCache.list.some((r) => r.name === target.repo));
  } catch {
    return false;
  }
}
export const dropsOrigin = (url, originHeader, isOwn = ownOrigin) =>
  (url.includes("/_next") || url.includes("/__nextjs")) && isOwn(originHeader);

// With "shareCookies", cookies go to the whole repo (<repo>.localhost and its worktrees), so one
// sign-in works on every worktree. Only right when they share a backend.
export function shareCookie(cookie, repoName) {
  return /;\s*domain=/i.test(cookie) || cookie.startsWith("__Host-") ? cookie : `${cookie}; Domain=${repoName}.localhost`;
}

// The branch rides along in the tag, so a closed switcher never has to ask the hub for it.
export const scriptTag = (repo, inst) =>
  Buffer.from(
    `<script src="/__clowder/overlay.js?v=${OVERLAY_V}" data-branch="${esc(inst.branch)}"${repo.config.switch === "reload" ? ' data-switch="reload"' : ""} defer></script>`,
  );

// The switcher shows other worktrees of the repo in a frame, so a page that forbids framing is
// let through when that is who frames it.
export function allowFraming(out, reqHeaders, repoName) {
  if (reqHeaders["sec-fetch-dest"] !== "iframe") return;
  let from = null;
  try {
    from = parseHost(new URL(reqHeaders.referer).host);
  } catch {}
  if (from?.repo !== repoName) return;
  delete out["x-frame-options"];
  for (const key of ["content-security-policy", "content-security-policy-report-only"]) {
    if (!out[key]) continue;
    const kept = out[key]
      .split(";")
      .filter((d) => !/^\s*frame-ancestors\b/i.test(d))
      .join(";");
    if (kept.trim()) out[key] = kept;
    else delete out[key];
  }
}
const HEAD_END = Buffer.from("</head>");
const agent = new http.Agent({ keepAlive: true });

function proxy(req, res, repo, inst) {
  const headers = { ...req.headers, "x-forwarded-proto": "http", "x-forwarded-host": req.headers.host };
  const inject = repo.config.overlay && req.method === "GET";
  // Uncompressed, so the overlay can be added to HTML; this traffic never leaves the machine.
  if (inject) delete headers["accept-encoding"];
  if (dropsOrigin(req.url, req.headers.origin)) delete headers.origin;
  const upstream = http.request(
    { host: inst.host, port: inst.port, method: req.method, path: req.url, headers, agent },
    (up) => {
      const out = { ...up.headers };
      if (repo.config.shareCookies && out["set-cookie"]) out["set-cookie"] = out["set-cookie"].map((c) => shareCookie(c, repo.name));
      if (repo.config.overlay) allowFraming(out, req.headers, repo.name);
      const html = inject && /^text\/html/i.test(out["content-type"] ?? "") && !out["content-encoding"];
      if (!html) {
        res.writeHead(up.statusCode, up.statusMessage, out);
        up.pipe(res);
        return;
      }
      delete out["content-length"];
      res.writeHead(up.statusCode, up.statusMessage, out);
      // Add the overlay before </head>, which servers send early; the rest streams through.
      let pending = Buffer.alloc(0);
      let done = false;
      const write = (chunk) => {
        if (!res.write(chunk)) {
          up.pause();
          res.once("drain", () => up.resume());
        }
      };
      up.on("data", (chunk) => {
        if (done) return write(chunk);
        pending = Buffer.concat([pending, chunk]);
        const at = pending.indexOf(HEAD_END);
        if (at >= 0) {
          write(Buffer.concat([pending.subarray(0, at), scriptTag(repo, inst), pending.subarray(at)]));
          done = true;
          pending = null;
        } else if (pending.length > 256 * 1024) {
          write(pending);
          done = true;
          pending = null;
        }
      });
      up.on("end", () => {
        if (!done) res.write(pending);
        res.end();
      });
      up.on("error", () => res.destroy());
    },
  );
  upstream.on("error", (err) => {
    if (err.code === "ECONNREFUSED") instanceCache.delete(repo.root); // stopped or moved: look again next time
    if (!res.headersSent) send(res, 502, "text/plain", `${inst.name} (:${inst.port}) did not answer`);
    else res.destroy();
  });
  res.on("close", () => upstream.destroy());
  req.pipe(upstream);
}

function stoppedPage(res, status, fields) {
  let html = DOWN_HTML;
  for (const [k, v] of Object.entries(fields)) html = html.replaceAll(`{{${k}}}`, esc(v));
  send(res, status, "text/html; charset=utf-8", html);
}

async function onRequest(req, res) {
  const target = parseHost(req.headers.host);
  if (!target) return send(res, 421, "text/plain", `clowder serves ${HUB_NAME}.localhost and *.localhost only`);
  const url = new URL(req.url, "http://x");
  if (url.pathname.startsWith("/__clowder/")) return api(req, res, url);
  if (target.hub) {
    if (url.pathname === "/") return send(res, 200, "text/html; charset=utf-8", HUB_HTML);
    return send(res, 404, "text/plain", "not found");
  }
  const hub = origin(hubPort, HUB_NAME);
  const repo = await findRepo(target.repo);
  if (!repo) return stoppedPage(res, 404, { title: `No repo named ${target.repo}`, message: "Run clowder inside it to add it.", repo: "", name: "", hub });
  const inst = await findInstance(repo, target.instance);
  if (!inst) return stoppedPage(res, 404, { title: `No worktree named ${target.instance}`, message: `Addresses come from the worktree folder names in ${repo.name}.`, repo: "", name: "", hub });
  if (!inst.running) {
    const message = inst.portHeldBy ? `Port ${inst.port} is taken by ${inst.portHeldBy}.` : repo.config.up ? "" : "clowder.json has no start command.";
    return stoppedPage(res, 503, { title: `${inst.name} is stopped`, message, repo: repo.config.up && !inst.portHeldBy ? repo.name : "", name: inst.name, hub });
  }
  proxy(req, res, repo, inst);
}

// WebSockets (HMR): replay the handshake to the app and splice the two sockets together.
async function onUpgrade(req, socket, head) {
  socket.on("error", () => socket.destroy());
  const target = parseHost(req.headers.host);
  const repo = target?.repo ? await findRepo(target.repo) : null;
  const inst = repo ? await findInstance(repo, target.instance) : null;
  if (!inst?.running) return socket.destroy();
  const drop = dropsOrigin(req.url, req.headers.origin);
  const upstream = net.connect(inst.port, inst.host, () => {
    let raw = `${req.method} ${req.url} HTTP/1.1\r\n`;
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      if (drop && req.rawHeaders[i].toLowerCase() === "origin") continue;
      raw += `${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}\r\n`;
    }
    upstream.write(`${raw}\r\n`);
    if (head.length) upstream.write(head);
    socket.pipe(upstream).pipe(socket);
  });
  upstream.on("error", (err) => {
    if (err.code === "ECONNREFUSED") instanceCache.delete(repo.root);
    socket.destroy();
  });
  socket.on("close", () => upstream.destroy());
}

// Port 80 gives clean addresses. macOS lets any user bind it on all interfaces (not on 127.0.0.1
// alone), so the hub listens everywhere and drops connections that aren't from this machine.
// Linux needs root for 80, so there it ends up on the fallback port.
export function serve({ ports = process.env.CLOWDER_PORT ? [Number(process.env.CLOWDER_PORT)] : [80, 8700] } = {}) {
  if (hubInfo()) {
    console.error(`clowder: a hub is already running at ${hubInfo().url}`);
    process.exit(1);
  }
  // Out of any worktree (clowder serve may be run inside one), so the hub doesn't hold its folder.
  fs.mkdirSync(HOME, { recursive: true });
  process.chdir(HOME);
  const server = http.createServer((req, res) => {
    onRequest(req, res).catch((err) => {
      if (!res.headersSent) send(res, 500, "text/plain", String(err?.stack ?? err));
      else res.destroy();
    });
  });
  server.on("upgrade", (req, socket, head) => onUpgrade(req, socket, head).catch(() => socket.destroy()));
  server.on("connection", (socket) => {
    if (!LOOPBACK.has(socket.remoteAddress)) socket.destroy();
  });

  const attempts = ports.flatMap((port) => [
    [port, "::"],
    [port, "0.0.0.0"],
  ]);
  const tryNext = () => {
    const [port, host] = attempts.shift();
    server.once("error", (err) => {
      if (attempts.length && ["EACCES", "EADDRINUSE", "EAFNOSUPPORT", "EADDRNOTAVAIL"].includes(err.code)) return tryNext();
      console.error(`clowder: cannot listen on :${port}: ${err.message}`);
      process.exit(1);
    });
    server.listen(port, host, () => {
      hubPort = server.address().port;
      const url = origin(hubPort, HUB_NAME);
      writeJson(HUB_FILE, { url, port: hubPort, pid: process.pid });
      const cleanup = () => {
        try {
          if (JSON.parse(fs.readFileSync(HUB_FILE, "utf8")).pid === process.pid) fs.rmSync(HUB_FILE);
        } catch {}
        process.exit(0);
      };
      process.on("SIGTERM", cleanup);
      process.on("SIGINT", cleanup);
      console.log(`clowder hub on ${url}`);
    });
  };
  tryNext();
}
