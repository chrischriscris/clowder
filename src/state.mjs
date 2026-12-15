// What the hub page, the overlay and `clowder ls` show: every registered repo with its worktrees.
import path from "node:path";
import { discover, services } from "./discover.mjs";
import { pullRequests } from "./github.mjs";
import { jobState } from "./jobs.mjs";
import { loadRepo, registeredRepos, repoNames } from "./repo.mjs";
import { HOME, alive, readJson, tildify } from "./util.mjs";

export const HUB_FILE = path.join(HOME, "hub.json");
export const HUB_NAME = "clowder";

// The running hub ({ url, port, pid }), or null.
export function hubInfo() {
  const hub = readJson(HUB_FILE);
  return hub && alive(hub.pid) ? hub : null;
}

export const origin = (port, host) => `http://${host}.localhost${port === 80 ? "" : `:${port}`}`;

export function instanceUrl(port, repoName, inst) {
  if (!port || !inst.name) return null;
  return origin(port, inst.isMain ? repoName : `${inst.name}.${repoName}`);
}

export async function loadRepos() {
  const roots = registeredRepos();
  const names = repoNames(roots);
  const repos = await Promise.all(roots.map((root) => loadRepo(root, names.get(root)).catch(() => null)));
  return repos.filter(Boolean);
}

export async function describe(repo, { port, detail = false, maxAge } = {}) {
  const [list, svc, prs] = await Promise.all([
    discover(repo, { detail, maxAge }),
    services(repo),
    detail ? pullRequests(repo.root) : new Map(),
  ]);
  return {
    name: repo.name,
    root: tildify(repo.root),
    url: port ? origin(port, repo.name) : null,
    canStart: Boolean(repo.config.up),
    services: svc,
    instances: list.map((inst) => ({
      ...inst,
      where: inst.isMain ? tildify(inst.path) : path.relative(repo.root, inst.path).startsWith("..") ? tildify(inst.path) : path.relative(repo.root, inst.path),
      url: instanceUrl(port, repo.name, inst),
      job: inst.name ? jobState(repo, inst) : null,
      ...(detail ? { pr: prs.get(inst.branch) ?? null } : {}),
    })),
  };
}
