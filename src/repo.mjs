// Repos and their worktrees, straight from git: no registry of worktrees, only of repos.
import fs from "node:fs";
import path from "node:path";
import { HOME, readJson, run, slug, writeJson } from "./util.mjs";

const REPOS_FILE = path.join(HOME, "repos.json");

// Repo names a hub can't use, because <name>.localhost would collide with its own address.
const RESERVED = new Set(["clowder", "www"]);

export async function worktrees(dir) {
  const { stdout } = await run("git", ["-C", dir, "worktree", "list", "--porcelain"]);
  return stdout
    .split("\n\n")
    .map((block) => {
      const fields = Object.fromEntries(
        block
          .split("\n")
          .filter(Boolean)
          .map((line) => {
            const i = line.indexOf(" ");
            return i < 0 ? [line, true] : [line.slice(0, i), line.slice(i + 1)];
          }),
      );
      if (!fields.worktree || !fs.existsSync(fields.worktree)) return null;
      return {
        path: fs.realpathSync(fields.worktree),
        branch: typeof fields.branch === "string" ? fields.branch.replace(/^refs\/heads\//, "") : "",
        head: typeof fields.HEAD === "string" ? fields.HEAD : null,
        bare: fields.bare === true,
      };
    })
    .filter(Boolean);
}

// The main checkout (first in the worktree list) of the repo that contains dir, or null.
export async function repoRoot(dir) {
  try {
    return (await worktrees(dir))[0]?.path ?? null;
  } catch {
    return null;
  }
}

export function registeredRepos() {
  return readJson(REPOS_FILE, []).filter((p) => fs.existsSync(p));
}

export function registerRepo(root) {
  const list = readJson(REPOS_FILE, []);
  if (list.includes(root)) return;
  writeJson(REPOS_FILE, [...list, root]);
}

export function forgetRepo(root) {
  writeJson(
    REPOS_FILE,
    readJson(REPOS_FILE, []).filter((p) => p !== root),
  );
}

// root -> name. The folder name as a DNS label; the first repo keeps it, later ones get -2, -3.
export function repoNames(roots) {
  const taken = new Set();
  const names = new Map();
  for (const root of roots) {
    let base = slug(path.basename(root).replace(/\.git$/, "")) || "repo";
    if (RESERVED.has(base)) base = `${base}-repo`;
    let name = base;
    for (let k = 2; taken.has(name); k++) name = `${base}-${k}`;
    taken.add(name);
    names.set(root, name);
  }
  return names;
}

// The repo's .git folder. In a main checkout that is simply <root>/.git, which saves a git call
// on every look; git is asked only for anything else (a submodule, a separate git dir).
const gitDirs = new Map();
async function gitDir(root) {
  if (gitDirs.has(root)) return gitDirs.get(root);
  const plain = path.join(root, ".git");
  const dir = fs.statSync(plain, { throwIfNoEntry: false })?.isDirectory()
    ? plain
    : (await run("git", ["-C", root, "rev-parse", "--path-format=absolute", "--git-common-dir"])).stdout.trim();
  gitDirs.set(root, dir);
  return dir;
}

function packageManager(root) {
  const has = (f) => fs.existsSync(path.join(root, f));
  if (has("bun.lock") || has("bun.lockb")) return "bun";
  if (has("pnpm-lock.yaml")) return "pnpm";
  if (has("yarn.lock")) return "yarn";
  return "npm";
}

// clowder.json in the repo, then .git/clowder/config.json for settings you don't want to commit.
function loadConfig(root, stateDir) {
  const config = {
    ...readJson(path.join(root, "clowder.json"), {}),
    ...readJson(path.join(stateDir, "config.json"), {}),
  };
  if (!config.up) {
    const pkg = readJson(path.join(root, "package.json"), {});
    if (pkg.scripts?.dev) config.up = `${packageManager(root)} run dev`;
  }
  return {
    up: config.up ?? null,
    down: config.down ?? null,
    port: config.port ?? null,
    shareCookies: config.shareCookies === true,
    overlay: config.overlay !== false,
    switch: config.switch === "reload" ? "reload" : "frame",
    services: Array.isArray(config.services) ? config.services : [],
    logs: Array.isArray(config.logs) ? config.logs : [],
  };
}

export async function loadRepo(root, name) {
  const dir = await gitDir(root);
  const stateDir = path.join(dir, "clowder");
  return { name, root, stateDir, config: loadConfig(root, stateDir) };
}
