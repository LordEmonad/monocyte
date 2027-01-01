#!/usr/bin/env node
// Headless Edge/Chrome screenshot helper for the Monocyte Dashboard (CDP over Node's built-in
// WebSocket + fetch, zero npm deps). Used to produce dashboard/screens/*.png.
//
//   node dashboard/shoot.mjs --out screens/trace.png --url "http://127.0.0.1:8756/?auto=1#trace" \
//        --wait "!document.getElementById('trace-result').hidden" [--size 1600,1000] [--full]
//        [--scroll "#trace-explorer"] [--settle 500] [--headed] [--browser <path>]
//
// --full captures the entire page (scrollHeight); --scroll scrolls an element under the sticky bar
// (implies a viewport capture unless --full is also given). --then <expr> is a second wait
// evaluated AFTER --pre runs (for screenshots of states produced by --pre, e.g. modals, errors).

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
function opt(name, def) { const i = argv.indexOf(name); return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : def; }
function flag(name) { return argv.includes(name); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const url = opt("--url", "http://127.0.0.1:8756/?auto=1#overview");
const out = opt("--out", null);
if (!out) { console.error("shoot: --out <file.png> is required"); process.exit(2); }
const waitExpr = opt("--wait", 'document.readyState === "complete"');
const thenExpr = opt("--then", null);
const size = opt("--size", "1600,1000").split(",").map(Number);
const width = size[0] || 1600, height = size[1] || 1000;
const full = flag("--full");
const scrollSel = opt("--scroll", null);
const preJs = opt("--pre", null);
const settle = Number(opt("--settle", "450"));
const headed = flag("--headed");

function findBrowser() {
  const explicit = opt("--browser", null) || process.env.BROWSER_PATH;
  if (explicit && existsSync(explicit)) return explicit;
  for (const c of [
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    "/usr/bin/google-chrome", "/usr/bin/chromium", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
  ]) if (existsSync(c)) return c;
  return null;
}

async function main() {
  const browserPath = findBrowser();
  if (!browserPath) { console.error("shoot: no Edge/Chrome found"); process.exit(2); }
  const cdpPort = 9500 + (process.pid % 350);
  const profile = mkdtempSync(path.join(os.tmpdir(), "monocyte-shot-"));
  const args = ["--remote-debugging-port=" + cdpPort, "--remote-allow-origins=*", "--user-data-dir=" + profile, "--no-first-run", "--no-default-browser-check", "--disable-gpu", "--disable-extensions", "--hide-scrollbars", "--window-size=" + width + "," + height, "about:blank"];
  if (!headed) args.unshift("--headless=new");
  const proc = spawn(browserPath, args, { stdio: "ignore", windowsHide: true });
  let target = null;
  for (let i = 0; i < 100 && !target; i++) {
    await sleep(140);
    try {
      const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
      target = list.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
    } catch { /* retry */ }
  }
  if (!target) throw new Error("browser DevTools endpoint did not start");
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.addEventListener("open", res); ws.addEventListener("error", rej); });
  let id = 0; const pending = new Map(); const errors = [];
  ws.addEventListener("message", (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); if (m.error) p.reject(new Error(m.error.message)); else p.resolve(m.result); return; }
    if (m.method === "Runtime.exceptionThrown") errors.push((m.params.exceptionDetails.exception || {}).description || m.params.exceptionDetails.text);
    if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error") errors.push(m.params.args.map((a) => a.value || a.description).join(" "));
  });
  const send = (method, params) => new Promise((resolve, reject) => { const i = ++id; pending.set(i, { resolve, reject }); ws.send(JSON.stringify({ id: i, method, params: params || {} })); });
  const js = async (expression) => { const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error((r.exceptionDetails.exception || {}).description || r.exceptionDetails.text); return r.result ? r.result.value : undefined; };
  try {
    await send("Runtime.enable"); await send("Page.enable");
    await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    await send("Page.navigate", { url });
    const t0 = Date.now();
    for (;;) {
      let ok = false; try { ok = await js("!!(" + waitExpr + ")"); } catch { ok = false; }
      if (ok) break;
      if (Date.now() - t0 > 25000) throw new Error("timeout waiting for: " + waitExpr);
      await sleep(100);
    }
    await sleep(200);
    if (preJs) {
      await js(preJs);
      if (thenExpr) {
        const t1 = Date.now();
        for (;;) {
          let ok = false; try { ok = await js("!!(" + thenExpr + ")"); } catch { ok = false; }
          if (ok) break;
          if (Date.now() - t1 > 25000) throw new Error("timeout waiting (--then) for: " + thenExpr);
          await sleep(100);
        }
      }
      await sleep(settle);
    } else { await sleep(settle); }
    if (scrollSel) {
      await js(`(() => { document.documentElement.style.scrollBehavior = "auto"; const e = document.querySelector(${JSON.stringify(scrollSel)}); if (!e) throw new Error("scroll target missing"); const y = e.getBoundingClientRect().top + window.scrollY - 86; window.scrollTo(0, Math.max(0, y)); return y; })()`);
      await sleep(300);
    }
    let params = { format: "png", fromSurface: true };
    if (full) {
      const m = await send("Page.getLayoutMetrics");
      const cs = m.cssContentSize || m.contentSize;
      params = { format: "png", fromSurface: true, captureBeyondViewport: true, clip: { x: 0, y: 0, width, height: Math.ceil(Math.max(cs.height, height)), scale: 1 } };
      console.log(`shoot: full page ${width}×${Math.ceil(cs.height)}`);
    }
    const shot = await send("Page.captureScreenshot", params);
    const outPath = path.isAbsolute(out) ? out : path.resolve(HERE, out);
    mkdirSync(path.dirname(outPath), { recursive: true });
    const buf = Buffer.from(shot.data, "base64");
    writeFileSync(outPath, buf);
    console.log(`shoot: wrote ${outPath} (${buf.length} bytes)${errors.length ? " · page errors: " + errors.slice(0, 3).join(" | ") : " · no page errors"}`);
    if (errors.length) process.exitCode = 1;
  } finally {
    // Edge on Windows can relaunch itself. Ask our isolated browser to exit
    // before terminating the launcher, so its renderer processes exit too.
    try { await Promise.race([send("Browser.close"), sleep(900)]); } catch { /* already closed */ }
    try { ws.close(); } catch { /* ignore */ }
    try { proc.kill(); } catch { /* ignore */ }
    await sleep(250);
    try { rmSync(profile, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}
main().catch((e) => { console.error("shoot: " + (e && e.message ? e.message : e)); process.exit(1); });
