<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/chrischriscris/clowder/main/assets/logo-animated-dark.svg">
    <img src="https://raw.githubusercontent.com/chrischriscris/clowder/main/assets/logo-animated.svg" alt="clowder" height="64">
  </picture>
</h1>

A clowder is a group of cats. This one keeps a group of worktrees together.

<img src="https://raw.githubusercontent.com/chrischriscris/clowder/main/assets/demo.gif" alt="clowder in 30 seconds: three worktrees get their own addresses, the hub lists and starts them, and the switcher opens the same page on another worktree." width="100%">

When several agents (or you) work on one repo in parallel git worktrees, each runs its own dev server on some port, and you lose track of which is which. clowder gives every worktree an address, lists them all on one page, and adds a small switcher to every app so you can open the same page on another worktree.

```
http://clowder.localhost                  every repo and worktree, with start, stop and logs
http://shop.localhost                    the main checkout of ~/code/shop
http://fix-login.shop.localhost          its worktree in .../fix-login
```

It is meant to stay out of the way of a machine already busy with agents. It has no dependencies, no build step and no background work: the hub looks at git and the open ports only when a page or command asks, and the switcher talks to it only while it is open.

## Use

Requires Node 20+ on macOS or Linux. The package is `clowder-dev` (`clowder` was taken); it installs the `clowder` and `meow` commands.

```sh
npm install -g clowder-dev   # or bun add -g clowder-dev
cd ~/code/shop
clowder            # starts the hub if needed, adds this repo, lists its worktrees
```

`meow` is the same command, for short: `meow up --wait`, `meow ls`, `meow url`.

| Command | |
| --- | --- |
| `clowder` | Start the hub if needed and list this repo's worktrees |
| `clowder ls [--json] [--all]` | List worktrees; `--json` for scripts and agents |
| `clowder url [worktree]` | Print a worktree's address (default: the one you're in) |
| `clowder open [worktree]` | Open it in the browser |
| `clowder up [worktree] [--wait]` | Start its app; `--wait` returns the address once it answers |
| `clowder down [worktree]` | Stop it |
| `clowder logs [worktree] [-n lines]` | Its output |
| `clowder forget` | Remove this repo from the hub |
| `clowder serve` / `clowder quit` | Run the hub in the foreground / stop it |

The hub takes port 80 when it can, which macOS allows without root, and otherwise 8700 (on Linux, where 80 needs root). `.localhost` names resolve to your machine in every modern browser without touching `/etc/hosts`.

## How it finds things

- **Worktrees** come from `git worktree list`. The main checkout is `<repo>.localhost`; a worktree is `<folder>.<repo>.localhost`.
- **Running apps** come from the listening sockets (`lsof`, or `ss` on Linux) and the folder each process runs in. With no settings, the first port inside a worktree that answers HTTP is its app.
- **Start** runs the repo's `dev` script with `PORT` set to a port that stays with the worktree. **Stop** ends what clowder started, or whatever serves the worktree's port.
- **State and logs** live in `.git/clowder/`, so there is nothing to add to `.gitignore`.

## clowder.json

Optional, at the repo root. To keep it out of git, put it at `.git/clowder/config.json` instead, which also overrides the committed one.

```json
{
  "up": "scripts/dev up",
  "down": "scripts/dev down",
  "port": { "env": ".env.local", "key": "APP_URL", "default": 3000 },
  "shareCookies": true,
  "overlay": true,
  "logs": [".run/next.log"],
  "services": [
    { "name": "Postgres", "port": 5432 },
    { "name": "Mail", "port": 8025, "url": "http://localhost:8025" }
  ]
}
```

| Key | |
| --- | --- |
| `up`, `down` | Shell commands run in the worktree. `up` defaults to `<package manager> run dev`; without `down`, clowder stops the process itself. A `down` command that exits counts as done. |
| `port` | Where each worktree's port is declared: a number, or `{ env, key, default }` to read it from a dotenv file in the worktree (a bare port or a URL). Without it, clowder finds the port by itself. |
| `shareCookies` | Send cookies to the whole repo (`Domain=<repo>.localhost`) so one sign-in works on every worktree. Only right when the worktrees share a backend. |
| `overlay` | `false` to leave pages untouched. |
| `switch` | `"reload"` to have the switcher navigate to the other worktree instead of showing it in place. |
| `logs` | App log files to show next to clowder's own, relative to the worktree. |
| `services` | Other local services to show as up or down; `port` takes the same forms as above. |

## The switcher

Picking another worktree in the switcher doesn't leave the page: the worktree loads in a frame over it, under the switcher, and fades in once it has painted, so you can flick between worktrees with the list still open. The address bar keeps the worktree you started on, and reloading goes back to it; ↗ on a row (or a cmd/ctrl-click) opens it for real. The fade follows the Animate box and your system's reduced-motion setting.

## Safety

The hub only accepts connections from this machine and only for `clowder.localhost` and `*.localhost`, so a site that points its own domain at 127.0.0.1 can't reach it. Start, stop and remove need a header that browsers won't send cross-site without a preflight the hub never answers. To show a worktree in the switcher's frame, the hub drops `X-Frame-Options` and `frame-ancestors` from its response only when another worktree of the same repo frames it. For Next.js dev servers, the hub drops the `Origin` header on Next's dev endpoints only when the request comes from one of its own pages, because Next only trusts one-level `*.localhost` origins.

## Limits

- The switcher is added by rewriting HTML. Pages with a strict Content-Security-Policy that uses nonces won't run it.
- Safari treats each worktree as its own site inside a frame and keeps cookies from it, so a worktree shown in the switcher looks signed out there. Use ↗, or `"switch": "reload"`.
- One app per worktree for now.
- No HTTPS. `*.localhost` is a secure context in browsers anyway.

See [ROADMAP.md](ROADMAP.md) for what comes next.

## License

MIT
