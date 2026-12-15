// Open pull requests by branch, from the gh CLI when it's installed and signed in. Asked only
// for the hub page, and at most every five minutes per repo.
import { run } from "./util.mjs";

const cache = new Map(); // root -> { at, byBranch, pending }

export async function pullRequests(root) {
  const hit = cache.get(root);
  if (hit && Date.now() - hit.at < 300_000) return hit.byBranch;
  if (hit?.pending) return hit.pending;
  const pending = (async () => {
    const byBranch = new Map();
    try {
      const { stdout: remote } = await run("git", ["-C", root, "remote", "get-url", "origin"]);
      if (!/github\.com/.test(remote)) throw new Error("not on GitHub");
      const repo = remote.trim().replace(/^.*github\.com[:/]/, "").replace(/\.git$/, "");
      const { stdout } = await run(
        "gh",
        ["pr", "list", "-R", repo, "--state", "open", "--limit", "200", "--json", "number,headRefName,url,isDraft"],
        { timeout: 15_000 },
      );
      for (const pr of JSON.parse(stdout)) byBranch.set(pr.headRefName, pr);
    } catch {
      // No PR column for this repo.
    }
    cache.set(root, { at: Date.now(), byBranch });
    return byBranch;
  })();
  cache.set(root, { ...(hit ?? { at: 0, byBranch: new Map() }), pending });
  return pending;
}
