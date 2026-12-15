// The switcher clowder adds to every page it serves: which worktree this is, and the same page on
// the others. It lives in a shadow root on <html>, outside the app's own tree, and only talks to
// the hub while it is open.
(() => {
  const m = location.hostname.match(/^(?:([a-z0-9-]+)\.)?([a-z0-9-]+)\.localhost$/);
  if (!m || window.__clowderOverlay) return;
  window.__clowderOverlay = true;
  const repo = m[2];
  const me = m[1] ?? "main";
  const branch = document.currentScript?.dataset.branch ?? "";

  const host = document.createElement("clowder-overlay");
  const root = host.attachShadow({ mode: "open" });
  root.innerHTML = `
    <style>
      :host { all: initial; }
      .wrap { position: fixed; right: 16px; bottom: calc(16px + env(safe-area-inset-bottom)); z-index: 2147483000;
              font: 12px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif; }
      .pill { display: flex; align-items: center; gap: 6px; height: 28px; padding: 0 11px; border-radius: 999px; border: 0; cursor: pointer;
              background: #18181b; color: #fafafa; font: inherit; font-weight: 500; box-shadow: 0 4px 14px rgba(0,0,0,.25); }
      .pill:hover { background: #27272a; }
      .dot { width: 7px; height: 7px; border-radius: 50%; background: #22c55e; flex: none; }
      .branch { color: #a1a1aa; font-weight: 400; max-width: min(220px, 40vw); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .pop { position: absolute; right: 0; bottom: 36px; width: 290px; max-height: min(420px, 70vh); overflow-y: auto; padding: 6px;
             border-radius: 10px; background: #18181b; color: #fafafa; box-shadow: 0 12px 32px rgba(0,0,0,.35); border: 1px solid #2e2e33; }
      .pop[hidden] { display: none; }
      .h { padding: 6px 8px 4px; color: #a1a1aa; font-size: 11px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .it { display: flex; justify-content: space-between; align-items: center; gap: 8px; padding: 6px 8px; border-radius: 6px; color: inherit; text-decoration: none; }
      a.it:hover { background: #27272a; }
      .it.cur { background: #27272a; }
      .it.off span { color: #71717a; }
      .it small { color: #a1a1aa; font: 11px ui-monospace, SFMono-Regular, Menlo, monospace; flex: none; max-width: 55%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .it span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .foot { display: block; border-top: 1px solid #2e2e33; margin-top: 4px; padding: 8px 8px 4px; color: #93b4ff; text-decoration: none; }
    </style>
    <div class="wrap">
      <div class="pop" hidden></div>
      <button class="pill" title="clowder: switch worktree"><span class="dot"></span><span class="me"></span><span class="branch"></span></button>
    </div>`;
  const pill = root.querySelector(".pill");
  const pop = root.querySelector(".pop");
  root.querySelector(".me").textContent = me;
  root.querySelector(".branch").textContent = branch ? `· ${branch}` : "";
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const here = () => location.pathname + location.search + location.hash;

  let timer = null;
  async function refresh() {
    const res = await fetch(`/__clowder/api/state?repo=${encodeURIComponent(repo)}`, { cache: "no-store" });
    const data = await res.json();
    const list = data.repos[0]?.instances ?? [];
    const self = list.find((i) => i.name === me);
    root.querySelector(".branch").textContent = self?.branch ? `· ${self.branch}` : "";
    if (pop.hidden) return;
    const rows = list
      .filter((i) => i.name)
      .sort((a, b) => (b.name === me) - (a.name === me) || b.running - a.running || b.isMain - a.isMain);
    pop.innerHTML =
      `<div class="h">Open ${esc(location.pathname)} on</div>` +
      rows
        .map((i) => {
          if (i.name === me) return `<div class="it cur"><span>${esc(i.name)}</span><small>here</small></div>`;
          const note = i.job?.state === "busy" ? (i.job.action === "up" ? "starting" : "stopping") : i.running ? i.branch : "stopped";
          return `<a class="it${i.running ? "" : " off"}" data-url="${esc(i.url)}" href="${esc(i.url + here())}" title="${esc(i.branch)}"><span>${esc(i.name)}</span><small>${esc(note)}</small></a>`;
        })
        .join("") +
      `<a class="foot" href="${esc(data.hub)}/" target="_blank">All worktrees →</a>`;
  }

  // Polls only while open, so a closed badge costs nothing.
  function open() {
    pop.hidden = false;
    pop.innerHTML = `<div class="h">Loading…</div>`;
    const tick = () =>
      refresh()
        .catch(() => (pop.innerHTML = `<div class="h">The clowder hub isn't answering.</div>`))
        .finally(() => {
          if (!pop.hidden) timer = setTimeout(tick, 2500);
        });
    tick();
  }
  function close() {
    pop.hidden = true;
    clearTimeout(timer);
  }

  pill.addEventListener("click", (e) => {
    e.stopPropagation();
    pop.hidden ? open() : close();
  });
  // The link follows the page you are on when you click, not when the list was drawn.
  pop.addEventListener("click", (e) => {
    const a = e.target.closest("a[data-url]");
    if (a) a.href = a.dataset.url + here();
  });
  document.addEventListener("click", (e) => {
    if (!e.composedPath().includes(host)) close();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") close();
  });

  const mount = () => document.documentElement.appendChild(host);
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", mount);
  else mount();
})();
