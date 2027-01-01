#!/usr/bin/env node
// API + static-server contract tests for dashboard/serve.mjs (zero deps, Node >= 18).
// Spawns its own servers on free localhost ports:
//   1) the real dashboard (live cyte from ../../build or vendor fallback)
//   2) an isolated copy with only a vendored cyte binary  → proves the vendored fallback
//   3) an isolated copy with no cyte binary at all → proves fixtures + Lab still work offline
//
//   node dashboard/test_server.mjs [--offline]   (--offline skips the live-RPC assertions)
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CYTE_NAME = process.platform === "win32" ? "cyte.exe" : "cyte";
const CYTE_NAMES = [CYTE_NAME, process.platform === "win32" ? "cyte-pgo.exe" : "cyte-pgo"];
const OFFLINE = process.argv.includes("--offline");
const USDC = "0xc69f0b7f0537140ba19944a169b115634f9b52cd3ba29d28c7095b3663bc781a";
const UNKNOWN_TX = "0x" + "ab".repeat(32);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let passed = 0, failed = 0;
const failures = [];
function check(name, cond, detail) {
  if (cond) { passed++; console.log(`  ok   ${name}`); }
  else { failed++; failures.push(name + (detail ? " — " + detail : "")); console.log(`  FAIL ${name}${detail ? " — " + String(detail).slice(0, 260) : ""}`); }
}

const cleanup = [];
async function startServer(dir, port, extraArgs = []) {
  const env = { ...process.env };
  if (dir !== HERE) delete env.MONOCYTE_CYTE; // Isolated copies exercise binary discovery.
  const proc = spawn(process.execPath, [path.join(dir, "serve.mjs"), "--no-open", "--port", String(port), ...extraArgs], { env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  let err = "";
  proc.stderr.on("data", (c) => { err += c.toString(); });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 80; i++) {
    await sleep(100);
    try { const r = await fetch(base + "/"); if (r.status) return { proc, base, getErr: () => err }; } catch { /* retry */ }
  }
  proc.kill();
  throw new Error(`server in ${dir} did not start on ${port}: ${err}`);
}
async function stop(proc) { try { proc.kill(); } catch { /* ignore */ } await sleep(200); }
async function get(base, p, opts) {
  const t = Date.now();
  const res = await fetch(base + p, opts);
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, headers: res.headers, text, json, ms: Date.now() - t };
}

const EXPECTED_FIXTURES = [
  "block-815ba71", "block-815ba78", "block-815ba7c", "block-815ba7d", "block-demo", "block-emo-day1",
  "block-monad-ten", "block-unlock", "bloodwork-samples", "live-demo", "pages-aggregator", "pages-swap", "pages-usdc", "receipts",
  "trace-aggregator", "trace-swap", "trace-usdc"
];
const NO_FEED_DIR = path.join(os.tmpdir(), "monocyte-no-live-" + process.pid);
const DEMO_FEED = JSON.parse(readFileSync(path.join(HERE, "data", "live-demo.json"), "utf8"));

async function main() {
  const tmpRoot = mkdtempSync(path.join(os.tmpdir(), "monocyte-srv-"));
  cleanup.push(() => { try { rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* ignore */ } });
  const pid = process.pid % 60;

  // ==========================================================================================
  console.log("\n== 1) real dashboard server ==");
  const port1 = 8800 + pid;
  mkdirSync(NO_FEED_DIR, { recursive: true });
  cleanup.push(() => { try { rmSync(NO_FEED_DIR, { recursive: true, force: true }); } catch { /* ignore */ } });
  const s1 = await startServer(HERE, port1, ["--live-dir", NO_FEED_DIR]);
  cleanup.push(() => stop(s1.proc));
  const B = s1.base;

  // static files
  const idx = await get(B, "/");
  const TAB_PANELS = ["overview", "live", "bloodwork", "trace", "block", "pages", "lab", "receipts"];
  check("GET / → 200 HTML: MONOCYTE shell, 8 tab panels (incl. LIVE + BLOODWORK), palette + modal", idx.status === 200 && (idx.headers.get("content-type") || "").includes("text/html") && idx.text.includes("MONOCYTE") && TAB_PANELS.every((t) => idx.text.includes(`id="panel-${t}"`)) && (idx.text.match(/role="tab"/g) || []).length === 8 && idx.text.includes('id="palette"') && idx.text.includes('id="tx-modal"') && idx.text.includes("Ctrl K"));
  check("index.html: BLOODWORK is 03 (after LIVE 02), with console modes, presets, engine + result hooks; no orb/bloom art", idx.text.includes('id="tab-bloodwork"') && idx.text.indexOf('id="tab-live"') < idx.text.indexOf('id="tab-bloodwork"') && idx.text.indexOf('id="tab-bloodwork"') < idx.text.indexOf('id="tab-trace"') && idx.text.includes('id="panel-bloodwork"') && idx.text.includes('id="bw-mode"') && idx.text.includes('data-bw-mode="tx"') && idx.text.includes('data-bw-mode="address"') && idx.text.includes('id="bw-spec"') && idx.text.includes('id="bw-presets"') && idx.text.includes('id="bw-result"') && idx.text.includes('id="bw-engine"') && !/class="[^"]*\borb\b/.test(idx.text) && !/class="[^"]*bloom/.test(idx.text) && !idx.text.includes("grain") && !idx.text.includes("vignette"));
  check("index.html: LIVE tab is 02, has the nav live dot + head board + filters + inspector hooks", idx.text.includes('id="tab-live"') && idx.text.includes('id="nav-live-dot"') && idx.text.includes('id="live-head"') && idx.text.includes('id="live-filter-event"') && idx.text.includes('id="live-txpanel"') && idx.text.includes('id="live-offline"'));
  const idxHead = await get(B, "/", { method: "HEAD" });
  check("HEAD / → 200 with Content-Length, empty body", idxHead.status === 200 && Number(idxHead.headers.get("content-length")) > 1000 && idxHead.text === "");
  for (const [p, type] of [["/style.css", "text/css"], ["/app.js", "javascript"], ["/charts.js", "javascript"], ["/presets.js", "javascript"], ["/wasm_api.js", "javascript"], ["/wasm_embed.js", "javascript"], ["/data/receipts.json", "application/json"], ["/api/fixtures/receipts", "application/json"], ["/api/fixtures/pages-aggregator", "application/json"]]) {
    const r = await get(B, p);
    check(`GET ${p} → 200 (${type})`, r.status === 200 && (r.headers.get("content-type") || "").includes(type));
  }
  const style = await get(B, "/style.css");
  check("style.css is offline: no url(http…) / @import / external fonts", !/@import/i.test(style.text) && !/url\(\s*["']?https?:/i.test(style.text) && !/fonts\.googleapis/i.test(style.text));
  const trav = await get(B, "/..%2f..%2fbuild%2fcyte.exe");
  check("path traversal blocked (400/403/404, not 200)", [400, 403, 404].includes(trav.status), trav.status);
  const vend = await get(B, "/vendor/cyte.exe");
  check("GET /vendor/cyte.exe blocked (not served statically)", vend.status === 404, vend.status);
  const post = await get(B, "/api/health", { method: "POST" });
  check("POST /api/health → 405 JSON + Allow header", post.status === 405 && post.json && post.json.ok === false && /GET/.test(post.headers.get("allow") || ""), post.status);
  const api404 = await get(B, "/api/nope");
  check("GET /api/nope → 404 JSON", api404.status === 404 && api404.json && api404.json.ok === false);

  // health
  const health = await get(B, "/api/health");
  check("GET /api/health → 200 ok, cyte version, source, wasm meta, node, local_only", health.status === 200 && health.json.ok === true && /^cyte \d+\.\d+\.\d+/.test(health.json.version) && !!health.json.source && CYTE_NAMES.includes(path.basename(health.json.cyte)) && health.json.wasm && health.json.wasm.bytes > 1000 && health.json.wasm.sha256 && health.json.local_only === true && typeof health.json.node === "string", health.text.slice(0, 220));
  const embed = readFileSync(path.join(HERE, "wasm_embed.js"), "utf8");
  const embedBytes = Number((/bytes:\s*(\d+)/.exec(embed) || [])[1]);
  const embedSha = (/sha256:\s*"([0-9a-f]{64})"/.exec(embed) || [])[1];
  check("/api/health wasm bytes+sha256 match wasm_embed.js", health.json.wasm.bytes === embedBytes && health.json.wasm.sha256 === embedSha, JSON.stringify(health.json.wasm));
  console.log(`       health: ${health.json.cyte} (${health.json.source}) · ${health.json.version} · wasm ${health.json.wasm.bytes} B · node ${health.json.node}`);

  // fixtures
  const fx = await get(B, "/api/fixtures");
  const names = (fx.json && fx.json.fixtures || []).map((f) => f.name);
  check(`GET /api/fixtures lists all ${EXPECTED_FIXTURES.length} saved fixtures`, fx.status === 200 && EXPECTED_FIXTURES.every((n) => names.includes(n)) && names.length === EXPECTED_FIXTURES.length, JSON.stringify(names));
  for (const n of EXPECTED_FIXTURES) {
    const r = await get(B, "/api/fixtures/" + n);
    check(`GET /api/fixtures/${n} → 200 valid JSON`, r.status === 200 && r.json !== null && typeof r.json === "object");
  }
  const fx404 = await get(B, "/api/fixtures/nope");
  check("GET /api/fixtures/nope → 404 {ok:false,error}", fx404.status === 404 && fx404.json.ok === false && /not found/.test(fx404.json.error));
  const fxBad = await get(B, "/api/fixtures/bad%20name!");
  check("GET /api/fixtures/bad name → 400 {ok:false,error}", fxBad.status === 400 && fxBad.json.ok === false);

  // fixture content: new fields landed and served offline
  const fUsdc = await get(B, "/api/fixtures/trace-usdc");
  check("fixture trace-usdc has selector, call_tree (3 frames), log_decodes (2)", fUsdc.json.selector === "0xe3ee160e" && fUsdc.json.selector_name === "transferWithAuthorization" && fUsdc.json.call_tree.length === 3 && fUsdc.json.call_tree_frames === 3 && fUsdc.json.log_decodes.length === 2 && fUsdc.json.revert_reason_kind === null);
  const fSwap = await get(B, "/api/fixtures/trace-swap");
  const fAgg = await get(B, "/api/fixtures/trace-aggregator");
  check("fixtures trace-swap 21 frames / trace-aggregator 33 frames, 9 logs, 3 decoded", fSwap.json.call_tree.length === 21 && fAgg.json.call_tree.length === 33 && fAgg.json.logs.length === 9 && fAgg.json.log_decodes.length === 3);
  const fPUsdc = await get(B, "/api/fixtures/pages-usdc");
  const fPSwap = await get(B, "/api/fixtures/pages-swap");
  const fPAgg = await get(B, "/api/fixtures/pages-aggregator");
  const sumSaving = (j) => (j.advice || []).reduce((s, a) => s + a.est_saving_gas, 0);
  check("fixture pages-usdc advice: 1 contract, 40,500 saveable (27.9% of tx)", fPUsdc.json.advice.length === 1 && sumSaving(fPUsdc.json) === 40500 && fPUsdc.json.advice[0].distinct_slots === 7 && fPUsdc.json.advice[0].distinct_pages === 6);
  check("fixture pages-swap advice: 6 contracts, 0 saveable (no wasted cold loads)", fPSwap.json.advice.length === 6 && sumSaving(fPSwap.json) === 0 && fPSwap.json.advice.every((a) => a.cold_loads === 0));
  check("fixture pages-aggregator: 33 pages, 9 contracts, 194,400 saveable (32.7%), top 0x1b68…e19c 64,800", fPAgg.json.page_count === 33 && fPAgg.json.advice.length === 9 && sumSaving(fPAgg.json) === 194400 && fPAgg.json.storage_gas === 331100 && fPAgg.json.storage_gas_pct === "55.7%" && fPAgg.json.advice[0].address === "0x1b68626dca36c7fe922fd2d55e4f631d962de19c" && fPAgg.json.advice[0].est_saving_gas === 64800);
  const fRec = await get(B, "/api/fixtures/receipts");
  check("fixture receipts: schema 2, wall 8 tiles, audit 58/58, par 1.39×, 16 can / 13 cannot, 11 gaps, 17 sources", fRec.json.schema === 2 && fRec.json.wall.length === 8 && fRec.json.wall.find((w) => w.id === "tests").big === "303" && fRec.json.audit.headline === "58/58" && fRec.json.parallel.headline === "1.39×" && fRec.json.serve.headline === "cyte serve" && fRec.json.traceFields.frames.length === 3 && fRec.json.claims.can.length === 16 && fRec.json.claims.cannot.length === 13 && fRec.json.gaps.length === 11 && fRec.json.sources.length === 17);
  check("receipts.wasm facts match the embedded module (bytes + sha256)", fRec.json.wasm.bytes === embedBytes && fRec.json.wasm.sha256 === embedSha);
  const fBw = await get(B, "/api/fixtures/bloodwork-samples");
  check("fixture bloodwork-samples → 7 real reports (eoa 85, bleed 1 bleed, clz_cancun 98, clz_monad 99, empty 100, usdc_tx 65, usdc_addr 80)", fBw.status === 200 && fBw.json.schema === 1 && Object.keys(fBw.json.samples).length === 7 && fBw.json.samples.eoa.report.score === 85 && fBw.json.samples.bleed.report.counts.bleed === 1 && fBw.json.samples.clz_cancun.report.score === 98 && fBw.json.samples.usdc_tx.report.score === 65 && fBw.json.samples.usdc_tx.report._meta.replay_match === true && fBw.json.samples.usdc_addr.report.score === 80 && fBw.json.samples.usdc_addr.report._meta.code_bytes === 1798, fBw.text.slice(0, 120));
  const fLive = await get(B, "/api/fixtures/live-demo");
  check("fixture live-demo → 200: real capture, every block has txs[] (len = tx_count), ≥ 2 deep_blocks, stats.window_blocks 20", fLive.status === 200 && fLive.json.blocks.length === DEMO_FEED.blocks.length && fLive.json.blocks.every((b) => Array.isArray(b.txs) && b.txs.length === b.tx_count) && fLive.json.deep_blocks.length === DEMO_FEED.deep_blocks.length && fLive.json.deep_blocks.length >= 2 && fLive.json.stats.window_blocks === 20, fLive.text.slice(0, 120));

  // validation error paths (no RPC needed)
  check("GET /api/trace (no tx) → 400", (await get(B, "/api/trace")).status === 400);
  const badTx = await get(B, "/api/trace?tx=0xdeadbeef");
  check("GET /api/trace?tx=0xdeadbeef → 400 with friendly error", badTx.status === 400 && /64 hex/.test(badTx.json.error));
  const badRpc = await get(B, "/api/trace?tx=" + USDC + "&rpc=ftp://evil");
  check("GET /api/trace bad rpc → 400", badRpc.status === 400 && /http/.test(badRpc.json.error));
  check("GET /api/trace bad limit → 400", (await get(B, "/api/trace?tx=" + USDC + "&limit=abc")).status === 400);
  check("GET /api/trace limit=0 → 400", (await get(B, "/api/trace?tx=" + USDC + "&limit=0")).status === 400);
  check("GET /api/pages (no tx) → 400", (await get(B, "/api/pages")).status === 400);
  check("GET /api/pages?tx=bad → 400", (await get(B, "/api/pages?tx=0x1234")).status === 400);
  check("GET /api/block (no id) → 400", (await get(B, "/api/block")).status === 400);
  const badId = await get(B, "/api/block?id=bogus");
  check("GET /api/block?id=bogus → 400 with friendly error", badId.status === 400 && /block number/.test(badId.json.error));
  const badMax = await get(B, "/api/block?id=0x8156574&max=0");
  check("GET /api/block?max=0 → 400 (max must be >= 1)", badMax.status === 400 && /max/.test(badMax.json.error));
  check("GET /api/block bad rpc → 400", (await get(B, "/api/block?id=latest&rpc=file:///x")).status === 400);

  if (!OFFLINE) {
    // live RPC paths
    console.log("\n== 2) live Monad RPC through the API ==");
    const unknown = await get(B, "/api/trace?tx=" + UNKNOWN_TX);
    check("trace unknown tx → 404 {ok:false,error:'…null result (not found)…'}", unknown.status === 404 && unknown.json.ok === false && /not found|null result/i.test(unknown.json.error), unknown.text.slice(0, 160));
    const unknownBlk = await get(B, "/api/block?id=0xdeadbeefdeadbeef");
    check("block unknown hash → 404 {ok:false,error}", unknownBlk.status === 404 && unknownBlk.json.ok === false && /not found|null result/i.test(unknownBlk.json.error));

    const tr = await get(B, "/api/trace?tx=" + USDC);
    const tj = tr.json;
    check("GET /api/trace USDC → 200 ok:true, status+logs match, 2 logs, _meta", tr.status === 200 && tj.ok === true && tj.status_match === true && tj.logs_match === true && tj.logs.length === 2 && tj._meta && tj._meta.command === "trace");
    check("GET /api/trace always includes steps (--opcodes): 1,674 steps", Array.isArray(tj.steps) && tj.steps.length === 1674 && tj.steps_shown === 1674 && tj.step_count === 1674);
    check("trace step schema: pc/opcode/op/gas_left/sp/top/mem/depth", ["pc", "opcode", "op", "gas_left", "sp", "top", "mem", "depth"].every((k) => k in tj.steps[0]));
    console.log(`       live trace new fields: selector=${tj.selector || "(absent — old binary)"} call_tree=${tj.call_tree ? tj.call_tree.length : "(absent)"} log_decodes=${tj.log_decodes ? tj.log_decodes.length : "(absent)"} revert_kind=${tj.revert_reason_kind === undefined ? "(absent)" : tj.revert_reason_kind}`);
    check("live trace new fields are well-formed when the cyte binary emits them", tj.call_tree === undefined || (Array.isArray(tj.call_tree) && tj.call_tree.length === 3 && tj.call_tree[0].kind === "root" && Array.isArray(tj.log_decodes) && tj.log_decodes.length === 2 && tj.selector === "0xe3ee160e"));

    const pg = await get(B, "/api/pages?tx=" + USDC);
    const pj = pg.json;
    check("GET /api/pages USDC → 200, 6 pages, storage_gas 75,100, 51.7%", pg.status === 200 && pj.ok === true && pj.page_count === 6 && pj.pages.length === 6 && pj.storage_gas === 75100 && pj.storage_gas_pct === "51.7%");
    check("pages page schema: address/page/slot_start/reads/writes/gas/cold_loads/pct_gas", ["address", "page", "slot_start", "reads", "writes", "gas", "cold_loads", "pct_gas"].every((k) => k in pj.pages[0]));
    console.log(`       live pages advice: ${pj.advice ? pj.advice.length + " contract(s), " + sumSaving(pj) + " saveable" : "(absent — old binary)"}`);
    check("live pages advice is well-formed when emitted (1 contract, 40,500 saveable)", pj.advice === undefined || (Array.isArray(pj.advice) && pj.advice.length === 1 && sumSaving(pj) === 40500));

    const bl = await get(B, "/api/block?id=0x8156574");
    const bj = bl.json;
    check("GET /api/block 0x8156574 → 200, 46/46 match, 48 conflicts, 238 pages, serial_equivalent", bl.status === 200 && bj.ok === true && bj.block === 135619956 && bj.replay.match === 46 && bj.replay.total === 46 && bj.replay.mismatches === 0 && bj.parallel.conflicts === 48 && bj.parallel.reexecutions === 33 && bj.parallel.critical_path === 7 && bj.parallel.serial_equivalent === true && bj.pages.page_count === 238);
    check("block schema: waves/txs/timing/pages", JSON.stringify(bj.parallel.waves) === "[13,16,12,2,1,1,1]" && bj.parallel.txs.length === 46 && bj.replay.txs.length === 47 && bj.replay.txs[0].system === true && !!bj.timing_ms && bj.pages.pages.length === 238);

    const latest = await get(B, "/api/block?id=latest&max=4");
    check("GET /api/block?id=latest&max=4 → 200, replayed ≤ 4 txs (--max honoured)", latest.status === 200 && latest.json.ok === true && latest.json.limit <= 4 && latest.json.replay.total <= 4 && latest.json.replay.txs.length === latest.json.limit, latest.text.slice(0, 180));
  } else {
    console.log("\n== 2) live RPC assertions skipped (--offline) ==");
  }

  // ==========================================================================================
  console.log("\n== 3) isolated copy with only a vendored binary (fallback path) ==");
  const isoA = path.join(tmpRoot, "iso-vendor", "monocyte", "dashboard");
  mkdirSync(path.join(isoA, "vendor"), { recursive: true });
  mkdirSync(path.join(isoA, "data"), { recursive: true });
  cpSync(path.join(HERE, "serve.mjs"), path.join(isoA, "serve.mjs"));
  cpSync(path.join(HERE, "wasm_embed.js"), path.join(isoA, "wasm_embed.js"));
  cpSync(path.join(HERE, "data", "receipts.json"), path.join(isoA, "data", "receipts.json"));
  const vendorExe = process.platform === "win32" ? path.join(HERE, "vendor", CYTE_NAME) : health.json.cytePath;
  cpSync(vendorExe, path.join(isoA, "vendor", CYTE_NAME));
  const s2 = await startServer(isoA, 8850 + pid);
  cleanup.push(() => stop(s2.proc));
  const h2 = await get(s2.base, "/api/health");
  check("fallback: /api/health → 200 ok, source 'vendored snapshot', platform binary", h2.status === 200 && h2.json.ok === true && h2.json.source === "vendored snapshot" && h2.json.cyte === "vendor/" + CYTE_NAME && /^cyte \d/.test(h2.json.version), h2.text.slice(0, 200));
  const fx2 = await get(s2.base, "/api/fixtures/receipts");
  check("fallback: fixtures served without build/", fx2.status === 200 && fx2.json.schema >= 2 && Array.isArray(fx2.json.verification));
  await stop(s2.proc);

  // ==========================================================================================
  console.log("\n== 3b) LIVE feed contract (--live-dir): 404 / fresh / stale / blocks / status ==");
  const live404 = await get(B, "/api/live");
  check("GET /api/live without a feed → 404 {ok:false,error:'live feed not running'}", live404.status === 404 && live404.json && live404.json.ok === false && live404.json.error === "live feed not running", live404.text.slice(0, 120));
  const liveBlocks404 = await get(B, "/api/live/blocks?limit=5");
  check("GET /api/live/blocks without a feed → 404", liveBlocks404.status === 404 && liveBlocks404.json.ok === false);
  const liveSt0 = await get(B, "/api/live/status");
  check("GET /api/live/status without a feed → 200 running:false, blocks 0, stale true", liveSt0.status === 200 && liveSt0.json.running === false && liveSt0.json.blocks === 0 && liveSt0.json.stale === true && liveSt0.json.head === null);
  check("POST /api/live → 405", (await get(B, "/api/live", { method: "POST" })).status === 405);
  check("GET /api/live/status has Cache-Control: no-store", (liveSt0.headers.get("cache-control") || "").includes("no-store"));

  const liveDir = path.join(tmpRoot, "live-feed");
  mkdirSync(liveDir, { recursive: true });
  const demoFeed = DEMO_FEED;
  const freshFeed = { ...demoFeed, generated_at_ms: Date.now() };
  writeFileSync(path.join(liveDir, "feed.json"), JSON.stringify(freshFeed));
  const s4 = await startServer(HERE, 8950 + pid, ["--live-dir", liveDir]);
  cleanup.push(() => stop(s4.proc));
  const L = s4.base;
  const live = await get(L, "/api/live");
  const lm = live.json && live.json._meta;
  check("GET /api/live (fresh feed) → 200: all demo blocks + deep_blocks, txs present, _meta{command:'cyte live', source:'live', age_ms, stale:false, binary}", live.status === 200 && live.json.schema === 1 && live.json.blocks.length === demoFeed.blocks.length && live.json.deep_blocks.length === demoFeed.deep_blocks.length && live.json.blocks[0].txs.length === live.json.blocks[0].tx_count && !!lm && lm.command === "cyte live" && lm.source === "live" && typeof lm.age_ms === "number" && lm.age_ms >= 0 && lm.age_ms < 5000 && lm.stale === false && typeof lm.binary === "string", live.text.slice(0, 200));
  check("/api/live → Cache-Control: no-store", (live.headers.get("cache-control") || "").includes("no-store"));
  const lb = await get(L, "/api/live/blocks?limit=5");
  check("GET /api/live/blocks?limit=5 → 5 blocks newest first + head + _meta", lb.status === 200 && lb.json.blocks.length === 5 && lb.json.blocks[0].number === demoFeed.blocks[0].number && lb.json.blocks[4].number === demoFeed.blocks[4].number && lb.json.head === demoFeed.head && lb.json.blocks[0].number > lb.json.blocks[4].number && lb.json._meta && lb.json._meta.source === "live");
  check("/api/live/blocks limit=0 and limit=abc → 400", (await get(L, "/api/live/blocks?limit=0")).status === 400 && (await get(L, "/api/live/blocks?limit=abc")).status === 400);
  const lst = await get(L, "/api/live/status");
  check("GET /api/live/status (fresh) → running:true, head, rpc, blocks, stale:false, generated_at_ms", lst.status === 200 && lst.json.running === true && lst.json.head === demoFeed.head && lst.json.rpc === demoFeed.rpc && lst.json.blocks === demoFeed.blocks.length && lst.json.stale === false && typeof lst.json.generated_at_ms === "number");
  writeFileSync(path.join(liveDir, "feed.json"), JSON.stringify({ ...demoFeed, generated_at_ms: Date.now() - 9000 }));
  const stale = await get(L, "/api/live");
  check("stale feed (generated 9 s ago) → _meta.stale:true, age_ms >= 5000; status.stale:true", stale.status === 200 && stale.json._meta.stale === true && stale.json._meta.age_ms >= 5000 && (await get(L, "/api/live/status")).json.stale === true);
  writeFileSync(path.join(liveDir, "feed.json"), "{not json");
  const badFeed = await get(L, "/api/live");
  check("unreadable feed.json → 404 live feed not running (never a crash)", badFeed.status === 404 && badFeed.json.ok === false);
  await stop(s4.proc);

  // ==========================================================================================
  console.log("\n== 3c) BLOODWORK API (/api/bloodwork via cyte) ==");
  // Use a loopback RPC so empty account handling is covered even in offline runs.
  const addr = "0x" + "12".repeat(20);
  let deployed = "0x";
  const rpc = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const call = JSON.parse(body);
    if (call.method !== "eth_getCode" || call.params[0] !== addr) return res.writeHead(400).end();
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ jsonrpc: "2.0", id: call.id, result: deployed }));
  });
  await new Promise((resolve, reject) => rpc.once("error", reject).listen(0, "127.0.0.1", resolve));
  try {
    const lookup = "/api/bloodwork?address=" + addr + "&rpc=" + encodeURIComponent("http://127.0.0.1:" + rpc.address().port);
    const missing = await get(B, lookup);
    check("address with no deployed code returns no score", missing.status === 404 && missing.json.reason === "no_code" && missing.json.address === addr && missing.json.code_bytes === 0 && !("score" in missing.json), missing.text);
    deployed = "0x00";
    const present = await get(B, lookup);
    check("one deployed STOP byte still gets a real report", present.status === 200 && present.json._meta.code_bytes === 1 && present.json.score === 100, present.text);
  } finally { rpc.close(); }
  const bwEoa = await get(B, "/api/bloodwork?code=0x3260013b506000545060c8545000");
  const hasBw = bwEoa.status === 200 && bwEoa.json && bwEoa.json.tool === "bloodwork";
  check("cyte binary supports bloodwork (GET /api/bloodwork?code=… → 200 report, no _meta): score 85, 0/3/0, 3 sorted warn findings", hasBw && bwEoa.json.score === 85 && bwEoa.json.counts.bleed === 0 && bwEoa.json.counts.warn === 3 && bwEoa.json.counts.info === 0 && !("_meta" in bwEoa.json) && bwEoa.json.findings.map((f) => f.id).join(",") === "extcodesize-eoa-check,origin-auth,page-hostile-static-storage" && (bwEoa.headers.get("cache-control") || "").includes("no-store"), bwEoa.text.slice(0, 180));
  const bwClz = await get(B, "/api/bloodwork?code=0x60011e00&spec=cancun");
  check("bloodwork static cancun: 0x60011e00 → 98, 0/0/2 (clz-non-portable, invalid-opcode); default monad → 99, 0/0/1", bwClz.status === 200 && bwClz.json.score === 98 && bwClz.json.spec === "cancun" && bwClz.json.counts.info === 2 && bwClz.json.findings.map((f) => f.id).join(",") === "clz-non-portable,invalid-opcode" && (await get(B, "/api/bloodwork?code=0x60011e00")).json.score === 99);
  const bwBleed = await get(B, "/api/bloodwork?code=0x60005450608054506101005450");
  check("bloodwork BLEED case: 3 slots / 3 pages → score 85, 1 bleed page-hostile-static-storage, evidence saving_gas=16200", bwBleed.status === 200 && bwBleed.json.counts.bleed === 1 && bwBleed.json.score === 85 && bwBleed.json.findings[0].id === "page-hostile-static-storage" && bwBleed.json.findings[0].evidence.includes("est_saving_gas=16200") && bwBleed.json.stats.static_surplus_pages === 2);
  const bwEmpty = await get(B, "/api/bloodwork?code=0x");
  check("bloodwork empty runtime 0x → 100, 0 findings, 0 bytes", bwEmpty.status === 200 && bwEmpty.json.score === 100 && bwEmpty.json.findings.length === 0 && bwEmpty.json.stats.bytes === 0);
  const bwNoMode = await get(B, "/api/bloodwork");
  const bwDual = await get(B, "/api/bloodwork?code=0x6001&tx=" + USDC);
  const bwBadSpec = await get(B, "/api/bloodwork?code=0x6001&spec=bogus");
  const bwBadCode = await get(B, "/api/bloodwork?code=0xzz");
  const bwOddCode = await get(B, "/api/bloodwork?code=0x123");
  const bwBadTx = await get(B, "/api/bloodwork?tx=0x1234");
  const bwBadAddr = await get(B, "/api/bloodwork?address=0x1234");
  const bwBadRpc = await get(B, "/api/bloodwork?tx=" + USDC + "&rpc=ftp://evil");
  check("/api/bloodwork 400s: no mode · dual mode · bad spec · bad hex · odd hex · bad tx (+tx field) · bad address (+address field) · bad rpc", bwNoMode.status === 400 && bwNoMode.json.ok === false && /missing mode/.test(bwNoMode.json.error) && bwDual.status === 400 && /only one/.test(bwDual.json.error) && bwBadSpec.status === 400 && /spec/.test(bwBadSpec.json.error) && bwBadCode.status === 400 && /hex/.test(bwBadCode.json.error) && bwOddCode.status === 400 && /even-length/.test(bwOddCode.json.error) && bwBadTx.status === 400 && bwBadTx.json.tx === "0x1234" && bwBadTx.json.command === "bloodwork" && bwBadAddr.status === 400 && bwBadAddr.json.address === "0x1234" && bwBadRpc.status === 400 && /http/.test(bwBadRpc.json.error));
  check("POST /api/bloodwork → 405", (await get(B, "/api/bloodwork", { method: "POST" })).status === 405);
  if (!OFFLINE) {
    const bwTx = await get(B, "/api/bloodwork?tx=" + USDC);
    check("bloodwork live tx (USDC): 200, score 65, 1/4/0, 5 findings, bleed page-hostile-traced-storage saving_gas=40500, _meta mode tx", bwTx.status === 200 && bwTx.json.score === 65 && bwTx.json.counts.bleed === 1 && bwTx.json.counts.warn === 4 && bwTx.json.findings.length === 5 && bwTx.json.findings[0].id === "page-hostile-traced-storage" && bwTx.json.findings[0].evidence.includes("saving_gas=40500") && bwTx.json._meta && bwTx.json._meta.command === "cyte bloodwork" && bwTx.json._meta.mode === "tx", bwTx.text.slice(0, 220));
    const bwAddr = await get(B, "/api/bloodwork?address=0x754704bc059f8c67012fed69bc8a327a5aafb603");
    check("bloodwork live address (USDC proxy): 200, score 80, 0/4/0, _meta mode address + code_bytes 1798", bwAddr.status === 200 && bwAddr.json.score === 80 && bwAddr.json.counts.bleed === 0 && bwAddr.json.counts.warn === 4 && bwAddr.json._meta && bwAddr.json._meta.mode === "address" && bwAddr.json._meta.address === "0x754704bc059f8c67012fed69bc8a327a5aafb603" && bwAddr.json._meta.code_bytes === 1798, bwAddr.text.slice(0, 220));
    const bwUnk = await get(B, "/api/bloodwork?tx=0x" + "ab".repeat(32));
    check("bloodwork unknown tx → 404 {ok:false, command:'bloodwork', tx, error:'…not found…'}", bwUnk.status === 404 && bwUnk.json.ok === false && bwUnk.json.command === "bloodwork" && bwUnk.json.tx === "0x" + "ab".repeat(32) && /not found|null result/i.test(bwUnk.json.error), bwUnk.text.slice(0, 180));
  } else {
    console.log("       live tx/address/unknown-tx bloodwork assertions skipped (--offline)");
  }

  // ==========================================================================================
  console.log("\n== 4) isolated copy with NO cyte binary (offline degradation) ==");
  const isoB = path.join(tmpRoot, "iso-nocyte", "monocyte", "dashboard");
  mkdirSync(path.join(isoB, "data"), { recursive: true });
  cpSync(path.join(HERE, "serve.mjs"), path.join(isoB, "serve.mjs"));
  cpSync(path.join(HERE, "index.html"), path.join(isoB, "index.html"));
  cpSync(path.join(HERE, "data", "receipts.json"), path.join(isoB, "data", "receipts.json"));
  const s3 = await startServer(isoB, 8900 + pid);
  cleanup.push(() => stop(s3.proc));
  const h3 = await get(s3.base, "/api/health");
  check("no binary: /api/health → 503 {ok:false,error:'binary not found…'}", h3.status === 503 && h3.json.ok === false && h3.json.error.startsWith(CYTE_NAME + " not found"), h3.text.slice(0, 160));
  const fx3 = await get(s3.base, "/api/fixtures/receipts");
  check("no binary: saved fixtures still served (200)", fx3.status === 200 && fx3.json.schema >= 2 && Array.isArray(fx3.json.verification));
  const tr3 = await get(s3.base, "/api/trace?tx=" + USDC);
  check("no binary: live trace → 503 {ok:false,error:'cannot run cyte…'}", tr3.status === 503 && tr3.json.ok === false && /cannot run cyte/.test(tr3.json.error), tr3.text.slice(0, 160));
  const idx3 = await get(s3.base, "/index.html");
  check("no binary: static index still served (fixtures + Lab still usable)", idx3.status === 200 && idx3.text.includes("MONOCYTE"));
  await stop(s3.proc);
}

main().catch((e) => { failed++; failures.push("ABORTED: " + (e && e.stack ? e.stack : e)); console.error(e); }).finally(async () => {
  for (const fn of cleanup.reverse()) { try { await fn(); } catch { /* ignore */ } }
  console.log(`\nServer test result: ${passed} passed, ${failed} failed`);
  if (failed) { console.log("Failures:\n - " + failures.join("\n - ")); process.exit(1); }
});
