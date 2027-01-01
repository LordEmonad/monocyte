#!/usr/bin/env node
// Re-captures every screenshot in dashboard/screens/ through shoot.mjs (headless Edge/Chrome, zero deps).
//   node dashboard/shots.mjs --base http://127.0.0.1:8860 [--live-base <live blood server>] [--offline-base <server without feed>] [--only live,overview]
// --base           any server serving dashboard/ (static + fixtures) — used for the demo/fixture screens
// --live-base      a server with a RUNNING live feed (cyte live + cyte serve) — live.png / live-1440.png / live-detail.png
// --offline-base   a server where GET /api/live is 404 — live-offline.png
// If --live-base is omitted, LIVE shots fall back to the demo snapshot. If --offline-base is omitted, live-offline.png is skipped.
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const opt = (name, def) => { const i = argv.indexOf(name); return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : def; };
const base = opt("--base", "http://127.0.0.1:8756").replace(/\/$/, "");
const liveBase = opt("--live-base", "").replace(/\/$/, "");
const offlineBase = opt("--offline-base", "").replace(/\/$/, "");
const only = opt("--only", "").split(",").map((s) => s.trim()).filter(Boolean);
const want = (group) => !only.length || only.includes(group);

const SHOTS = [];
const add = (group, file, url, wait, size, extra = []) => SHOTS.push({ group, file, url, wait, size, extra });
const wide = "1600,1000", narrow = "1180,1000";

// --- overview / chrome -----------------------------------------------------------------------
add("overview", "overview.png", "/?auto=1#overview", `document.querySelector("#plot-graph .activity-plot") && document.querySelector("#ov-blocks button") && document.getElementById("health-pill").dataset.state === "ok"`, wide);
add("overview", "overview-1180.png", "/?auto=1#overview", `document.querySelector("#plot-graph .activity-plot") && document.querySelector("#ov-blocks button") && document.getElementById("health-pill").dataset.state === "ok"`, narrow);
add("overview", "overview-1440.png", "/?auto=1#overview", `document.querySelector("#plot-graph .activity-plot") && document.querySelector("#ov-blocks button") && document.getElementById("health-pill").dataset.state === "ok"`, "1440,900");
add("overview", "palette.png", "/?auto=1#overview", `document.querySelector("#plot-graph .activity-plot") && document.querySelector("#ov-blocks button") && document.getElementById("health-pill").dataset.state === "ok"`, wide, ["--pre", `document.getElementById("palette-open").click()`, "--then", `!document.getElementById("palette").hidden && document.querySelectorAll("#palette-list .palette-item").length > 8`]);

// --- live -----------------------------------------------------------------------------------
const liveWin = `document.getElementById("live-pill").dataset.state === "live" && document.querySelectorAll("#live-tape .tape-row").length >= 30 && document.querySelectorAll("#live-tape .tr-deep").length >= 1`;
if (liveBase) {
  add("live", "live.png", `${liveBase}/#live`, liveWin, wide, ["--settle", "900"]);
  add("live", "live-1440.png", `${liveBase}/#live`, liveWin, "1440,900", ["--settle", "900"]);
  add("live", "live-detail.png", `${liveBase}/#live`, liveWin, "1440,1000", ["--settle", "700", "--pre", `(() => { document.documentElement.style.scrollBehavior = "auto"; const r = Array.from(document.querySelectorAll("#live-tape .tape-row")).find((x) => x.querySelector(".tr-deep")); r.click(); return true; })()`, "--then", `(() => { const i = document.getElementById("live-inspector"); if (!i || !i.querySelector(".deep-big")) return false; window.scrollTo(0, i.getBoundingClientRect().top + window.scrollY - 78); return true; })()`]);
} else {
  add("live", "live.png", "/?auto=1#live", `!document.getElementById("live-main").hidden && document.querySelectorAll("#live-tape .tape-row").length >= 30`, wide, ["--settle", "700"]);
  add("live", "live-1440.png", "/?auto=1#live", `!document.getElementById("live-main").hidden && document.querySelectorAll("#live-tape .tape-row").length >= 30`, "1440,900", ["--settle", "700"]);
  add("live", "live-detail.png", "/?auto=1#live", `!document.getElementById("live-main").hidden && document.querySelectorAll("#live-tape .tape-row").length >= 30 && document.querySelectorAll("#live-tape .tr-deep").length >= 1`, "1440,1000", ["--settle", "600", "--pre", `(() => { document.documentElement.style.scrollBehavior = "auto"; const r = Array.from(document.querySelectorAll("#live-tape .tape-row")).find((x) => x.querySelector(".tr-deep")); r.click(); return true; })()`, "--then", `(() => { const i = document.getElementById("live-inspector"); if (!i || !i.querySelector(".deep-big")) return false; window.scrollTo(0, i.getBoundingClientRect().top + window.scrollY - 78); return true; })()`]);
}
add("live", "network-pulse.png", liveBase ? `${liveBase}/#live` : "/?auto=1#live", `document.querySelector("#live-tape .tape-row")`, "1600,900", ["--pre", `document.getElementById("pulse-open").click()`, "--then", `document.querySelector("#pulse[open] #np-list button")`, "--settle", "800"]);
add("live", "live-demo.png", "/?auto=1#live", `!document.getElementById("live-main").hidden && document.getElementById("live-pill").dataset.state === "demo" && document.querySelectorAll("#live-tape .tape-row").length >= 30`, wide, ["--settle", "700"]);
add("live", "live-1180.png", "/?auto=1#live", `!document.getElementById("live-main").hidden && document.querySelectorAll("#live-tape .tape-row").length >= 30`, "1180,900", ["--settle", "700"]);
if (offlineBase) add("live", "live-offline.png", `${offlineBase}/#live`, `document.querySelector("#live-poster .lp-title")`, "1440,900", ["--settle", "500"]);

// --- trace ----------------------------------------------------------------------------------
const traceWait = `!document.getElementById("trace-result").hidden && document.querySelectorAll("#explorer-tbody tr.trace-row").length === 120`;
add("trace", "trace.png", "/?auto=1#trace", traceWait, wide);
add("trace", "trace-tree.png", "/?auto=1#trace", traceWait, wide, ["--scroll", ".trace-top"]);
add("trace", "trace-frame.png", "/?auto=1#trace", traceWait, wide, ["--pre", `document.querySelector('#trace-frames .frame[data-frame="2"]').click()`, "--then", `document.getElementById("trace-count").textContent.includes("of 364 matching")`, "--settle", "450", "--scroll", "#trace-explorer"]);
add("trace", "trace-explorer.png", "/?auto=1#trace", traceWait, wide, ["--scroll", "#trace-explorer"]);
add("trace", "trace-chart.png", "/?auto=1#trace", traceWait, wide, ["--scroll", ".chart-panel"]);
add("trace", "trace-aggregator.png", "/?auto=1#trace", traceWait, wide, ["--pre", `document.querySelector('#trace-fixtures [data-fixture="trace-aggregator"]').click()`, "--then", `!document.getElementById("trace-result").hidden && document.getElementById("trace-result").textContent.includes("trace-aggregator")`, "--settle", "500"]);
add("trace", "trace-loading.png", "/?auto=1#trace", `document.getElementById("trace-tx").value.length > 5`, wide, ["--pre", `(() => { const of = window.fetch; window.fetch = (u, o) => String(u).includes("/api/trace") ? new Promise((r) => setTimeout(() => r(of(u, o)), 6000)) : of(u, o); document.getElementById("trace-tx").value = "0x" + "ab".repeat(32); document.getElementById("trace-submit").click(); return true; })()`, "--then", `document.querySelector("#trace-status .loading-card")`, "--settle", "300"]);
add("trace", "error-state.png", "/?auto=1#trace", `document.getElementById("trace-tx").value.length > 5`, wide, ["--pre", `(() => { document.getElementById("trace-tx").value = "0xdeadbeef"; document.getElementById("trace-submit").click(); return true; })()`, "--then", `document.querySelector("#trace-status .error-card")`, "--settle", "300"]);

// --- block ----------------------------------------------------------------------------------
const blkWait = `!document.getElementById("block-result").hidden && document.querySelectorAll("#block-lanes .tx-chip").length === 46`;
const unlockWait = `!document.getElementById("block-result").hidden && document.querySelectorAll("#block-lanes .tx-chip").length === 98`;
add("block", "block.png", "/?auto=1#block", blkWait, wide);
add("block", "block-unlock.png", "/?auto=1&fixture=block-unlock#block", unlockWait, wide);
add("block", "block-unlock-lanes.png", "/?auto=1&fixture=block-unlock#block", unlockWait, wide, ["--scroll", ".lanes-panel"]);
add("block", "block-unlock-matrix.png", "/?auto=1&fixture=block-unlock#block", unlockWait, wide, ["--scroll", ".matrix-panel"]);
add("block", "block-emo-day1.png", "/?auto=1&fixture=block-emo-day1#block", `!document.getElementById("block-result").hidden && document.querySelectorAll("#block-lanes .tx-chip").length === 53`, wide, ["--scroll", ".block-strip"]);
add("block", "block-modal.png", "/?auto=1#block", blkWait, wide, ["--pre", `(() => { document.querySelector('#block-lanes .tx-chip[data-par="5"]').click(); document.querySelector('#mx-inspector [data-action="block-tx"]').click(); return true; })()`, "--then", `!document.getElementById("tx-modal").hidden && document.getElementById("tx-modal-body").textContent.includes("TX #5")`, "--settle", "450"]);
add("block", "block-pages.png", "/?auto=1#block", blkWait, wide, ["--scroll", ".block-pages"]);
add("block", "block-txs.png", "/?auto=1#block", blkWait, wide, ["--scroll", ".block-txs"]);
add("block", "block-1180.png", "/?auto=1#block", blkWait, narrow);

// --- pages ----------------------------------------------------------------------------------
const pagesWait = `!document.getElementById("pages-result").hidden && document.querySelectorAll(".pgcard").length === 4`;
add("pages", "pages.png", "/?auto=1#pages", pagesWait, wide);
add("pages", "pages-usdc.png", "/?auto=1#pages", pagesWait, wide, ["--scroll", "#pages-advice"]);
add("pages", "pages-aggregator.png", "/?auto=1#pages", pagesWait, wide, ["--pre", `document.querySelector('#pages-fixtures [data-fixture="pages-aggregator"]').click()`, "--then", `!document.getElementById("pages-result").hidden && document.getElementById("pages-result").textContent.includes("pages-aggregator") && document.getElementById("pages-result").textContent.includes("194,400")`, "--settle", "500", "--scroll", "#pages-advice"]);
add("pages", "pages-table.png", "/?auto=1#pages", pagesWait, wide, ["--scroll", ".heat-panel"]);
add("pages", "pages-1180.png", "/?auto=1#pages", pagesWait, narrow);

// --- lab ------------------------------------------------------------------------------------
const labWait = `document.querySelector("#lab-verdict .verdict-title") && document.querySelectorAll("#lab-cards .rc-gas-num").length === 2`;
add("lab", "lab.png", "/?auto=1#lab", labWait, wide, ["--settle", "600"]);
add("lab", "lab-trace.png", "/?auto=1#lab", labWait, wide, ["--settle", "600", "--scroll", "#lab-trace-panel"]);
add("lab", "lab-empty.png", "/#lab", `document.querySelector("#lab-wasm-meta").textContent.includes("0 imports") && !document.getElementById("lab-empty").hidden`, wide);
add("lab", "lab-1180.png", "/?auto=1#lab", labWait, narrow, ["--settle", "600"]);

// --- bloodwork ------------------------------------------------------------------------------
const bwEoaWait = `!document.getElementById("bw-result").hidden && document.querySelectorAll("#bw-result .bw-case").length === 3`;
add("bloodwork", "bloodwork.png", "/?auto=1#bloodwork", bwEoaWait, wide);
add("bloodwork", "bloodwork-1440.png", "/?auto=1#bloodwork", bwEoaWait, "1440,900");
add("bloodwork", "bloodwork-usdc.png", "/?auto=1#bloodwork", bwEoaWait, wide, ["--pre", `document.querySelector('#bw-presets [data-preset="usdc-tx"]').click()`, "--then", `!document.getElementById("bw-result").hidden && document.querySelectorAll("#bw-result .bw-case").length === 5 && document.getElementById("bw-result").textContent.includes("BLEEDING")`, "--settle", "600", "--scroll", "#bw-report"]);
add("bloodwork", "bloodwork-1180.png", "/?auto=1#bloodwork", bwEoaWait, narrow);
add("bloodwork", "bloodwork-offline.png", "/#bloodwork", `document.getElementById("bw-engine").dataset.engine === "wasm" && document.getElementById("bw-result").hidden`, wide, ["--settle", "400"]);

// --- receipts -------------------------------------------------------------------------------
const rcWait = `document.querySelectorAll("#receipts-body .tile").length === 8`;
add("receipts", "receipts.png", "/?auto=1#receipts", rcWait, wide);
for (const [name, sel] of [["audit", "#rc-audit"], ["par", "#rc-par"], ["serve", "#rc-serve"], ["mainnet", "#rc-mainnet"], ["footprint", "#rc-footprint"], ["startup", "#rc-startup"], ["wasm", "#rc-wasm"], ["bench", "#rc-bench"], ["claims", "#rc-claims"], ["gaps", "#rc-gaps"], ["sources", "#rc-sources"]]) {
  add("receipts", `receipts-${name}.png`, "/?auto=1#receipts", rcWait, wide, ["--scroll", sel, "--settle", "450"]);
}
add("receipts", "receipts-1180.png", "/?auto=1#receipts", rcWait, narrow);

// --- run ------------------------------------------------------------------------------------
const selected = SHOTS.filter((s) => want(s.group));
let failed = 0;
for (const s of selected) {
  const out = path.join("screens", s.file);
  const full = /^https?:\/\//.test(s.url) ? s.url : base + s.url;
  const args = [path.join(HERE, "shoot.mjs"), "--out", out, "--url", full, "--wait", s.wait, "--size", s.size, ...(s.extra || [])];
  const r = spawnSync(process.execPath, args, { cwd: HERE, encoding: "utf8" });
  const line = (r.stdout || r.stderr || "").trim().split(/\r?\n/).pop() || "";
  const bad = r.status !== 0 || /page errors: /.test(line);
  if (bad) failed++;
  console.log(`${bad ? "FAIL" : " ok "} ${s.file.padEnd(28)} ${line.replace(/^shoot: wrote [^(]*/, "").slice(0, 110)}`);
}
console.log(`\nshots: ${selected.length} captures, ${failed} failed`);
process.exit(failed ? 1 : 0);
