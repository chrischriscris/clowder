#!/usr/bin/env node
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkouts, owningCheckout } from "../src/discover.mjs";
import { down, lastJob, logs, up } from "../src/jobs.mjs";
import { forgetRepo, loadRepo, registerRepo, registeredRepos, repoNames, repoRoot } from "../src/repo.mjs";
import { HUB_FILE, describe, hubInfo, instanceUrl } from "../src/state.mjs";
import { HOME, alive, tildify } from "../src/util.mjs";

const HELP = `clowder: one local address per git worktree, a page listing them, and a switcher in each app.
"meow" is the same command, shorter.

  clowder                  start the hub if needed and list this repo's worktrees
  clowder ls [--json] [--all]
                          list worktrees (--all: every repo the hub knows)
  clowder url [worktree]   print a worktree's address (default: the one you're in)
  clowder open [worktree]  open it in the browser
  clowder up [worktree] [--wait]
                          start its app (--wait: until it answers, then print the address)
  clowder down [worktree]  stop its app
  clowder logs [worktree] [-n lines]
  clowder forget           remove this repo from the hub
  clowder serve            run the hub in the foreground
  clowder quit             stop the hub

The hub is at http://clowder.localhost (port 80, or 8700 when 80 isn't available).
Settings go in clowder.json at the repo root; see the README.`;

const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith("-")));
const nIndex = args.indexOf("-n");
const lines = nIndex >= 0 ? Number(args[nIndex + 1]) || 200 : 200;
const positional = args.filter((a, i) => !a.startsWith("-") && !(nIndex >= 0 && i === nIndex + 1));
const wantsHelp = flags.has("-h") || flags.has("--help");
const command = wantsHelp ? "help" : (positional[0] ?? "");
const target = positional[1];

function fail(message) {
  console.error(`clowder: ${message}`);
  process.exit(1);
}

async function currentRepo() {
  const root = await repoRoot(process.cwd());
  if (!root) fail("not inside a git repo");
  registerRepo(root);
  return loadRepo(root, repoNames(registeredRepos()).get(root));
}

async function ensureHub() {
  if (hubInfo()) return hubInfo();
  fs.mkdirSync(HOME, { recursive: true });
  const out = fs.openSync(path.join(HOME, "hub.log"), "a");
  // Started from HOME, not from the worktree you're in, so the hub's own port never looks like
  // that worktree's app.
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), "serve"], { cwd: HOME, detached: true, stdio: ["ignore", out, out] });
  child.unref();
  for (let i = 0; i < 50; i++) {
    await new Promise((r) => setTimeout(r, 100));
    if (hubInfo()) return hubInfo();
    if (!alive(child.pid)) break;
  }
  fail(`the hub didn't start; see ${path.join(HOME, "hub.log")}`);
}

// The worktree named on the command line, or the one the current folder is in.
function choose(repo, list) {
  const cwd = fs.realpathSync(process.cwd());
  const inst = target
    ? list.find((i) => i.name === target)
    : list.find((i) => i.path === owningCheckout(cwd, list.map((x) => x.path)));
  if (!inst) fail(target ? `no worktree named ${target} in ${repo.name}` : "this folder isn't in a worktree of the repo");
  return inst;
}

// With what is running on it, for up and down.
async function pick(repo, port) {
  return choose(repo, (await describe(repo, { port, maxAge: 0 })).instances);
}

// Only its name, folder and address, which need no look at sockets: for url, open and logs.
async function pickQuick(repo, port) {
  const inst = choose(repo, await checkouts(repo));
  return { ...inst, where: tildify(inst.path), url: instanceUrl(port, repo.name, inst) };
}

// Whether something accepts connections on the port, which costs far less than a full look.
function portOpen(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host: "localhost", autoSelectFamily: true });
    const done = (open) => {
      socket.destroy();
      resolve(open);
    };
    socket.setTimeout(500);
    socket.once("connect", () => done(true));
    socket.once("timeout", () => done(false));
    socket.once("error", () => done(false));
  });
}

function print(state) {
  console.log(`${state.name}  ${state.root}`);
  const width = Math.max(4, ...state.instances.map((i) => (i.name ?? i.where).length));
  for (const i of state.instances) {
    const st = i.job?.state === "busy" ? (i.job.action === "up" ? "starting" : "stopping") : i.running ? (i.url ?? `:${i.port}`) : i.portHeldBy ? `port ${i.port} taken by ${i.portHeldBy}` : i.job?.state === "failed" ? `${i.job.action} failed (clowder logs ${i.name})` : "stopped";
    console.log(`  ${i.running ? "●" : "○"} ${(i.name ?? i.where).padEnd(width)}  ${(i.branch || "detached").padEnd(28)} ${st}`);
  }
}

switch (command) {
  case "serve":
    (await import("../src/hub.mjs")).serve();
    break;

  case "quit": {
    const hub = hubInfo();
    if (!hub) {
      console.log("The hub isn't running.");
      break;
    }
    process.kill(hub.pid, "SIGTERM");
    for (let i = 0; i < 30 && alive(hub.pid); i++) await new Promise((r) => setTimeout(r, 100));
    fs.rmSync(HUB_FILE, { force: true });
    console.log("Stopped the hub.");
    break;
  }

  case "":
  case "ls": {
    const all = flags.has("--all");
    const here = await repoRoot(process.cwd());
    if (here) registerRepo(here);
    else if (!all) fail("not inside a git repo");
    const hub = command === "" ? await ensureHub() : hubInfo();
    const roots = all ? registeredRepos() : [here];
    const names = repoNames(registeredRepos());
    const states = await Promise.all(
      roots.map(async (root) => describe(await loadRepo(root, names.get(root)), { port: hub?.port, detail: flags.has("--json"), maxAge: 0 })),
    );
    if (flags.has("--json")) {
      console.log(JSON.stringify({ hub: hub?.url ?? null, repos: states }, null, 2));
      break;
    }
    console.log(hub ? `Hub: ${hub.url}\n` : "Hub: not running (run clowder to start it)\n");
    states.forEach(print);
    break;
  }

  case "url":
  case "open": {
    const repo = await currentRepo();
    const hub = command === "open" ? await ensureHub() : hubInfo();
    if (!hub) fail("the hub isn't running; run clowder to start it");
    const inst = await pickQuick(repo, hub.port);
    if (!inst.url) fail(`${inst.where} has no address: another worktree has the same folder name`);
    if (command === "url") {
      console.log(inst.url);
      break;
    }
    spawn(process.platform === "darwin" ? "open" : "xdg-open", [inst.url], { stdio: "ignore", detached: true }).unref();
    break;
  }

  case "up": {
    const repo = await currentRepo();
    const hub = await ensureHub();
    const inst = await pick(repo, hub.port);
    if (inst.running) {
      console.log(inst.url);
      break;
    }
    if (inst.portHeldBy) fail(`port ${inst.port} is taken by ${inst.portHeldBy}`);
    await up(repo, inst).catch((err) => fail(err.message));
    if (!flags.has("--wait")) {
      console.log(`Starting ${inst.name}; clowder logs ${inst.name} shows its output.`);
      break;
    }
    const deadline = Date.now() + 180_000;
    for (;;) {
      await new Promise((r) => setTimeout(r, 1000));
      // Wait cheaply while the port is still closed and the start command hasn't failed.
      const job = lastJob(repo, inst);
      const port = job?.port ?? inst.port;
      if (port && !(job?.exit > 0) && Date.now() < deadline && !(await portOpen(port))) continue;
      const now = await pick(repo, hub.port);
      if (now.running) {
        console.log(now.url);
        break;
      }
      if (now.job?.state === "failed" || Date.now() > deadline) {
        console.error(logs(repo, now, 40));
        fail(now.job?.state === "failed" ? `${inst.name} failed to start (exit ${now.job.exit})` : `${inst.name} didn't answer within 3 minutes`);
      }
    }
    break;
  }

  case "down": {
    const repo = await currentRepo();
    const inst = await pick(repo, hubInfo()?.port);
    if (!inst.running && !repo.config.down) {
      console.log(`${inst.name} isn't running.`);
      break;
    }
    await down(repo, inst);
    console.log(`Stopping ${inst.name}.`);
    break;
  }

  case "logs": {
    const repo = await currentRepo();
    const inst = await pickQuick(repo, hubInfo()?.port);
    console.log(logs(repo, inst, lines) || "No logs yet.");
    break;
  }

  case "forget": {
    const root = await repoRoot(process.cwd());
    if (!root) fail("not inside a git repo");
    forgetRepo(root);
    console.log("Removed this repo from the hub.");
    break;
  }

  case "help":
    console.log(HELP);
    break;

  default:
    fail(`unknown command ${command}; clowder help lists them`);
}
