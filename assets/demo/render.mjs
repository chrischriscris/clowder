// node render.mjs <html> <outdir> <fps | "t1,t2,..."> [scale]
// Renders the demo's timeline frame by frame in headless Chrome over the DevTools protocol.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const [html, outDir, spec, scaleArg] = process.argv.slice(2);
const scale = Number(scaleArg ?? 1);
fs.mkdirSync(outDir, { recursive: true });
const profile = fs.mkdtempSync(path.join(path.dirname(path.resolve(outDir)), ".chrome-"));
const port = 9333 + Math.floor(Math.random() * 500);
const chrome = spawn("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", [
  "--headless=new", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "--hide-scrollbars",
  "--no-first-run", "--window-size=1280,720", "about:blank",
], { stdio: "ignore" });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let targets;
for (let i = 0; i < 50; i++) {
  try { targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json(); if (targets.some((t) => t.type === "page")) break; } catch {}
  await sleep(200);
}
const page = targets.find((t) => t.type === "page");
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
let id = 0;
const pending = new Map();
ws.addEventListener("message", (e) => {
  const msg = JSON.parse(e.data);
  if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
});
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const n = ++id;
  pending.set(n, (m) => (m.error ? reject(new Error(m.error.message)) : resolve(m.result)));
  ws.send(JSON.stringify({ id: n, method, params }));
});

await send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 720, deviceScaleFactor: scale, mobile: false });
await send("Page.enable");
await send("Page.navigate", { url: "file://" + path.resolve(html) + "#capture" });
for (let i = 0; i < 100; i++) {
  const r = await send("Runtime.evaluate", { expression: "document.readyState === 'complete' && typeof seek === 'function' && document.fonts.status === 'loaded'", returnByValue: true });
  if (r.result.value) break;
  await sleep(100);
}
await sleep(300);
const { result } = await send("Runtime.evaluate", { expression: "DURATION", returnByValue: true });
const times = spec.includes(",") || spec.includes(".") ? spec.split(",").map(Number) : Array.from({ length: Math.round(result.value * Number(spec)) }, (_, i) => i / Number(spec));

for (const [i, t] of times.entries()) {
  await send("Runtime.evaluate", { expression: `seek(${t})` });
  await send("Runtime.evaluate", { expression: "new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))", awaitPromise: true });
  const shot = await send("Page.captureScreenshot", { format: "png", clip: { x: 0, y: 0, width: 1280, height: 720, scale: 1 } });
  const name = spec.includes(",") || spec.includes(".") ? `t${t.toFixed(2)}.png` : `f${String(i).padStart(5, "0")}.png`;
  fs.writeFileSync(path.join(outDir, name), Buffer.from(shot.data, "base64"));
}
ws.close();
const exited = new Promise((r) => chrome.on("exit", r));
chrome.kill();
await exited;
fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
console.log(`${times.length} frames`);
