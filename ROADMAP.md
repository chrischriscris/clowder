# Roadmap

## Why

Agents (and people) now work on one repo in several git worktrees at once. Worktrees isolate the code, but not the running apps: every dev server wants port 3000, nobody remembers which port is which branch, and checking a change means hunting for the right tab. clowder started as `fw hub` inside Fuentrawork, where ten worktrees each ran their own Next.js, and grew out of three needs:

1. One stable address per worktree.
2. One page showing every worktree, running or not, with its branch, last commit and PR.
3. A way to jump from a page on one worktree to the same page on another.

It's a small open-source tool, not a product: easy to try, easy to drop, and with no service behind it.

## Principles

- **Light.** Machines running many agents are already loaded. Nothing runs in the background: no polling, watchers or timers in the hub; the switcher only talks to the hub while it is open; pages refresh only while visible; expensive facts (git status, PRs) are cached. No dependencies, no build step.
- **Zero setup first.** `clowder` in any repo should work with no config. `clowder.json` is for repos with their own scripts.
- **Not tied to an orchestrator or a framework.** Claude Code, Codex, T3 Code, Conductor or a person at a terminal; Next, Vite or anything that serves HTTP.
- **macOS and Linux.**

## Where it sits

[portless](https://github.com/vercel-labs/portless) (Vercel Labs) already gives dev servers named `.localhost` URLs, including a subdomain per worktree, HTTPS, port handling for many frameworks and an MCP server that lists routes. clowder overlaps with its addressing layer on purpose, to stay zero-dependency, but its own ground is different:

- It works by worktree, not by running process: stopped worktrees are listed too, and can be started.
- It puts a switcher inside the app.
- It can share a sign-in across worktrees.
- It shows the repo's other services, logs, commits and PRs.

Running alongside portless (reading its routes, or sitting behind its HTTPS) is on the list below.

## Done (0.1)

- Hub at `clowder.localhost` for every repo you run `clowder` in; `<repo>.localhost` and `<worktree>.<repo>.localhost`.
- Discovery from `git worktree list` plus listening sockets matched by process folder; no registry of worktrees.
- Start and stop from the hub, the stopped page or the CLI, with jobs kept in `.git/clowder/` so the hub and CLI agree.
- Switcher overlay that refreshes while open and follows the current page.
- Optional cookie sharing, service status, app logs, `clowder.json` or a local, uncommitted config.
- CLI: `ls --json`, `url`, `open`, `up --wait`, `down`, `logs`, `forget`, `serve`, `quit`.
- Tests: units plus an end-to-end run against a real hub, repo and worktree.
- On npm as `clowder-dev`, installing the `clowder` and `meow` commands.

## Next: agents (0.2)

- **Notes to a worktree.** In the overlay, click an element, write a note, and it is saved for that worktree with the page, the element (selector and text) and optionally a screenshot. `clowder notes` prints and clears pending notes, so the agent in that worktree can pick them up whatever tool it runs in. The browser becomes the way to send feedback to each agent.
- **Skill file.** A short `SKILL.md` / AGENTS snippet: how to find your own URL (`clowder url`), start and wait (`clowder up --wait`), read logs, and check for notes.
- **MCP server** (`clowder mcp`, stdio, still zero-dependency) with the same tools: `list`, `url`, `up`, `down`, `logs`, `notes`.
- **Recent errors.** The last server errors from the logs, for an agent checking its own change.

## Then: comparing (0.3)

- **Compare view.** The same path on two worktrees side by side in the hub.
- **Screenshots.** `clowder shot <path> [worktrees…]`, using a local Playwright or Chrome if one is installed, never as a dependency.

## After that: other machines (0.4)

For agents running on a dev box, a VM or a cloud workspace while you browse from your laptop. In order of effort:

- **SSH tunnel, documented and tested.** `ssh -L 8700:localhost:8700 box`, then `http://clowder.localhost:8700` on the laptop: `*.localhost` resolves on the laptop and the tunnel keeps the Host header, so it should already work. Maybe a `meow tunnel <host>` helper that opens it.
- **A stable port per worktree.** Forwarders that rewrite the Host header (VS Code Remote, Codespaces, Gitpod) can't route by name, so the hub would also listen on one port per worktree, kept from one run to the next, with the switcher still added.
- **Network access, opt-in.** The hub only answers this machine today. An opt-in mode for a LAN or Tailscale, with a token (a one-time link that sets a cookie) and names that resolve anywhere (`fix-login.shop.100-64-0-5.sslip.io` style), since `*.localhost` only works locally.
- **One hub for several machines.** The hub on the laptop lists the worktrees of other machines' hubs (over a tunnel or Tailscale) next to its own, and proxies to them.

## Later

- Work alongside portless: read its routes, or run behind its HTTPS.
- Other ways to add the switcher where HTML rewriting fails (CSP with nonces, non-HTML apps): a tiny Vite/Next plugin or a browser extension.
- More start commands found without config: a `web` (or single) process in a `Procfile`, and a `dev` (or `run`/`start`) target in a `Makefile`, after `package.json`. Today only a `dev` script in `package.json` is found.
- More than one app per worktree (web plus API, Storybook): named apps in `clowder.json`.
- Badge niceties: drag, hide per site, a keyboard shortcut.
- Hub that exits on its own after a long idle stretch with nothing running.
- Windows.

## Out of scope

- Separate databases per worktree. That's its own problem (Neon branches, Docker per worktree); clowder only shows which services are up.
- Deploying anything, or a hosted service. Other machines are reached through your own tunnel or network, never through ours.

## Open questions

- **Switch in place?** Following a switcher link reloads the whole page, switcher included, since worktrees are separate origins. The `frame-switch` branch shows the other worktree in a frame over the page instead, under the switcher, fading in once it has painted: no flash, and the list stays open. The costs: the address bar keeps the worktree you started on (reloading goes back there), two apps run in one tab, apps that check `window.top` may behave differently, and Safari keeps cookies from the frame, so a framed worktree looks signed out there. Worth it, or just reopen the switcher in place after a real navigation?

- **Port 80 on Linux.** It needs root or `setcap`; for now Linux gets `:8700`. Worth documenting `setcap 'cap_net_bind_service=+ep'` for the Node binary, or not.
- **Go, or stay on Node?** Measured with 11 worktrees: the hub idles at about 22 MB with no CPU and adds about 0.2 ms per proxied request, so a rewrite would gain little there. The cost is in the CLI: Node takes 35–80 ms and about 38 MB to start each command (depending on the Node build), and most of the rest is our own discovery (two `lsof` calls and several `git` calls), which a rewrite would still run. In order: trim the CLI's startup and its discovery; ship the MCP server (0.2) so agents keep one process instead of starting one per call; if needing Node 20+ puts off people outside JavaScript, try a single binary from the current code (`bun build --compile` or Node's single executable apps); rewrite in Go before 1.0 only if that shows a binary matters. Go over Rust: its standard library has a reverse proxy with WebSockets and builds every platform from one machine, so it stays dependency-free.
- **Repo names.** Two repos with the same folder name get `-2`; maybe let `clowder.json` set a name.
