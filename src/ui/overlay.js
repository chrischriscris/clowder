// The switcher clowder adds to every page it serves: which worktree this is, and the same page on
// the others. It lives in a shadow root on <html>, outside the app's own tree, and only talks to
// the hub while it is open.
//
// Switching doesn't leave the page: the other worktree loads in a frame laid over it, under the
// switcher, and fades in once it has painted. Worktrees are separate origins, so a real
// navigation would reload everything, switcher included, with nothing to animate between.
(() => {
  const HOST = /^(?:([a-z0-9-]+)\.)?([a-z0-9-]+)\.localhost$/;
  const m = location.hostname.match(HOST);
  if (!m || window.__clowderOverlay) return;
  window.__clowderOverlay = true;
  const repo = m[2];
  const me = m[1] ?? "main";
  const script = document.currentScript;
  const branch = script?.dataset.branch ?? "";
  const reloads = script?.dataset.switch === "reload";
  const here = () => location.pathname + location.search + location.hash;
  const sameRepo = (o) => {
    try {
      const u = new URL(o);
      return u.protocol === location.protocol && u.port === location.port && u.hostname.match(HOST)?.[2] === repo;
    } catch {
      return false;
    }
  };

  // Inside another worktree's switcher frame: no badge, just tell that switcher where we are.
  const FRAME = "clowder:";
  const shell = window.parent !== window && window.name.startsWith(FRAME) ? window.name.slice(FRAME.length) : null;
  if (shell && sameRepo(shell)) {
    const post = (type) => window.parent.postMessage({ clowder: type, name: me, branch, path: here(), title: document.title }, shell);
    let last = "";
    const report = () => {
      const now = `${here()}\n${document.title}`;
      if (now !== last) (last = now), post("here");
    };
    for (const k of ["pushState", "replaceState"]) {
      const orig = history[k];
      history[k] = function (...args) {
        const out = orig.apply(this, args);
        queueMicrotask(report);
        return out;
      };
    }
    addEventListener("popstate", report);
    addEventListener("hashchange", report);
    // Routers set the title after the URL.
    new MutationObserver(report).observe(document.head ?? document.documentElement, { subtree: true, childList: true, characterData: true });
    addEventListener("keydown", (e) => e.key === "Escape" && post("escape"));
    report();
    post("ready");
    return;
  }

  const host = document.createElement("clowder-overlay");
  const root = host.attachShadow({ mode: "open" });
  root.innerHTML = `
    <style>
      :host { all: initial; }
      iframe { position: fixed; inset: 0; width: 100%; height: 100%; border: 0; margin: 0; padding: 0; z-index: 2147482999;
               background: Canvas; color-scheme: light dark; opacity: 0; pointer-events: none; }
      iframe.on { opacity: 1; pointer-events: auto; }
      .wrap { position: fixed; right: 16px; bottom: calc(16px + env(safe-area-inset-bottom)); z-index: 2147483000;
              font: 12px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif; }
      .pill { display: flex; align-items: center; gap: 6px; height: 28px; padding: 0 11px; border-radius: 999px; border: 0; cursor: pointer;
              background: #18181b; color: #fafafa; font: inherit; font-weight: 500; box-shadow: 0 4px 14px rgba(0,0,0,.25); }
      .pill:hover { background: #27272a; }
      .dot { width: 7px; height: 7px; border-radius: 50%; background: #22c55e; flex: none; }
      .busy .dot { animation: pulse .8s ease-in-out infinite alternate; }
      @keyframes pulse { to { opacity: .25; } }
      .branch { color: #a1a1aa; font-weight: 400; max-width: min(220px, 40vw); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .pop { position: absolute; right: 0; bottom: 36px; width: 290px; max-height: min(420px, 70vh); overflow-y: auto; padding: 6px;
             border-radius: 10px; background: #18181b; color: #fafafa; box-shadow: 0 12px 32px rgba(0,0,0,.35); border: 1px solid #2e2e33; }
      .pop[hidden] { display: none; }
      .h { padding: 6px 8px 4px; color: #a1a1aa; font-size: 11px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .row { position: relative; }
      .it { display: flex; justify-content: space-between; align-items: center; gap: 8px; padding: 6px 8px; border-radius: 6px; color: inherit; text-decoration: none; }
      a.it:hover, .it.cur { background: #27272a; }
      .it.off span { color: #71717a; }
      .it small { color: #a1a1aa; font: 11px ui-monospace, SFMono-Regular, Menlo, monospace; flex: none; max-width: 55%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .it span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .go { position: absolute; right: 4px; top: 50%; transform: translateY(-50%); display: none; padding: 2px 6px; border-radius: 4px;
            background: #3f3f46; color: #fafafa; text-decoration: none; font-size: 12px; }
      .row:hover .go { display: block; }
      .row:hover:has(.go) small { visibility: hidden; }
      .go:hover { background: #52525b; }
      .foot { display: flex; justify-content: space-between; align-items: center; border-top: 1px solid #2e2e33; margin-top: 4px; padding: 8px 8px 4px; }
      .foot a { color: #93b4ff; text-decoration: none; }
      .foot label { display: flex; align-items: center; gap: 5px; color: #a1a1aa; font-size: 11px; cursor: pointer; }
      .foot input { margin: 0; accent-color: #93b4ff; }
    </style>
    <div class="wrap">
      <div class="pop" hidden></div>
      <button class="pill" title="clowder: switch worktree"><span class="dot"></span><span class="me"></span><span class="branch"></span></button>
    </div>`;
  const wrap = root.querySelector(".wrap");
  const pill = root.querySelector(".pill");
  const pop = root.querySelector(".pop");
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

  // What is on screen: this page, or another worktree in a frame over it.
  let view = { name: me, branch, path: null, title: null };
  let frame = null; // the frame on screen
  let loading = null; // { frame, name }: a frame still loading, revealed once it has painted
  let ownTitle = null;
  let list = [];
  let hubUrl = "";
  const viewPath = () => view.path ?? here();

  const store = (k, v) => {
    try {
      return v === undefined ? localStorage.getItem(k) : localStorage.setItem(k, v);
    } catch {
      return null;
    }
  };
  const animate = () => store("clowder:animate") !== "off" && !matchMedia("(prefers-reduced-motion: reduce)").matches;
  const fade = (el, from, to) =>
    animate() ? el.animate([{ opacity: from }, { opacity: to }], { duration: 160, easing: "ease-out" }).finished.catch(() => {}) : Promise.resolve();

  function drawPill() {
    root.querySelector(".me").textContent = view.name;
    root.querySelector(".branch").textContent = view.branch ? `· ${view.branch}` : "";
    wrap.classList.toggle("busy", Boolean(loading));
  }

  function show(inst) {
    if (!inst) return;
    if (loading) loading.frame.remove(), (loading = null);
    if (inst.name === view.name) return draw();
    const path = viewPath();
    if (inst.name === me) {
      // Back to the page underneath, which has been there all along.
      const old = frame;
      frame = null;
      view = { name: me, branch, path: null, title: null };
      if (ownTitle !== null) document.title = ownTitle;
      ownTitle = null;
      fade(old, 1, 0).then(() => old.remove());
      return draw();
    }
    const f = document.createElement("iframe");
    f.name = FRAME + location.origin;
    f.allow = "clipboard-read; clipboard-write; fullscreen";
    f.src = inst.url + path;
    loading = { frame: f, name: inst.name, branch: inst.branch, path, title: null };
    f.addEventListener("load", () => reveal(f), { once: true });
    root.insertBefore(f, wrap);
    draw();
  }

  function reveal(f) {
    if (loading?.frame !== f) return;
    const { name, branch: b, path, title } = loading;
    loading = null;
    const old = frame;
    frame = f;
    view = { name, branch: b, path, title };
    ownTitle ??= document.title;
    if (title) document.title = title;
    f.classList.add("on");
    fade(f, 0, 1).then(() => old?.remove());
    draw();
  }

  addEventListener("message", (e) => {
    const d = e.data;
    if (!d?.clowder || !sameRepo(e.origin)) return;
    const from = [frame, loading?.frame].find((f) => f?.contentWindow === e.source);
    if (!from) return;
    if (d.clowder === "escape") return close();
    const target = from === frame ? view : loading;
    if (d.clowder === "here") {
      target.path = d.path;
      target.title = d.title;
      if (from === frame && d.title) document.title = d.title;
      if (from === frame) draw();
    }
    if (d.clowder === "ready") reveal(from);
  });

  function draw() {
    drawPill();
    if (pop.hidden || !list.length) return;
    const rows = list
      .filter((i) => i.name)
      .sort((a, b) => (b.name === me) - (a.name === me) || b.running - a.running || b.isMain - a.isMain);
    const path = viewPath();
    pop.innerHTML =
      `<div class="h">Open ${esc(path.replace(/[?#].*/, ""))} on</div>` +
      rows
        .map((i) => {
          const url = esc(i.url);
          const real = `<a class="go" data-url="${url}" data-name="${esc(i.name)}" href="${esc(i.url + path)}" target="_top" title="Open in this tab for real (reloads)">↗</a>`;
          if (i.name === view.name) return `<div class="row"><div class="it cur"><span>${esc(i.name)}</span><small>here</small></div>${i.name === me ? "" : real}</div>`;
          const note =
            loading?.name === i.name ? "loading…" : i.job?.state === "busy" ? (i.job.action === "up" ? "starting" : "stopping") : i.running ? i.branch : "stopped";
          return `<div class="row"><a class="it${i.running ? "" : " off"}" data-url="${url}" data-name="${esc(i.name)}" href="${esc(i.url + path)}" title="${esc(i.branch)}"><span>${esc(i.name)}</span><small>${esc(note)}</small></a>${real}</div>`;
        })
        .join("") +
      `<div class="foot"><a href="${esc(hubUrl)}/" target="_blank">All worktrees →</a>` +
      (reloads ? "" : `<label title="Fade between worktrees"><input type="checkbox" class="anim"${animate() ? " checked" : ""}>Animate</label>`) +
      `</div>`;
  }

  let timer = null;
  async function refresh() {
    const res = await fetch(`/__clowder/api/state?repo=${encodeURIComponent(repo)}`, { cache: "no-store" });
    const data = await res.json();
    list = data.repos[0]?.instances ?? [];
    hubUrl = data.hub;
    const shown = list.find((i) => i.name === view.name);
    if (shown?.branch) view.branch = shown.branch;
    draw();
  }

  // Polls only while open, so a closed badge costs nothing.
  function open() {
    pop.hidden = false;
    if (!list.length) pop.innerHTML = `<div class="h">Loading…</div>`;
    else draw();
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
  pop.addEventListener("change", (e) => {
    if (e.target.classList.contains("anim")) store("clowder:animate", e.target.checked ? "on" : "off");
  });
  pop.addEventListener("click", (e) => {
    const a = e.target.closest("a[data-url]");
    if (!a) return;
    // The link follows the page you are on when you click, not when the list was drawn.
    a.href = a.dataset.url + viewPath();
    // ↗, a modified click or "switch": "reload" leave the page for real.
    if (reloads || a.classList.contains("go") || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    show(list.find((i) => i.name === a.dataset.name));
  });
  document.addEventListener("click", (e) => {
    if (!e.composedPath().includes(host)) close();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") close();
  });
  // A click inside the frame moves focus there, and that's the only sign of it this page gets.
  addEventListener("blur", () => setTimeout(() => root.activeElement?.tagName === "IFRAME" && close()));

  drawPill();
  const mount = () => document.documentElement.appendChild(host);
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", mount);
  else mount();
})();
