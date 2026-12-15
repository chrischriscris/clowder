// End to end: a throwaway repo with a worktree, a tiny app, and a real hub on a random port.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const BIN = path.resolve(import.meta.dir, "../bin/clowder.mjs");
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "clowder-test-")));
const home = path.join(tmp, "home");
const repo = path.join(tmp, "demo");
const worktree = path.join(tmp, "trees", "feature-x");
const env = { ...process.env, CLOWDER_HOME: home, CLOWDER_PORT: "0" };
let hub;
let hubPort;
let manual;

const APP = `
import http from "node:http";
import path from "node:path";
let connections = 0;
const server = http.createServer((req, res) => {
  res.setHeader("set-cookie", "sid=1; Path=/");
  res.setHeader("content-type", "text/html");
  res.setHeader("x-connection", String(req.socket.id));
  res.end("<html><head><title>t</title></head><body>hello from " + path.basename(process.cwd()) + " " + req.url + "</body></html>");
});
server.on("connection", (socket) => (socket.id = ++connections));
server.listen(Number(process.env.PORT || 0), "127.0.0.1");
`;

const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, ...args], { stdio: "pipe" }).toString();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function request(host, pathname = "/", { method = "GET", headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port: hubPort, method, path: pathname, headers: { host, ...headers } }, (res) => {
      let body = "";
      res.on("data", (c) => (body += c));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on("error", reject);
    req.end();
  });
}

async function state() {
  const res = await request("clowder.localhost", "/__clowder/api/state?repo=demo");
  return JSON.parse(res.body).repos[0];
}

async function until(check, ms = 15_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return true;
    await sleep(250);
  }
  throw new Error("timed out");
}

beforeAll(async () => {
  fs.mkdirSync(repo, { recursive: true });
  git(repo, "init", "-q", "-b", "main");
  fs.writeFileSync(path.join(repo, "app.mjs"), APP);
  fs.writeFileSync(path.join(repo, "clowder.json"), JSON.stringify({ up: "node app.mjs", shareCookies: true }));
  git(repo, "add", ".");
  git(repo, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "app");
  git(repo, "worktree", "add", "-q", "-b", "feature-x", worktree);

  // Started inside the main checkout, as when you run clowder there for the first time.
  hub = spawn("node", [BIN, "serve"], { cwd: repo, env, stdio: "ignore" });
  await until(() => fs.existsSync(path.join(home, "hub.json")));
  hubPort = JSON.parse(fs.readFileSync(path.join(home, "hub.json"), "utf8")).port;
  // Any clowder command inside a repo adds it to the hub.
  execFileSync("node", [BIN, "ls"], { cwd: repo, env });
});

afterAll(() => {
  hub?.kill("SIGTERM");
  manual?.kill("SIGTERM");
  try {
    execFileSync("node", [BIN, "down"], { cwd: worktree, env });
  } catch {}
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("the hub page and the list of worktrees", async () => {
  const page = await request("clowder.localhost");
  expect(page.status).toBe(200);
  expect(page.body).toContain("Worktrees");
  const icon = await request("clowder.localhost", "/__clowder/favicon.png");
  expect([icon.status, icon.headers["content-type"]]).toEqual([200, "image/png"]);
  const logo = await request("clowder.localhost", "/__clowder/logo.svg");
  expect([logo.status, logo.headers["content-type"]]).toEqual([200, "image/svg+xml"]);
  const demo = await state();
  expect(demo.instances.map((i) => i.name).sort()).toEqual(["feature-x", "main"]);
  expect(demo.instances.every((i) => !i.running)).toBe(true);
});

test("--help prints help and starts nothing", () => {
  const out = execFileSync("node", [BIN, "--help"], { cwd: repo, env: { ...env, CLOWDER_HOME: path.join(tmp, "help-home") } }).toString();
  expect(out).toContain("clowder: one local address per git worktree");
  expect(fs.existsSync(path.join(tmp, "help-home", "hub.json"))).toBe(false);
});

test("the hub never counts its own port as a worktree's app", async () => {
  // The test hub was started inside demo's main checkout.
  const demo = await state();
  expect(demo.instances.some((i) => i.port === hubPort)).toBe(false);
});

test("other hosts are refused", async () => {
  expect((await request("evil.example")).status).toBe(421);
  expect((await request("a.b.c.localhost")).status).toBe(421);
});

test("a stopped worktree gets a page with a Start button", async () => {
  const res = await request("feature-x.demo.localhost");
  expect(res.status).toBe(503);
  expect(res.body).toContain("feature-x is stopped");
  expect((await request("nope.demo.localhost")).status).toBe(404);
});

test("start needs the hub's header", async () => {
  const res = await request("clowder.localhost", "/__clowder/api/up/demo/feature-x", { method: "POST" });
  expect(res.status).toBe(403);
});

test("start, proxy with the overlay and shared cookies, then stop", async () => {
  const started = await request("clowder.localhost", "/__clowder/api/up/demo/feature-x", { method: "POST", headers: { "x-clowder": "1" } });
  expect(started.status).toBe(202);
  await until(async () => (await state()).instances.find((i) => i.name === "feature-x").running);

  const res = await request("feature-x.demo.localhost", "/some/page?q=1");
  expect(res.status).toBe(200);
  expect(res.body).toContain("hello from feature-x /some/page?q=1");
  expect(res.body).toMatch(/<script src="\/__clowder\/overlay\.js\?v=[0-9a-f]{8}" data-branch="feature-x" defer><\/script><\/head>/);
  expect(res.headers["set-cookie"][0]).toBe("sid=1; Path=/; Domain=demo.localhost");
  // The hub keeps its connection to the app open between requests.
  const again = await request("feature-x.demo.localhost", "/other");
  expect(again.headers["x-connection"]).toBe(res.headers["x-connection"]);

  const url = execFileSync("node", [BIN, "url"], { cwd: worktree, env }).toString().trim();
  expect(url).toBe(`http://feature-x.demo.localhost:${hubPort}`);

  const stopped = await request("clowder.localhost", "/__clowder/api/down/demo/feature-x", { method: "POST", headers: { "x-clowder": "1" } });
  expect(stopped.status).toBe(202);
  await until(async () => !(await state()).instances.find((i) => i.name === "feature-x").running);
}, 30_000);

test("an app started by hand is found without any port settings", async () => {
  manual = spawn("node", ["app.mjs"], { cwd: repo, stdio: "ignore" });
  await until(async () => (await state()).instances.find((i) => i.name === "main").running);
  const res = await request("demo.localhost");
  expect(res.body).toContain("hello from demo /");
}, 20_000);
