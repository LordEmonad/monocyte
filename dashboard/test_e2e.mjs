#!/usr/bin/env node
// End-to-end browser tests for the Monocyte Dashboard (headless Edge/Chrome via CDP, zero npm deps).
//
//   node dashboard/test_e2e.mjs                 # starts its own Node server (serve.mjs) on a free port
//   node dashboard/test_e2e.mjs --url http://127.0.0.1:8760   # run against an already-running server (e.g. cyte serve)
//   node dashboard/test_e2e.mjs --offline       # skip live-RPC assertions
//   --headed, --browser <path>
//
// Covers all 8 tabs (incl. LIVE: demo snapshot, offline poster, inspector, deep replay via /api/block, tx stream →
// Trace, filters, mocked 1 s live feed with reconciliation/stale/pause/404/missing-txs; BLOODWORK: offline wasm scan,
// API static scan, tx + address via shim + live, error cards, deep links, Trace hand-off), all saved fixtures, the call
// tree / decoded logs / packing advice, live trace / block / pages, error states, missing-field resilience, keyboard
// 1–8, command palette (incl. live + bloodwork commands), tx modal, responsive 1440 / 1366 / 1280 / 1180 / 1024 (overflow +
// single-line strip labels), and zero console errors.
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const C = require("./charts.js");
const LIVE_DEMO = JSON.parse(readFileSync(path.join(HERE, "data", "live-demo.json"), "utf8"));
const LIVE_N = LIVE_DEMO.blocks.length;
const LIVE_GEN = LIVE_DEMO.generated_at_ms;
const LIVE_B0 = LIVE_DEMO.blocks[0];
const LIVE_HEAD = LIVE_B0.number;
const LIVE_STATS = LIVE_DEMO.stats;
const LIVE_TX_TOTAL = LIVE_DEMO.blocks.reduce((sum, b) => sum + (Number(b.tx_count) || 0), 0);
const LIVE_STREAM = C.aggregateTxs(LIVE_DEMO.blocks, C.LIVE_TX_STREAM_MAX);
const LIVE_DEEP = LIVE_DEMO.blocks.filter((b) => b.deep);
const LIVE_DEEP0 = LIVE_DEEP[0];
const LIVE_PLAIN = LIVE_DEMO.blocks.find((b) => !b.deep);
const LIVE_DEEP_AVG = Math.round(LIVE_DEEP.reduce((sum, b) => sum + Number(b.deep.parallelism_x100), 0) / LIVE_DEEP.length);
const liveMixLabel = (tt) => [["dynamic", "D"], ["legacy", "L"], ["blob", "B"], ["setcode", "S"], ["access", "A"]].filter(([k]) => (Number(tt && tt[k]) || 0) > 0).map(([k, l]) => l + (Number(tt[k]) || 0)).join(" ");
const liveStreamSel = (t) => (!t.to ? "contract deploy" : (t.selector_name || t.selector || "—"));
const liveStatusText = (t) => C.txStatusBad(t) ? "REVERT" : (C.txStatusOk(t) ? "OK" : "—");
const liveBpsText = (st) => { if (!(st.window_s > 0)) return "—"; const b = st.window_blocks / st.window_s; return b.toFixed(b >= 9.995 ? 1 : 2); };
const argv = process.argv.slice(2);
const argValue = (name, def) => { const i = argv.indexOf(name); return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : def; };
const hasFlag = (name) => argv.includes(name);
const OFFLINE = hasFlag("--offline");
const HEADED = hasFlag("--headed");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const USDC = "0xc69f0b7f0537140ba19944a169b115634f9b52cd3ba29d28c7095b3663bc781a";
const SWAP = "0x0d8f048507855e31a9d5d9d15bc1d6f4c5757180d858b2f95acaf8f77b5c48f0";
const AGG = "0x65afdacc6f6f9078421a234e23308331e73f8e96b37942460b9ee1badeb5b9ff";
const BW_TX = USDC;
const BW_ADDR = "0x754704bc059f8c67012fed69bc8a327a5aafb603";
const BW_SAMPLES = JSON.parse(readFileSync(path.join(HERE, "data", "bloodwork-samples.json"), "utf8")).samples;
const WASM_META = require("./wasm_embed.js");

const EXPECTED_PRESETS = {
  "sload-cold": ["8,103", "2,103"],
  "sload-pages": ["16,315", "6,315"],
  "sstore-seq": ["45,012", "44,212"],
  "sstore-overwrite": ["10,906", "5,006"],
  "clz": ["20", "100,000"],
  "memory-256": ["137", "905"],
  "keccak-arith": ["63", "66"],
  "tx-sstore": ["66,012", "65,212"],
  "tx-transfer": ["21,000", "21,000"]
};

function findBrowser() {
  const explicit = argValue("--browser", null) || process.env.BROWSER_PATH;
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

let passed = 0, failed = 0;
const failures = [];
function check(name, cond, detail) {
  if (cond) { passed++; console.log(`  ok   ${name}`); }
  else { failed++; failures.push(name + (detail ? " — " + detail : "")); console.log(`  FAIL ${name}${detail ? " — " + String(detail).slice(0, 300) : ""}`); }
}

async function main() {
  const browserPath = findBrowser();
  if (!browserPath) { console.error("e2e: no Edge/Chrome found (pass --browser <path>)"); process.exit(2); }

  // --- server ------------------------------------------------------------------------------
  let serverProc = null, baseUrl = argValue("--url", null), e2eLiveDir = null;
  if (!baseUrl) {
    const port = 8770 + (process.pid % 50);
    baseUrl = `http://127.0.0.1:${port}`;
    // Always point the test server at an EMPTY live dir so a runtime dashboard/data/live/feed.json
    // (from a local `cyte serve --live`) can never flip the offline assertions to the live path.
    e2eLiveDir = mkdtempSync(path.join(os.tmpdir(), "monocyte-e2e-nolive-"));
    serverProc = spawn(process.execPath, [path.join(HERE, "serve.mjs"), "--no-open", "--port", String(port), "--live-dir", e2eLiveDir], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let up = false;
    for (let i = 0; i < 100 && !up; i++) {
      await sleep(120);
      try { const r = await fetch(baseUrl + "/"); up = !!r.status; } catch { /* retry */ }
    }
    if (!up) { console.error("e2e: dashboard server did not start on " + baseUrl); serverProc.kill(); process.exit(2); }
  }
  baseUrl = baseUrl.replace(/\/$/, "");

  // --- browser -----------------------------------------------------------------------------
  const cdpPort = 9400 + (process.pid % 400);
  const profile = mkdtempSync(path.join(os.tmpdir(), "monocyte-e2e-"));
  const browserArgs = [
    "--remote-debugging-port=" + cdpPort, "--remote-allow-origins=*", "--user-data-dir=" + profile,
    "--no-first-run", "--no-default-browser-check", "--disable-gpu", "--disable-extensions",
    "--window-size=1600,1000", "about:blank"
  ];
  if (!HEADED) browserArgs.unshift("--headless=new");
  const browserProc = spawn(browserPath, browserArgs, { stdio: "ignore", windowsHide: true });

  let target = null;
  for (let i = 0; i < 120 && !target; i++) {
    await sleep(140);
    try {
      const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
      target = list.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
    } catch { /* retry */ }
  }
  if (!target) { console.error("e2e: browser DevTools endpoint did not come up"); browserProc.kill(); if (serverProc) serverProc.kill(); process.exit(2); }

  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.addEventListener("open", res); ws.addEventListener("error", rej); });
  let msgId = 0;
  const pending = new Map();
  const consoleErrors = [];
  ws.addEventListener("message", (ev) => {
    let msg; try { msg = JSON.parse(ev.data); } catch { return; }
    if (msg.id && pending.has(msg.id)) {
      const p = pending.get(msg.id); pending.delete(msg.id);
      if (msg.error) p.reject(new Error(msg.error.message)); else p.resolve(msg.result);
      return;
    }
    if (msg.method === "Runtime.exceptionThrown") {
      const d = msg.params.exceptionDetails;
      consoleErrors.push("exception: " + ((d.exception && d.exception.description) || d.text));
    }
    if (msg.method === "Runtime.consoleAPICalled" && msg.params.type === "error") {
      consoleErrors.push("console.error: " + msg.params.args.map((a) => a.value || a.description || "").join(" "));
    }
  });
  const send = (method, params) => new Promise((resolve, reject) => {
    const i = ++msgId; pending.set(i, { resolve, reject });
    ws.send(JSON.stringify({ id: i, method, params: params || {} }));
  });
  const js = async (expression) => {
    const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text || "JS error");
    return r.result ? r.result.value : undefined;
  };
  const waitFor = async (expr, label, timeout = 15000) => {
    const t0 = Date.now();
    for (;;) {
      let ok = false;
      try { ok = await js("!!(" + expr + ")"); } catch { ok = false; }
      if (ok) return true;
      if (Date.now() - t0 > timeout) throw new Error("timeout waiting for " + (label || expr));
      await sleep(90);
    }
  };
  let navCounter = 0;
  const open = async (pathAndHash) => {
    const u = new URL(baseUrl + pathAndHash);
    u.searchParams.set("_e2e", String(++navCounter));
    await js("window.__oldNav = 1");
    await send("Page.navigate", { url: u.toString() });
    await waitFor('document.readyState === "complete" && !window.__oldNav && !!window.MonocyteCharts && document.querySelectorAll("#nav-tabs .tab").length === 8', "boot " + pathAndHash, 20000);
    await sleep(120);
  };
  const setViewport = async (w, h) => { await send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: false }); await sleep(120); };
  const txt = (sel) => js(`((document.querySelector(${JSON.stringify(sel)}) || {}).textContent || "").replace(/\\s+/g, " ").trim()`);
  const texts = (sel) => js(`Array.from(document.querySelectorAll(${JSON.stringify(sel)})).map(e => (e.textContent || "").replace(/\\s+/g, " ").trim())`);
  const count = (sel) => js(`document.querySelectorAll(${JSON.stringify(sel)}).length`);
  const click = (sel) => js(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) throw new Error("missing " + ${JSON.stringify(sel)}); e.click(); return true; })()`);
  const setInput = (sel, value) => js(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) throw new Error("missing " + ${JSON.stringify(sel)}); e.value = ${JSON.stringify(value)}; e.dispatchEvent(new Event("input", { bubbles: true })); return e.value; })()`);
  const setSelect = (sel, value) => js(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.value = ${JSON.stringify(value)}; e.dispatchEvent(new Event("change", { bubbles: true })); return e.value; })()`);
  const press = (key, opts = {}) => js(`(() => { const o = ${JSON.stringify(opts)}; const ev = new KeyboardEvent("keydown", { key: ${JSON.stringify(key)}, bubbles: true, cancelable: true, ctrlKey: !!o.ctrl, shiftKey: !!o.shift, altKey: !!o.alt, metaKey: !!o.meta }); const t = (o.target && document.querySelector(o.target)) || document.activeElement || document.body; t.dispatchEvent(ev); return true; })()`);
  const selectedTab = () => js(`(document.querySelector('#nav-tabs .tab[aria-selected="true"]') || {}).dataset ? document.querySelector('#nav-tabs .tab[aria-selected="true"]').dataset.tab : null`);
  const noOverflow = async (label, width) => {
    const m = await js(`({ sw: document.documentElement.scrollWidth, iw: window.innerWidth, bw: document.body.scrollWidth })`);
    check(`${label}: no horizontal overflow at ${width}px`, m.sw <= m.iw + 1 && m.bw <= m.iw + 1, JSON.stringify(m));
  };
  let injectedScriptId = null;
  const removeInjected = async () => { if (injectedScriptId) { try { await send("Page.removeScriptToEvaluateOnNewDocument", { identifier: injectedScriptId }); } catch { /* ignore */ } injectedScriptId = null; } };

  async function section(name, fn) {
    console.log("\n== " + name + " ==");
    try { await fn(); }
    catch (e) { failed++; const m = "aborted: " + (e && e.message ? e.message : e); failures.push(name + " — " + m); console.log("  ABORT " + m); }
    finally { await removeInjected(); }
  }

  try {
    await send("Runtime.enable");
    await send("Page.enable");
    await send("Emulation.setDeviceMetricsOverride", { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false });

    // ==========================================================================================
      await section("0 · network overview and workspace controls", async () => {
      await open("/?auto=1#overview");
      await waitFor(`document.querySelectorAll("#ov-strip .cell").length === 5 && document.querySelectorAll("#ov-vitals .vital").length === 8 && document.getElementById("health-pill").dataset.state === "ok"`, "overview ready", 12000);
      check("overview is the initial tab and title mentions Monocyte", (await selectedTab()) === "overview" && (await js("document.title")).includes("Monocyte"));
      check("workspace identity, Foundation credit and network overview", (await txt(".wordmark")) === "Monocyte" && (await txt(".foundation")).includes("Emonad Foundation") && (await txt(".overview-heading h1")) === "Network overview");
      const actions = await texts("#ov-actions .ov-action .oa-t");
      check("four big actions: Scan a contract (03 BLOODWORK) · Trace a transaction · Replay a block · Open the Lab", actions.length === 4 && actions[0] === "Scan a contract" && actions[1] === "Trace a transaction" && actions[2] === "Replay a block" && actions[3] === "Open the Lab", JSON.stringify(actions));
      check("scanner hand-off describes the Bloodwork tool", (await txt('#ov-actions [data-tab="bloodwork"]')).includes("Bloodwork scanner"));
      await waitFor('document.querySelector("#plot-graph .activity-plot") && document.querySelector("#ov-blocks button")', "overview data", 12000);
      check("four metrics, interactive chart, block stream and feed status", (await count(".metric")) === 4 && (await count("#ov-live-banner")) === 1 && ["live","stale","demo"].includes(await js('document.getElementById("ov-live-pill").dataset.state')));
      await click('[data-series="gas_used"]');
      await setSelect("#range-pick", "10");
      await press("Home", {target:"#plot"});
      check("chart metric, range and keyboard inspection", (await txt("#plot-tip")).includes("Gas used") && (await js('Number(document.getElementById("plot").getAttribute("aria-valuemax"))')) <= 10);
      await click("#nav-toggle");
      check("rail collapses and keeps all eight destinations", (await js("document.body.classList.contains('rail')")) && await count("#sidebar .tab") === 8);
      await click("#nav-toggle");
      await click("#help-open");
      check("shortcut reference opens", await js('document.querySelector("#guide").open && !document.querySelector("#shortcuts").hidden'));
      await click("#guide-close");
      await click("#health-pill");
      check("engine details retain local vitals and benchmarks", await js('document.querySelector("#guide").open && !document.querySelector("#engine-details").hidden'));
      await click("#guide-close");
      const strip = await texts("#ov-strip .cell .v");
      check("overview strip: 1,494/1,500 · 58/58 · 1.39× · 130× · 0 C · 0 FFI", JSON.stringify(strip) === JSON.stringify(["1,494/1,500", "58/58", "1.39×", "130×", "0 C · 0 FFI"]), JSON.stringify(strip));
      const latest = await txt("#ov-latest");
      check("latest receipts list: cyte live, cyte bloodwork, audit 58/58, par 1.39×, trace, serve, tests 303/303 (7 rows)", (await count(".ov-latest-row")) === 7 && latest.includes("cyte live") && latest.includes("cyte bloodwork") && latest.includes("USDC tx 65/100") && latest.includes("58/58") && latest.includes("1.39×") && latest.includes("cyte serve") && latest.includes("303/303") && latest.includes("362 demo checks") && latest.includes("editable in receipts.json") && latest.includes("3·21·33"));
      check("terminal panel shows the cyte toolchain incl. cyte live", (await txt(".ov-terminal")).includes("cyte live") && (await txt(".ov-terminal")).includes("cyte serve") && (await txt(".ov-terminal")).includes("cyte par") && (await txt(".ov-terminal")).includes("cyte audit"));
      check("health pill live + #ov-live LIVE", /^live · cyte \d/.test(await txt("#health-text")) && (await txt("#ov-live")).includes("LIVE"));
      const vitals = await txt("#ov-vitals");
      check("vitals: 8 cells, spec / chain / language / 0 imports / embedded hash match", vitals.includes("MONAD_TEN") && vitals.includes("Monad mainnet · chain id 143") && vitals.includes("Blood 0.0.28") && vitals.includes("0 imports") && vitals.includes("matches receipts ✓"));
      const serverTxt = await txt("#ov-vitals");
      check("vitals: server described as Blood HTTP (cyte serve) or Node proxy", serverTxt.includes("cyte serve") || serverTxt.includes("Node · proxy") || serverTxt.includes("proxy"));
      check("offline: no external scripts/styles/fonts referenced", (await count('link[href^="http"], script[src^="http"]')) === 0);
      const dupIds = await js(`(() => { const ids = Array.from(document.querySelectorAll("[id]")).map(e => e.id); return ids.length - new Set(ids).size; })()`);
      check("no duplicate element ids on overview", dupIds === 0, "dupes=" + dupIds);

      // action 1 → Trace a transaction
      const previewNumber = await js('(() => { const row = document.querySelector("#ov-blocks button"); row.click(); return row.dataset.number; })()');
      await waitFor('document.querySelector("#live-inspector")', "overview block → live inspector", 8000);
      check("inspector opens for the chosen preview block", await selectedTab() === "live" && await js('document.querySelector(".tape-row.selected")?.dataset.block') === previewNumber);
      await click("#tab-overview");
      check("the sidebar returns from the live inspector to Overview", await selectedTab() === "overview");
      await click('#ov-actions [data-action="goto-fixture"][data-fixture="trace-usdc"]');
      await waitFor(`!document.getElementById("trace-result").hidden && document.querySelectorAll("#trace-logs .log-card").length === 2`, "overview action → trace fixture", 12000);
      check("overview action 'Trace a transaction' opens Trace with trace-usdc", (await selectedTab()) === "trace" && (await txt("#trace-result .source-badge")).includes("trace-usdc") && (await txt("#trace-result .match-pill")) === "REPLAY MATCH" && (await js('document.getElementById("trace-tx").value')) === USDC);
      await js("document.activeElement && document.activeElement.blur()");
      await press("1");
      await waitFor(`document.getElementById("tab-overview").getAttribute("aria-selected") === "true"`, "back to overview");
      await click('#ov-actions [data-action="goto-lab"]');
      await waitFor(`document.querySelector("#lab-verdict .verdict-title") && document.querySelectorAll("#lab-cards .rc-gas-num").length === 2`, "overview action → lab CLZ compare", 15000);
      const labG = await texts("#lab-cards .rc-gas-num");
      check("overview action 'Open the Lab' runs CLZ compare: 20 vs 100,000", (await txt("#lab-verdict .verdict-title")).includes("Monad SUCCESS · Cancun HALT · InvalidOpcode") && labG[0] === "20" && labG[1] === "100,000", JSON.stringify(labG));
      await js("document.activeElement && document.activeElement.blur()");
      await press("1");
      await waitFor(`document.getElementById("tab-overview").getAttribute("aria-selected") === "true"`, "back to overview 2");
      await click('#ov-actions [data-action="goto-tab"][data-tab="bloodwork"]');
      await waitFor(`document.getElementById("tab-bloodwork").getAttribute("aria-selected") === "true"`, "overview action → bloodwork", 8000);
      check("overview action 'Scan a contract' opens the BLOODWORK tab", (await selectedTab()) === "bloodwork" && (await txt(".display-bw")) === "Bloodwork");
    });

    // ==========================================================================================
    await section("1 · trace: hero, call tree, decoded logs, opcode explorer, fixtures", async () => {
      await open("/?auto=1#trace");
      await waitFor(`!document.getElementById("trace-result").hidden && document.querySelectorAll("#explorer-tbody tr.trace-row").length === 120`, "trace USDC fixture", 15000);
      check("trace hero: giant 144,985 gas + SUCCESS + REPLAY MATCH + 2/2 logs + type 2", (await txt(".trace-hero .mega-num")) === "144,985" && (await txt(".trace-hero .pill-row")).includes("SUCCESS") && (await txt(".match-pill")) === "REPLAY MATCH" && (await txt(".trace-hero .pill-row")).includes("STATUS ✓") && (await txt(".trace-hero .pill-row")).includes("LOGS 2/2") && (await txt(".trace-hero .pill-row")).includes("TYPE 2"));
      check("trace fixture badge + tx input prefilled + chip active", (await txt("#trace-result .source-badge")) === "FIXTURE · trace-usdc" && (await js('document.getElementById("trace-tx").value')) === USDC && (await count('#trace-fixtures .chip.active[data-fixture="trace-usdc"]')) === 1);
      check("selector chip: 0xe3ee160e · transferWithAuthorization + full signature", (await txt(".selector-chip .sel-main")).includes("0xe3ee160e · transferWithAuthorization") && (await txt(".selector-chip .sig")).startsWith("transferWithAuthorization(address,address,uint256,uint256,uint256,bytes32,uint8,bytes32,bytes32)"));
      check("hero kv: from→to, 1,674 steps · 3 frames, block #135,619,956", (await txt(".trace-hero .kv-grid")).includes("0x95d1…304c") && (await txt(".trace-hero .kv-grid")).includes("0x7547…b603") && (await txt(".trace-hero .kv-grid")).includes("1,674 steps · 3 frames") && (await txt(".trace-hero .kv-grid")).includes("#135,619,956"));
      check("no revert banner on a successful trace", (await count(".revert-banner")) === 0);
      // call tree
      const frameKinds = await texts("#trace-frames .frame-kind");
      check("call tree: 3 frames ROOT → DELEGATECALL → DELEGATECALL", JSON.stringify(frameKinds) === JSON.stringify(["root", "delegatecall", "delegatecall"]), JSON.stringify(frameKinds));
      const f0 = await txt('#trace-frames .frame[data-frame="0"]');
      check("frame [0]: 106 steps, gas 123,383 → 2,318, used 121,065, outcome ok", f0.includes("106 steps") && f0.includes("123,383") && f0.includes("2,318") && f0.includes("used 121,065") && f0.includes("● ok"));
      // logs
      const logKinds = await texts("#trace-logs .log-card .log-kind");
      check("decoded logs: 2 cards — AuthorizationUsed + Transfer", JSON.stringify(logKinds) === JSON.stringify(["AuthorizationUsed", "Transfer"]), JSON.stringify(logKinds));
      const transfer = await txt('#trace-logs .log-card[data-log="1"]');
      check("Transfer card: from → to addresses + value 100 + raw details", transfer.includes("0xa2e8…4787") && transfer.includes("0x1995…7424") && transfer.includes("→") && transfer.includes("100") && (await count('#trace-logs .log-card[data-log="1"] details.log-raw')) === 1);
      // explorer default
      check("explorer: first chunk = 120 rows; count 'Showing 1–120 of 1,674 matching · 1,674 total'", (await txt("#trace-count")) === "Showing 1–120 of 1,674 matching · 1,674 total", await txt("#trace-count"));
      check("explorer sub: attributed 121,065 gas, biggest Δ 19,900", (await txt("#explorer-sub")).includes("121,065") && (await txt("#explorer-sub")).includes("19,900"));
      check("gas-by-opcode chart: 13 rows, SLOAD 49,400 first", (await count("#trace-chart .hbar-row")) === 13 && (await txt("#trace-chart .hbar-row")).includes("SLOAD") && (await txt("#trace-chart .hbar-row")).includes("49,400"));
      check("digest: 6 hottest steps, SSTORE +19,900 first; pages link points to pages-usdc", (await count("#trace-hot .hot-row")) === 6 && (await txt("#trace-hot .hot-row")).includes("SSTORE") && (await txt("#trace-hot .hot-row")).includes("+19,900") && (await txt("#trace-digest-links")).includes("pages-usdc"));
      // frame filtering
      await click('#trace-frames [data-frame="2"]');
      await waitFor(`document.getElementById("trace-count").textContent.includes("of 364 matching")`, "frame 2 filter");
      check("click frame [2] → active frame, explorer filtered to 364 steps (899–1,262)", (await count('#trace-frames .frame.active[data-frame="2"]')) === 1 && (await txt("#trace-count")).startsWith("Showing 1–120 of 364 matching") && (await js('document.querySelector("#explorer-tbody tr.trace-row").dataset.idx')) === "899" && (await txt("#explorer-tags")).includes("FRAME [2] · steps 899–1,262"));
      await click('#trace-frames [data-frame="1"]');
      await waitFor(`document.getElementById("trace-count").textContent.includes("of 1,568 matching")`, "frame 1 filter");
      check("click frame [1] → 1,568 steps (94–1,661)", (await count('#trace-frames .frame.active[data-frame="1"]')) === 1 && (await txt("#trace-count")).includes("of 1,568 matching"));
      await click('#trace-frames [data-frame="1"]');
      await waitFor(`document.getElementById("trace-count").textContent.includes("of 1,674 matching")`, "frame 1 toggle off");
      check("clicking the active frame again clears the filter", (await count("#trace-frames .frame.active")) === 0);
      await click('#trace-frames [data-frame="0"]');
      await waitFor(`document.getElementById("trace-count").textContent.includes("of 1,674 matching")`, "frame 0 filter");
      check("frame [0] covers the whole trace (1,674 steps) + clear button enabled", (await txt("#explorer-tags")).includes("FRAME [0] · steps 0–1,673") && !(await js('document.getElementById("frame-clear-btn").disabled')));
      await click("#frame-clear-btn");
      check("clear frame button resets the range", (await count("#trace-frames .frame.active")) === 0 && (await js('document.getElementById("frame-clear-btn").disabled')) === true);
      // text filters
      await setInput("#explorer-filter", "SSTORE");
      await waitFor(`document.querySelectorAll("#explorer-tbody tr.trace-row").length === 3`, "SSTORE filter");
      check("filter 'SSTORE' → 3 rows, all SSTORE", JSON.stringify(await texts("#explorer-tbody .op-chip")) === JSON.stringify(["SSTORE", "SSTORE", "SSTORE"]) && (await txt("#trace-count")).includes("of 3 matching"));
      await setInput("#explorer-filter", "#5");
      await waitFor(`document.querySelectorAll("#explorer-tbody tr.trace-row").length === 1`, "#5 filter");
      check("filter '#5' → exactly step 5", (await js('document.querySelector("#explorer-tbody tr.trace-row").dataset.idx')) === "5");
      await setInput("#explorer-filter", "zzzz");
      await waitFor(`document.querySelectorAll("#explorer-tbody tr.trace-row").length === 0`, "no-match filter");
      check("no-match filter shows an empty row with a clear action", (await txt("#explorer-tbody")).includes("No steps match"));
      await click('#explorer-tbody [data-action="explorer-clear"]');
      await waitFor(`document.querySelectorAll("#explorer-tbody tr.trace-row").length === 120`, "clear filters");
      check("clear filters restores 120 rows and empties the input", (await js('document.getElementById("explorer-filter").value')) === "" && (await txt("#trace-count")).startsWith("Showing 1–120 of 1,674 matching"));
      // storage toggle + depth
      await click("#explorer-storage");
      await waitFor(`document.querySelectorAll("#explorer-tbody tr.trace-row").length === 17`, "storage-only");
      const storOps = Array.from(new Set(await texts("#explorer-tbody .op-chip"))).sort();
      check("storage-only toggle → 17 rows, only SLOAD/SSTORE, aria-pressed true", JSON.stringify(storOps) === JSON.stringify(["SLOAD", "SSTORE"]) && (await js('document.getElementById("explorer-storage").getAttribute("aria-pressed")')) === "true");
      await setSelect("#explorer-depth", "1");
      await waitFor(`(document.querySelectorAll("#explorer-tbody tr.trace-row").length > 0) && (document.querySelectorAll("#explorer-tbody tr.trace-row").length < 17)`, "depth 1 filter");
      const depths = await texts("#explorer-tbody tr.trace-row td:nth-child(6)");
      check("depth 1 narrows the storage rows; every row is depth 1", depths.length > 0 && depths.every((d) => d === "1"), JSON.stringify(depths));
      await click("#explorer-storage");
      await setSelect("#explorer-depth", "all");
      await waitFor(`document.querySelectorAll("#explorer-tbody tr.trace-row").length === 120`, "filters reset");
      check("turning storage-only off + depth all restores 120 rows", (await txt("#trace-count")).startsWith("Showing 1–120 of 1,674 matching"));
      // storage jumps
      await click('[data-action="explorer-next-storage"]');
      await sleep(80);
      check("next storage → selects step 48 (SLOAD) and fills the detail bar", (await js('document.querySelector("#explorer-tbody tr.trace-row.selected").dataset.idx')) === "48" && (await txt("#explorer-tbody tr.trace-row.selected .op-chip")) === "SLOAD" && (await txt("#explorer-detail")).includes("STEP 48") && (await txt("#explorer-detail")).includes("SLOAD"));
      await click('[data-action="explorer-next-storage"]');
      await sleep(80);
      const sel2 = await js('document.querySelector("#explorer-tbody tr.trace-row.selected").dataset.idx');
      check("second next storage → step 76 (greater than 48)", sel2 === "76", sel2);
      await click('[data-action="explorer-prev-storage"]');
      await sleep(80);
      check("prev storage → back to step 48", (await js('document.querySelector("#explorer-tbody tr.trace-row.selected").dataset.idx')) === "48");
      // load-more + show-all from a clean state
      await click("#explorer-more-btn");
      await sleep(120);
      check("load more adds the next 250 rows (120 → 370)", (await count("#explorer-tbody tr.trace-row")) === 370, String(await count("#explorer-tbody tr.trace-row")));
      await click("#explorer-all-btn");
      await sleep(250);
      check("show all loads all 1,674 rows and hides the load buttons", (await count("#explorer-tbody tr.trace-row")) === 1674 && (await js('document.getElementById("explorer-more-btn").hidden && document.getElementById("explorer-all-btn").hidden')));
      // hot step: reset to the default 120-row view, then click the hottest step (1,331 SSTORE)
      await setInput("#explorer-filter", "");
      await waitFor(`document.querySelectorAll("#explorer-tbody tr.trace-row").length === 120`, "reset chunk before hot jump");
      await click("#trace-hot .hot-row");
      await sleep(180);
      check("clicking hottest step (1,331 SSTORE) selects it, fills the detail bar and expands the loaded chunk", (await js('document.querySelector("#explorer-tbody tr.trace-row.selected").dataset.idx')) === "1331" && (await txt("#explorer-detail")).includes("STEP 1,331") && (await txt("#explorer-detail")).includes("SSTORE") && (await txt("#trace-count")).includes("of 1,674 matching") && (await count("#explorer-tbody tr.trace-row")) >= 1332 && (await count("#explorer-tbody tr.trace-row")) <= 1674, String(await count("#explorer-tbody tr.trace-row")));
      // copy toast
      await click('.trace-hero [data-copy]');
      await sleep(120);
      check("copy chip shows the toast", (await txt("#toast")).length > 0 && (await js('document.getElementById("toast").classList.contains("show")')));
      // swap fixture
      await click('#trace-fixtures [data-fixture="trace-swap"]');
      await waitFor(`document.getElementById("trace-result").querySelector(".source-badge") && document.getElementById("trace-result").textContent.includes("trace-swap") && document.querySelectorAll("#trace-logs .log-card").length === 3`, "trace-swap fixture", 15000);
      check("swap fixture: 3 logs (Swap + 2 decoded Transfers), 21 frames, 9,482 steps", JSON.stringify(await texts("#trace-logs .log-card .log-kind")) === JSON.stringify(["Swap", "Transfer", "Transfer"]) && (await count("#trace-frames .frame")) === 21 && (await txt("#trace-count")).includes("of 9,482 matching") && (await count("#trace-chart .hbar-row")) === 13, JSON.stringify({ logs: await texts("#trace-logs .log-kind"), frames: await count("#trace-frames .frame"), count: await txt("#trace-count") }));
      check("swap fixture: unknown selector chip, input prefilled, 2 decoded logs", (await count(".selector-chip.unknown")) === 1 && (await txt(".selector-chip")).includes("0xdd8d36ab") && (await js('document.getElementById("trace-tx").value')) === SWAP && (await txt('#trace-logs .log-card[data-log="1"]')).includes("35807371876532576"));
      // aggregator fixture
      await click('#trace-fixtures [data-fixture="trace-aggregator"]');
      await waitFor(`document.getElementById("trace-result").textContent.includes("trace-aggregator") && document.querySelectorAll("#trace-logs .log-card").length === 9`, "trace-aggregator fixture", 20000);
      check("aggregator fixture: 9 logs (3 decoded Transfers), 33 frames, 19,628 steps, first chunk 120", (await count("#trace-logs .log-card")) === 9 && (await count("#trace-logs .log-card .log-kind")) === 9 && (await texts("#trace-logs .log-card .log-kind")).filter((k) => k === "Transfer").length === 3 && (await count("#trace-frames .frame")) === 33 && (await txt("#trace-count")).includes("of 19,628 matching") && (await count("#explorer-tbody tr.trace-row")) === 120);
      check("aggregator fixture: giant gas 593,679, 33 frame rows, deepest indentation capped", (await txt(".trace-hero .mega-num")) === "593,679" && Math.max.apply(null, (await js(`Array.from(document.querySelectorAll("#trace-frames .frame")).map(f => Number(f.style.getPropertyValue("--depth")))`))) === 6);
      // deep link to pages from trace
      await click('[data-action="trace-to-pages"]');
      await waitFor(`!document.getElementById("pages-result").hidden && document.getElementById("pages-result").textContent.includes("pages-aggregator")`, "trace → pages link", 15000);
      check("trace 'MAP STORAGE PAGES' opens Pages with the matching fixture (pages-aggregator)", (await selectedTab()) === "pages" && (await txt("#pages-result .source-badge")) === "FIXTURE · pages-aggregator" && (await txt("#pages-result .mega-num")) === "55.7%");
    });

    // ==========================================================================================
    await section("2 · trace errors + missing-field resilience (revert banner, no call_tree, no advice)", async () => {
      await open("/?auto=1#trace");
      await waitFor(`!document.getElementById("trace-result").hidden && document.querySelectorAll("#trace-logs .log-card").length === 2`, "trace fixture", 15000);
      await setInput("#trace-tx", "0xdeadbeef");
      await click("#trace-submit");
      await waitFor(`document.querySelector("#trace-status .error-card")`, "invalid tx error");
      check("invalid tx hash → friendly 'Invalid transaction hash' card + result hidden", (await txt("#trace-status .state-title")) === "Invalid transaction hash" && (await txt("#trace-status .error-msg")).includes("64 hex") && (await js('document.getElementById("trace-result").hidden')) && (await count("#trace-status .error-card .chip")) >= 3);
      await setInput("#trace-tx", USDC);
      await setInput("#trace-rpc", "ftp://evil");
      await click("#trace-submit");
      await waitFor(`document.querySelector("#trace-status .state-title") && document.querySelector("#trace-status .state-title").textContent === "Invalid RPC URL"`, "invalid rpc error");
      check("invalid RPC override → 'Invalid RPC URL' card", (await txt("#trace-status .error-msg")).includes("http(s)://"));
      await setInput("#trace-rpc", "");
      await click('#trace-status .chip[data-fixture="trace-usdc"]');
      await waitFor(`!document.getElementById("trace-result").hidden && document.querySelectorAll("#trace-logs .log-card").length === 2 && document.getElementById("trace-status").innerHTML === ""`, "recover from error via fixture chip");
      check("fixture chip inside the error card recovers the trace", (await txt("#trace-result .match-pill")) === "REPLAY MATCH" && (await count("#trace-status .error-card")) === 0);

      if (!OFFLINE) {
        try {
          await setInput("#trace-tx", USDC);
          await setInput("#trace-rpc", "");
          await click("#trace-submit");
          await waitFor(`document.querySelector("#trace-status .loading-card")`, "trace loading card", 4000);
          check("trace live replay shows the loading card first ('Tracing 0xc69f0b…781a')", (await txt("#trace-status .loading-card")).includes("Tracing 0xc69f0b…781a"));
          await waitFor(`!document.getElementById("trace-result").hidden && document.querySelector("#trace-result .source-badge") && document.querySelector("#trace-result .source-badge").textContent.includes("LIVE")`, "live trace USDC", 60000);
          check("live trace USDC: LIVE badge, REPLAY MATCH, 2 logs, 1,674 steps, no active fixture chip", (await txt(".match-pill")) === "REPLAY MATCH" && (await count("#trace-logs .log-card")) === 2 && (await txt("#trace-count")).includes("of 1,674 matching") && (await count("#trace-fixtures .chip.active")) === 0 && (await count("#trace-frames .frame")) >= 1 && (await js('document.getElementById("trace-tx").value')) === USDC);
          await setInput("#trace-tx", "0x" + "ab".repeat(32));
          await click("#trace-submit");
          await waitFor(`document.querySelector("#trace-status .error-card")`, "trace live error card", 45000);
          const errTxt = await txt("#trace-status .error-card");
          check("live trace unknown tx → server error card with Retry + fixtures, previous result hidden", (await txt("#trace-status .state-title")) === "Trace failed" && /not found|null result/i.test(errTxt) && (await count('#trace-status [data-action="retry-trace"]')) === 1 && (await count("#trace-status .chip")) >= 3 && (await js('document.getElementById("trace-result").hidden')), errTxt.slice(0, 160));
          await click('#trace-status .chip[data-fixture="trace-usdc"]');
          await waitFor(`!document.getElementById("trace-result").hidden && document.querySelectorAll("#trace-logs .log-card").length === 2 && document.getElementById("trace-status").innerHTML === ""`, "recover after live error", 10000);
          check("trace recovers again via the fixture chip after a server error", (await count("#trace-status .error-card")) === 0 && (await count("#trace-logs .log-card")) === 2);
        } catch (e) { check("live trace USDC + unknown tx error", false, e.message); }
      }

      // inject a fetch shim: trace-usdc loses call_tree/log_decodes/selector and reverts; pages-usdc loses advice[]
      const shim = `(() => {
        const orig = window.fetch.bind(window);
        window.fetch = async (url, opts) => {
          const res = await orig(url, opts);
          const u = String(url);
          if (u.includes("/api/fixtures/trace-usdc")) {
            const j = await res.clone().json();
            j.status = "revert"; j.status_detail = "REVERT (Revert)";
            j.revert_reason_kind = "error"; j.revert_reason = 'Error("insufficient allowance")';
            delete j.call_tree; delete j.call_tree_frames; delete j.log_decodes; delete j.selector; delete j.selector_name; delete j.selector_signature;
            return new Response(JSON.stringify(j), { status: 200, headers: { "Content-Type": "application/json" } });
          }
          if (u.includes("/api/fixtures/pages-usdc")) {
            const j = await res.clone().json();
            delete j.advice;
            return new Response(JSON.stringify(j), { status: 200, headers: { "Content-Type": "application/json" } });
          }
          return res;
        };
      })();`;
      const inj = await send("Page.addScriptToEvaluateOnNewDocument", { source: shim });
      injectedScriptId = inj.identifier;
      await open("/?auto=1#trace");
      await waitFor(`!document.getElementById("trace-result").hidden && document.querySelectorAll("#trace-logs .log-card").length === 2`, "shimmed trace fixture", 15000);
      const rb = await txt(".revert-banner");
      check("revert banner appears (red) with Error(string) reason + revert_reason_kind", (await count(".revert-banner")) === 1 && rb.includes("Reverted · Error(string)") && rb.includes('Error("insufficient allowance")') && rb.includes("revert_reason_kind · error"), rb.slice(0, 140));
      check("missing call_tree → one synthetic root frame with honest note", (await count("#trace-frames .frame")) === 1 && (await txt(".tree-panel .panel-sub")).includes("call_tree missing"));
      check("missing selector → 'no selector' fallback; missing log_decodes → raw logs still render", (await txt(".trace-hero .kv-grid")).includes("no selector") && (await count("#trace-logs .log-card")) === 2 && (await txt(".logs-panel .panel-sub")).includes("0 of 2 decoded") && (await count("#trace-logs .log-card details.log-raw")) === 2);
      check("status pill flips to REVERT on the injected trace", (await txt(".trace-hero .pill-row")).includes("REVERT"));
      await js("document.activeElement && document.activeElement.blur()");
      await press("6");
      await waitFor(`document.getElementById("tab-pages").getAttribute("aria-selected") === "true"`, "pages tab");
      await click('#pages-fixtures [data-fixture="pages-usdc"]');
      await waitFor(`!document.getElementById("pages-result").hidden && document.getElementById("pages-result").textContent.includes("pages-usdc")`, "shimmed pages fixture", 15000);
      check("pages without advice[] → honest 'Packing advice unavailable.' panel, grids + heat still render", (await txt("#pages-advice")).includes("Packing advice unavailable.") && (await txt("#pages-advice .advice-big")).startsWith("—") && (await count(".pgcard")) === 4 && (await count(".pgcard .pg i")) === 512 && (await count(".alt-table tbody tr")) === 6);
      await removeInjected();
      await open("/?auto=1#pages");
      await waitFor(`!document.getElementById("pages-result").hidden`, "pages restored");
      check("after removing the fetch shim, advice returns (40,500)", (await txt("#pages-advice .advice-big")).startsWith("40,500"));
    });

    // ==========================================================================================
    await section("3 · block: waves, lanes, conflict matrix, modal, pages, historical presets", async () => {
      await open("/?auto=1#block");
      await waitFor(`!document.getElementById("block-result").hidden && document.querySelectorAll("#block-lanes .tx-chip").length === 46`, "block-demo fixture", 15000);
      check("block hero: BLOCK #135,619,956 · 47 TXS · waves, serial_equivalent: yes", (await txt(".waves-title")) === "BLOCK #135,619,956 · 47 TXS · CONFLICT-GRAPH WAVES · MONAD_TEN" && (await txt(".serial-badge")) === "serial_equivalent: yes");
      const waveNums = await texts(".waves .wnum");
      check("waves viz: 7 red-gradient bars [13,16,12,2,1,1,1]", JSON.stringify(waveNums) === JSON.stringify(["13", "16", "12", "2", "1", "1", "1"]) && (await count(".waves .wbar")) === 7, JSON.stringify(waveNums));
      const speedCopy = await txt(".speedup-copy");
      check("giant 6.5× + narrative + honest upper-bound caveat", (await txt(".speedup-num")) === "6.5×" && speedCopy.includes("parallel headroom in one 47-tx block") && speedCopy.includes("critical path 7") && speedCopy.includes("33 re-executions") && speedCopy.includes("48 conflict edges") && speedCopy.includes("N ÷ critical path = 6.57×") && speedCopy.includes("conflict-wave upper bound"));
      const sideTags = await texts(".block-hero-side .side-card .tagk");
      check("side cards: MON unlock day, $EMO launch day, MONAD_TEN activation + cyte par note (1.39× pipeline, 1.06× unlock, 2.01× synthetic, 2.72× vs 1 worker)", sideTags.length === 3 && sideTags[0].includes("MON UNLOCK DAY") && sideTags[1].includes("$EMO LAUNCH DAY") && sideTags[2].includes("MONAD_TEN ACTIVATION") && (await txt(".par-card")).includes("1.39×") && (await txt(".par-card")).includes("1.06×") && (await txt(".par-card")).includes("2.01×") && (await txt(".par-card")).includes("2.72×") && (await txt(".par-card")).includes("serial-dependency floor"), JSON.stringify(sideTags));
      const strip = await texts(".block-strip .cell .v");
      check("block strip: 46/46 · 48 · 33 · 7 · 238 · 33.3%", JSON.stringify(strip) === JSON.stringify(["46/46", "48", "33", "7", "238", "33.3%"]), JSON.stringify(strip));
      check("fixture chip active + input prefilled 0x8156574", (await count('#block-presets .chip.active[data-fixture="block-demo"]')) === 1 && (await js('document.getElementById("block-id").value')) === "0x8156574");
      check("lanes: 7 waves, 46 chips, 33 re-executed, chip 5 title lists conflicts [2, 4]", (await count("#block-lanes .lane")) === 7 && (await count("#block-lanes .tx-chip")) === 46 && (await count("#block-lanes .tx-chip.reexec")) === 33 && (await js('document.querySelector(\'#block-lanes .tx-chip[data-par="5"]\').title')).includes("tx[5] · wave 2 · re-executed · 2 conflicts [2, 4]"));
      check("matrix: 46×46 lower triangle = 1,081 cells + 48 edges; meta explains", (await count("#matrix-scroll .mx-cell")) === 1081 && (await count("#matrix-scroll .mx-edge")) === 48 && (await txt("#matrix-meta")).includes("1,081 cells"));
      check("verbose conflict list: 33 lines incl. tx[5] → [2, 4]", (await count("#block-result details.verbose .vline")) === 33 && (await txt("#block-result details.verbose")).includes("tx[5] conflicted with [2, 4] (wave 2)"));
      // select tx 5
      await click('#block-lanes .tx-chip[data-par="5"]');
      await sleep(80);
      check("select tx[5]: chip selected, exactly tx[2] + tx[4] highlighted as conflicts", (await count('#block-lanes .tx-chip.selected[data-par="5"]')) === 1 && (await count("#block-lanes .tx-chip.is-conflict")) === 2 && (await count('#block-lanes .tx-chip.is-conflict[data-par="2"]')) === 1 && (await count('#block-lanes .tx-chip.is-conflict[data-par="4"]')) === 1);
      const insp = await txt("#mx-inspector");
      check("inspector: tx #5, CONFLICTED WITH (2), tx[2] + tx[4], open tx card button", insp.includes("tx #5") && insp.includes("CONFLICTED WITH (2)") && insp.includes("tx[2]") && insp.includes("tx[4]") && (await count('#mx-inspector [data-action="block-tx"]')) === 1, insp.slice(0, 180));
      check("matrix edges touching tx 5 become active; table row 5 selected", (await count("#matrix-scroll .mx-edge.active")) >= 2 && (await count('#block-tx-tbody tr.tx-row.selected[data-par="5"]')) === 1);
      await click('#mx-inspector [data-action="block-tx"]');
      await waitFor(`!document.getElementById("tx-modal").hidden && document.getElementById("tx-modal-body").textContent.includes("TX #5")`, "tx modal");
      const modal = await txt("#tx-modal-body");
      check("tx modal: TX #5 · WAVE 2, CONFLICTED WITH (2), 2 conflict chips", modal.includes("TX #5 · WAVE 2") && modal.includes("CONFLICTED WITH (2)") && modal.includes("tx[2]") && modal.includes("tx[4]") && (await count("#tx-modal-body .tx-chip")) === 2);
      await click('#tx-modal-body [data-action="modal-select-tx"][data-par="4"]');
      await waitFor(`document.getElementById("tx-modal-body").textContent.includes("TX #4")`, "modal jump to tx 4");
      check("clicking a conflict chip in the modal jumps to tx[4] and keeps the modal open", (await txt("#tx-modal-body")).includes("TX #4") && (await count('#block-lanes .tx-chip.selected[data-par="4"]')) === 1 && !(await js('document.getElementById("tx-modal").hidden')));
      await press("Escape");
      await waitFor(`document.getElementById("tx-modal").hidden`, "modal closed by Escape");
      check("Escape closes the tx modal; selection stays on tx[4]", (await count('#block-lanes .tx-chip.selected[data-par="4"]')) === 1);
      // table row opens modal
      await click('#block-tx-tbody tr.tx-row[data-par="2"]');
      await waitFor(`!document.getElementById("tx-modal").hidden && document.getElementById("tx-modal-body").textContent.includes("TX #2")`, "row → modal");
      check("clicking a table row opens the tx card for that parallel index", (await txt("#tx-modal-body")).includes("TX #2"));
      await click("#tx-modal .modal-x");
      await waitFor(`document.getElementById("tx-modal").hidden`, "modal closed by ×");
      check("× button closes the modal", await js('document.getElementById("tx-modal").hidden'));
      // block pages
      check("block pages: head + 12 rows, first bar at 100%", (await count("#block-pages-list .pbar-row")) === 13 && (await js('document.querySelector("#block-pages-list .pbar-row:not(.head) .pbar-fill").style.width')) === "100%");
      await click('#block-pages-seg [data-limit="50"]');
      await sleep(80);
      check("pages limit Top 50 → 51 rows", (await count("#block-pages-list .pbar-row")) === 51);
      await click('#block-pages-seg [data-limit="all"]');
      await sleep(120);
      check("pages limit All → 239 rows (238 pages + head)", (await count("#block-pages-list .pbar-row")) === 239 && (await count("#block-pages-list .pbar-row .pbar-track")) === 238);
      await click('#block-pages-seg [data-limit="12"]');
      await sleep(80);
      check("back to Top 12 → 13 rows", (await count("#block-pages-list .pbar-row")) === 13);
      check("0-mismatch panel + tx table: 47 rows, 1 system, 0 mismatch rows", (await txt(".mm-ok-panel")).includes("0 mismatches") && (await count("#block-tx-tbody tr.tx-row")) === 47 && (await count("#block-tx-tbody tr.sys-row")) === 1 && (await count("#block-tx-tbody tr.row-bad")) === 0);

      // historical presets
      await click('#block-presets [data-fixture="block-unlock"]');
      await waitFor(`document.getElementById("block-id").value === "0x771254d" && document.querySelectorAll("#block-lanes .tx-chip").length === 98`, "block-unlock fixture", 20000);
      const uWaves = await count(".waves .wcol");
      const uStrip = await texts(".block-strip .cell .v");
      check("MON unlock day: 26 waves, 98 txs, 98/98, 478 conflicts, 3.7×, 541 pages, 39.3%", uWaves === 26 && (await count(".waves.many")) === 1 && JSON.stringify(uStrip) === JSON.stringify(["98/98", "478", "85", "26", "541", "39.3%"]) && (await txt(".speedup-num")) === "3.7×", JSON.stringify({ uWaves, uStrip }));
      check("MON unlock day: 4,851 matrix cells + 478 edges (98×98), 26 lanes, 98 chips, 99 table rows", (await count("#matrix-scroll .mx-cell")) === 4851 && (await count("#matrix-scroll .mx-edge")) === 478 && (await count("#block-lanes .lane")) === 26 && (await count("#block-lanes .tx-chip")) === 98 && (await count("#block-tx-tbody tr.tx-row")) === 99);
      check("MON unlock day: context note + active side card + 541 distinct pages sub", (await txt(".block-note")).includes("MON unlock day") && (await txt(".block-note")).includes("478 conflicts") && (await count('.side-card.active[data-fixture="block-unlock"]')) === 1 && (await txt(".block-pages .panel-sub")).includes("541 distinct pages") && (await txt(".block-pages .panel-sub")).includes("39.3%"));
      await click('#block-presets [data-fixture="block-emo-day1"]');
      await waitFor(`document.getElementById("block-id").value === "0x23fccbd" && document.querySelectorAll("#block-lanes .tx-chip").length === 53`, "block-emo-day1 fixture", 20000);
      const eStrip = await texts(".block-strip .cell .v");
      check("$EMO launch day: 53/53, 10.6×, 23 edges, 5 waves, 334 pages, 56.7%", JSON.stringify(eStrip) === JSON.stringify(["53/53", "23", "10", "5", "334", "56.7%"]) && (await txt(".speedup-num")) === "10.6×" && (await count("#matrix-scroll .mx-edge")) === 23 && (await count(".waves .wcol")) === 5 && (await count("#block-tx-tbody tr.tx-row")) === 54, JSON.stringify(eStrip));
      const emoNote = await txt(".block-note");
      check("$EMO launch day: historical fork and page model are distinct", emoNote.includes("MONAD_EIGHT") && emoNote.includes("MIP-8") && (await txt(".waves-title")).includes("MONAD_EIGHT"), emoNote.slice(0, 150));
      await click('#block-presets [data-fixture="block-monad-ten"]');
      await waitFor(`document.getElementById("block-id").value === "0x60a842d" && document.querySelectorAll("#block-lanes .tx-chip").length === 14`, "block-monad-ten fixture", 20000);
      check("MONAD_TEN activation: 14/14, 7.0×, 6 edges, 2 waves, 330 pages, 56.1%, rpc2 hint note", JSON.stringify(await texts(".block-strip .cell .v")) === JSON.stringify(["14/14", "6", "6", "2", "330", "56.1%"]) && (await txt(".speedup-num")) === "7.0×" && (await count("#matrix-scroll .mx-edge")) === 6 && (await count(".waves .wcol")) === 2 && (await txt(".block-note")).includes("MONAD_TEN activation") && (await txt(".block-note")).includes("rpc2.monad.xyz"));
      await click('#block-presets [data-fixture="block-815ba71"]');
      await waitFor(`document.getElementById("block-id").value === "0x815ba71" && document.querySelectorAll("#block-lanes .tx-chip").length === 24`, "block-815ba71 fixture", 20000);
      check("0x815ba71: 24/24, 1.1×, 161 edges, 21 waves, 25 rows", (await txt(".speedup-num")) === "1.1×" && (await count("#matrix-scroll .mx-edge")) === 161 && (await count(".waves .wcol")) === 21 && (await count("#block-tx-tbody tr.tx-row")) === 25 && (await count("#block-lanes .tx-chip.reexec")) === 20);
      // validation
      await setInput("#block-id", "bogus");
      await click("#block-submit");
      await waitFor(`document.querySelector("#block-status .error-card")`, "block validation error");
      check("invalid block id → 'Invalid block id' error card", (await txt("#block-status .state-title")) === "Invalid block id");
      await setInput("#block-id", "0x815ba7d");
      await setInput("#block-max", "0");
      await click("#block-submit");
      await waitFor(`document.querySelector("#block-status .state-title") && document.querySelector("#block-status .state-title").textContent === "Invalid --max"`, "block max error");
      check("max=0 → 'Invalid --max' error card", (await txt("#block-status .error-msg")).includes("between 1 and 100000"));
      if (!OFFLINE) {
        try {
          await setInput("#block-max", "");
          await setInput("#block-rpc", "");
          await click("#block-submit");
          await waitFor(`document.querySelector("#block-status .loading-card")`, "block loading card", 4000);
          check("block live replay shows the loading card first", (await txt("#block-status .loading-card")).includes("WORKING"));
          await waitFor(`!document.getElementById("block-result").hidden && document.querySelector("#block-result .mm-ok-panel") && document.querySelector("#block-result .mm-ok-panel").textContent.includes("LIVE")`, "live block 0x815ba7d", 60000);
          check("live block 0x815ba7d: 12/12, 0 mismatches, LIVE badge, 13 rows, 37 edges", (await texts(".block-strip .cell .v"))[0] === "12/12" && (await txt(".mm-ok-panel")).includes("0 mismatches") && (await txt(".mm-ok-panel")).includes("LIVE") && (await count("#block-tx-tbody tr.tx-row")) === 13 && (await count("#matrix-scroll .mx-edge")) === 37, (await texts(".block-strip .cell .v")).join(" "));
        } catch (e) { check("live block 0x815ba7d replay", false, e.message); }
      }
    });

    // ==========================================================================================
    await section("4 · pages: 128-slot grids, packing advice, heat, swap + aggregator", async () => {
      await open("/?auto=1#pages");
      await waitFor(`!document.getElementById("pages-result").hidden && document.querySelectorAll(".pgcard").length === 4`, "pages-usdc fixture", 15000);
      check("pages hero: 51.7% storage share, 75,100 of 144,985 gas in 6 pages", (await txt(".mega-num")) === "51.7%" && (await txt(".hero-sub")).includes("75,100") && (await txt(".hero-sub")).includes("144,985") && (await txt(".hero-sub")).includes("6 MIP-8 pages"));
      check("split legend: STORAGE OPS 51.7% · 75,100 gas | EVERYTHING ELSE 48.3% · 69,885 gas", (await txt(".split-legend")).includes("STORAGE OPS 51.7% · 75,100 gas") && (await txt(".split-legend")).includes("EVERYTHING ELSE 48.3% · 69,885 gas"));
      check("fixture badge, SUCCESS + REPLAY MATCH pills, tx prefilled", (await txt("#pages-result .source-badge")) === "FIXTURE · pages-usdc" && (await txt(".pages-hero .pill-row")).includes("SUCCESS") && (await txt(".pages-hero .pill-row")).includes("REPLAY MATCH") && (await js('document.getElementById("pages-tx").value')) === USDC);
      check("4 page cards, each a 16×8 grid of 128 cells", (await count(".pgcard")) === 4 && (await count(".pgcard .pg i")) === 512);
      const c0 = await js(`(() => { const c = document.querySelectorAll(".pgcard")[0]; return { cells: c.querySelectorAll(".pg i").length, lit: c.querySelectorAll(".pg i.r, .pg i.w").length, cold: c.querySelectorAll(".pg i.cold").length, text: c.textContent.replace(/\\s+/g, " ").trim() }; })()`);
      check("page card 0: 3 operations (2R·1W·1C), 1 cold ring, 28,100 gas · 19.3% of tx", c0.cells === 128 && c0.lit === 3 && c0.cold === 1 && c0.text.includes("3 operations · 1 cold") && c0.text.includes("28,100 gas · 19.3% of tx") && c0.text.includes("2R · 1W · 1C"), JSON.stringify(c0).slice(0, 200));
      check("schematic note explains hash-seeded cell positions", (await txt(".pg-note")).includes("schematic") && (await txt(".pg-note")).includes("128 slots per page"));
      check("spotlight: 28,100 gas · 19.3% of tx · 37.4% of storage gas", (await txt(".spot-gas-num")) === "28,100" && (await txt(".spot-gas-pct")).includes("19.3% of tx") && (await txt(".spot-gas-pct")).includes("37.4% of storage gas"));
      const adv = await txt("#pages-advice");
      check("advice: 40,500 gas saveable, up to 27.9% of tx, 1 contract, 7 slots / 6 pages → 1, 5 surplus, +40,500", (await txt("#pages-advice .advice-big")).startsWith("40,500") && adv.includes("gas saveable") && adv.includes("27.9%") && adv.includes("1 contract with wasted cold loads") && (await count("#pages-advice .advice-table tbody tr")) === 1 && adv.includes("0x7547…b603") && adv.includes("+40,500") && adv.includes("128-slot page"), adv.slice(0, 200));
      check("advice foot: upper bound caveat + advice[] source", (await txt(".advice-foot")).includes("advice[]") && (await txt(".advice-foot")).includes("Upper bound"));
      check("remaining pages: 2 rows; table view lists 6 pages", (await count(".heat-row")) === 2 && (await count(".alt-table tbody tr")) === 6);

      // swap
      await click('#pages-fixtures [data-fixture="pages-swap"]');
      await waitFor(`document.getElementById("pages-result").textContent.includes("pages-swap") && document.querySelectorAll(".pgcard").length === 4`, "pages-swap fixture", 15000);
      check("swap: 12.8% storage share, top page 3,500 · 2.4% of tx", (await txt(".mega-num")) === "12.8%" && (await txt(".spot-gas-num")) === "3,500" && (await txt(".spot-gas-pct")).includes("2.4% of tx") && (await js('document.getElementById("pages-tx").value')) === SWAP);
      const advS = await txt("#pages-advice");
      check("swap advice: already packed tight — 0 saveable, 6 contracts, 6 table rows, all zero", advS.includes("Already packed tight.") && (await txt("#pages-advice .advice-big")).startsWith("0") && advS.includes("6 contracts") && advS.includes("no cold-load savings") && (await count("#pages-advice .advice-table tbody tr")) === 6 && (await count("#pages-advice .saving.zero")) === 6, advS.slice(0, 160));
      check("swap: 15 remaining page rows (8 shown + button), table view 19 rows", (await count(".heat-row")) === 8 && (await txt(".heat-panel .btn")).includes("Show all 15") && (await count(".alt-table tbody tr")) === 19);
      await click('[data-action="pages-show-all"]');
      await sleep(120);
      check("'Show all remaining pages' expands the heat list to 15 rows", (await count(".heat-row")) === 15 && (await txt(".heat-panel .btn")).includes("Show top 8 only"));

      // aggregator
      await click('#pages-fixtures [data-fixture="pages-aggregator"]');
      await waitFor(`document.getElementById("pages-result").textContent.includes("pages-aggregator") && document.getElementById("pages-result").textContent.includes("194,400")`, "pages-aggregator fixture", 15000);
      const heroA = await txt(".pages-hero");
      check("aggregator: 55.7% storage share, 331,100 of 593,679 gas in 33 pages across 9 contracts", (await txt(".mega-num")) === "55.7%" && heroA.includes("331,100") && heroA.includes("593,679") && heroA.includes("33 MIP-8 pages") && heroA.includes("9 contracts"));
      const advA = await txt("#pages-advice");
      check("aggregator advice: 194,400 gas saveable (32.7%), 8 contracts, 24 wasted cold loads, 9 table rows", (await txt("#pages-advice .advice-big")).startsWith("194,400") && advA.includes("32.7%") && advA.includes("8 contracts with wasted cold loads") && advA.includes("24 wasted cold loads") && (await count("#pages-advice .advice-table tbody tr")) === 9, advA.slice(0, 220));
      const topRow = await txt("#pages-advice .advice-table tbody tr.top");
      check("aggregator top advice row: 0x1b68…e19c · 22 slots · 9 pages → 1 · +64,800 (highlighted)", topRow.includes("0x1b68…e19c") && topRow.includes("22") && topRow.includes("9") && topRow.includes("+64,800") && (await count("#pages-advice tr.top")) === 1, topRow);
      check("aggregator: 33 table rows, 29 remaining pages (8 + button)", (await count(".alt-table tbody tr")) === 33 && (await count(".heat-row")) === 8 && (await txt(".heat-panel .btn")).includes("Show all 29"));
      await click('[data-action="pages-show-all"]');
      await sleep(140);
      check("aggregator: show-all expands remaining pages to 29", (await count(".heat-row")) === 29);
      // validation + live
      await setInput("#pages-tx", "0x1234");
      await click("#pages-submit");
      await waitFor(`document.querySelector("#pages-status .error-card")`, "pages validation error");
      check("invalid pages tx → 'Invalid transaction hash' card", (await txt("#pages-status .state-title")) === "Invalid transaction hash");
      if (!OFFLINE) {
        try {
          await setInput("#pages-tx", USDC);
          await setInput("#pages-rpc", "");
          await click("#pages-submit");
          await waitFor(`document.querySelector("#pages-status .loading-card")`, "pages loading", 4000);
          await waitFor(`!document.getElementById("pages-result").hidden && document.querySelector("#pages-result .source-badge") && document.querySelector("#pages-result .source-badge").textContent.includes("LIVE")`, "live pages USDC", 60000);
          const advLive = await txt("#pages-advice");
          check("live pages USDC: LIVE badge, 51.7%, 6 pages, 28,100 top page", (await txt(".mega-num")) === "51.7%" && (await txt(".spot-gas-num")) === "28,100" && (await count(".pgcard")) === 4 && (await count(".alt-table tbody tr")) === 6);
          check("live pages advice: 40,500 (new cyte) or 'Packing advice unavailable.' (old binary) — never a crash", advLive.includes("40,500") || advLive.includes("Packing advice unavailable."), advLive.slice(0, 120));
        } catch (e) { check("live pages USDC replay", false, e.message); }
      }
    });

    // ==========================================================================================
    await section("5 · lab: CLZ compare, 9 presets, single-spec, trace, errors, reset", async () => {
      await open("/?auto=1#lab");
      await waitFor(`document.querySelector("#lab-verdict .verdict-title") && document.querySelectorAll("#lab-cards .rc-gas-num").length === 2`, "lab CLZ compare", 15000);
      check("CLZ compare verdict: Monad SUCCESS · Cancun HALT · InvalidOpcode; 20 vs 100,000 (−99,980)", (await txt("#lab-verdict .verdict-title")) === "Monad SUCCESS · Cancun HALT · InvalidOpcode" && (await txt("#lab-verdict .verdict-sub")).includes("20") && (await txt("#lab-verdict .verdict-sub")).includes("100,000") && (await txt("#lab-verdict .verdict-sub")).includes("−99,980"));
      check("verdict pill: ✓ matches preset expectation", (await txt("#lab-verdict .pill")).includes("matches preset expectation"));
      const cards = await js(`Array.from(document.querySelectorAll("#lab-cards .result-card")).map(c => ({ cls: c.className, gas: c.querySelector(".rc-gas-num").textContent.trim(), pill: Array.from(c.querySelectorAll(".pill")).map(p => p.textContent.trim()).join("|") }))`);
      check("result cards: MONAD 20 SUCCESS · CANCUN 100,000 HALT (short pills)", cards.length === 2 && cards[0].cls.includes("monad") && cards[0].gas === "20" && cards[0].pill.includes("SUCCESS") && cards[1].cls.includes("cancun") && cards[1].gas === "100,000" && cards[1].pill.includes("HALT") && !cards[1].pill.includes("InvalidOpcode"), JSON.stringify(cards));
      check("delta panel: −99,980 gas, Monad uses 99,980 gas less than Cancun", (await txt(".lab-delta .ld-big")).startsWith("−99,980") && (await txt(".lab-delta .ld-text")).includes("uses 99,980 gas less than Cancun"));
      check("trace panel: 7 Monad steps, 2 trace-spec buttons, attributed 20", (await count("#lab-trace-panel .trace-row")) === 7 && (await count('#lab-trace-panel [data-lab="trace-spec"]')) === 2 && (await txt("#lab-trace-panel .panel-sub")).includes("attributed to steps: 20"));
      await click('#lab-trace-panel [data-lab="trace-spec"][data-spec="cancun"]');
      await sleep(80);
      check("Cancun trace: 2 rows (PUSH1, CLZ), Cancun seg active", (await count("#lab-trace-panel .trace-row")) === 2 && JSON.stringify(await texts("#lab-trace-panel .trace-row .op-chip")) === JSON.stringify(["PUSH1", "CLZ"]) && (await count('#lab-trace-panel .seg-btn.active[data-spec="cancun"]')) === 1, JSON.stringify(await texts("#lab-trace-panel .trace-row .op-chip")));
      await click('#lab-trace-panel [data-lab="trace-spec"][data-spec="monad"]');
      await sleep(80);
      check("Monad trace back: 7 rows", (await count("#lab-trace-panel .trace-row")) === 7);
      check("wasm meta line: 348.0 KiB · 0 imports · 51806f5d (final embedded module)", (await txt("#lab-wasm-meta")).includes(C.fmtBytes(WASM_META.bytes) + " · 0 imports · " + WASM_META.sha256.slice(0, 8)) && (await txt("#lab-wasm-meta")).includes("348.0 KiB · 0 imports · 51806f5d") && WASM_META.exports.includes("monad_bloodwork_json"), await txt("#lab-wasm-meta"));
      check("compare checked → Cancun spec button disabled; Copy JSON + Copy trace present", (await js('document.querySelector(\'#lab-spec [data-spec="cancun"]\').disabled')) === true && (await count('#lab-verdict [data-lab="copy-json"]')) === 1 && (await count('#lab-verdict [data-lab="copy-trace"]')) === 1);

      // all 9 presets with compare + trace on
      for (const [id, gases] of Object.entries(EXPECTED_PRESETS)) {
        await click(`#lab-presets [data-preset="${id}"]`);
        await waitFor(`document.querySelector('#lab-presets .chip.active[data-preset="${id}"]') && Array.from(document.querySelectorAll("#lab-cards .rc-gas-num")).map(e => e.textContent.trim()).join("|") === ${JSON.stringify(gases.join("|"))} && document.querySelector("#lab-verdict .pill") && document.querySelector("#lab-verdict .pill").textContent.includes("matches preset expectation")`, "lab preset " + id, 12000);
        check(`preset ${id}: ${gases[0]} (Monad) vs ${gases[1]} (Cancun) + expectation ✓`, (await js('document.querySelector("#lab-cards .result-card.monad .rc-gas-num").textContent.trim()')) === gases[0] && (await js('document.querySelector("#lab-cards .result-card.cancun .rc-gas-num").textContent.trim()')) === gases[1]);
      }
      // tx-sstore specifics
      await click('#lab-presets [data-preset="tx-sstore"]');
      await waitFor(`document.getElementById("lab-verdict").textContent.includes("66,012")`, "tx-sstore");
      check("tx-sstore: tx mode (Evm.transact) + intrinsic 21,000 shown in trace panel", (await txt("#lab-cards .result-card.monad")).includes("tx (Evm.transact)") && (await txt("#lab-trace-panel .panel-sub")).includes("intrinsic / calldata: 21,000") && (await txt("#lab-trace-panel")).includes("45,012"));
      // tx-transfer: no opcode steps
      await click('#lab-presets [data-preset="tx-transfer"]');
      await waitFor(`document.getElementById("lab-trace-panel").textContent.includes("No opcodes recorded")`, "tx-transfer no steps");
      check("tx-transfer: 21,000 both specs, trace panel says no opcodes recorded", (await txt("#lab-cards .result-card.monad .rc-gas-num")) === "21,000" && (await txt("#lab-verdict .verdict-title")).includes("Identical gas on Monad and Cancun") && (await txt("#lab-trace-panel")).includes("No opcodes recorded"));
      // single spec mode
      await click('#lab-presets [data-preset="sload-cold"]');
      await waitFor(`document.getElementById("lab-verdict").textContent.includes("8,103")`, "sload-cold compare");
      await click("#lab-compare");
      check("unchecking compare enables the Cancun spec button", (await js('document.querySelector(\'#lab-spec [data-spec="cancun"]\').disabled')) === false);
      await click('#lab-spec [data-spec="cancun"]');
      await click("#lab-run");
      await waitFor(`document.querySelectorAll("#lab-cards .result-card").length === 1 && document.querySelector("#lab-cards .result-card.cancun") && document.querySelector("#lab-cards .rc-gas-num").textContent.trim() === "2,103"`, "single Cancun sload-cold", 10000);
      check("single Cancun sload-cold: 2,103 gas, single card, no delta", (await count("#lab-cards .result-card")) === 1 && (await txt("#lab-verdict .verdict-title")) === "Cancun · SUCCESS" && (await count("#lab-delta .ld-big")) === 0);
      await click('#lab-spec [data-spec="monad"]');
      await click("#lab-run");
      await waitFor(`document.querySelector("#lab-cards .result-card.monad") && document.querySelector("#lab-cards .rc-gas-num").textContent.trim() === "8,103"`, "single Monad sload-cold", 10000);
      check("single Monad sload-cold: 8,103 gas (attributed 8,103 in trace)", (await txt("#lab-trace-panel")).includes("8,103"));
      await click("#lab-compare");
      check("re-checking compare disables the spec toggle again", (await js('document.querySelector(\'#lab-spec [data-spec="cancun"]\').disabled')) === true);

      // errors
      await click("#lab-reset");
      check("reset: empty state visible, chips detached, results + errors cleared", (await js('!document.getElementById("lab-empty").hidden && document.getElementById("lab-form-error").hidden && document.querySelectorAll("#lab-presets .chip.active").length === 0 && document.getElementById("lab-cards").innerHTML === "" && document.getElementById("lab-verdict").innerHTML === "" && document.getElementById("lab-trace-panel").innerHTML === ""')));
      await setInput("#lab-code", "0xzz");
      await click("#lab-run");
      await waitFor(`!document.getElementById("lab-form-error").hidden`, "invalid bytecode error");
      check("invalid bytecode → friendly form error mentioning hex", /hex/i.test(await txt("#lab-form-error")));
      await click('#lab-presets [data-preset="sload-cold"]');
      await waitFor(`document.querySelector("#lab-verdict .verdict-title")`, "sload-cold after error");
      await js('document.getElementById("lab-details-storage").open = true');
      await setInput("#lab-storage", "not json");
      await click("#lab-run");
      await waitFor(`!document.getElementById("lab-form-error").hidden && document.getElementById("lab-form-error").textContent.includes("Storage JSON")`, "invalid storage JSON");
      check("invalid storage JSON → friendly form error naming Storage JSON", (await txt("#lab-form-error")).includes("Storage JSON"));
      await click("#lab-reset");
      check("reset clears the error again", await js('document.getElementById("lab-form-error").hidden && !document.getElementById("lab-empty").hidden'));
      await click('#lab-presets [data-preset="sload-cold"]');
      await waitFor(`document.querySelector("#lab-verdict .verdict-title")`, "sload-cold fill");
      await setInput("#lab-code", "0x600054");
      check("editing bytecode detaches the active preset chip + updates note", (await count("#lab-presets .chip.active")) === 0 && (await txt("#lab-preset-note")).includes("Custom input"));
      // fresh lab empty state
      await open("/#lab");
      await waitFor(`!document.getElementById("lab-empty").hidden`, "lab empty state");
      check("fresh #lab shows the empty state ('Pick a preset') and no verdict", (await txt("#lab-empty")).includes("Pick a preset.") && (await count("#lab-verdict .verdict")) === 0);
    });

    // ==========================================================================================
    await section("6 · receipts: proof wall, audit, measured threads, serve, mainnet, claims, gaps", async () => {
      await open("/?auto=1#receipts");
      await waitFor(`document.querySelectorAll("#receipts-body .tile").length === 8`, "receipts rendered", 12000);
      const tiles = await texts("#receipts-body .wall .tile .t");
      check("proof wall: 8 tiles 1,494/1,500 · 81/81 · 268/268 · 781/781 · 303/303 · 130× · 53× · 0 C · 0 FFI", JSON.stringify(tiles) === JSON.stringify(["1,494/1,500", "81/81", "268/268", "781/781", "303/303", "130×", "53×", "0 C · 0 FFI"]), JSON.stringify(tiles));
      check("fuzz tile: 0 engine mismatches + 6 known oracle divergences; tests tile: 303/303, 0 lint, 362 demo checks, 14 static + 1 dynamic Bloodwork rules, editable", (await txt("#rc-tile-fuzz")).includes("0 engine mismatches") && (await txt("#rc-tile-fuzz")).includes("6 known oracle divergences") && (await txt("#rc-tile-tests")).includes("editable in receipts.json") && (await txt("#rc-tile-tests")).includes("0 lint findings") && (await txt("#rc-tile-tests")).includes("362 demo checks") && (await txt("#rc-tile-tests")).includes("14 static + 1 dynamic Bloodwork rules"));
      const repro = await txt(".repro-row");
      check("reproduce row: verify-vectors · audit · block · par · serve · fuzz · bench · bloodwork · live", repro.includes("cyte verify-vectors") && repro.includes("cyte audit --latest 15 --json") && repro.includes("cyte block 0x8156574") && repro.includes("cyte par 0x8156574") && repro.includes("cyte serve") && repro.includes("scratch/fuzz/fuzz.ps1") && repro.includes("cyte bloodwork 0x3260013b506000545060c8545000") && repro.includes("cyte live --once"));
      check("honest fine print present", (await txt(".fineprint")).includes("not a node") && (await txt(".fineprint")).includes("unaudited pre-alpha"));
      const dupIds = await js(`(() => { const ids = Array.from(document.querySelectorAll("[id]")).map(e => e.id); return ids.length - new Set(ids).size; })()`);
      check("no duplicate element ids on receipts (tiles no longer collide with sections)", dupIds === 0, "dupes=" + dupIds);

      // audit
      check("audit: 58/58 giant headline + 4 stat cells (58, 1,304/1,304, 32/32, 3 eras) + 7 era rows, every era exact", (await txt("#rc-audit .audit-big")) === "58/58" && (await count("#rc-audit .proof-strip .cell")) === 4 && (await count("#rc-audit .era-panel tbody tr")) === 7 && (await txt("#rc-audit .proof-strip")).includes("1,304/1,304") && (await txt("#rc-audit .proof-strip")).includes("32/32") && (await txt("#rc-audit .audit-text")).includes("58 / 58 blocks") && (await txt("#rc-audit .audit-text")).includes("1,304 / 1,304") && (await txt("#rc-audit .audit-text")).includes("77 pre-MONAD_TEN") && (await txt("#rc-audit .audit-text")).includes("MonadEight") && (await txt("#rc-audit .audit-text")).includes("MonadNine") && (await txt("#rc-audit .audit-text")).includes("MonadTen") && (await txt("#rc-audit .audit-text")).includes("814 / 814") && (await txt("#rc-audit .audit-text")).includes("112 txs"));
      check("audit: era table shows 7 clean eras (0 mismatching), each row carries its spec note", (await txt("#rc-audit .era-panel tbody")).includes("$EMO launch day") && (await txt("#rc-audit .era-panel tbody")).includes("MonadEight · 22 divergences fixed") && (await txt("#rc-audit .era-panel tbody")).includes("MonadNine · 49 divergences fixed by historical replay") && (await txt("#rc-audit .era-panel tbody")).includes("a fresh --latest 15 is also clean: 112/112") && (await count("#rc-audit .era-clean")) === 7 && (await count("#rc-audit .era-bad")) === 0 && (await count("#rc-audit .era-note")) === 7);
      // parallel
      const parTxt = await txt("#rc-par");
      check("optimized build comparison keeps serial and parallel times separate", (await count("#rc-par .rc-build-row")) === 4 && ["16.83 ms","42.14 ms","1.33×","0.93×"].every(s => parTxt.includes(s)));
      check("measured pipeline: 1.39× hero, 3 scale rows, 2 real-block cards, synthetic table (3 rows), 2.01× & 2.72× calls, serial-dependency caveat", (await txt("#rc-par .par-big")) === "1.39×" && (await count("#rc-par .scale-row")) === 3 && (await count("#rc-par .par-card-lg")) === 2 && (await count("#rc-par .par-synth tbody tr")) === 3 && parTxt.includes("42.28 ms → 26.76 ms") && parTxt.includes("1.06×") && parTxt.includes("2.01×") && parTxt.includes("2.72×") && parTxt.includes("serial-dependency floor") && parTxt.includes("serial_equivalent"));
      check("parallel real cards: phase split + re-exec counts (0x8156574 33 dependent / 13 clean; unlock day 84 / 98)", (await txt("#rc-par .par-card-lg")).includes("26.76 ms") && (await txt("#rc-par .par-card-lg")).includes("33 dependent txs re-execute") && (await txt("#rc-par .par-card-lg")).includes("13 clean txs apply deltas") && (await count("#rc-par .par-card-lg")) === 2 && parTxt.includes("61.96 ms") && parTxt.includes("60.88 ms") && parTxt.includes("84 dependent txs re-execute") && parTxt.includes("90.8%"));
      check("parallel scale bars show serial vs pipeline values (42.28 → 26.76, 61.96 → 60.88, 47.02 → 23.50)", (await txt("#rc-par .scale-rows")).includes("42.28 ms") && (await txt("#rc-par .scale-rows")).includes("26.76 ms") && (await txt("#rc-par .scale-rows")).includes("61.96 ms") && (await txt("#rc-par .scale-rows")).includes("60.88 ms") && (await txt("#rc-par .scale-rows")).includes("47.02 ms") && (await txt("#rc-par .scale-rows")).includes("23.50 ms") && (await count("#rc-par .scale-fill.fast")) === 3);
      // serve
      check("serve: cyte serve hero + 4 point cards (incl. /api/bloodwork + /api/live) + terminal snippet", (await txt("#rc-serve .serve-big")) === "cyte serve." && (await count("#rc-serve .point-card")) === 4 && (await txt("#rc-serve .serve-hero")).includes("cyte serve") && (await txt("#rc-serve")).includes("SAME CONTRACT") && (await txt("#rc-serve")).includes("/api/bloodwork") && (await txt("#rc-serve")).includes("/api/live") && (await txt("#rc-serve")).includes("ONE POLL LOOP"));
      // mainnet
      const mainTable = await txt("#rc-mainnet .mainnet-table");
      check("mainnet table: 8 block rows + total, all hooks, 8 fixture + 8 live buttons, 3 trace cards", (await count("#rc-mainnet .mainnet-table tbody tr")) === 9 && (await count("#rc-mainnet .mainnet-table tbody tr.total-row")) === 1 && (await count("#rc-mainnet .btn-open-fixture")) === 8 && (await count("#rc-mainnet .btn-replay-live")) === 8 && (await count("#rc-mainnet .trace-card")) === 3 && mainTable.includes("MON unlock day") && mainTable.includes("$EMO launch day") && mainTable.includes("MONAD_EIGHT") && mainTable.includes("MIP-8") && mainTable.includes("rpc2.monad.xyz") && mainTable.includes("268 / 268"));
      check("mainnet trace cards mention new frames/decoders (3 / 21 / 33)", (await txt("#rc-mainnet")).includes("3 call frames") && (await txt("#rc-mainnet")).includes("21 call frames") && (await txt("#rc-mainnet")).includes("33 call frames"));
      // footprint / startup / wasm / bench
      check("footprint: 7 log-scale bars, 2 highlighted (final cyte.exe 1.70 MiB + wasm 348.0 KiB) + ratios note (26.1× / 130.3×)", (await count("#rc-footprint .logbar-row")) === 7 && (await count("#rc-footprint .lb-fill.hl")) === 2 && (await txt("#rc-footprint .logbar-row")).includes("1.70 MiB") && (await txt("#rc-footprint .logbar-row")).includes("838.2 KiB gz") && (await txt("#rc-footprint")).includes("348.0 KiB") && (await txt("#rc-footprint")).includes("130.4 KiB gz") && (await txt("#rc-footprint")).includes("563dffa9") && (await txt("#rc-footprint")).includes("51806f5d") && (await txt("#rc-footprint")).includes("26.1×") && (await txt("#rc-footprint")).includes("130.3×"));
      check("startup: 4 bars + RPC row, ~53× callout", (await count("#rc-startup .sbar-row")) === 5 && (await txt("#rc-startup .callout-big")) === "~53×" && (await txt("#rc-startup")).includes("9.92 ms") && (await txt("#rc-startup")).includes("530.3 ms"));
      check("wasm panel: 4 phases, 5 throughput rows, embedded hash matches receipts, 3 cards", (await count("#rc-wasm .phase-row")) === 4 && (await count("#rc-wasm .tp-row")) === 5 && (await count("#rc-wasm .wasm-card")) === 3 && (await txt("#rc-wasm")).includes("embedded module matches receipts"));
      check("benchmarks: 8 in-process rows + 3 parallel-analyzer tiles", (await count("#rc-bench .bench-table tbody tr")) === 8 && (await count("#rc-bench .pp-tile")) === 3);
      // claims / gaps / sources
      check("claims: 16 can + 13 cannot, including all-era audit, measured pipeline, BLOODWORK and conflict-wave caveat", (await count("#rc-claims .claim-col.can .claim-item")) === 16 && (await count("#rc-claims .claim-col.cannot .claim-item")) === 13 && (await txt("#rc-claims")).includes("Every block in the audit corpus is clean — all eras") && (await txt("#rc-claims")).includes("BLOODWORK: contract scanner — static + live") && (await txt("#rc-claims")).includes("Real OS threads: the measured pipeline beats serial") && (await txt("#rc-claims")).includes("“Up to 6.5×” is a conflict-wave upper bound"));
      check("gaps: 11 items incl. read-only staking, workload-bound pipeline, all-era audit sample, historical specs stop at MonadEight, single-threaded serve", (await count("#rc-gaps .gap-item")) === 11 && (await txt("#rc-gaps")).includes("Staking precompile 0x1000 is read-only") && (await txt("#rc-gaps")).includes("Measured pipeline speed-up is workload-bound") && (await txt("#rc-gaps")).includes("Audit corpus: 58 blocks clean across three eras — a sample, not history") && (await txt("#rc-gaps")).includes("Historical specs stop at MonadEight") && (await txt("#rc-gaps")).includes("single-threaded"));
      check("sources: 17 chips + snapshot note (final 31 Dec 2026 build, 1,778,688 / 356,374, 10:02 timings caveat)", (await count("#rc-sources .source-chip")) === 17 && (await txt("#rc-sources .snapshot-note")).includes("final 31 Dec 2026 build") && (await txt("#rc-sources .snapshot-note")).includes("1,778,688") && (await txt("#rc-sources .snapshot-note")).includes("356,374") && (await txt("#rc-sources .snapshot-note")).includes("10:02 benchmark snapshot") && (await txt("#rc-sources")).includes("research/audit-report.md") && (await txt("#rc-sources")).includes("research/parallel-measured.md") && (await txt("#rc-sources")).includes("research/serve-blood.md") && (await txt("#rc-sources")).includes("research/live.md") && (await txt("#rc-sources")).includes("research/bloodwork.md") && (await txt("#rc-sources")).includes("research/historical-replay.md"));

      // receipts → fixture jumps
      await click('#rc-mainnet .btn-open-fixture[data-fixture="block-unlock"]');
      await waitFor(`!document.getElementById("block-result").hidden && document.querySelectorAll("#block-lanes .tx-chip").length === 98`, "receipts → unlock fixture", 20000);
      check("receipts 'Open fixture' (unlock) loads Block offline: 478 edges + context note + active chip", (await selectedTab()) === "block" && (await count("#matrix-scroll .mx-edge")) === 478 && (await txt(".block-note")).includes("MON unlock day") && (await count('#block-presets .chip.active[data-fixture="block-unlock"]')) === 1);
      await js("document.activeElement && document.activeElement.blur()");
      await press("8");
      await waitFor(`document.getElementById("tab-receipts").getAttribute("aria-selected") === "true" && document.querySelectorAll("#receipts-body .tile").length === 8`, "back to receipts");
      await click('#rc-mainnet .trace-card [data-fixture="trace-swap"]');
      await waitFor(`!document.getElementById("trace-result").hidden && document.getElementById("trace-result").textContent.includes("trace-swap") && document.querySelectorAll("#trace-logs .log-card").length === 3`, "receipts → trace-swap fixture", 20000);
      check("receipts trace card 'Open trace fixture' loads DEX swap (3 logs, 21 frames)", (await selectedTab()) === "trace" && (await count("#trace-frames .frame")) === 21 && (await count("#trace-logs .log-card")) === 3);
      await js("document.activeElement && document.activeElement.blur()");
      await press("8");
      await waitFor(`document.getElementById("tab-receipts").getAttribute("aria-selected") === "true"`, "back to receipts 2");
      await click('#rc-wasm [data-action="goto-tab"][data-tab="lab"]');
      await waitFor(`document.getElementById("tab-lab").getAttribute("aria-selected") === "true"`, "receipts → lab");
      check("receipts wasm card 'Open the Lab' opens the Lab", (await selectedTab()) === "lab" && (await count("#lab-presets .chip")) === 9);
      await js("document.activeElement && document.activeElement.blur()");
      await press("8");
      await waitFor(`document.getElementById("tab-receipts").getAttribute("aria-selected") === "true"`, "back to receipts 3");
      if (!OFFLINE) {
        try {
          await click('#rc-mainnet .btn-replay-live[data-block="0x815ba7c"]');
          await waitFor(`!document.getElementById("block-result").hidden && document.querySelector("#block-result .mm-ok-panel") && document.querySelector("#block-result .mm-ok-panel").textContent.includes("LIVE")`, "receipts live 0x815ba7c", 60000);
          check("receipts 'Replay live' 0x815ba7c: 7/7, LIVE, form prefilled, rpc cleared, no active fixture", (await selectedTab()) === "block" && (await js('document.getElementById("block-id").value')) === "0x815ba7c" && (await js('document.getElementById("block-rpc").value')) === "" && (await texts(".block-strip .cell .v"))[0] === "7/7" && (await count("#block-presets .chip.active")) === 0);
          await js("document.activeElement && document.activeElement.blur()");
          await press("8");
          await waitFor(`document.getElementById("tab-receipts").getAttribute("aria-selected") === "true"`, "back to receipts 4");
          await click('#rc-mainnet .btn-replay-live[data-block="0x60a842d"]');
          await waitFor(`!document.getElementById("block-result").hidden && document.getElementById("block-id").value === "0x60a842d" && document.querySelector("#block-result .mm-ok-panel") && document.querySelector("#block-result .mm-ok-panel").textContent.includes("LIVE")`, "receipts live activation block", 60000);
          check("receipts 'Replay live' MONAD_TEN activation pins rpc2: 14/14, 6 edges, context note", (await js('document.getElementById("block-rpc").value')) === "https://rpc2.monad.xyz" && (await texts(".block-strip .cell .v"))[0] === "14/14" && (await count("#matrix-scroll .mx-edge")) === 6 && (await txt(".block-note")).includes("MONAD_TEN activation"));
        } catch (e) { check("receipts live replays", false, e.message); }
      }
    });

    // ==========================================================================================
    await section("6b · live: offline poster → demo snapshot (real capture) → tape, tx stream, inspector, deep replay, filters, hand-offs", async () => {
      const liveResp = await fetch(baseUrl + "/api/live");
      const serverHasLive = liveResp.status === 200;
      const b0 = LIVE_B0;
      const d0 = LIVE_DEEP0;
      const nd = LIVE_PLAIN;
      const lastBlock = LIVE_DEMO.blocks[LIVE_N - 1];
      if (!serverHasLive) {
        await open("/#live");
        await waitFor(`document.querySelector("#live-poster .lp-title")`, "live offline poster", 12000);
        check("offline poster: 'START THE FEED.' + cyte live / cyte serve / .bat + VIEW DEMO SNAPSHOT + TRY AGAIN + demo note", (await txt("#live-poster .lp-title")) === "START THE FEED." && (await txt("#live-poster .lp-term")).includes("cyte live") && (await txt("#live-poster .lp-term")).includes("cyte serve") && (await txt("#live-poster .lp-term")).includes("Monocyte.app") && (await txt("#live-poster .lp-term")).includes("Open Monocyte Dashboard.bat") && (await count('#live-poster [data-action="live-demo"]')) === 1 && (await count('#live-poster [data-action="live-retry"]')) === 1 && (await txt("#live-poster .lp-lead")).includes("/api/live") && (await txt("#live-poster .lp-note")).includes("baked mainnet snapshot"));
        check("offline head board: pill OFFLINE · NO INGESTOR, head #—, pause disabled, demo button offered, nav dot hidden", (await txt("#live-pill")) === "OFFLINE · NO INGESTOR" && (await js('document.getElementById("live-pill").dataset.state')) === "offline" && (await txt("#live-head")) === "#—" && (await js('document.getElementById("live-pause").disabled')) === true && (await txt("#live-demo-btn")) === "Demo snapshot" && (await js('document.getElementById("nav-live-dot").hidden')) === true && (await js('document.getElementById("live-main").hidden')) === true);
        await click('#live-poster [data-action="live-demo"]');
      } else {
        await open("/?auto=1#live");
      }
      await waitFor(`!document.getElementById("live-main").hidden && document.querySelectorAll("#live-tape .tape-row").length === ${LIVE_N}`, "live demo snapshot", 15000);
      await click("#pulse-open");
      await waitFor('document.querySelector("#pulse[open] #np-list button") && document.getElementById("np-canvas").width > 0', "network pulse", 5000);
      check("network pulse labels the snapshot and uses its real blocks", (await txt("#np-state")) === "Demo snapshot" && (await count("#np-strip button")) === LIVE_N && (await txt("#np-head")) === "#" + C.fmtInt(b0.number) && (await txt("#np-rate")) === C.fmtTps(LIVE_STATS.tps_x10));
      const sample = LIVE_DEMO.blocks.flatMap(b=>b.txs || []).filter(t=>t.from && t.hash && Number(t.gas_used) !== 0).slice(0,180);
      check("pulse uses a bounded sample of user transactions", sample.length === await count("#np-list button") && sample.length > 0);
      await click("#np-list button");
      check("pulse selects the right transaction and pauses", (await txt("#np-detail code")) === sample[0].hash && (await txt("#np-hold")) === "Resume" && await js('!document.getElementById("np-detail").hidden'));
      await click("#np-back");
      await click('#np-kinds [data-kind="reverted"]');
      check("pulse failure filter uses receipt status", await count("#np-list button") === sample.filter(t=>C.txStatusBad(t)).length);
      await click('#np-kinds [data-kind="all"]');
      await click("#np-close");
      check("pulse closes without changing the feed", await js('!document.getElementById("pulse").open && document.getElementById("live-pill").dataset.state === "demo"'));
      const demoAge = C.fmtAgeTick(LIVE_GEN - b0.ingested_at_ms);
      check("demo snapshot state: pill DEMO SNAPSHOT · BAKED FEED, head #" + C.fmtInt(LIVE_DEMO.head) + ", TPS " + C.fmtTps(LIVE_STATS.tps_x10) + ", " + liveBpsText(LIVE_STATS) + " blocks/s, " + demoAge + ", rpc " + C.hostOfRpc(LIVE_DEMO.rpc), (await txt("#live-pill")) === "DEMO SNAPSHOT · BAKED FEED" && (await js('document.getElementById("live-pill").dataset.state')) === "demo" && (await txt("#live-head")) === "#" + C.fmtInt(LIVE_DEMO.head) && (await txt("#live-tps")) === C.fmtTps(LIVE_STATS.tps_x10) && (await txt("#live-bps")) === liveBpsText(LIVE_STATS) && (await txt("#live-age")) === demoAge && (await txt("#live-rpc")) === C.hostOfRpc(LIVE_DEMO.rpc) && (await txt("#live-age-sub")) === "at snapshot", [await txt("#live-head"), await txt("#live-tps"), await txt("#live-bps"), await txt("#live-age")].join(" | "));
      check("demo controls: pause disabled (static), demo button says 'Back to live', nav live dot hidden, note names data/live-demo.json", (await js('document.getElementById("live-pause").disabled')) === true && (await txt("#live-demo-btn")) === "Back to live" && (await js('document.getElementById("nav-live-dot").hidden')) === true && (await txt("#live-note")).includes("data/live-demo.json"));
      const deepBadges = LIVE_DEEP.map((b) => C.fmtParallelX100(b.deep.parallelism_x100));
      check("tape: " + LIVE_N + " rows, newest first (#" + C.fmtInt(LIVE_HEAD) + " → #" + C.fmtInt(lastBlock.number) + "), " + LIVE_DEEP.length + " deep badges (" + deepBadges.join(" · ") + ")", (await count("#live-tape .tape-row")) === LIVE_N && (await js('document.querySelector("#live-tape .tape-row").dataset.block')) === String(LIVE_HEAD) && (await js('Array.from(document.querySelectorAll("#live-tape .tape-row")).pop().dataset.block')) === String(lastBlock.number) && JSON.stringify(await texts("#live-tape .tr-deep b")) === JSON.stringify(deepBadges), JSON.stringify(await texts("#live-tape .tr-deep b")));
      const r0 = await txt(`#live-tape .tape-row[data-block="${LIVE_HEAD}"]`);
      const e0 = b0.events[0] || null;
      const sel00 = b0.selectors[0] || null;
      const expRow = [
        "#" + C.fmtInt(b0.number), C.fmtAge(LIVE_GEN - b0.ingested_at_ms), C.fmtInt(b0.tx_count) + " tx",
        C.fmtUtil(b0.utilization_pct_x10), C.fmtGasCompact(b0.gas_used) + " / " + C.fmtGasCompact(b0.gas_limit),
        e0 ? e0.kind + "×" + C.fmtInt(e0.count) : "no decoded events", liveMixLabel(b0.tx_types),
        sel00 ? (sel00.name || sel00.selector) + (Number(sel00.count) > 1 ? " ×" + C.fmtInt(sel00.count) : "") : "",
        C.fmtInt(b0.contracts.length) + " contracts · " + C.fmtInt(b0.log_count) + " logs" + (b0.decoded_log_count ? " · " + C.fmtInt(b0.decoded_log_count) + " decoded" : "")
      ].filter(Boolean);
      check("tape row head block carries every field: " + expRow.join(" · "), expRow.every((s) => r0.includes(s)), r0.slice(0, 280));
      check("tape chrome: title 'Block stream', pill '" + LIVE_N + " blocks · " + C.fmtInt(LIVE_TX_TOTAL) + " txs', foot explains tape max + snapshot clock", (await txt("#live-tape-title")) === "Block stream" && (await txt("#live-tape-count")) === LIVE_N + " blocks · " + C.fmtInt(LIVE_TX_TOTAL) + " txs" && (await txt("#live-tape-foot")).includes(LIVE_N + " blocks in the tape (max 40)") && (await txt("#live-tape-foot")).includes("oldest #" + C.fmtInt(lastBlock.number)) && (await txt("#live-tape-foot")).includes("demo snapshot · ages shown at snapshot time"));
      check("live transaction stream: " + LIVE_STREAM.length + " rows (newest first), header " + LIVE_STREAM.length + " / " + C.fmtInt(LIVE_TX_TOTAL) + ", foot names the window", (await count("#live-txstream-list .txsr")) === LIVE_STREAM.length && (await txt("#live-txpanel .rail-count")) === LIVE_STREAM.length + " / " + C.fmtInt(LIVE_TX_TOTAL) && (await txt("#live-txstream-foot")).includes("newest " + LIVE_STREAM.length + " of " + C.fmtInt(LIVE_TX_TOTAL) + " txs in window") && (await js('document.querySelector("#live-txstream-list .txsr").dataset.hash')) === LIVE_STREAM[0].hash);
      const st0 = LIVE_STREAM[0];
      const tx0 = await txt("#live-txstream-list .txsr");
      const tx0Parts = ["#" + C.fmtInt(st0._block), C.shortHash(st0.hash), liveStatusText(st0), String(st0.type), "TRACE →", C.shortAddr(st0.from), st0.to ? C.shortAddr(st0.to) : "create", liveStreamSel(st0)];
      check("tx row #0: " + tx0Parts.join(" · "), tx0Parts.every((s) => tx0.includes(s)), tx0.slice(0, 240));
      const parTxt = await txt("#live-par");
      check("parallelism index: " + C.fmtParallelX100(LIVE_DEEP_AVG) + " average across " + LIVE_DEEP.length + " deep blocks, caveat line, rows match the deep blocks", (await txt("#live-par .par-avg-num")) === C.fmtParallelX100(LIVE_DEEP_AVG) && parTxt.includes("across " + LIVE_DEEP.length + " deep-replayed") && parTxt.includes("conflict-wave upper bound — not a wall-clock measurement") && (await count("#live-par .par-row")) === Math.min(8, LIVE_DEEP.length) && (await txt("#live-par .par-row")).includes(deepBadges[0]) && (await txt("#live-par .par-row")).includes(C.fmtInt(d0.tx_count) + " tx") && (await txt("#live-par .par-row")).includes(C.fmtPageGasPct(d0.deep.page_gas_pct_x10) + " page gas"), parTxt.slice(0, 260));
      const vit = await txt("#live-vitals");
      check("live vitals: TPS " + C.fmtTps(LIVE_STATS.tps_x10) + ", GAS / SEC " + C.fmtGasCompact(LIVE_STATS.gas_per_s) + ", WINDOW " + C.fmtInt(LIVE_STATS.window_blocks) + " blk, HEAD #" + C.fmtInt(LIVE_HEAD) + ", SOURCE Demo snapshot, RPC " + C.hostOfRpc(LIVE_DEMO.rpc), (await count("#live-vitals .lv-cell")) === 6 && vit.includes(C.fmtTps(LIVE_STATS.tps_x10)) && vit.includes(C.fmtGasCompact(LIVE_STATS.gas_per_s)) && vit.includes(C.fmtInt(LIVE_STATS.window_blocks) + " blk") && vit.includes(liveBpsText(LIVE_STATS) + " blk/s") && vit.includes("#" + C.fmtInt(LIVE_HEAD)) && vit.includes("Demo snapshot") && vit.includes(C.hostOfRpc(LIVE_DEMO.rpc)), vit.slice(0, 260));
      const ts0 = LIVE_STATS.top_selectors[0], tc0 = LIVE_STATS.top_contracts[0];
      check("top selectors: " + LIVE_STATS.top_selectors.length + " rows, first " + (ts0.name || ts0.selector) + " ×" + ts0.count + "; top contracts: " + LIVE_STATS.top_contracts.length + " rows, first " + C.shortAddr(tc0.address) + " " + tc0.tx_count + " tx", (await count("#live-selectors .mt-row")) === LIVE_STATS.top_selectors.length && (await txt("#live-selectors .mt-row")).includes(ts0.selector) && (await txt("#live-selectors .mt-row")).includes(C.fmtInt(ts0.count)) && (await count("#live-contracts .mt-row")) === LIVE_STATS.top_contracts.length && (await txt("#live-contracts .mt-row")).includes(C.shortAddr(tc0.address)) && (await txt("#live-contracts .mt-row")).includes(C.fmtInt(tc0.tx_count)));
      const flowN = C.latestTransfers(LIVE_DEMO.blocks, 10).length;
      check("token flow ticker: " + flowN + " rows with token + arrows", (await count("#live-flow .flow-row")) === flowN && flowN > 0 && (await txt("#live-flow .flow-row")).includes("→"));
      // inspector on the newest deep-replayed block
      await click(`#live-tape .tape-row[data-block="${d0.number}"]`);
      await waitFor(`document.querySelector("#live-inspector .deep-panel .deep-big")`, "inspector deep panel");
      check("inspector opens under the selected row: BLOCK INSPECTOR · #" + C.fmtInt(d0.number) + ", selected row highlighted + aria-expanded", (await count("#live-inspector")) === 1 && (await txt("#live-inspector .insp-head")).includes("BLOCK INSPECTOR · #" + C.fmtInt(d0.number)) && (await count(`#live-tape .tape-row.selected[data-block="${d0.number}"]`)) === 1 && (await js(`document.querySelector('#live-tape .tape-row[data-block="${d0.number}"]').nextElementSibling.id`)) === "live-inspector" && (await js(`document.querySelector('#live-tape .tape-row[data-block="${d0.number}"]').getAttribute("aria-expanded")`)) === "true");
      const stats = await texts("#live-inspector .insp-stats .is-v");
      const expStats = [C.fmtInt(d0.tx_count), C.fmtInt(d0.gas_used), C.fmtInt(d0.log_count), C.fmtWeiGwei(d0.base_fee_wei), C.weiToMon(d0.burnt_fee_wei), C.fmtInt(d0.contracts.length)];
      check("inspector stats: txs · gas · logs · base fee · burnt fee · contracts (" + expStats.join(" · ") + ")", JSON.stringify(stats) === JSON.stringify(expStats), JSON.stringify(stats));
      const deepTxt = await txt("#live-inspector .deep-panel");
      const d0tx = Math.round((d0.deep.parallelism_x100 * d0.deep.critical_path) / 100);
      check("deep panel (from feed): " + deepBadges[0] + " giant, serial_equivalent: yes, honest caveat, 8 strip cells, OPEN IN BLOCK TAB", (await txt("#live-inspector .deep-big")) === deepBadges[0] && (await txt("#live-inspector .serial-badge")) === "serial_equivalent: yes" && deepTxt.includes("parallel headroom in one " + C.fmtInt(d0tx) + "-tx block") && deepTxt.includes("critical path " + d0.deep.critical_path + " → " + C.fmtInt(d0tx) + " txs ÷ " + d0.deep.critical_path) && deepTxt.includes("conflict-wave upper bound from Monocyte replay — not a wall-clock measurement") && deepTxt.includes("replay match " + d0.deep.matched + "/" + d0.deep.total) && (await count("#live-inspector .deep-strip .ds-cell")) === 8 && (await txt("#live-inspector .deep-src")) === "source · live feed" && (await txt("#live-inspector .deep-actions")).includes("OPEN IN BLOCK TAB"), deepTxt.slice(0, 260));
      check("inspector breakdown: type mix 5 bars, events histogram, selectors table, contracts table, transfers", (await count("#live-inspector .insp-col:first-child .insp-block:first-child .ibar-row")) === 5 && (await count("#live-inspector .ibar-btn")) === d0.events.length && (await count("#live-inspector .insp-col:nth-child(2) .insp-block:first-child tbody tr")) === Math.max(1, d0.selectors.length) && (await count("#live-inspector .insp-col:nth-child(2) .insp-block:nth-child(2) tbody tr")) === Math.max(1, d0.contracts.length) && (await count("#live-inspector .insp-tr")) === d0.transfers.length);
      const d0rev = d0.txs.filter((t) => t.status === "revert").length;
      check("inspector tx table: " + d0.txs.length + " rows, first row = tx[0] with TRACE →, " + d0rev + " revert rows", (await count("#live-insp-tx tbody tr.insp-tx-row")) === d0.txs.length && (await js('document.querySelector("#live-insp-tx tbody tr").dataset.hash')) === d0.txs[0].hash && (await count("#live-insp-tx tbody .mini-btn")) === d0.txs.length && (await count("#live-insp-tx tbody tr.is-revert")) === d0rev);
      await press("Escape");
      await waitFor(`!document.getElementById("live-inspector")`, "Esc closes the inspector");
      check("Escape closes the inspector and clears the selected row", (await count("#live-tape .tape-row.selected")) === 0);
      // deep replay via /api/block (fetch shim: deterministic offline + 90 ms delay so the analyzing state is observable)
      const shim6b = `(() => {
        const orig = window.fetch.bind(window);
        window.__shim = { block: [], trace: [] };
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        window.fetch = async (url, opts) => {
          const u = String(url);
          if (u.includes("/api/block?")) {
            window.__shim.block.push(u);
            await wait(90);
            const j = await (await orig("/data/block-demo.json", { cache: "no-store" })).json();
            return new Response(JSON.stringify(j), { status: 200, headers: { "Content-Type": "application/json" } });
          }
          if (u.includes("/api/trace?")) {
            window.__shim.trace.push(u);
            await wait(90);
            const j = await (await orig("/data/trace-usdc.json", { cache: "no-store" })).json();
            return new Response(JSON.stringify(j), { status: 200, headers: { "Content-Type": "application/json" } });
          }
          return orig(url, opts);
        };
      })();`;
      const inj6b = await send("Page.addScriptToEvaluateOnNewDocument", { source: shim6b });
      injectedScriptId = inj6b.identifier;
      await open("/?auto=1#live");
      await waitFor(`!document.getElementById("live-main").hidden && document.querySelectorAll("#live-tape .tape-row").length === ${LIVE_N}`, "live demo reload for deep replay", 15000);
      await click(`#live-tape .tape-row[data-block="${nd.number}"]`);
      await waitFor(`document.querySelector("#live-inspector .deep-cta")`, "deep CTA for non-deep block");
      check("non-deep block #" + C.fmtInt(nd.number) + " inspector shows the DEEP REPLAY → CTA naming /api/block?id=" + nd.number, (await txt("#live-inspector .deep-cta")).includes("Replay this block. See the waves.") && (await txt("#live-inspector .deep-cta")).includes("GET /api/block?id=" + nd.number) && (await txt("#live-inspector .deep-cta .btn-label")) === "DEEP REPLAY");
      await click('#live-inspector [data-action="live-deep-run"]');
      const loadingSeen = await js('!!document.querySelector("#live-inspector .deep-loading")');
      await waitFor(`document.querySelector("#live-inspector .deep-panel .deep-big")`, "deep replay result", 8000);
      const deepTxt2 = await txt("#live-inspector .deep-panel");
      const shimCalls = await js("window.__shim.block.slice()");
      check("DEEP REPLAY → button shows the ANALYZING state, calls /api/block?id=" + nd.number + ", then renders the panel", loadingSeen && shimCalls.length === 1 && shimCalls[0].includes("/api/block?id=" + nd.number), JSON.stringify(shimCalls) + " loading=" + loadingSeen);
      check("deep replay from /api/block (block-demo doc): 6.57×, 46/46 match, 238 pages, 33.3% page gas, source names the block", (await txt("#live-inspector .deep-big")) === "6.57×" && deepTxt2.includes("replay match 46/46") && deepTxt2.includes("238 pages") && deepTxt2.includes("33.3% page gas") && (await txt("#live-inspector .deep-src")).includes("source · cyte block #" + nd.number) && deepTxt2.includes("conflict-wave upper bound from Monocyte replay"), deepTxt2.slice(0, 260));
      const newDeepAvg = Math.round((LIVE_DEEP.reduce((s, b) => s + Number(b.deep.parallelism_x100), 0) + 657) / (LIVE_DEEP.length + 1));
      check("after deep replay: tape row gains the 6.57× badge, PAR index grows to " + (LIVE_DEEP.length + 1) + " rows with a recomputed " + C.fmtParallelX100(newDeepAvg) + " average", (await txt(`#live-tape .tape-row[data-block="${nd.number}"] .tr-deep b`)) === "6.57×" && (await count("#live-par .par-row")) === Math.min(8, LIVE_DEEP.length + 1) && (await texts("#live-par .par-row")).some((s) => s.includes("6.57×") && s.includes(C.fmtInt(nd.tx_count) + " tx")) && (await txt("#live-par .par-avg-num")) === C.fmtParallelX100(newDeepAvg) && (await txt("#live-par")).includes("across " + (LIVE_DEEP.length + 1) + " deep-replayed"), [await txt("#live-par .par-avg-num"), await count("#live-par .par-row")].join(" | "));
      // hand-off → Block tab (cached doc, no second fetch) + back to live with state intact
      await click('#live-inspector .deep-actions [data-action="live-open-block"]');
      await waitFor(`document.getElementById("tab-block").getAttribute("aria-selected") === "true" && !document.getElementById("block-result").hidden && document.querySelectorAll("#block-lanes .tx-chip").length === 46`, "live → block tab", 8000);
      const blkDbg = { id: await js('document.getElementById("block-id").value'), back: await txt(".back-bar .btn-back"), active: await count("#block-presets .chip.active"), title: await txt(".block-hero .waves-title"), calls: await js("window.__shim.block.length"), chips: await count("#block-lanes .tx-chip") };
      const backExpected = "BACK TO LIVE · #" + nd.number.toLocaleString("en-US");
      check("OPEN IN BLOCK TAB → Block tab shows the replayed block (46 chips, back bar '← " + backExpected + "'), form prefilled, no second fetch", blkDbg.id === String(nd.number) && blkDbg.back.includes(backExpected) && blkDbg.active === 0 && blkDbg.title.includes("BLOCK #135,619,956") && blkDbg.calls === 1 && blkDbg.chips === 46, JSON.stringify(blkDbg));
      await click(".back-bar .btn-back");
      await waitFor(`document.getElementById("tab-live").getAttribute("aria-selected") === "true" && document.querySelector("#live-inspector .deep-big")`, "back to live with inspector intact");
      check("← BACK TO LIVE restores the tape, filters, selection and the open deep panel (6.57×)", (await count("#live-tape .tape-row")) === LIVE_N && (await txt("#live-inspector .deep-big")) === "6.57×" && (await count(`#live-tape .tape-row.selected[data-block="${nd.number}"]`)) === 1);
      // tx → Trace hand-offs
      await click("#live-txstream-list .txsr");
      await waitFor(`document.getElementById("tab-trace").getAttribute("aria-selected") === "true"`, "tx stream row → trace tab");
      const traceInput = await js('document.getElementById("trace-tx").value');
      const loadingTrace = await js('!!document.querySelector("#trace-status .loading-card")');
      await waitFor(`!document.getElementById("trace-result").hidden && document.querySelectorAll("#trace-logs .log-card").length === 2`, "trace result from live tx", 8000);
      const traceCalls = await js("window.__shim.trace.slice()");
      check("clicking a tx stream row opens Trace with that hash, shows the loading card, calls /api/trace?tx=<hash>", traceInput === LIVE_STREAM[0].hash && loadingTrace && traceCalls.length === 1 && traceCalls[0].includes("tx=" + LIVE_STREAM[0].hash) && (await txt("#trace-result .source-badge")).includes("LIVE"), [traceInput, loadingTrace, traceCalls.length].join(" | "));
      check("trace opened from Live links back to the feed, source block and storage pages",
        (await txt('#trace-result .hero-actions [data-action="back-to-live"]')).includes("Live feed") &&
        (await txt('#trace-result .hero-actions [data-action="trace-to-block"][data-block="135619956"]')) === "Replay block" &&
        (await txt('#trace-result .hero-actions [data-action="trace-to-pages"]')) === "Storage pages");
      await click('#trace-result .hero-actions [data-action="back-to-live"]');
      await waitFor(`document.getElementById("tab-live").getAttribute("aria-selected") === "true"`, "trace back to live");
      check("← BACK TO LIVE from Trace keeps the live tape + open inspector", (await count("#live-tape .tape-row")) === LIVE_N && (await count("#live-inspector .deep-panel")) === 1);
      // inspector per-tx TRACE → button
      const txRow2 = await js('document.querySelectorAll("#live-insp-tx tbody tr")[1].dataset.hash');
      await click('#live-insp-tx tbody tr:nth-child(2) .mini-btn');
      await waitFor(`document.getElementById("tab-trace").getAttribute("aria-selected") === "true" && !document.getElementById("trace-result").hidden`, "inspector TRACE → button", 8000);
      check("inspector per-tx TRACE → opens Trace with that tx hash live (row 2 of the selected block's feed txs)", (await js('document.getElementById("trace-tx").value')) === txRow2 && txRow2 === nd.txs[1].hash && (await count('#trace-result [data-action="back-to-live"]')) === 1, [txRow2, nd.txs[1].hash].join(" | "));
      await click('#trace-result .hero-actions [data-action="back-to-live"]');
      await waitFor(`document.getElementById("tab-live").getAttribute("aria-selected") === "true"`, "back to live for filters");
      // filters
      await click('#live-inspector [data-action="live-close-inspector"]');
      const evKind = "Transfer";
      const evBlocks = LIVE_DEMO.blocks.filter((b) => b.events.some((e) => e.kind === evKind));
      const sTop = LIVE_STATS.top_selectors[0];
      const sTopName = sTop.name || sTop.selector;
      const evSelBlocks = evBlocks.filter((b) => b.selectors.some((x) => x.selector === sTop.selector));
      const evSelTxsExp = Math.min(C.LIVE_TX_STREAM_MAX, evBlocks.reduce((s, b) => s + b.txs.filter((t) => t.selector === sTop.selector).length, 0));
      const ndMatches = nd.events.some((e) => e.kind === evKind) && nd.selectors.some((x) => x.selector === sTop.selector);
      const deepAfter = evSelBlocks.filter((b) => b.deep).length + (ndMatches ? 1 : 0);
      await setSelect("#live-filter-event", evKind);
      await sleep(120);
      check("filter EVENT=" + evKind + " → " + evBlocks.length + " of " + LIVE_N + " blocks, title 'Filtered blocks', clear button appears", (await count("#live-tape .tape-row")) === evBlocks.length && (await txt("#live-tape-title")) === "Filtered blocks" && (await txt("#live-tape-count")) === evBlocks.length + " of " + LIVE_N + " blocks" && (await js('document.getElementById("live-filter-clear").hidden')) === false && (await txt("#live-tape-foot")).includes("filtered: event " + evKind), [await count("#live-tape .tape-row"), await txt("#live-tape-count")].join(" | "));
      await click(`#live-selectors .mt-row[data-selector="${sTop.selector}"]`);
      await sleep(120);
      check("+ click top selector → SELECTOR=" + sTop.selector + " (" + sTopName + "): " + evSelBlocks.length + " blocks, " + evSelTxsExp + " txs, every tx row is '" + sTopName + "'", (await js('document.getElementById("live-filter-selector").value')) === sTop.selector && (await count("#live-tape .tape-row")) === evSelBlocks.length && (await count("#live-txstream-list .txsr")) === evSelTxsExp && (await texts("#live-txstream-list .txsr-sel")).every((s) => s === sTopName) && (await txt("#live-tape-foot")).includes("selector " + sTopName), [await count("#live-tape .tape-row"), await count("#live-txstream-list .txsr"), evSelBlocks.length, evSelTxsExp].join(" | "));
      await setSelect("#live-filter-status", "deep");
      await sleep(120);
      check("+ STATUS=deep → " + deepAfter + " blocks (incl. the deep-replayed #" + nd.number + ", all with a parallel badge), tx stream keeps the selector filter", (await count("#live-tape .tape-row")) === deepAfter && (await count("#live-tape .tape-row .tr-deep")) === deepAfter && (await txt("#live-tape-foot")).includes("status deep"), [await count("#live-tape .tape-row"), await count("#live-tape .tape-row .tr-deep"), deepAfter].join(" | "));
      await click("#live-filter-clear");
      await sleep(120);
      check("clear filters → " + LIVE_N + " rows, " + LIVE_STREAM.length + " txs, title restored, selects reset, clear hidden", (await count("#live-tape .tape-row")) === LIVE_N && (await count("#live-txstream-list .txsr")) === LIVE_STREAM.length && (await txt("#live-tape-title")) === "Block stream" && (await js('document.getElementById("live-filter-event").value')) === "" && (await js('document.getElementById("live-filter-status").value')) === "all" && (await js('document.getElementById("live-filter-clear").hidden')) === true);
      // PAR index row → opens that block in the tape; inspector event bar → sets the event filter
      const parTop = await js('document.querySelector("#live-par .par-row").dataset.block');
      await click("#live-par .par-row");
      await sleep(140);
      check("clicking the first PAR index row (deep-replayed #" + nd.number + ") opens that block in the tape inspector", (await txt("#live-inspector .insp-head")).includes("#" + C.fmtInt(Number(parTop))) && (await count(`#live-tape .tape-row.selected[data-block="${parTop}"]`)) === 1, [parTop, await txt("#live-inspector .insp-head")].join(" | "));
      const evX = await js('document.querySelector("#live-inspector .ibar-btn").dataset.event');
      const evXBlocks = LIVE_DEMO.blocks.filter((b) => b.events.some((e) => e.kind === evX)).length;
      await click("#live-inspector .ibar-btn");
      await sleep(140);
      const evPicked = await js('document.getElementById("live-filter-event").value');
      const evAfter = await count("#live-tape .tape-row");
      check("clicking an events-histogram bar in the inspector sets EVENT=" + evX + " and narrows the tape to " + evXBlocks + " blocks", evPicked === evX && (await js('document.getElementById("live-filter-clear").hidden')) === false && evAfter === evXBlocks && (await txt("#live-tape-title")) === "Filtered blocks", [evPicked, evAfter, evXBlocks].join(" | "));
      await click("#live-filter-clear");
      await removeInjected();
    });

    // ==========================================================================================
    await section("6c · live: mocked 1s feed — polling, reconciliation, stale, pause/resume, errors, missing txs", async () => {
      const mock = `(() => {
        const orig = window.fetch.bind(window);
        window.__liveMock = { mode: "A", requests: 0 };
        let demoPromise = null;
        function loadDemo() {
          if (!demoPromise) demoPromise = orig("/data/live-demo.json", { cache: "no-store" }).then((r) => r.json());
          return demoPromise;
        }
        function shift(blocks, from, to) {
          const now = Date.now();
          const src = blocks.slice(from, to);
          const delta = (now - 140) - src[0].ingested_at_ms;
          return src.map((b) => Object.assign({}, b, { ingested_at_ms: b.ingested_at_ms + delta, timestamp: Math.floor((b.ingested_at_ms + delta) / 1000) }));
        }
        window.fetch = async (url, opts) => {
          const u = String(url);
          if (u.includes("/api/live")) {
            window.__liveMock.requests++;
            const m = window.__liveMock.mode;
            const json = (status, body) => new Response(JSON.stringify(body), { status: status, headers: { "Content-Type": "application/json" } });
            if (m === "404") return json(404, { ok: false, error: "live feed not running" });
            if (m === "500") return json(500, { ok: false, error: "ingestor exploded" });
            const demo = await loadDemo();
            const now = Date.now();
            let blocks, meta = { command: "cyte live", source: "live", age_ms: 120, stale: false, binary: "mock" };
            if (m === "B" || m === "stale") blocks = shift(demo.blocks, 0, 14);
            else if (m === "notxs") { blocks = shift(demo.blocks, 0, 6).map((b) => { const c = Object.assign({}, b); delete c.txs; return c; }); }
            else blocks = shift(demo.blocks, 2, 14);
            if (m === "stale") {
              meta = { command: "cyte live", source: "live", age_ms: 9000, stale: true, binary: "mock" };
              blocks = blocks.map((b, i) => i === 0 ? Object.assign({}, b, { ingested_at_ms: now - 9000 }) : b);
            }
            const deep = blocks.filter((b) => b.deep);
            return json(200, { schema: 1, generated_at_ms: now - (meta.age_ms || 120), rpc: demo.rpc, head: blocks[0].number, blocks: blocks, deep_blocks: deep, stats: demo.stats, _meta: meta });
          }
          return orig(url, opts);
        };
      })();`;
      const inj = await send("Page.addScriptToEvaluateOnNewDocument", { source: mock });
      injectedScriptId = inj.identifier;
      await open("/#live");
      const headA = LIVE_DEMO.blocks[2].number;
      const headB = LIVE_DEMO.blocks[0].number;
      const deepA = LIVE_DEMO.blocks.slice(2, 14).filter((b) => b.deep).length;
      await waitFor(`!document.getElementById("live-main").hidden && document.querySelectorAll("#live-tape .tape-row").length === 12 && document.querySelector("#live-pill").dataset.state === "live"`, "mocked live feed A", 12000);
      check("mocked live feed: pill LIVE · BLOOD INGESTOR (state live), nav live dot ON, head #" + headA.toLocaleString("en-US") + ", pause enabled", (await txt("#live-pill")) === "LIVE · BLOOD INGESTOR" && (await js('document.getElementById("nav-live-dot").hidden')) === false && (await txt("#live-head")) === "#" + headA.toLocaleString("en-US") && (await js('document.getElementById("live-pause").disabled')) === false && (await txt("#live-demo-btn")) === "Demo snapshot" && (await txt("#live-note")).includes(LIVE_STATS.window_blocks + "-block window · " + LIVE_STATS.window_s + "s"), [await txt("#live-pill"), await txt("#live-head"), await txt("#live-note")].join(" | "));
      check("live tape foot says auto-refresh 1s; 12 rows, " + deepA + " deep badge(s) from the real capture", (await txt("#live-tape-foot")).includes("auto-refresh 1s while this tab is visible") && (await count("#live-tape .tape-row")) === 12 && (await count("#live-tape .tr-deep")) === deepA, [await count("#live-tape .tr-deep"), deepA].join(" | "));
      const age1 = await txt("#live-tape .tape-row .tr-age");
      await sleep(420);
      const age2 = await txt("#live-tape .tape-row .tr-age");
      check("ages tick in place without a poll (first row age changes: " + age1 + " → " + age2 + ")", age1 !== age2 && /^\d+\.\ds ago$/.test(age2), age1 + " → " + age2);
      // reconciliation: mark an existing row node, switch to feed B (2 new blocks), check prepend + no rebuild
      await js(`document.querySelector('#live-tape .tape-row[data-block="${headA}"]').__keep = 1`);
      const reqBefore = await js("window.__liveMock.requests");
      await js('window.__liveMock.mode = "B"');
      await waitFor(`document.querySelectorAll("#live-tape .tape-row").length === 14 && document.querySelector("#live-tape .tape-row").dataset.block === "${headB}"`, "feed B prepended", 5000);
      await sleep(120);
      const keep = await js(`document.querySelector('#live-tape .tape-row[data-block="${headA}"]').__keep === 1`);
      const reqAfter = await js("window.__liveMock.requests");
      check("poll prepends 2 new blocks (#" + headB.toLocaleString("en-US") + ", #135,706,773) and keeps existing row DOM nodes (no rebuild)", (await count("#live-tape .tape-row")) === 14 && (await txt("#live-head")) === "#" + headB.toLocaleString("en-US") && keep === true && reqAfter > reqBefore, [keep, reqBefore, reqAfter].join(" | "));
      check("new rows carry the .arrive animation class (2), older rows do not", (await count("#live-tape .tape-row.arrive")) === 2 && (await js(`document.querySelector('#live-tape .tape-row[data-block="${headA}"]').classList.contains("arrive")`)) === false);
      // stale
      await js('window.__liveMock.mode = "stale"');
      await waitFor(`document.getElementById("live-pill").dataset.state === "stale"`, "stale state", 5000);
      check("STALE (_meta.stale): pill STALE · INGESTOR LAGGING, nav dot hidden, rows stay (14), .live-stop amber state", (await txt("#live-pill")) === "STALE · INGESTOR LAGGING" && (await js('document.getElementById("nav-live-dot").hidden')) === true && (await count("#live-tape .tape-row")) === 14 && (await js('document.getElementById("live-stop").dataset.state')) === "stale");
      await js('window.__liveMock.mode = "B"');
      await waitFor(`document.getElementById("live-pill").dataset.state === "live"`, "back to live state", 5000);
      check("feed recovers → pill back to LIVE, nav dot back on", (await txt("#live-pill")) === "LIVE · BLOOD INGESTOR" && (await js('document.getElementById("nav-live-dot").hidden')) === false);
      // transient 500: keep last good feed, no crash / no offline poster
      await js('window.__liveMock.mode = "500"');
      await sleep(1500);
      const fiveState = await js('({ rows: document.querySelectorAll("#live-tape .tape-row").length, mainHidden: document.getElementById("live-main").hidden, posters: document.querySelectorAll("#live-poster").length, pill: document.getElementById("live-pill").dataset.state, req: window.__liveMock.requests })');
      check("transient 500 from /api/live keeps the last good tape (14 rows) and never shows the offline poster", fiveState.rows === 14 && fiveState.mainHidden === false && fiveState.posters === 0 && ["live", "stale"].includes(fiveState.pill), JSON.stringify(fiveState));
      await js('window.__liveMock.mode = "B"');
      await sleep(1400);
      // pause / resume
      await click("#live-pause");
      await sleep(150);
      const pausedState = await js('({ s: document.getElementById("live-pill").dataset.state, t: document.getElementById("live-pill-text").textContent, a: document.getElementById("live-pause").getAttribute("aria-pressed"), l: document.getElementById("live-pause-text").textContent, p: document.getElementById("live-paused-pill").hidden })');
      const reqPaused = await js("window.__liveMock.requests");
      const frozen1 = await txt("#live-tape .tape-row .tr-age");
      await sleep(1500);
      const reqPaused2 = await js("window.__liveMock.requests");
      const frozen2 = await txt("#live-tape .tape-row .tr-age");
      check("pause: pill PAUSED · FEED FROZEN, button Resume (aria-pressed), PAUSED pill in the tape head, no polls for 1.5 s, ages frozen", pausedState.s === "paused" && pausedState.t === "PAUSED · FEED FROZEN" && pausedState.a === "true" && pausedState.l === "Resume" && pausedState.p === false && reqPaused2 === reqPaused && frozen1 === frozen2, JSON.stringify({ pausedState, reqPaused, reqPaused2, frozen1, frozen2 }));
      await click("#live-pause");
      await waitFor(`document.getElementById("live-pill").dataset.state === "live" && window.__liveMock.requests > ${reqPaused2}`, "resume polling", 4000);
      check("resume: polling restarts immediately, pill LIVE, pause button back to Pause", (await js("window.__liveMock.requests")) > reqPaused2 && (await txt("#live-pause-text")) === "Pause" && (await js('document.getElementById("live-paused-pill").hidden')) === true);
      // feed disappears (404) → offline poster; TRY AGAIN recovers
      await js('window.__liveMock.mode = "404"');
      await waitFor(`document.querySelector("#live-poster .lp-title") && document.getElementById("live-main").hidden`, "offline after 404", 5000);
      check("ingestor dies (404) → offline poster replaces the grid, pill OFFLINE · NO INGESTOR, nav dot hidden", (await txt("#live-pill")) === "OFFLINE · NO INGESTOR" && (await js('document.getElementById("nav-live-dot").hidden')) === true && (await js('document.getElementById("live-pause").disabled')) === true);
      await js('window.__liveMock.mode = "B"');
      await click('#live-poster [data-action="live-retry"]');
      await waitFor(`!document.getElementById("live-main").hidden && document.querySelectorAll("#live-tape .tape-row").length === 14 && document.getElementById("live-pill").dataset.state === "live"`, "TRY AGAIN recovers live", 6000);
      check("TRY AGAIN after the ingestor returns → live grid restored (14 rows, LIVE pill)", (await count("#live-tape .tape-row")) === 14 && (await txt("#live-pill")) === "LIVE · BLOOD INGESTOR");
      // older feed without txs[] → graceful fallback
      await js('window.__liveMock.mode = "notxs"');
      await waitFor(`document.getElementById("live-txstream-empty") && document.querySelectorAll("#live-tape .tape-row").length === 6`, "feed without txs", 5000);
      check("feed without txs[]: tape still renders (6 rows), tx panel shows an honest fallback + foot 'no per-tx data'", (await count("#live-txstream-list")) === 0 && (await txt("#live-txstream-empty")).includes("no txs[] array") && (await txt("#live-txstream-foot")) === "no per-tx data in this feed — summaries only" && (await txt("#live-txpanel .rail-count")) === "0");
      const notxsEvIdx = LIVE_DEMO.blocks.slice(0, 6).findIndex((b) => b.events.length > 0);
      const notxsEvCount = notxsEvIdx >= 0 ? LIVE_DEMO.blocks[notxsEvIdx].events.length : 0;
      await js(`document.querySelectorAll("#live-tape .tape-row")[${notxsEvIdx >= 0 ? notxsEvIdx : 0}].click()`);
      await waitFor(`document.querySelector("#live-inspector .insp-missing")`, "inspector without txs");
      check("inspector on a tx-less block: summary + events + selectors still render, tx block shows the honest missing-txs note (no error)", (await txt("#live-inspector .insp-missing")).includes("No per-tx rows in this feed.") && (await count("#live-insp-tx")) === 0 && (await count("#live-inspector .insp-stats .is-cell")) === 6 && (await count("#live-inspector .ibar-btn")) === notxsEvCount, [await count("#live-inspector .ibar-btn"), notxsEvCount].join(" | "));
      await press("Escape");
      await removeInjected();
      const liveResp = await fetch(baseUrl + "/api/live");
      if (liveResp.status === 404) {
        await open("/#live");
        await waitFor(`document.querySelector("#live-poster .lp-title")`, "real offline state after mocks");
        check("after removing the mock: a real 404 /api/live shows the offline poster again", (await txt("#live-pill")) === "OFFLINE · NO INGESTOR" && (await count("#live-tape .tape-row")) === 0);
      }
    });

    // ==========================================================================================
    await section("6d · bloodwork: wasm offline scan, API static, tx + address (shimmed + live), errors, deep links, Trace hand-off", async () => {
      const bwProbe = await fetch(baseUrl + "/api/bloodwork?code=0x3260013b506000545060c8545000");
      const hasBwStatic = bwProbe.status === 200;
      const hasBwLive = hasBwStatic && !OFFLINE;
      const hasWasm = await js('!!(window.MonocyteWasm && window.MonocyteWasm.hasExport && window.MonocyteWasm.hasExport("monad_bloodwork_json"))');
      const S = BW_SAMPLES;
      if (!hasWasm && !hasBwStatic) {
        check("bloodwork: wasm export or /api/bloodwork is available for bytecode scans", false, "neither the wasm export nor /api/bloodwork?code= returned 200");
        return;
      }
      await open("/#bloodwork");
      await waitFor(`document.getElementById("tab-bloodwork").getAttribute("aria-selected") === "true"`, "bloodwork tab");
      check("bloodwork hero + console: title, 6 preset chips, 3 modes, spec select visible, rpc hidden, engine indicator names the live engine", (await js("document.title")) === "Bloodwork — Monocyte" && (await txt(".display-bw")) === "Bloodwork" && (await count("#bw-presets .chip")) === 6 && (await count("#bw-mode .seg-btn")) === 3 && (await count('#bw-mode .seg-btn.active[data-bw-mode="code"]')) === 1 && (await js('document.getElementById("bw-spec-field").hidden')) === false && (await js('document.getElementById("bw-rpc-field").hidden')) === true && (await js('document.getElementById("bw-engine").dataset.engine')) === (hasWasm ? "wasm" : "server") && (await txt("#bw-engine")).includes(hasWasm ? "OFFLINE WASM" : "/api/bloodwork"), await txt("#bw-engine"));
      check("bloodwork presets list the real reference cases with their scores", (await txt("#bw-presets")).includes("EOA checks + ORIGIN") && (await txt("#bw-presets")).includes("score 85") && (await txt("#bw-presets")).includes("3-page static storage") && (await txt("#bw-presets")).includes("BLEED") && (await txt("#bw-presets")).includes("USDC tx") && (await txt("#bw-presets")).includes("score 65") && (await txt("#bw-presets")).includes("USDC contract") && (await txt("#bw-presets")).includes("score 80"));
      await click('#bw-mode [data-bw-mode="tx"]');
      check("mode TX: input placeholder/label switch, spec hidden, rpc field shown, engine LIVE SERVER", (await js('document.getElementById("bw-input").placeholder')).includes("transaction hash") && (await txt("#bw-input-label")) === "Transaction hash" && (await js('document.getElementById("bw-spec-field").hidden')) === true && (await js('document.getElementById("bw-rpc-field").hidden')) === false && (await txt("#bw-engine")) === "engine · LIVE SERVER");
      await click('#bw-mode [data-bw-mode="address"]');
      check("mode ADDRESS: placeholder + label switch", (await js('document.getElementById("bw-input").placeholder')).includes("contract address") && (await txt("#bw-input-label")) === "Contract address");
      await click('#bw-mode [data-bw-mode="code"]');

      // --- bytecode scan: wasm offline (preferred) or API -------------------------------------
      await click('#bw-presets [data-preset="eoa"]');
      await waitFor(`!document.getElementById("bw-result").hidden && document.querySelectorAll("#bw-result .bw-case").length === 3`, "bloodwork eoa result", 12000);
      const expectedEngine = hasWasm ? "wasm" : "server";
      check("EOA preset → score 85/100, BRUISED, 0 bleed / 3 warn / 0 info, 3 warn cases only, engine " + (hasWasm ? "OFFLINE WASM (no network)" : "server"), (await txt("#bw-result .bw-score-num")) === "85" && (await txt("#bw-result .bw-score-den")) === "/100" && (await txt("#bw-result .bw-verdict-word")) === "BRUISED" && (await count("#bw-result .bw-case.bleed")) === 0 && (await count("#bw-result .bw-case.warn")) === 3 && (await count("#bw-result .bw-case.info")) === 0 && (await count("#bw-result .bw-group")) === 1 && (await txt("#bw-result .bw-engine")).includes(hasWasm ? "OFFLINE WASM · monad_bloodwork_json · zero network" : "LIVE SERVER · /api/bloodwork") && (await js('document.getElementById("bw-engine").dataset.engine')) === expectedEngine, [await txt("#bw-result .bw-score-num"), await txt("#bw-result .bw-verdict-word"), await txt("#bw-result .bw-engine")].join(" | "));
      check("EOA cases: ids + CASE numbers 01–03 + full detail/fix/evidence rendered (not truncated)", JSON.stringify(await texts("#bw-result .bw-id")) === JSON.stringify(["extcodesize-eoa-check", "origin-auth", "page-hostile-static-storage"]) && JSON.stringify(await texts("#bw-result .bw-case-n")) === JSON.stringify(["CASE 01", "CASE 02", "CASE 03"]) && (await txt('#bw-result .bw-case[data-finding="extcodesize-eoa-check"] .bw-case-detail')).includes("EIP-7702-delegated EOA carries 23-byte code") && (await txt('#bw-result .bw-case[data-finding="extcodesize-eoa-check"] .bw-evidence')).includes("EXTCODESIZE x1 at pc 3; EXTCODEHASH x0") && (await txt('#bw-result .bw-case[data-finding="origin-auth"] .bw-fix')).includes("Authenticate with msg.sender (CALLER)"));
      check("EOA stats strip: 9 cells (bytes 14, opcodes 11, jumpdests 0, metadata 0, slots 2, pages 2, min 1, surplus 1, est. 8,100)", JSON.stringify(await texts("#bw-result .bw-stats-strip .v")) === JSON.stringify(["14", "11", "0", "0", "2", "2", "1", "1", "8,100"]) && (await count("#bw-result .bw-stats-strip .cell")) === 9, JSON.stringify(await texts("#bw-result .bw-stats-strip .v")));
      check("deep link updated to #bloodwork?code=0x3260013b506000545060c8545000 + preset chip active + heuristic note present", (await js("location.hash")) === "#bloodwork?code=0x3260013b506000545060c8545000" && (await count('#bw-presets .chip.active[data-preset="eoa"]')) === 1 && (await txt("#bw-result .bw-note")).includes("14 static rules + 1 dynamic rule") && (await txt("#bw-result .bw-summary")).includes("0 bleed, 3 warn, 0 info; score 85/100 (monad)"));
      check("Ultrafuzz opens the official project with no referrer or input parameters", await js(`(() => {
        const a = document.querySelector(".bw-audit a");
        return a.href === "https://github.com/monad-developers/ultrafuzz" && a.target === "_blank" &&
          a.relList.contains("noopener") && a.relList.contains("noreferrer") && a.referrerPolicy === "no-referrer";
      })()`));
      check("Bloodwork explains the 15 point warning deduction", (await txt("#bw-result .bw-formula")).includes("100 − 15 (3 warn) = 85"));
      await click("#bw-compact");
      check("compact view keeps all case titles and collapses technical detail", await js('document.querySelectorAll(".bw-case-detail[hidden]").length===3 && document.querySelectorAll(".bw-case-title").length===3'));
      await click("#bw-result .bw-case-toggle");
      check("one finding can be expanded", (await count(".bw-case-detail[hidden]"))===2 && (await count(".bw-fix[hidden]"))===2);
      await click("#bw-pin");
      check("a pinned report is visible while editing the next input", !(await js('document.getElementById("bw-comparison").hidden')) && (await txt(".bw-baseline")).includes("85/100"));
      await click('#bw-presets [data-preset="bleed"]');
      await waitFor(`document.querySelector("#bw-result .bw-case.bleed") && document.getElementById("bw-result").textContent.includes("BLEEDING")`, "bloodwork bleed result");
      check("3-page static storage → score 85/100, BLEEDING, 1 bleed / 0 warn / 0 info, evidence est_saving_gas=16200, surplus cell red 2", (await txt("#bw-result .bw-verdict-word")) === "BLEEDING" && (await txt("#bw-result .bw-verdict")).includes("Check each Bleed finding against your actual execution path") && (await count("#bw-result .bw-case.bleed")) === 1 && (await js('document.querySelector("#bw-result .bw-case.bleed").dataset.finding')) === "page-hostile-static-storage" && (await txt("#bw-result .bw-case.bleed .bw-evidence")).includes("est_saving_gas=16200") && (await txt("#bw-result .bw-case.bleed .bw-case-detail")).includes("3 distinct static slots across 3 MIP-8 pages") && (await txt("#bw-result .bw-stats-strip .cell:nth-child(8) .v")) === "2" && (await count("#bw-result .bw-stats-strip .bw-bad")) === 1 && (await js("location.hash")) === "#bloodwork?code=0x60005450608054506101005450");
      check("comparison reports new and absent rules against pinned baseline", (await txt(".bw-deltas")).includes("85 → 85") && (await txt(".bw-deltas")).includes("BRUISED → BLEEDING") && (await txt(".bw-changes summary")).includes("2 absent"));
      await click(".bw-changes summary");
      check("baseline lists individual rule IDs", (await txt(".bw-diff-grid")).includes("origin-auth"));
      const outputs = await js(`(async () => {
        const old = HTMLAnchorElement.prototype.click;
        const files = [];
        HTMLAnchorElement.prototype.click = function() {
          if (this.download) files.push([this.download, this.href]); else old.call(this);
        };
        try {
          const selector = document.querySelector("#bw-export");
          for (const format of ["md","json"]) {
            selector.value = format;
            selector.dispatchEvent(new Event("change", {bubbles:true}));
          }
          return await Promise.all(files.map(async ([name,url]) => [name,await (await fetch(url)).text()]));
        } finally { HTMLAnchorElement.prototype.click = old; }
      })()`);
      const exported = JSON.parse(outputs[1][1]);
      check("both exports include complete report and comparison", outputs[0][0].endsWith(".md") && outputs[0][1].includes("## Compared with scan") &&
        outputs[1][0].endsWith(".json") && exported.score===85 && exported.findings.length===1 && exported.comparison.absent.length===2 && !outputs[1][1].includes("60005450608054506101005450"));
      await setViewport(390,844);
      await noOverflow("Bloodwork comparison",390);
      await setViewport(1440,900);
      await setSelect("#bw-spec", "cancun");
      check("editing resets the comparison while preserving its baseline", (await count(".bw-changes"))===0 && (await count(".bw-baseline"))===1);
      await click("#bw-unpin");
      check("unpin removes the local baseline", await js('document.getElementById("bw-comparison").hidden'));
      await setInput("#bw-input", "0x60011e00");
      await click("#bw-submit");
      await waitFor(`document.getElementById("bw-result").textContent.includes("clz-non-portable") && document.querySelector("#bw-result .bw-score-num").textContent === "98"`, "bloodwork clz cancun result");
      check("manual scan 0x60011e00 on cancun → 98/100, CLEAN, 2 info cases (clz-non-portable, invalid-opcode), deep link carries spec=cancun", (await txt("#bw-result .bw-score-num")) === "98" && (await txt("#bw-result .bw-verdict-word")) === "CLEAN" && (await count("#bw-result .bw-case.info")) === 2 && JSON.stringify(await texts("#bw-result .bw-id")) === JSON.stringify(["clz-non-portable", "invalid-opcode"]) && (await txt("#bw-result .bw-group .bw-gsev")) === "INFO" && (await js("location.hash")) === "#bloodwork?code=0x60011e00&spec=cancun", await js("location.hash"));
      await setSelect("#bw-spec", "monad");
      await setInput("#bw-input", "0x");
      await click("#bw-submit");
      await waitFor(`document.getElementById("bw-clean")`, "bloodwork empty result");
      check("empty runtime 0x → 100/100, CLEAN, 'Nothing to bleed.' panel, zero cases", (await txt("#bw-result .bw-score-num")) === "100" && (await txt("#bw-clean .bw-clean-title")) === "Nothing to bleed." && (await count("#bw-result .bw-case")) === 0 && (await txt("#bw-clean")).includes("Zero Bleed, Warn or Info findings"));
      await setInput("#bw-input", "0x123");
      await click("#bw-submit");
      await waitFor(`document.querySelector("#bw-status .error-card")`, "bloodwork invalid bytecode");
      check("invalid bytecode 0x123 → 'Invalid bytecode' error card (even hex), Retry + 6 preset chips, result hidden, previous hash removed", (await txt("#bw-status .state-title")) === "Invalid bytecode" && (await txt("#bw-status .error-msg")).includes("even number") && (await count('#bw-status [data-action="bw-retry"]')) === 1 && (await count("#bw-status .chip")) === 6 && (await js('document.getElementById("bw-result").hidden')) === true && (await js("location.hash")) === "#bloodwork");
      await click('#bw-status [data-action="bw-preset"][data-preset="eoa"]');
      await waitFor(`!document.getElementById("bw-result").hidden && !document.querySelector("#bw-status .error-card") && document.querySelectorAll("#bw-result .bw-case").length === 3`, "recover from validation error via preset chip");
      check("preset chip inside the error card recovers the scan (EOA, 3 cases, error cleared)", (await count("#bw-status .error-card")) === 0 && (await txt("#bw-result .bw-score-num")) === "85");
      await click('#bw-result [data-action="bw-copy-link"]');
      await sleep(140);
      const copyToast = await txt("#toast");
      check("COPY LINK shows the copy toast for the deep link", ((copyToast.startsWith("Copied") && copyToast.includes("c8545000")) || copyToast.includes("Copy failed")) && (await js('document.getElementById("toast").classList.contains("show")')), copyToast);
      await click('#bw-result [data-action="bw-clear"]');
      await sleep(80);
      check("CLEAR hides the result, resets the hash to #bloodwork and un-highlights presets", (await js('document.getElementById("bw-result").hidden')) === true && (await js("location.hash")) === "#bloodwork" && (await count("#bw-presets .chip.active")) === 0);

      // --- deep link cold load (cancun CLZ) ----------------------------------------------------
      await open("/#bloodwork?code=0x60011e00&spec=cancun");
      await waitFor(`!document.getElementById("bw-result").hidden && document.getElementById("bw-result").textContent.includes("clz-non-portable")`, "bloodwork deep link clz", 12000);
      check("deep link cold load #bloodwork?code=0x60011e00&spec=cancun fills the form (input, cancun spec) and renders 98 CLEAN", (await js('document.getElementById("bw-input").value')) === "0x60011e00" && (await js('document.getElementById("bw-spec").value')) === "cancun" && (await txt("#bw-result .bw-score-num")) === "98" && (await count("#bw-result .bw-case.info")) === 2);
      await open("/#bloodwork?code=0x123");
      await waitFor(`document.querySelector("#bw-status .error-card")`, "deep link invalid code");
      check("deep link with bad hex (#bloodwork?code=0x123) → clean 'Invalid bytecode' card instead of a crash", (await txt("#bw-status .state-title")) === "Invalid bytecode" && (await count("#bw-status .chip")) === 6);

      // --- static bytecode via the API (hide the wasm export → server path) --------------------
      if (hasBwStatic) {
        await open("/#bloodwork");
        await js('window.MONOCYTE_WASM.exports = window.MONOCYTE_WASM.exports.filter(function (e) { return e !== "monad_bloodwork_json"; })');
        await click('#bw-mode [data-bw-mode="tx"]');
        await click('#bw-mode [data-bw-mode="code"]');
        check("without the wasm export the engine indicator falls back to /api/bloodwork", (await js('document.getElementById("bw-engine").dataset.engine')) === "server" && (await txt("#bw-engine")) === "engine · /api/bloodwork" && (await txt("#bw-engine-note")).includes("offline wasm scanner not embedded"));
        await click('#bw-presets [data-preset="eoa"]');
        await waitFor(`!document.getElementById("bw-result").hidden && document.querySelectorAll("#bw-result .bw-case").length === 3`, "bloodwork eoa via API", 12000);
        check("static scan via API (/api/bloodwork?code=…): same report (85, 3 warn) + engine line names LIVE SERVER", (await txt("#bw-result .bw-score-num")) === "85" && (await txt("#bw-result .bw-engine")).includes("LIVE SERVER · /api/bloodwork") && (await txt("#bw-result .bw-summary")).includes("score 85/100"));
      } else {
        check("static scan via API (/api/bloodwork?code=…)", false, "server has no /api/bloodwork");
      }

      // --- offline wasm scan with the API blocked (fetch shim) --------------------------------
      if (hasWasm) {
        const blockShim = `(() => {
          const orig = window.fetch.bind(window);
          window.__bwBlocked = 0;
          window.fetch = async (url, opts) => {
            const u = String(url);
            if (u.includes("/api/bloodwork")) { window.__bwBlocked++; return new Response(JSON.stringify({ ok: false, error: "blocked by test shim" }), { status: 503, headers: { "Content-Type": "application/json" } }); }
            return orig(url, opts);
          };
        })();`;
        const injBlk = await send("Page.addScriptToEvaluateOnNewDocument", { source: blockShim });
        injectedScriptId = injBlk.identifier;
        await open("/#bloodwork?code=0x60005450608054506101005450");
        await waitFor(`!document.getElementById("bw-result").hidden && document.querySelector("#bw-result .bw-case.bleed")`, "bloodwork offline wasm scan with API blocked", 12000);
        check("OFFLINE WASM scan: with /api/bloodwork blocked (503) the bytecode scan still renders the BLEED report purely in wasm, 0 API requests", (await txt("#bw-result .bw-score-num")) === "85" && (await txt("#bw-result .bw-verdict-word")) === "BLEEDING" && (await txt("#bw-result .bw-engine")).includes("OFFLINE WASM · monad_bloodwork_json · zero network") && (await js("window.__bwBlocked")) === 0, [await txt("#bw-result .bw-verdict-word"), await js("window.__bwBlocked")].join(" | "));
        await removeInjected();
      }

      // --- tx + address: deterministic shimmed pass (samples) + OPEN TRACE + Trace→Bloodwork ----
      const txShim = `(() => {
        const orig = window.fetch.bind(window);
        window.__bwShim = { calls: [] };
        let samplesPromise = null;
        const samples = () => { if (!samplesPromise) samplesPromise = orig("/data/bloodwork-samples.json", { cache: "no-store" }).then((r) => r.json()).then((j) => j.samples); return samplesPromise; };
        const json = (status, body) => new Response(JSON.stringify(body), { status: status, headers: { "Content-Type": "application/json" } });
        window.fetch = async (url, opts) => {
          const u = String(url);
          if (u.includes("/api/bloodwork")) {
            window.__bwShim.calls.push(u);
            const SMP = await samples();
            if (u.includes("address=0x" + "00".repeat(20))) return json(404, { ok:false, reason:"no_code", error:"No deployed code at this address" });
            if (u.includes("address=0x" + "11".repeat(20))) return json(200, SMP.empty.report);
            if (u.includes("address=0x" + "aa".repeat(20))) {
              // Deliberately ignore the abort signal to exercise the request identity check.
              window.__bwShim.signal = opts.signal;
              await new Promise(resolve => { window.__bwShim.release = resolve; });
              if (window.__bwShim.rejectLate) return json(502, {ok:false,error:"late error"});
            }
            if (u.includes("tx=0x" + "de".repeat(32))) return json(502, { ok: false, command: "bloodwork", error: "shim: simulated RPC failure (upstream 502)" });
            if (u.includes("tx=")) return json(200, JSON.parse(JSON.stringify(SMP.usdc_tx.report)));
            if (u.includes("address=")) return json(200, JSON.parse(JSON.stringify(SMP.usdc_addr.report)));
            if (u.includes("code=")) return json(200, JSON.parse(JSON.stringify(SMP.eoa.report)));
            return json(400, { ok: false, error: "shim: no mode" });
          }
          if (u.includes("/api/trace?")) {
            await new Promise((r) => setTimeout(r, 150));
            const j = await (await orig("/data/trace-usdc.json", { cache: "no-store" })).json();
            return json(200, j);
          }
          return orig(url, opts);
        };
      })();`;
      const injTx = await send("Page.addScriptToEvaluateOnNewDocument", { source: txShim });
      injectedScriptId = injTx.identifier;
      await open("/#bloodwork?code=" + BW_ADDR + "&spec=frontier");
      const ui = id => js('document.getElementById("' + id + '").hidden');
      const addressMode = '#bw-mode [data-bw-mode="address"]';
      const codeMode = '#bw-mode [data-bw-mode="code"]';
      check("ambiguous bytecode link pauses at the address prompt", !(await ui("bw-choice")) && (await ui("bw-result")) && (await txt("#bw-switch")) === "Use Address" && (await js("window.__bwShim.calls.length")) === 0);
      await click("#bw-submit");
      check("submitting ambiguous hex requests a choice without running a scan", (await ui("bw-result")) && (await js('document.activeElement.id')) === "bw-switch");
      await click("#bw-switch");
      check("address suggestion preserves input, resets spec to Monad and waits for submit", (await js('document.querySelector("#bw-mode .active").dataset.bwMode')) === "address" && (await js('document.getElementById("bw-spec").value')) === "monad" && (await js('document.getElementById("bw-input").value')) === BW_ADDR && (await js("window.__bwShim.calls.length")) === 0);
      await click("#bw-submit");
      await waitFor('document.querySelector("#bw-result .bw-score-num")', "address via suggestion");
      check("address request uses address mode and renders the code length", (await txt("#bw-result .pill-row")).includes("1,798 bytes") && (await js("location.hash")) === "#bloodwork?address=" + BW_ADDR);
      await click(codeMode);
      await setInput("#bw-input", "0x" + "00".repeat(20));
      await click("#bw-use-raw");
      await waitFor('document.querySelector("#bw-result .bw-score-num")', "explicit 20-byte program");
      check("legitimate 20-byte program can be scanned intentionally", (await txt("#bw-result .pill-row")).includes("20 bytes") && (await js("location.hash")).startsWith("#bloodwork?code="));
      await setInput("#bw-input", BW_TX);
      check("32-byte hash offers transaction mode and invalidates the previous report", !(await ui("bw-choice")) && (await txt("#bw-switch")) === "Use Transaction" && (await ui("bw-result")) && (await js("location.hash")) === "#bloodwork");
      await click("#bw-switch");
      check("switching to transaction leaves input intact", await js('document.querySelector("#bw-mode .active").dataset.bwMode==="tx" && document.getElementById("bw-input").value==="' + BW_TX + '"'));
      await setViewport(390,844);
      await click(codeMode);
      await noOverflow("Bloodwork input choice",390);
      await click(addressMode);
      for (const prefix of ["00","11"]) {
        await setInput("#bw-input", "0x" + prefix.repeat(20));
        await click("#bw-submit");
        await waitFor('document.querySelector(".bw-no-code")', "no-code state " + prefix);
        check("no deployed code → no score (" + (prefix === "00" ? "404" : "older server") + ")", (await ui("bw-result")) && (await count("#bw-result .bw-score-num")) === 0 && (await txt(".bw-no-code")).includes("No score"));
      }
      await noOverflow("Bloodwork empty address",390);
      await setViewport(1440,900);
      const slow = "0x" + "aa".repeat(20);
      for (const lateError of [false,true]) {
        await js("window.__bwShim.release = null; window.__bwShim.rejectLate = " + lateError);
        await setInput("#bw-input", slow);
        await click("#bw-submit");
        await waitFor("window.__bwShim.release", "first request held");
        await setInput("#bw-input", BW_ADDR);
        await click("#bw-submit");
        await waitFor('document.querySelector("#bw-result .bw-score-num")', "replacement result");
        await js("window.__bwShim.release()");
        await sleep(100);
        check("superseded " + (lateError ? "error" : "success") + " cannot replace the current report or link", (await js("window.__bwShim.signal.aborted")) && (await js("location.hash")) === "#bloodwork?address=" + BW_ADDR && (await txt("#bw-result .pill-row")).includes("ADDRESS 0x7547…b603") && (await count("#bw-status .error-card")) === 0);
      }
      await js('window.__bwShim.release=null; window.__bwShim.rejectLate=false; location.hash="bloodwork?address="+"' + slow + '"');
      await waitFor("window.__bwShim.release", "same-tab deep link");
      await click("#bw-status .bw-cancel");
      await js("window.__bwShim.release()");
      await sleep(100);
      check("cancelling a same-tab deep link keeps both report and status clear", (await ui("bw-result")) && !(await txt("#bw-status")) && (await js("location.hash")) === "#bloodwork");
      await open("/#bloodwork?tx=" + BW_TX);
      await waitFor(`!document.getElementById("bw-result").hidden && document.querySelectorAll("#bw-result .bw-case").length === 5`, "bloodwork tx (shimmed)", 12000);
      check("TX deep link (shimmed samples) → 65/100, BLEEDING, 1 bleed + 4 warn grouped, 5 case files, TX mode active, input prefilled", (await txt("#bw-result .bw-score-num")) === "65" && (await txt("#bw-result .bw-verdict-word")) === "BLEEDING" && JSON.stringify(await texts("#bw-result .bw-group .bw-gsev")) === JSON.stringify(["BLEED", "WARN"]) && (await count("#bw-result .bw-case.bleed")) === 1 && (await count("#bw-result .bw-case.warn")) === 4 && (await count('#bw-mode .seg-btn.active[data-bw-mode="tx"]')) === 1 && (await js('document.getElementById("bw-input").value')) === BW_TX && (await js('document.getElementById("bw-spec-field").hidden')) === true && (await js('document.getElementById("bw-rpc-field").hidden')) === false);
      check("USDC tx bleed case: page-hostile-traced-storage, 7 slots / 6 pages / 40,500 saving, evidence + fix rendered; REPLAY MATCH + GAS 144,985 · RECEIPT 147,303 pills; OPEN TRACE button", (await txt("#bw-result .bw-case.bleed .bw-id")) === "page-hostile-traced-storage" && (await txt("#bw-result .bw-case.bleed .bw-evidence")).includes("saving_gas=40500") && (await txt("#bw-result .bw-case.bleed .bw-case-detail")).includes("7 distinct slots across 6 MIP-8 pages") && (await txt("#bw-result .pill-row")).includes("REPLAY MATCH") && (await txt("#bw-result .pill-row")).includes("GAS 144,985 · RECEIPT 147,303") && (await count('#bw-result [data-action="bw-open-trace"]')) === 1 && (await txt("#bw-result .bw-actions")).includes("OPEN TRACE") && (await js("location.hash")) === "#bloodwork?tx=" + BW_TX);
      await click('#bw-result [data-bw-filter="bleed"]');
      check("severity filter hides only other groups", (await count(".bw-group[hidden]"))===1 && (await count(".bw-group:not([hidden]) .bw-case.bleed"))===1);
      await click('#bw-result [data-bw-filter="all"]');
      check("all findings restores entire report", (await count(".bw-group:not([hidden]) .bw-case"))===5);
      await click('#bw-result [data-action="bw-open-trace"]');
      const bwTraceLoading = await js('!!document.querySelector("#trace-status .loading-card")');
      await waitFor(`document.getElementById("tab-trace").getAttribute("aria-selected") === "true"`, "bloodwork OPEN TRACE → trace tab");
      await waitFor(`!document.getElementById("trace-result").hidden && document.querySelectorAll("#trace-logs .log-card").length === 2`, "trace after OPEN TRACE", 8000);
      check("OPEN TRACE → Trace tab loads the tx (loading card → result) and its hero offers Bloodwork", bwTraceLoading && (await js('document.getElementById("trace-tx").value')) === BW_TX && (await txt('#trace-result .hero-actions [data-action="trace-to-bloodwork"]')) === "Bloodwork" && (await count('#trace-result [data-action="trace-to-bloodwork"]')) === 1 && (await count('#trace-result [data-action="back-to-live"]')) === 0);
      const callsBefore = await js("window.__bwShim.calls.length");
      await click('#trace-result [data-action="trace-to-bloodwork"]');
      await waitFor(`document.getElementById("tab-bloodwork").getAttribute("aria-selected") === "true" && !document.getElementById("bw-result").hidden && document.querySelectorAll("#bw-result .bw-case").length === 5 && window.__bwShim.calls.length === ${callsBefore + 1}`, "Trace → Bloodwork hand-off", 10000);
      check("Trace 'RUN BLOODWORK ON THIS TX →' switches to Bloodwork in TX mode and scans that tx (5 cases, 65)", (await txt("#bw-result .bw-score-num")) === "65" && (await count('#bw-mode .seg-btn.active[data-bw-mode="tx"]')) === 1 && (await js('document.getElementById("bw-input").value')) === BW_TX && (await txt("#bw-result .bw-engine")).includes("LIVE SERVER · /api/bloodwork"));
      await open("/#bloodwork?address=" + BW_ADDR);
      await waitFor(`!document.getElementById("bw-result").hidden && document.querySelectorAll("#bw-result .bw-case").length === 4`, "bloodwork address (shimmed)", 12000);
      check("ADDRESS deep link (shimmed samples) → 80/100, BRUISED, 0 bleed / 4 warn, ADDRESS + CODE 1,798 bytes pills, mode ADDRESS active", (await txt("#bw-result .bw-score-num")) === "80" && (await txt("#bw-result .bw-verdict-word")) === "BRUISED" && (await count("#bw-result .bw-case.warn")) === 4 && (await count("#bw-result .bw-case.bleed")) === 0 && (await txt("#bw-result .pill-row")).includes("ADDRESS 0x7547…b603") && (await txt("#bw-result .pill-row")).includes("CODE 1,798 bytes") && (await count('#bw-mode .seg-btn.active[data-bw-mode="address"]')) === 1 && (await js('document.getElementById("bw-input").value')) === BW_ADDR && (await count('#bw-result [data-action="bw-open-trace"]')) === 0);
      await setInput("#bw-rpc", "https://example.invalid/private-test-token");
      await click("#bw-submit");
      await waitFor('!document.getElementById("bw-result").hidden', "custom provider report");
      check("custom RPC settings stay out of local links", (await js("location.hash")) === "#bloodwork" && (await count('#bw-result [data-action="bw-copy-link"]')) === 0);
      await open("/#bloodwork?tx=0x" + "de".repeat(32));
      await waitFor(`document.querySelector("#bw-status .error-card")`, "bloodwork tx 502 error card", 10000);
      check("tx scan 502 → 'Transaction scan failed' error card with the server message + Retry + preset chips, result hidden", (await txt("#bw-status .state-title")) === "Transaction scan failed" && (await txt("#bw-status .error-msg")).includes("simulated RPC failure") && (await count('#bw-status [data-action="bw-retry"]')) === 1 && (await count("#bw-status .chip")) === 6 && (await js('document.getElementById("bw-result").hidden')) === true);
      await click('#bw-status [data-action="bw-retry"]');
      await sleep(280);
      check("Retry re-runs the same request and shows the error card again (no crash)", (await count("#bw-status .error-card")) === 1 && (await txt("#bw-status .state-title")) === "Transaction scan failed");
      await click('#bw-status [data-action="bw-preset"][data-preset="eoa"]');
      await waitFor(`!document.getElementById("bw-result").hidden && document.querySelectorAll("#bw-result .bw-case").length === 3 && !document.querySelector("#bw-status .error-card")`, "recover after tx error via preset");
      check("preset chip after a tx error recovers to a clean EOA bytecode scan (85)", (await txt("#bw-result .bw-score-num")) === "85" && (await count('#bw-mode .seg-btn.active[data-bw-mode="code"]')) === 1);
      await click('#bw-mode [data-bw-mode="tx"]');
      await setInput("#bw-input", "0x1234");
      await click("#bw-submit");
      await waitFor(`document.querySelector("#bw-status .state-title") && document.querySelector("#bw-status .state-title").textContent === "Invalid transaction hash"`, "bw invalid tx");
      check("tx mode + 0x1234 → 'Invalid transaction hash' card (client-side)", (await txt("#bw-status .error-msg")).includes("64 hex"));
      await setInput("#bw-input", BW_TX);
      await setInput("#bw-rpc", "ftp://evil");
      await click("#bw-submit");
      await waitFor(`document.querySelector("#bw-status .state-title") && document.querySelector("#bw-status .state-title").textContent === "Invalid RPC URL"`, "bw invalid rpc");
      check("tx mode + ftp RPC → 'Invalid RPC URL' card", (await txt("#bw-status .error-msg")).includes("http(s)://"));
      await setInput("#bw-rpc", "");
      await click('#bw-mode [data-bw-mode="address"]');
      await setInput("#bw-input", "0x1234");
      await click("#bw-submit");
      await waitFor(`document.querySelector("#bw-status .state-title") && document.querySelector("#bw-status .state-title").textContent === "Invalid contract address"`, "bw invalid address");
      check("address mode + 0x1234 → 'Invalid contract address' card (40 hex)", (await txt("#bw-status .error-msg")).includes("40 hex"));
      await removeInjected();

      // --- real server pass (tx + address), only with live RPC allowed -----------------------
      if (hasBwLive) {
        try {
          await open("/#bloodwork?tx=" + USDC);
          await waitFor(`!document.getElementById("bw-result").hidden && document.querySelectorAll("#bw-result .bw-case").length === 5`, "bloodwork live tx", 60000);
          const txPills = await txt("#bw-result .pill-row");
          check("LIVE tx (real /api/bloodwork): 65/100, 1 bleed page-hostile-traced-storage (40,500), 4 warn, no error card", (await txt("#bw-result .bw-score-num")) === "65" && (await txt("#bw-result .bw-verdict-word")) === "BLEEDING" && (await txt("#bw-result .bw-case.bleed .bw-id")) === "page-hostile-traced-storage" && (await txt("#bw-result .bw-case.bleed .bw-evidence")).includes("saving_gas=40500") && (await count("#bw-status .error-card")) === 0, await txt("#bw-result .bw-summary"));
          check("LIVE tx pills include the short tx hash, and REPLAY MATCH + GAS pills when the server reports replay_match (Blood serve)", txPills.includes("TX " + USDC.slice(0, 8) + "…" + USDC.slice(-4)) && (txPills.includes("REPLAY MATCH") ? txPills.includes("GAS 144,985 · RECEIPT 147,303") : true), txPills);
          await open("/#bloodwork?address=0x754704bc059f8c67012fed69bc8a327a5aafb603");
          await waitFor(`!document.getElementById("bw-result").hidden && document.querySelectorAll("#bw-result .bw-case").length === 4`, "bloodwork live address", 60000);
          check("LIVE address (real eth_getCode): 80/100, 4 warn, ADDRESS + CODE 1,798 bytes pills", (await txt("#bw-result .bw-score-num")) === "80" && (await txt("#bw-result .bw-verdict-word")) === "BRUISED" && (await count("#bw-result .bw-case.warn")) === 4 && (await txt("#bw-result .pill-row")).includes("CODE 1,798 bytes") && (await txt("#bw-result .pill-row")).includes("ADDRESS 0x7547…b603"), await txt("#bw-result .bw-summary"));
        } catch (e) { check("LIVE bloodwork tx/address", false, e.message); }
      } else {
        console.log("       live bloodwork tx/address assertions skipped (" + (hasBwStatic ? "--offline" : "no /api/bloodwork") + ")");
      }
    });

    // ==========================================================================================
    await section("7 · command palette + keyboard shortcuts + accessibility plumbing", async () => {
      await open("/?auto=1#overview");
      await waitFor(`document.querySelectorAll("#ov-strip .cell").length === 5`, "overview");
      await press("k", { ctrl: true });
      await waitFor(`!document.getElementById("palette").hidden && document.activeElement && document.activeElement.id === "palette-input"`, "palette opened by Ctrl+K");
      check("Ctrl+K opens the palette, focuses its input, lists commands", (await count("#palette-list .palette-item")) > 10 && (await js('document.getElementById("palette-input").getAttribute("aria-controls")')) === "palette-list");
      await press("Escape");
      await waitFor(`document.getElementById("palette").hidden`, "palette closes on Esc");
      await click("#palette-open");
      await waitFor(`!document.getElementById("palette").hidden`, "palette open via button");
      await setInput("#palette-input", "block demo");
      await sleep(60);
      const items = await texts("#palette-list .palette-item");
      check("palette query 'block demo' finds 'Replay block · Recent · 0x8156574' only", items.length === 1 && items[0].includes("Replay block · Recent · 0x8156574") && items[0].includes("0x8156574 · 46/46 · 6.5×") && items[0].startsWith("block"), JSON.stringify(items));
      await press("Enter");
      await waitFor(`document.getElementById("palette").hidden && document.getElementById("tab-block").getAttribute("aria-selected") === "true" && document.querySelectorAll("#block-lanes .tx-chip").length === 46`, "palette Enter runs block demo", 15000);
      check("Enter runs the command → Block tab with block-demo loaded", (await count('#block-presets .chip.active[data-fixture="block-demo"]')) === 1 && (await count("#block-lanes .tx-chip")) === 46);
      await press("k", { ctrl: true });
      await waitFor(`!document.getElementById("palette").hidden`, "palette re-opened");
      await setInput("#palette-input", "unlock");
      await sleep(60);
      const uItems = await texts("#palette-list .palette-item");
      check("palette query 'unlock' finds MON unlock day", uItems.length === 1 && uItems[0].includes("Replay block · MON unlock day"), JSON.stringify(uItems));
      await setInput("#palette-input", "trace");
      await sleep(60);
      const tItems = await texts("#palette-list .palette-item");
      check("palette query 'trace' lists several commands", tItems.length >= 4, JSON.stringify(tItems.length));
      await press("ArrowDown");
      await sleep(30);
      check("ArrowDown moves the active palette item", (await js('document.querySelector("#palette-list .palette-item.active").dataset.index')) === "1");
      await press("ArrowUp");
      await sleep(30);
      check("ArrowUp moves it back to the first item", (await js('document.querySelector("#palette-list .palette-item.active").dataset.index')) === "0");
      await press("Escape");
      await waitFor(`document.getElementById("palette").hidden`, "palette closed 2");
      await click("#palette-open");
      await waitFor(`!document.getElementById("palette").hidden`, "palette open 3");
      await setInput("#palette-input", "go to pages");
      await sleep(60);
      await click('#palette-list .palette-item[data-index="0"]');
      await waitFor(`document.getElementById("palette").hidden && document.getElementById("tab-pages").getAttribute("aria-selected") === "true"`, "palette click runs Go to Pages");
      check("clicking a palette item runs it (Go to Pages)", (await selectedTab()) === "pages");
      // digits 1-8
      await js("document.activeElement && document.activeElement.blur()");
      const keys = [["6", "pages"], ["5", "block"], ["8", "receipts"], ["7", "lab"], ["4", "trace"], ["3", "bloodwork"], ["2", "live"], ["1", "overview"]];
      let digitsOk = true, digitDetail = [];
      for (const [k, tab] of keys) {
        await press(k);
        await sleep(k === "2" ? 160 : 60);
        const got = await selectedTab();
        digitDetail.push(k + "→" + got);
        if (got !== tab) digitsOk = false;
      }
      check("keyboard 1–8 switches tabs (1 overview · 2 live · 3 bloodwork · 4 trace · 5 block · 6 pages · 7 lab · 8 receipts)", digitsOk, digitDetail.join(" "));
      // palette covers the LIVE commands
      await press("k", { ctrl: true });
      await waitFor(`!document.getElementById("palette").hidden`, "palette open for live");
      await setInput("#palette-input", "live");
      await sleep(70);
      const liveItems = await texts("#palette-list .palette-item");
      check("palette query 'live' lists Go to Live + pause/resume + demo snapshot + clear filters", liveItems.some((s) => s.includes("Go to Live") && s.includes("key 2")) && liveItems.some((s) => s.includes("Live · pause / resume")) && liveItems.some((s) => s.includes("Live · load demo snapshot")), JSON.stringify(liveItems.map((s) => s.slice(0, 40))));
      await press("Escape");
      await waitFor(`document.getElementById("palette").hidden`, "palette closed after live query");
      // palette covers the BLOODWORK commands
      await press("k", { ctrl: true });
      await waitFor(`!document.getElementById("palette").hidden`, "palette open for bloodwork");
      await setInput("#palette-input", "bloodwork");
      await sleep(70);
      const bwItems = await texts("#palette-list .palette-item");
      check("palette query 'bloodwork' lists Go to Bloodwork + open scanner + presets", bwItems.some((s) => s.includes("Go to Bloodwork") && s.includes("key 3")) && bwItems.some((s) => s.includes("Bloodwork · open the contract scanner")) && bwItems.some((s) => s.includes("Bloodwork · EOA checks + ORIGIN")) && bwItems.some((s) => s.includes("Bloodwork · USDC tx")) && bwItems.some((s) => s.includes("Bloodwork · CLZ, Monad-only")), JSON.stringify(bwItems.map((s) => s.slice(0, 44))));
      await press("Escape");
      await waitFor(`document.getElementById("palette").hidden`, "palette closed after bloodwork query");
      // typing guard + tab arrows + frame keyboard
      await open("/?auto=1#trace");
      await waitFor(`!document.getElementById("trace-result").hidden && document.querySelectorAll("#explorer-tbody tr.trace-row").length === 120`, "trace for keyboard tests", 15000);
      await js('document.getElementById("trace-tx").focus()');
      await press("5");
      await sleep(60);
      check("typing a digit inside an input does not switch tabs", (await selectedTab()) === "trace");
      await js("document.activeElement.blur()");
      await js('document.getElementById("tab-trace").focus()');
      await press("ArrowRight");
      await sleep(60);
      check("ArrowRight on the tab list moves to the next tab and focuses it", (await selectedTab()) === "block" && (await js("document.activeElement.id")) === "tab-block");
      await open("/?auto=1#trace");
      await waitFor(`!document.getElementById("trace-result").hidden && document.querySelectorAll("#trace-frames .frame").length === 3`, "trace frames", 15000);
      await js('document.querySelector(\'#trace-frames .frame[data-frame="2"]\').focus()');
      await press("Enter");
      await waitFor(`document.getElementById("trace-count").textContent.includes("of 364 matching")`, "frame via Enter");
      check("Enter on a focused call frame filters the explorer (keyboard accessible)", (await count('#trace-frames .frame.active[data-frame="2"]')) === 1);
      check("tabs expose ARIA roles/state; 8 tabs + 8 tabpanels labelled; overlays are modal dialogs", (await js(`document.querySelector('#nav-tabs').getAttribute('role') === 'tablist' && document.querySelectorAll('#nav-tabs [role="tab"]').length === 8 && Array.from(document.querySelectorAll('#nav-tabs [role="tab"]')).every(t => t.getAttribute('aria-controls') && document.getElementById(t.getAttribute('aria-controls')).getAttribute('role') === 'tabpanel') && document.querySelectorAll('main [role="tabpanel"]').length === 8 && document.querySelector('#palette .palette').getAttribute('aria-modal') === 'true' && document.querySelector('#tx-modal .modal').getAttribute('aria-modal') === 'true'`)));
    });

    // ==========================================================================================
    await section("8 · responsive: 1440 / 1366 / 1280 / 1180 / 1024 — no overflow, no wrapped strip labels", async () => {
      const stripLabelsOneLine = () => js(`Array.from(document.querySelectorAll(".strip .cell .k")).every((e) => { const r = e.getBoundingClientRect(); const lh = parseFloat(getComputedStyle(e).lineHeight) || 15; return r.height <= lh * 1.45 + 1 && r.right <= e.closest(".cell").getBoundingClientRect().right + 1.5 && e.closest(".cell").scrollWidth <= e.closest(".cell").clientWidth + 1; })`);
      // 1440 × 900 — the laptop viewport
      await setViewport(1440, 900);
      await open("/?auto=1#overview");
      await waitFor(`document.querySelectorAll("#ov-strip .cell").length === 5 && document.getElementById("health-pill").dataset.state === "ok"`, "overview 1440");
      await noOverflow("1440 overview", 1440);
      check("1440 overview: four metrics across, actions beside chart and visible", await js(`(() => { const r = s => document.querySelector(s).getBoundingClientRect(); return new Set(Array.from(document.querySelectorAll(".metric"), n=>n.offsetTop)).size === 1 && r(".ov-quick").left >= r(".activity").right && r(".ov-quick").bottom <= 900; })()`));
      await open("/?auto=1#live");
      await waitFor(`!document.getElementById("live-main").hidden && document.querySelectorAll("#live-tape .tape-row").length === ${LIVE_N}`, "live 1440", 15000);
      await noOverflow("1440 live (demo snapshot)", 1440);
      check("1440 live: title above the head board, no clipped numerals, 2-column tape + rail grid", (await js('(() => { const h = document.querySelector(".head-board").getBoundingClientRect(), c = document.querySelector(".live-hero-copy").getBoundingClientRect(), num = document.getElementById("live-head"); return h.top >= c.bottom - 1 && h.right <= 1440 && num.scrollWidth <= num.clientWidth + 1 && getComputedStyle(document.querySelector(".live-grid")).gridTemplateColumns.split(" ").length === 2; })()')));
      await click(`#live-tape .tape-row[data-block="${LIVE_DEEP0.number}"]`);
      await waitFor(`document.querySelector("#live-inspector .deep-panel .deep-big")`, "live inspector 1440");
      await noOverflow("1440 live inspector + deep panel", 1440);
      await js("document.activeElement && document.activeElement.blur()");
      await press("Escape");
      await open("/?auto=1#trace");
      await waitFor(`!document.getElementById("trace-result").hidden && document.querySelectorAll("#explorer-tbody tr.trace-row").length === 120`, "trace 1440", 15000);
      await noOverflow("1440 trace (USDC)", 1440);
      await open("/?auto=1#bloodwork");
      await waitFor(`!document.getElementById("bw-result").hidden && document.querySelectorAll("#bw-result .bw-case").length === 3`, "bloodwork 1440", 12000);
      await noOverflow("1440 bloodwork (auto EOA result)", 1440);
      check("1440 bloodwork: hero + console stack with the result; 6 presets wrap into at most 2 rows inside the bar, stats strip 9 cells", (await count("#bw-presets .chip")) === 6 && (await js('(() => { const chips = Array.from(document.querySelectorAll("#bw-presets .chip")); const tops = new Set(chips.map((e) => Math.round(e.getBoundingClientRect().top))); const bar = document.getElementById("bw-presets").getBoundingClientRect(); return tops.size <= 2 && chips.every((e) => { const r = e.getBoundingClientRect(); return r.left >= bar.left - 1 && r.right <= bar.right + 1; }); })()')) && (await count("#bw-result .bw-stats-strip .cell")) === 9);
      await open("/?auto=1#block");
      await waitFor(`!document.getElementById("block-result").hidden && document.querySelectorAll("#block-lanes .tx-chip").length === 46`, "block 1440", 15000);
      await noOverflow("1440 block", 1440);
      await open("/?auto=1#receipts");
      await waitFor(`document.querySelectorAll("#receipts-body .tile").length === 8`, "receipts 1440", 12000);
      await noOverflow("1440 receipts", 1440);
      // 1366 × 768
      await setViewport(1366, 768);
      await open("/?auto=1#overview");
      await waitFor(`document.querySelectorAll("#ov-strip .cell").length === 5 && document.getElementById("health-pill").dataset.state === "ok"`, "overview 1366");
      await noOverflow("1366 overview", 1366);
      await waitFor('document.querySelectorAll("#ov-blocks button").length === 5', "overview stream loaded", 12000);
      check("1366 overview: five latest blocks and four metrics fit within 768px", await js('document.querySelector(".latest-blocks").getBoundingClientRect().bottom <= 768 && document.querySelectorAll(".metric").length === 4 && document.querySelectorAll("#ov-blocks button").length === 5'));
      await open("/?auto=1#live");
      await waitFor(`!document.getElementById("live-main").hidden && document.querySelectorAll("#live-tape .tape-row").length === ${LIVE_N}`, "live 1366", 15000);
      await noOverflow("1366 live (demo snapshot)", 1366);
      check("1366 live: head board under the title (>= 400px wide), head number not clipped, no overflow", (await js('(() => { const h = document.querySelector(".head-board").getBoundingClientRect(); const n = document.getElementById("live-head"); return h.right <= 1366 && h.width >= 400 && n.scrollWidth <= n.clientWidth + 1; })()')));
      await open("/?auto=1#block");
      await waitFor(`!document.getElementById("block-result").hidden && document.querySelectorAll("#block-lanes .tx-chip").length === 46`, "block 1366", 15000);
      await noOverflow("1366 block", 1366);
      check("1366 block: 6-cell strip in 3 × 2 with single-line labels", (await stripLabelsOneLine()) && (await count(".block-strip .cell")) === 6);
      // 1280 × 800
      await setViewport(1280, 800);
      await open("/?auto=1#overview");
      await waitFor(`document.querySelectorAll("#ov-strip .cell").length === 5`, "overview 1280");
      await noOverflow("1280 overview", 1280);
      await open("/?auto=1#live");
      await waitFor(`!document.getElementById("live-main").hidden && document.querySelectorAll("#live-tape .tape-row").length === ${LIVE_N}`, "live 1280", 15000);
      await noOverflow("1280 live (two columns)", 1280);
      check("1280 live: block stream and transaction rail fit side by side", await js('document.querySelector(".live-rail").getBoundingClientRect().left >= document.querySelector(".tape-panel").getBoundingClientRect().right'));
      // 1180
      await setViewport(1180, 1000);
      await open("/?auto=1#overview");
      await waitFor(`document.querySelectorAll("#ov-strip .cell").length === 5 && document.getElementById("health-pill").dataset.state === "ok"`, "overview 1180");
      await noOverflow("1180 overview", 1180);
      check("1180 overview: sidebar, navigation and command palette never overlap", await js(`(() => { const r = (s) => document.querySelector(s).getBoundingClientRect(); return r('#sidebar').right <= r('.overview-heading').left && r('#palette-open').right < r('.chain').left && r('#tab-receipts').bottom < r('#health-pill').top && r('.foundation').bottom <= innerHeight; })()`));
      await open("/?auto=1#live");
      await waitFor(`!document.getElementById("live-main").hidden && document.querySelectorAll("#live-tape .tape-row").length === ${LIVE_N}`, "live 1180", 15000);
      await noOverflow("1180 live (demo snapshot)", 1180);
      await click(`#live-tape .tape-row[data-block="${LIVE_DEEP0.number}"]`);
      await waitFor(`document.querySelector("#live-inspector .deep-panel .deep-big")`, "live inspector 1180");
      await noOverflow("1180 live inspector + deep panel", 1180);
      await js("document.activeElement && document.activeElement.blur()");
      await press("Escape");
      await open("/?auto=1#trace");
      await waitFor(`!document.getElementById("trace-result").hidden && document.querySelectorAll("#explorer-tbody tr.trace-row").length === 120`, "trace 1180", 15000);
      await noOverflow("1180 trace (USDC)", 1180);
      await open("/?auto=1&fixture=block-unlock#block");
      await waitFor(`!document.getElementById("block-result").hidden && document.querySelectorAll("#block-lanes .tx-chip").length === 98`, "block unlock 1180", 20000);
      await noOverflow("1180 block (MON unlock day, 98 txs)", 1180);
      await open("/?auto=1&fixture=pages-aggregator#pages");
      await waitFor(`!document.getElementById("pages-result").hidden && document.querySelectorAll(".pgcard").length === 4`, "pages aggregator 1180", 15000);
      await noOverflow("1180 pages (aggregator)", 1180);
      await open("/?auto=1#lab");
      await waitFor(`document.querySelector("#lab-verdict .verdict-title")`, "lab 1180", 15000);
      await noOverflow("1180 lab (CLZ compare)", 1180);
      await open("/?auto=1#bloodwork");
      await waitFor(`!document.getElementById("bw-result").hidden && document.querySelectorAll("#bw-result .bw-case").length === 3`, "bloodwork 1180", 12000);
      await noOverflow("1180 bloodwork (auto EOA result)", 1180);
      await open("/?auto=1#receipts");
      await waitFor(`document.querySelectorAll("#receipts-body .tile").length === 8`, "receipts 1180", 12000);
      await noOverflow("1180 receipts", 1180);
      // 1024
      await setViewport(1024, 900);
      await open("/?auto=1#overview");
      await waitFor(`document.querySelectorAll("#ov-strip .cell").length === 5`, "overview 1024");
      await noOverflow("1024 overview", 1024);
      check("1024 overview: compact rail with four metric cards", await js('document.body.classList.contains("rail") && document.querySelectorAll(".metric").length === 4 && document.querySelector(".metric").getBoundingClientRect().left > document.querySelector("#sidebar").getBoundingClientRect().right'));
      await open("/?auto=1#live");
      await waitFor(`!document.getElementById("live-main").hidden && document.querySelectorAll("#live-tape .tape-row").length === ${LIVE_N}`, "live 1024", 15000);
      await noOverflow("1024 live (demo snapshot)", 1024);
      await click(`#live-tape .tape-row[data-block="${LIVE_DEEP0.number}"]`);
      await waitFor(`document.querySelector("#live-inspector .deep-panel .deep-big")`, "live inspector 1024");
      await noOverflow("1024 live inspector + deep panel", 1024);
      check("1024 live: hero stacks (copy above the head board) and tape rows stay inside the panel", (await js('(() => { const c = document.querySelector(".live-hero-copy").getBoundingClientRect(), h = document.querySelector(".head-board").getBoundingClientRect(); return h.top >= c.bottom - 1; })()')) && (await js('Array.from(document.querySelectorAll("#live-tape .tape-row")).every((r) => r.scrollWidth <= r.clientWidth + 1)')));
      await js("document.activeElement && document.activeElement.blur()");
      await press("Escape");
      await open("/?auto=1#trace");
      await waitFor(`!document.getElementById("trace-result").hidden`, "trace 1024", 15000);
      await noOverflow("1024 trace", 1024);
      await open("/?auto=1&fixture=block-unlock#block");
      await waitFor(`!document.getElementById("block-result").hidden && document.querySelectorAll("#block-lanes .tx-chip").length === 98`, "block 1024", 20000);
      await noOverflow("1024 block (MON unlock day)", 1024);
      await open("/?auto=1&fixture=pages-aggregator#pages");
      await waitFor(`!document.getElementById("pages-result").hidden && document.querySelectorAll(".pgcard").length === 4`, "pages aggregator 1024", 15000);
      await noOverflow("1024 pages (aggregator)", 1024);
      await open("/?auto=1#bloodwork");
      await waitFor(`!document.getElementById("bw-result").hidden && document.querySelectorAll("#bw-result .bw-case").length === 3`, "bloodwork 1024", 12000);
      await noOverflow("1024 bloodwork (auto EOA result)", 1024);
      await open("/?auto=1#receipts");
      await waitFor(`document.querySelectorAll("#receipts-body .tile").length === 8`, "receipts 1024", 12000);
      await noOverflow("1024 receipts", 1024);
      await setViewport(1600, 1000);
    });

    // ==========================================================================================
    await section("9 · sidebar, mobile drawer and report navigation", async () => {
      await open("/?auto=1#trace");
      await waitFor('document.querySelector("#trace-explorer") && !document.querySelector(".jump").hidden', "trace sections");
      await setSelect("#jump", "#trace-explorer");
      check("jump to opcode explorer focuses the selected section", await js('document.activeElement.id === "trace-explorer"'));
      const tabs = ["overview","live","bloodwork","trace","block","pages","lab","receipts"];
      for (const name of tabs) {
        await click("#tab-" + name + " .nav-name");
        check("sidebar click opens " + name, await selectedTab() === name && await js('!document.querySelector("#panel-' + name + '").hidden'));
      }
      await setViewport(390,844);
      await click("#nav-toggle");
      check("drawer opens on narrow screens", await js('document.body.classList.contains("drawer") && !document.getElementById("sidebar").inert'));
      await click("#tab-overview");
      check("drawer closes after selecting Overview", await selectedTab() === "overview" && await js('!document.body.classList.contains("drawer") && !document.getElementById("main").inert'));
      await waitFor('document.querySelector("#plot .activity-plot")', "narrow chart");
      // Chart markers straddle their points, including the very last point at the plot edge.
      check("narrow chart, labels and metrics fit within the panels", await js(`(() => {
        const panel = document.querySelector(".activity").getBoundingClientRect();
        const insideChart = Array.from(document.querySelectorAll(".endpoint,.plot-grid span,.x-axis span")).every(n => {
          const r = n.getBoundingClientRect();
          return r.left >= panel.left && r.right <= panel.right;
        });
        return insideChart && Array.from(document.querySelectorAll(".activity,.metric,.ov-quick,.latest-blocks,.ov-events"))
          .every(n => n.getBoundingClientRect().right <= innerWidth && n.scrollWidth <= n.clientWidth+1);
      })()`));
      await setViewport(1440,900);
      await open("/?auto=1#live");
      await waitFor('document.querySelector("#live-tape .tape-row")', "input sample feed");
      await click("#tab-trace");
      await waitFor('document.querySelector("#trace-recent button")', "transaction suggestions");
      await click("#trace-recent button");
      check("recent transaction fills the trace input without submitting", await js('document.getElementById("trace-tx").value.length === 66 && document.getElementById("trace-result").hidden'));
      await click("#tab-block");
      await click("#block-recent button");
      check("recent block fills replay input without submitting", await js('document.getElementById("block-id").value.length > 0 && document.getElementById("block-result").hidden'));
    });
    console.log("\n== 10 · console cleanliness ==");
    check("zero page exceptions or console errors during the whole run", consoleErrors.length === 0, consoleErrors.slice(0, 6).join(" || "));
  } catch (e) {
    failed++;
    failures.push("FATAL: " + (e && e.stack ? e.stack : e));
    console.error(e);
  } finally {
    await removeInjected();
    // Edge on Windows can relaunch itself. Ask our isolated browser to exit
    // before terminating the launcher, so its renderer processes exit too.
    try { await Promise.race([send("Browser.close"), sleep(900)]); } catch { /* already closed */ }
    try { ws.close(); } catch { /* ignore */ }
    try { browserProc.kill(); } catch { /* ignore */ }
    if (serverProc) { try { serverProc.kill(); } catch { /* ignore */ } }
    await sleep(350);
    try { rmSync(profile, { recursive: true, force: true }); } catch { /* ignore */ }
    if (e2eLiveDir) { try { rmSync(e2eLiveDir, { recursive: true, force: true }); } catch { /* ignore */ } }
    console.log(`\ne2e (${baseUrl}${OFFLINE ? " · offline" : ""}): ${passed} passed, ${failed} failed`);
    if (failed) { console.log("Failures:\n - " + failures.join("\n - ")); process.exit(1); }
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
