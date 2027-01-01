#!/usr/bin/env node
// Pure-logic tests for the Monocyte Dashboard (no DOM, no browser, no network).
//   node dashboard/test_logic.mjs
// Covers: formatting/validation helpers, trace gas accounting, call trees, decoded logs,
// selectors/reverts, opcode explorer filters, block waves/conflicts/matrix/presets, page heat,
// 128-slot schematic grids, packing advice, Lab helpers, and receipts.json ↔ fixtures consistency.
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const C = require("./charts.js");
const Review = require("./bloodwork-review.js");
const P = require("./presets.js");
const DATA = path.join(here, "data");
const load = (name) => JSON.parse(readFileSync(path.join(DATA, name + ".json"), "utf8"));

let passed = 0, failed = 0;
const failures = [];
function check(name, fn) {
  try { fn(); passed++; console.log(`  ok   ${name}`); }
  catch (e) { failed++; failures.push(name + " — " + e.message); console.error(`  FAIL ${name}\n       ${e.message}`); }
}

// ---------------------------------------------------------------------------------------------
console.log("\n== formatting & validation ==");
check("formatting helpers", () => {
  assert.equal(C.fmtInt(1674), "1,674");
  assert.equal(C.fmtInt(-5), "-5");
  assert.equal(C.fmtInt(null), "—");
  assert.equal(C.fmtBytes(303061), "296.0 KiB");
  assert.equal(C.fmtBytes(1398272), "1.33 MiB");
  assert.equal(C.fmtBytes(640), "640 B");
  assert.equal(C.shortHex("0xc69f0b7f0537140ba19944a169b115634f9b52cd3ba29d28c7095b3663bc781a", 6, 4), "0xc69f0b…781a");
  assert.equal(C.shortAddr("0x754704bc059f8c67012fed69bc8a327a5aafb603"), "0x7547…b603");
  assert.equal(C.shortHash("0x8156574"), "0x8156574");
  assert.equal(C.shortWord("0x0000000000000000000000000000000000000000000000000000000000000064"), "0x000000…0064");
  assert.equal(C.weiToMon("0xde0b6b3a7640000"), "1 MON");
  assert.equal(C.weiToMon("0x0"), "0 MON");
  assert.equal(C.pct(40500, 144985), 27.9);
  assert.equal(C.hexAdd("0x0", 127), "0x7f");
  assert.equal(C.splitDisplay("296.0 KiB").value, "296.0");
  assert.ok(C.logPos(100, 100, 100000) < 0.2 && C.logPos(100000, 100, 100000) === 1);
  assert.equal(C.fmtSigned(8100), "+8,100");
  assert.equal(C.fmtSigned(-2), "−2");
  assert.equal(C.fmtSigned(0), "0");
  assert.equal(C.parseQuantity("0x10", 0), 16);
  assert.equal(C.fmtMs(3.14), "3.14 ms");
  assert.equal(C.fmtUtc(0), "—");
  assert.ok(C.fmtUtc(1798729323).endsWith("UTC"));
});
check("validateTx: valid / empty / bad", () => {
  const ok = "0x" + "ab".repeat(32);
  assert.equal(C.validateTx("  " + ok + " ").value, ok);
  assert.ok(C.validateTx("").error.includes("Paste"));
  assert.ok(C.validateTx("0xdeadbeef").error.includes("Invalid transaction hash"));
  assert.ok(C.validateTx("ab".repeat(32)).error.includes("Invalid transaction hash"));
});
check("validateBlockId / validateRpc / validateMax", () => {
  assert.equal(C.validateBlockId("latest").ok, true);
  assert.equal(C.validateBlockId("124855629").ok, true);
  assert.equal(C.validateBlockId("0x8156574").ok, true);
  assert.ok(C.validateBlockId("bogus").error.includes("Invalid block id"));
  assert.ok(C.validateBlockId("").error.includes("Enter a block"));
  assert.equal(C.validateRpc("").value, "");
  assert.equal(C.validateRpc("https://rpc2.monad.xyz").ok, true);
  assert.ok(C.validateRpc("ftp://evil").error.includes("http(s)://"));
  assert.equal(C.validateMax("").value, null);
  assert.equal(C.validateMax("4").value, 4);
  assert.ok(C.validateMax("0").error.includes("between"));
  assert.ok(C.validateMax("abc").error.includes("whole number"));
});

// ---------------------------------------------------------------------------------------------
console.log("\n== trace: gas accounting, filters, jumps ==");
const usdc = load("trace-usdc"), swap = load("trace-swap"), agg = load("trace-aggregator");
const usdcSteps = C.normalizeSteps(usdc.steps);
const usdcA = C.analyzeTrace(usdc.steps, { complete: true, finalGas: usdc.gas_remaining });

check("USDC trace basic shape", () => {
  assert.equal(usdc.ok, true);
  assert.equal(usdc.steps.length, 1674);
  assert.equal(usdc.gas_used, 144985);
  assert.equal(usdc.logs.length, 2);
  assert.equal(usdc.gas_remaining, 2318);
});
check("analyzeTrace: deltas, attribution, hottest, opcodes", () => {
  assert.equal(usdcA.steps.length, 1674);
  assert.equal(usdcA.deltas[0], 3);
  assert.equal(usdcA.deltas[1673], usdcSteps[1673].gas - usdc.gas_remaining);
  assert.equal(usdcA.attributedGas, 121065);
  assert.equal(usdcA.maxDelta, 19900);
  assert.equal(usdcA.byOpcode.length, 66);
  assert.deepEqual(usdcA.byOpcode.slice(0, 3).map((r) => r.op), ["SLOAD", "SSTORE", "EXTCODESIZE"]);
  assert.equal(usdcA.byOpcode[0].gas, 49400);
  assert.deepEqual(usdcA.storageOps.slice(0, 3), [48, 76, 206]);
  const hot = C.hottestSteps(usdcA.steps, usdcA.deltas, 6);
  assert.equal(hot.length, 6);
  assert.equal(hot[0].index, 1331);
  assert.equal(hot[0].op, "SSTORE");
  assert.equal(hot[0].delta, 19900);
  for (let i = 1; i < hot.length; i++) assert.ok(hot[i - 1].delta >= hot[i].delta);
});
check("gasDeltas: incomplete trace leaves last delta null", () => {
  const partial = C.gasDeltas(usdcSteps.slice(0, 10), { complete: false, finalGas: 0 });
  assert.equal(partial.length, 10);
  assert.equal(partial[9], null);
  assert.equal(partial[0], 3);
});
check("topOpcodeRows: top 12 + aggregated Other (13 rows for USDC & swap)", () => {
  const rows = C.topOpcodeRows(usdcA.byOpcode, 12);
  assert.equal(rows.length, 13);
  assert.equal(rows[12].other, true);
  assert.ok(rows[12].op.startsWith("Other (54)"));
  const total = rows.reduce((s, r) => s + r.gas, 0);
  assert.equal(Math.round(total), 121065);
  const swapA = C.analyzeTrace(swap.steps, { complete: true, finalGas: swap.gas_remaining });
  assert.equal(C.topOpcodeRows(swapA.byOpcode, 12).length, 13);
});
check("filterSteps: query / storage-only / depth / step / pc / range", () => {
  const st = C.filterSteps(usdcSteps, { query: "SSTORE" });
  assert.equal(st.length, 3);
  assert.ok(st.every((i) => usdcSteps[i].op === "SSTORE"));
  const storage = C.filterSteps(usdcSteps, { storageOnly: true });
  assert.equal(storage.length, 17);
  assert.ok(storage.every((i) => C.isStorageOp(usdcSteps[i].op)));
  const d1 = C.filterSteps(usdcSteps, { storageOnly: true, depth: "1" });
  assert.ok(d1.length > 0 && d1.length < 17 && d1.every((i) => usdcSteps[i].depth === 1));
  assert.deepEqual(C.filterSteps(usdcSteps, { query: "#5" }), [5]);
  const pc = usdcSteps[7].pc;
  assert.deepEqual(C.filterSteps(usdcSteps, { query: "0x" + pc.toString(16) }).includes(7), true);
  assert.deepEqual(C.filterSteps(usdcSteps, { query: "#5", storageOnly: true }), []);
  const range = C.filterSteps(usdcSteps, { range: [899, 1262] });
  assert.equal(range.length, 364);
  assert.equal(range[0], 899);
  assert.equal(range[range.length - 1], 1262);
  const rs = C.filterSteps(usdcSteps, { range: [48, 900], storageOnly: true });
  const expectedRs = C.storageOpIndices(usdcSteps).filter((i) => i >= 48 && i <= 900);
  assert.ok(expectedRs.length > 0);
  assert.deepEqual(rs, expectedRs);
  assert.ok(rs.every((i) => C.isStorageOp(usdcSteps[i].op)));
});
check("nextStorageOp: next / next / prev walk", () => {
  assert.equal(C.nextStorageOp(usdcSteps, -1, 1), 48);
  const second = C.nextStorageOp(usdcSteps, 48, 1);
  assert.equal(second, 76);
  assert.equal(C.nextStorageOp(usdcSteps, second, -1), 48);
  assert.equal(C.nextStorageOp(usdcSteps, -1, -1), -1);
  assert.equal(C.nextStorageOp(usdcSteps, 1673, 1), -1);
});

// ---------------------------------------------------------------------------------------------
console.log("\n== trace: call tree, selector, revert, decoded logs ==");
const tree = C.callTreeFrames(usdc);
check("callTreeFrames(USDC): 3 nested DELEGATECALL frames", () => {
  assert.equal(tree.count, 3);
  assert.equal(tree.hasTree, true);
  assert.equal(tree.maxDepth, 2);
  assert.deepEqual(tree.frames.map((f) => f.kind), ["root", "delegatecall", "delegatecall"]);
  assert.deepEqual(tree.frames.map((f) => f.depth), [0, 1, 2]);
  assert.deepEqual(tree.frames.map((f) => f.parent), [null, 0, 1]);
  assert.equal(tree.frames[0].gas_in, 123383);
  assert.equal(tree.frames[0].gas_out, 2318);
  assert.equal(tree.frames[0].gas_used, 121065);
  assert.equal(tree.frames[0].share, 1);
  assert.equal(tree.frames[2].steps, 364);
  assert.deepEqual(C.frameRange(tree.frames[2]), [899, 1262]);
  assert.equal(tree.frames[2].exit_step - tree.frames[2].entry_step + 1, tree.frames[2].steps);
});
check("callTreeFrames: swap 21 frames, aggregator 33 frames (depth 8), all ranges valid", () => {
  const ts = C.callTreeFrames(swap), ta = C.callTreeFrames(agg);
  assert.equal(ts.count, 21);
  assert.equal(ta.count, 33);
  assert.equal(ts.maxDepth, 6);
  assert.equal(ta.maxDepth, 8);
  for (const [t, maxStep] of [[ts, swap.steps.length - 1], [ta, agg.steps.length - 1]]) {
    for (const f of t.frames) {
      assert.ok(f.entry_step >= 0 && f.exit_step <= maxStep && f.entry_step <= f.exit_step, "range " + f.index);
      assert.ok(f.gas_in >= 0 && f.gas_out >= 0 && f.gas_used >= 0);
      assert.ok(["ok", "revert", "halt"].includes(f.outcome));
    }
  }
});
check("callTreeFrames: missing call_tree falls back to one synthetic root", () => {
  const fallback = C.callTreeFrames({ to: "0xabc", step_count: 50, steps: new Array(50), gas_used: 21000, status: "success" });
  assert.equal(fallback.hasTree, false);
  assert.equal(fallback.count, 1);
  assert.equal(fallback.frames[0].steps, 50);
  assert.equal(fallback.frames[0].gas_used, 21000);
  assert.equal(fallback.frames[0].outcome, "ok");
  const rev = C.callTreeFrames({ to: "0xabc", step_count: 5, gas_used: 500, status: "revert" });
  assert.equal(rev.frames[0].outcome, "revert");
});
check("selectorInfo: known USDC selector, unknown swap/aggregator, missing", () => {
  const su = C.selectorInfo(usdc), ss = C.selectorInfo(swap), sa = C.selectorInfo(agg);
  assert.equal(su.selector, "0xe3ee160e");
  assert.equal(su.name, "transferWithAuthorization");
  assert.ok(su.signature.startsWith("transferWithAuthorization(address,address"));
  assert.equal(su.known, true);
  assert.ok(su.label.includes("transferWithAuthorization"));
  assert.equal(ss.selector, "0xdd8d36ab");
  assert.equal(ss.known, false);
  assert.ok(ss.label.includes("unknown selector"));
  assert.equal(sa.selector, "0x0c7abd22");
  assert.equal(C.selectorInfo({}).label, null);
});
check("revertInfo: error / panic / raw / empty / none", () => {
  assert.equal(C.revertInfo(usdc).active, false);
  const e = C.revertInfo({ status: "revert", revert_reason_kind: "error", revert_reason: 'Error("insufficient allowance")' });
  assert.equal(e.active, true);
  assert.ok(e.title.includes("Error(string)"));
  assert.equal(e.text, 'Error("insufficient allowance")');
  assert.ok(C.revertInfo({ status: "revert", revert_reason_kind: "panic", revert_reason: "Panic(0x11)" }).title.includes("Panic"));
  assert.ok(C.revertInfo({ status: "revert", revert_reason_kind: "raw", revert_reason: "0xdead" }).title.includes("raw"));
  assert.ok(C.revertInfo({ status: "revert", revert_reason_kind: "empty" }).title.includes("no reason"));
  const bare = C.revertInfo({ status: "revert" });
  assert.equal(bare.active, true);
  assert.equal(bare.kind, null);
});
check("logCards(USDC): AuthorizationUsed + Transfer decoded with args", () => {
  const logs = C.logCards(usdc);
  assert.equal(logs.length, 2);
  assert.equal(logs[0].kind, "AuthorizationUsed");
  assert.equal(logs[1].kind, "Transfer");
  assert.equal(logs[1].decoded.kind, "Transfer");
  const args = Object.fromEntries(logs[1].decoded.args.map((a) => [a.k, a.v]));
  assert.equal(args.from, "0xa2e8d7ba5dc2718711e5b0c9f46b3db3787e4787");
  assert.equal(args.to, "0x1995159c8d4df2268a17c0169a80f0e7d11a7424");
  assert.equal(args.value, "100");
  assert.equal(logs[0].decoded.args.length, 2);
});
check("logCards(swap): Swap + 2 decoded Transfers; raw logs kept", () => {
  const logs = C.logCards(swap);
  assert.equal(logs.length, 3);
  assert.deepEqual(logs.map((l) => l.kind), ["Swap", "Transfer", "Transfer"]);
  assert.equal(logs[0].decoded, null);
  assert.ok(logs[0].label && logs[0].label.startsWith("Swap"));
  assert.equal(logs[1].decoded.args.find((a) => a.k === "value").v, "35807371876532576");
  assert.equal(logs[2].decoded.args.find((a) => a.k === "value").v, "24832303");
});
check("logCards(aggregator): 9 logs, 3 decoded Transfers, unknown keep raw topics", () => {
  const logs = C.logCards(agg);
  assert.equal(logs.length, 9);
  assert.equal(logs.filter((l) => l.decoded && l.kind === "Transfer").length, 3);
  assert.equal(logs.filter((l) => l.kind === "Transfer").length, 3);
  assert.ok(logs.some((l) => !l.decoded && l.topics.length >= 1));
  const decodedIdx = logs.filter((l) => l.decoded).map((l) => l.index);
  assert.deepEqual(decodedIdx, [1, 3, 6]);
});
check("parseDecodedLog: edge cases", () => {
  assert.equal(C.parseDecodedLog("garbage"), null);
  assert.deepEqual(C.parseDecodedLog("Ping()"), { kind: "Ping", args: [] });
  const p = C.parseDecodedLog("Swap(sender 0xabc, amount0 -5, data (1, 2))");
  assert.equal(p.kind, "Swap");
  assert.equal(p.args.length, 3);
  assert.equal(p.args[2].v, "(1, 2)");
  assert.equal(C.parseDecodedLog("Transfer(from 0xa, to 0xb, value 100)").args[2].v, "100");
});
check("topicLabel: known + unknown", () => {
  assert.ok(C.topicLabel("0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef").startsWith("Transfer"));
  assert.equal(C.topicLabel("0xdead"), null);
});

// ---------------------------------------------------------------------------------------------
console.log("\n== blocks: waves, conflicts, matrix, presets ==");
const demo = load("block-demo"), unlock = load("block-unlock"), emo = load("block-emo-day1"), act = load("block-monad-ten");
const ba71 = load("block-815ba71");

check("block-demo: rows, pairing, system tx, conflicts", () => {
  const rows = C.txTableRows(demo);
  assert.equal(rows.length, 47);
  assert.equal(rows.filter((r) => r.system).length, 1);
  assert.equal(rows[0].system, true);
  assert.equal(rows[0].parIndex, null);
  assert.equal(rows.filter((r) => !r.system && r.matched).length, 46);
  assert.equal(rows.filter((r) => !r.matched).length, 0);
  assert.equal(rows[1].parIndex, 0);
  assert.equal(rows[46].parIndex, 45);
  const rows5 = rows.find((r) => r.parIndex === 5);
  assert.deepEqual(rows5.conflicts, [2, 4]);
  assert.equal(rows5.wave, 2);
  assert.equal(rows5.reexecuted, true);
});
check("waveLayout(block-demo): 7 waves [13,16,12,2,1,1,1], 46 txs", () => {
  const L = C.waveLayout(demo.parallel);
  assert.deepEqual(L.waveCounts, [13, 16, 12, 2, 1, 1, 1]);
  assert.equal(L.waves.length, 7);
  assert.equal(L.waves.reduce((s, w) => s + w.txs.length, 0), 46);
});
check("conflictMatrix(block-demo): 48 edges, 46 txs, 1,081 lower-triangle cells", () => {
  const M = C.conflictMatrix(demo.parallel);
  assert.equal(M.n, 46);
  assert.equal(M.edgeCount, 48);
  assert.equal(M.n * (M.n + 1) / 2, 1081);
  assert.equal(M.edges.filter((e) => e.from === 5).length, 2);
  const lines = C.conflictLines(demo.parallel);
  assert.equal(lines.length, 33);
  assert.ok(lines.includes("tx[5] conflicted with [2, 4] (wave 2)"));
});
check("parallelism(block-demo): 6.5× (CLI string) · exact 6.57× · serial_equivalent", () => {
  const p = C.parallelism(demo.parallel);
  assert.equal(p.speedupText, "6.5×");
  assert.equal(p.computedText, "6.6×");
  assert.equal(p.speedup, 6.57);
  assert.equal(p.criticalPath, 7);
  assert.equal(p.txCount, 46);
  assert.equal(p.reexecutions, 33);
  assert.equal(p.conflicts, 48);
  assert.equal(p.serialEquivalent, true);
  assert.equal(p.ran, true);
});
check("unlock day: 98/98, 478 edges, 26 waves, 3.7×, 541 pages, 39.3%", () => {
  const p = C.parallelism(unlock.parallel), L = C.waveLayout(unlock.parallel), M = C.conflictMatrix(unlock.parallel);
  assert.equal(unlock.replay.match, 98); assert.equal(unlock.replay.total, 98);
  assert.equal(p.speedupText, "3.7×"); assert.equal(p.criticalPath, 26); assert.equal(p.conflicts, 478); assert.equal(p.reexecutions, 85);
  assert.equal(L.waves.length, 26);
  assert.equal(M.edgeCount, 478);
  assert.equal(M.n * (M.n + 1) / 2, 4851);
  assert.equal(unlock.pages.page_count, 541);
  assert.ok(unlock.pages.storage_pct.startsWith("39.3"));
  assert.equal(C.txTableRows(unlock).length, 99);
  assert.equal(C.txTableRows(unlock).filter((r) => r.system).length, 1);
});
check("$EMO launch day: 53/53, 10.6×, 23 edges, 5 waves, 334 pages, 56.7%", () => {
  const p = C.parallelism(emo.parallel), L = C.waveLayout(emo.parallel);
  assert.equal(emo.spec, "monad-eight"); assert.equal(emo.page_model, "monad-ten");
  assert.equal(emo.replay.match, 53); assert.equal(emo.replay.total, 53);
  assert.equal(p.speedupText, "10.6×"); assert.equal(p.conflicts, 23); assert.equal(p.criticalPath, 5);
  assert.equal(L.waves.length, 5); assert.equal(emo.pages.page_count, 334);
  assert.ok(emo.pages.storage_pct.startsWith("56.7"));
});
check("MONAD_TEN activation: 14/14, 7.0×, 6 edges, 2 waves, 330 pages, 56.1%", () => {
  const p = C.parallelism(act.parallel), L = C.waveLayout(act.parallel);
  assert.equal(act.replay.match, 14); assert.equal(act.replay.total, 14);
  assert.equal(p.speedupText, "7.0×"); assert.equal(p.conflicts, 6); assert.equal(p.criticalPath, 2);
  assert.equal(L.waves.length, 2); assert.equal(act.pages.page_count, 330);
  assert.ok(act.pages.storage_pct.startsWith("56.1"));
});
check("BLOCK_PRESETS (8) all match their fixture files", () => {
  assert.equal(C.BLOCK_PRESETS.length, 8);
  for (const b of C.BLOCK_PRESETS) {
    const d = load(b.fixture);
    const p = C.parallelism(d.parallel);
    assert.equal(d.block_hex, b.id, b.fixture + " hex");
    assert.equal(d.replay.match, b.match, b.fixture + " match");
    assert.equal(d.replay.total, b.total, b.fixture + " total");
    assert.equal(p.speedupText, b.speedup, b.fixture + " speedup");
    assert.equal(p.conflicts, b.conflicts, b.fixture + " conflicts");
    assert.equal(d.replay.mismatches, 0, b.fixture + " mismatches");
  }
  assert.equal(ba71.replay.match, 24);
  assert.equal(C.parallelism(ba71.parallel).speedupText, "1.1×");
  assert.equal(C.conflictMatrix(ba71.parallel).edgeCount, 161);
  assert.equal(C.waveLayout(ba71.parallel).waves.length, 21);
});

// ---------------------------------------------------------------------------------------------
console.log("\n== pages: heat, 128-slot grids, packing advice ==");
const pUsdc = load("pages-usdc"), pSwap = load("pages-swap"), pAgg = load("pages-aggregator");
check("pageHeat(USDC): 6 pages, 75,100 storage gas, top 28,100, slot_end = start + 127", () => {
  const h = C.pageHeat(pUsdc.pages);
  assert.equal(h.items.length, 6);
  assert.equal(h.totalGas, 75100);
  assert.equal(h.maxGas, 28100);
  assert.equal(h.items[0].gas, 28100);
  assert.equal(h.items[0].level, 4);
  assert.equal(h.items[0].slot_end, C.hexAdd(h.items[0].slot_start, 127));
  assert.equal(pUsdc.page_count, 6);
  assert.equal(pUsdc.storage_gas, 75100);
  assert.ok(pUsdc.storage_gas_pct.startsWith("51.7"));
});
check("pageGrid: 128 cells, exact touched / write / cold counts, deterministic, differs by page", () => {
  for (const p of pUsdc.pages.concat(pSwap.pages.slice(0, 5))) {
    const g = C.pageGrid(p);
    assert.equal(g.cells.length, 128);
    const touched = g.cells.filter((c) => c.state > 0).length;
    const writes = g.cells.filter((c) => c.state === 2).length;
    const cold = g.cells.filter((c) => c.cold).length;
    assert.equal(touched, Math.min(128, p.reads + p.writes));
    assert.equal(writes, Math.min(p.writes, touched));
    assert.equal(cold, p.cold_loads);
    assert.ok(g.cells.every((c) => !c.cold || c.state > 0));
    assert.deepEqual(C.pageGrid(p), g);
  }
  assert.notDeepEqual(C.pageGrid(pUsdc.pages[0]).cells, C.pageGrid(pUsdc.pages[1]).cells);
  const zero = C.pageGrid({ page: "0x0", slot_start: "0x0", reads: 0, writes: 0, cold_loads: 0 });
  assert.equal(zero.cells.filter((c) => c.state > 0).length, 0);
});
check("adviceSummary(USDC): one contract, 40,500 gas saveable (27.9% of tx), 7 slots / 6 → 1 page", () => {
  const a = C.adviceSummary(pUsdc.advice, pUsdc.gas_used, pUsdc.storage_gas);
  assert.equal(a.hasAdvice, true);
  assert.equal(a.contracts, 1);
  assert.equal(a.totalSaving, 40500);
  assert.equal(a.pctOfTx, 27.9);
  assert.equal(a.wastedCold, 5);
  assert.equal(a.top.address, "0x754704bc059f8c67012fed69bc8a327a5aafb603");
  assert.equal(a.top.distinct_slots, 7);
  assert.equal(a.top.distinct_pages, 6);
  assert.equal(a.top.min_pages, 1);
  assert.equal(a.top.est_saving_gas, 40500);
  assert.equal(a.storageGas, 75100);
});
check("adviceSummary(swap): no wasted cold pages — 6 contracts, 0 saving", () => {
  const a = C.adviceSummary(pSwap.advice, pSwap.gas_used, pSwap.storage_gas);
  assert.equal(a.contracts, 6);
  assert.equal(a.totalSaving, 0);
  assert.equal(a.wastedCold, 0);
  assert.equal(a.pctOfTx, 0);
  assert.equal(a.savers.length, 0);
  assert.equal(a.rows.length, 6);
});
check("adviceSummary(aggregator): 9 contracts, 194,400 gas saveable (32.7%), top 0x1b68…e19c 64,800", () => {
  const a = C.adviceSummary(pAgg.advice, pAgg.gas_used, pAgg.storage_gas);
  assert.equal(a.contracts, 9);
  assert.equal(a.totalSaving, 194400);
  assert.equal(a.pctOfTx, 32.7);
  assert.equal(a.savers.length, 8);
  assert.equal(a.totalSlots, 52);
  assert.equal(a.totalPages, 33);
  assert.equal(a.wastedCold, 24);
  assert.equal(a.top.address, "0x1b68626dca36c7fe922fd2d55e4f631d962de19c");
  assert.equal(a.top.distinct_slots, 22);
  assert.equal(a.top.distinct_pages, 9);
  assert.equal(a.top.est_saving_gas, 64800);
  for (let i = 1; i < a.rows.length; i++) assert.ok(a.rows[i - 1].est_saving_gas >= a.rows[i].est_saving_gas);
  assert.equal(pAgg.page_count, 33);
  assert.equal(pAgg.pages.length, 33);
  assert.ok(pAgg.storage_gas_pct.startsWith("55.7"));
});
check("adviceSummary: missing advice[] handled gracefully", () => {
  const a = C.adviceSummary(undefined, 1000, 100);
  assert.equal(a.hasAdvice, false);
  assert.equal(a.rows.length, 0);
  assert.equal(a.totalSaving, 0);
  assert.equal(a.top, null);
});
check("FIXTURE_LINKS point at existing fixtures (trace ×3, pages ×3)", () => {
  const files = readdirSync(DATA).filter((f) => f.endsWith(".json"));
  for (const f of C.FIXTURE_LINKS.trace) {
    assert.ok(files.includes(f.fixture + ".json"), f.fixture);
    assert.ok(files.includes(f.pages + ".json"), f.pages);
  }
  for (const f of C.FIXTURE_LINKS.pages) assert.ok(files.includes(f.fixture + ".json"), f.fixture);
});

// ---------------------------------------------------------------------------------------------
console.log("\n== lab helpers + presets ==");
check("labDelta: more / less / identical / invalid", () => {
  assert.equal(C.labDelta(8103, 2103).delta, 6000);
  assert.equal(C.labDelta(8103, 2103).text, "+6,000 gas on Monad vs Cancun");
  assert.equal(C.labDelta(8103, 2103).direction, "more");
  assert.equal(C.labDelta(20, 100000).direction, "less");
  assert.equal(C.labDelta(21000, 21000).direction, "same");
  assert.equal(C.labDelta(21000, 21000).text, "Identical gas on both specs");
  assert.equal(C.labDelta(undefined, 5).text, "No gas data");
});
check("wasmFinalGas: frame / tx / cap / hex", () => {
  assert.equal(C.wasmFinalGas({ gas: 100000 }, { gas_used: 8103 }), 100000 - 8103);
  assert.equal(C.wasmFinalGas({ gas: 1000000, tx: { gas: 21000 } }, { gas_used: 21000 }), 0);
  assert.equal(C.wasmFinalGas({ gas: 90000000 }, { gas_used: 1 }), 30000000 - 1);
  assert.equal(C.wasmFinalGas({ gas: "0x186a0" }, { gas_used: 1000 }), 99000);
});
check("presets: 9 experiments, unique ids, buildRequest shape", () => {
  assert.equal(P.PRESETS.length, 9);
  assert.equal(new Set(P.PRESETS.map((p) => p.id)).size, 9);
  const cold = P.buildRequest(P.presetById("sload-cold"), "monad", true);
  assert.deepEqual(cold, { spec: "monad", gas: 100000, code: "0x600054", trace: true });
  const tx = P.buildRequest(P.presetById("tx-sstore"), "cancun", false);
  assert.equal(tx.spec, "cancun");
  assert.equal(tx.tx.gas, 100000);
  assert.equal(tx.accounts.length, 1);
  assert.equal(tx.trace, undefined);
  assert.equal(P.presetById("nope"), null);
  assert.equal(C.opCategory("SLOAD"), "storage");
  assert.equal(C.opCategory("PUSH32"), "stack");
  assert.equal(C.opCategory("LOG2"), "log");
});

// ---------------------------------------------------------------------------------------------
console.log("\n== receipts.json ↔ fixtures / wall / new receipts ==");
const R = load("receipts");
const meta = require("./wasm_embed.js");

check("receipts schema 2 + top-level sections", () => {
  assert.equal(R.schema, 2);
  for (const k of ["wall", "verification", "audit", "parallel", "serve", "traceFields", "mainnet", "footprint", "startup", "wasm", "inProcess", "parallelAnalyzer", "claims", "gaps", "sources", "reproduce", "finePrint"]) {
    assert.ok(R[k], "missing " + k);
  }
  assert.equal(R.wall.length, 8);
  assert.deepEqual(R.wall.map((w) => w.id), ["fuzz", "diff", "mainnet", "p256", "tests", "size", "speed", "purity"]);
  assert.equal(R.wall.find((w) => w.id === "tests").detail.includes("editable in receipts.json"), true);
  assert.equal(R.wall.find((w) => w.id === "fuzz").big + "/" + R.wall.find((w) => w.id === "fuzz").rest, "1,494/1,500");
  assert.equal(R.wall.find((w) => w.id === "tests").big + "/" + R.wall.find((w) => w.id === "tests").rest, "303/303");
  assert.equal(R.wall.find((w) => w.id === "size").big, "130");
  assert.equal(R.verification.find((v) => v.id === "tests").value, "303");
  assert.ok(R.wall.find((w) => w.id === "tests").detail.includes("362 demo checks"));
  assert.ok(R.wall.find((w) => w.id === "size").detail.includes("348 KB"));
  assert.ok(R.wall.find((w) => w.id === "fuzz").detail.includes("0 engine mismatches"));
  assert.equal(R.verification.length, 13);
  assert.equal(new Set(R.verification.map((v) => v.id)).size, R.verification.length);
  for (const id of ["audit", "par", "serve", "calltree", "tests", "mainnet", "fuzz", "diff", "p256"]) {
    assert.ok(R.verification.find((v) => v.id === id), "verification " + id);
  }
});
check("receipts.audit: 58/58 blocks clean, 1,304/1,304 txs across MonadEight / MonadNine / MonadTen", () => {
  const a = R.audit;
  assert.equal(a.headline, "58/58");
  const sum = (k) => a.eras.reduce((s2, e) => s2 + e[k], 0);
  assert.equal(sum("blocks"), 58);
  assert.equal(sum("clean"), 58);
  assert.equal(sum("checked"), 1304);
  assert.equal(sum("matched"), 1304);
  assert.equal(sum("mismatches"), 0);
  assert.equal(a.eras.length, 7);
  assert.ok(a.eras.every((e) => e.clean === e.blocks && e.checked === e.matched && e.mismatches === 0));
  assert.equal(a.eras.find((e) => e.era === "Recent · latest 15").checked, 133);
  assert.equal(a.eras.find((e) => e.era === "$EMO launch day").checked, 285);
  assert.equal(a.eras.find((e) => e.era === "Era ~89.525M").checked, 111);
  assert.equal(a.stats[1].v, "1,304/1,304");
  assert.ok(a.text.includes("1,304 / 1,304"));
  assert.ok(a.text.includes("MonadEight") && a.text.includes("MonadNine") && a.text.includes("MonadTen"));
  assert.ok(a.text.includes("814 / 814"));
  assert.ok(a.eras.some((e) => e.note && e.note.includes("MonadNine")));
  assert.ok(!JSON.stringify(R).includes("1,283"));
});
check("receipts.parallel: pipelined executor beats serial — 1.39× / 1.06×, synthetic 2.01×, caveats", () => {
  const p = R.parallel;
  assert.equal(p.headline, "1.39×");
  assert.equal(p.real.length, 2);
  assert.equal(p.real[0].vsSerial, "1.39×");
  assert.equal(p.real[0].serial, "42.28 ms");
  assert.equal(p.real[0].total, "26.76 ms");
  assert.equal(p.real[0].workers, 4);
  assert.equal(p.real[1].vsSerial, "1.06×");
  assert.equal(p.real[1].total, "60.88 ms");
  assert.equal(p.synthetic.headline, "2.01×");
  assert.equal(p.synthetic.rows.length, 3);
  const best = p.synthetic.rows.find((r) => r.n === 128);
  assert.equal(best.x, "2.01×"); assert.equal(best.bestW, 4);
  assert.equal(p.synthetic.rows.find((r) => r.n === 64).vs1w, "2.72×");
  assert.equal(p.scales.length, 3);
  assert.ok(p.caveat.includes("serial-dependency floor") && p.caveat.toLowerCase().includes("conflict-wave") && p.caveat.includes("serial_equivalent"));
  assert.ok(p.intro.includes("42.28 ms → 26.76 ms"));
});
check("receipts.serve + traceFields consistent with fixtures", () => {
  assert.equal(R.serve.headline, "cyte serve");
  assert.equal(R.serve.points.length, 4);
  assert.ok(R.serve.points.some((p) => p.v.includes("/api/bloodwork")) && R.serve.points.some((p) => p.v.includes("/api/live")));
  assert.equal(R.traceFields.frames.length, 3);
  const fx = { "trace-usdc": usdc, "trace-swap": swap, "trace-aggregator": agg };
  for (const f of R.traceFields.frames) {
    const d = fx[f.fixture];
    assert.equal(C.callTreeFrames(d).count, f.frames, f.fixture + " frames");
    assert.equal(d.steps.length, f.steps, f.fixture + " steps");
    assert.equal(C.logCards(d).filter((l) => l.decoded).length, f.decoded, f.fixture + " decoded");
  }
});
check("receipts.mainnet: 8 blocks sum to 268/268 and match every block fixture", () => {
  const m = R.mainnet;
  assert.equal(m.blocks.length, 8);
  assert.equal(m.total.blocks, 8);
  assert.equal(m.total.match, 268);
  assert.equal(m.total.total, 268);
  assert.equal(m.total.txs, 276);
  assert.equal(m.blocks.reduce((s2, b) => s2 + b.match, 0), 268);
  assert.equal(m.blocks.reduce((s2, b) => s2 + b.txs, 0), 276);
  for (const b of m.blocks) {
    const d = load(b.fixture);
    assert.equal(d.replay.match, b.match, b.fixture);
    assert.equal(d.replay.total, b.total, b.fixture);
    assert.equal(C.parallelism(d.parallel).conflicts, b.conflicts, b.fixture);
    assert.equal(C.parallelism(d.parallel).speedupText, b.speedup, b.fixture);
    assert.equal(d.block_hex, b.hex, b.fixture);
    const preset = C.BLOCK_PRESETS.find((p) => p.fixture === b.fixture);
    assert.ok(preset, "preset for " + b.fixture);
    if (b.rpc) assert.ok(b.hook.includes("rpc2.monad.xyz"));
  }
  assert.ok(m.blocks.find((b) => b.fixture === "block-emo-day1").caveat.includes("MONAD_EIGHT"));
  assert.equal(m.traces.items.length, 3);
});
check("receipts.wasm: embedded wasm_embed.js is the final 356,374 B module (zero imports, incl. monad_bloodwork_json) and matches receipts", () => {
  assert.equal(meta.imports.length, 0);
  assert.equal(meta.bytes, 356374);
  assert.equal(meta.sha256, "51806f5de2e6774901a84ce921c9bc9c10077cd92c639ef3b03f11f6e75e9d58");
  assert.equal(R.wasm.bytes, meta.bytes);
  assert.equal(R.wasm.sha256, meta.sha256);
  assert.equal(R.wasm.gzip_bytes, 133513);
  assert.equal(R.wasm.exports, 11);
  assert.equal(createHash("sha256").update(Buffer.from(meta.base64, "base64")).digest("hex"), meta.sha256);
  assert.ok(meta.exports.includes("monad_simulate_json"));
  assert.ok(meta.exports.includes("monad_bloodwork_json"));
  const fpWasm = R.footprint.find((f) => f.id === "wasm");
  assert.equal(fpWasm.sha256, meta.sha256);
  assert.equal(fpWasm.bytes, meta.bytes);
  assert.equal(fpWasm.display, "348.0 KiB");
  assert.equal(fpWasm.gzip_display, "130.4 KiB");
  const cyte = R.footprint.find((f) => f.id === "cyte");
  assert.equal(cyte.bytes, 1778688);
  assert.equal(cyte.display, "1.70 MiB");
  assert.equal(cyte.gzip_bytes, 858324);
  assert.equal(cyte.sha256, "563dffa9a4ee97b9325946c9577f22fcbf7690b819e7e261e75450f517356d2c");
  assert.ok(R.footprintNote.includes("130.3×"));
  assert.ok(R.footprintNote.includes("26.1×"));
  assert.ok(R.footprintNote.includes("348.0 KiB"));
});
check("receipts: claims / gaps / sources / footprint / bench counts + caveat coverage", () => {
  assert.equal(R.footprint.length, 7);
  assert.equal(R.startup.bars.length, 4);
  assert.equal(R.inProcess.rows.length, 8);
  assert.equal(R.parallelAnalyzer.rows.length, 3);
  assert.equal(R.wall.length, 8);
  assert.equal(R.claims.can.length, 16);
  assert.equal(R.claims.cannot.length, 13);
  assert.equal(R.gaps.length, 11);
  assert.equal(R.sources.length, 17);
  assert.equal(R.verification.length, 13);
  assert.ok(R.gaps.some((g) => g.title.includes("workload-bound")));
  assert.ok(R.gaps.some((g) => g.title.includes("Historical specs stop at MonadEight")));
  assert.ok(R.gaps.some((g) => g.title.includes("Audit corpus: 58 blocks clean")));
  assert.ok(R.gaps[0].title.includes("read-only") && R.gaps[0].text.includes("Ten staking 0x1000 read selectors"));
  assert.ok(R.gaps.some((g) => g.title.includes("single-threaded")));
  const canText = R.claims.can.map((c) => c.title + " " + c.text).join("\n");
  assert.ok(canText.includes("Every block in the audit corpus is clean"));
  assert.ok(canText.includes("303 / 303") && canText.includes("1,494 / 1,500") && canText.includes("58 / 58 blocks clean") && canText.includes("1,304 / 1,304"));
  assert.ok(canText.includes("BLOODWORK") && canText.includes("14 static rules") && canText.includes("100 − 15·bleed − 5·warn − 1·info"));
  assert.ok(canText.includes("LIVE: every block and transaction") && canText.includes("3.27 blocks/s"));
  assert.ok(canText.includes("1.39×") && canText.includes("1.06×") && canText.includes("2.01×"));
  const cannotText = R.claims.cannot.map((c) => c.title + " " + c.text).join("\n");
  assert.ok(cannotText.includes("1.39×") && cannotText.includes("1.06×") && cannotText.includes("MonadEight"));
  assert.ok(!cannotText.includes("0.44–0.60×") && !/77 mismatches/.test(cannotText));
  assert.ok(R.sources.some((x) => x.label === "research/audit-report.md"));
  assert.ok(R.sources.some((x) => x.label === "research/parallel-measured.md"));
  assert.ok(R.sources.some((x) => x.label === "research/serve-blood.md"));
  assert.ok(R.sources.some((x) => x.label === "research/live.md"));
  assert.ok(R.sources.some((x) => x.label === "research/bloodwork.md"));
  assert.ok(R.sources.some((x) => x.label === "research/historical-replay.md"));
  assert.ok(R.reproduce.some((x) => x.startsWith("cyte bloodwork")) && R.reproduce.some((x) => x.startsWith("cyte live")));
  assert.ok(R.finePrint.includes("not a node"));
  assert.ok(R.snapshotNote.includes("1,778,688") && R.snapshotNote.includes("356,374") && R.snapshotNote.includes("10:02 benchmark snapshot"));
});

// ---------------------------------------------------------------------------------------------
console.log("\n== live feed helpers (LIVE tab) ==");
const liveDemo = load("live-demo");
check("live formatting: ages tick with / without suffix", () => {
  assert.equal(C.fmtAge(0), "0.0s ago");
  assert.equal(C.fmtAge(780), "0.8s ago");
  assert.equal(C.fmtAge(1234), "1.2s ago");
  assert.equal(C.fmtAge(42000), "42s ago");
  assert.equal(C.fmtAge(125000), "2m 05s ago");
  assert.equal(C.fmtAge(3725000), "1h 02m ago");
  assert.equal(C.fmtAge(-1), "—");
  assert.equal(C.fmtAgeTick(600), "0.6s");
  assert.equal(C.fmtAgeTick(9950), "10s");
  assert.equal(C.fmtAgeTick(59960), "1m 00s");
});
check("live units: tps, utilization, parallelism, page gas, compact gas", () => {
  assert.equal(C.fmtTps(240), "24.0");
  assert.equal(C.fmtTps(469), "46.9");
  assert.equal(C.fmtUtil(196), "19.6%");
  assert.equal(C.fmtPageGasPct(276), "27.6%");
  assert.equal(C.fmtParallelX100(450), "4.50×");
  assert.equal(C.fmtParallelX100(386), "3.86×");
  assert.equal(C.fmtParallelX100(0), "—");
  assert.equal(C.fmtGasCompact(2942613), "2.94M");
  assert.equal(C.fmtGasCompact(150000000), "150M");
  assert.equal(C.fmtGasCompact(10500000), "10.5M");
  assert.equal(C.fmtGasCompact(48321), "48.3K");
  assert.equal(C.fmtGasCompact(999), "999");
});
check("live wei / rpc / token / tx helpers", () => {
  assert.equal(C.fmtWeiGwei("100000000000"), "100 gwei");
  assert.equal(C.fmtWeiGwei("1500000000"), "1.5 gwei");
  assert.equal(C.fmtWeiGwei("1"), "<0.001 gwei");
  assert.equal(C.weiToMon("294261300000000000"), "0.294261 MON");
  assert.equal(C.weiNonZero("0"), false);
  assert.equal(C.weiNonZero("1000000000000000000"), true);
  assert.equal(C.weiNonZero("nope"), false);
  assert.equal(C.hostOfRpc("https://rpc.monad.xyz/"), "rpc.monad.xyz");
  assert.equal(C.hostOfRpc(""), "—");
  assert.equal(C.tokenLabel("0x754704bc059f8c67012fed69bc8a327a5aafb603"), "USDC");
  assert.equal(C.tokenLabel("0x0000000000000000000000000000000000000001"), null);
  assert.equal(C.txSelectorLabel({ to: "0xabc", selector: "0xdd8d36ab", selector_name: null }), "0xdd8d36ab");
  assert.equal(C.txSelectorLabel({ to: "0xabc", selector: "0xa9059cbb", selector_name: "transfer" }), "transfer");
  assert.equal(C.txSelectorLabel({ to: null, selector: null, selector_name: null }), "create");
  assert.equal(C.txStatusOk({ status: "ok" }), true);
  assert.equal(C.txStatusBad({ status: "revert" }), true);
  assert.equal(C.txStatusBad({ status: "ok" }), false);
  assert.equal(C.txStatusOk({ status: null }), false);
});
check("liveState: live / stale / liveDemo / offline matrix", () => {
  assert.equal(C.liveState({ source: "live", age_ms: 400, stale: false }, {}).state, "live");
  assert.equal(C.liveState({ source: "live", age_ms: 4999, stale: false }, {}).state, "live");
  assert.equal(C.liveState({ source: "live", age_ms: 5000, stale: false }, {}).state, "stale");
  assert.equal(C.liveState({ source: "live", age_ms: 200, stale: true }, {}).state, "stale");
  assert.equal(C.liveState({ source: "none", age_ms: 0 }, {}).state, "offline");
  assert.equal(C.liveState(null, { demo: true }).state, "demo");
  // no _meta: generated_at_ms is treated as the snapshot clock
  assert.equal(C.liveState(null, { nowMs: 10000, generated_at_ms: 8000 }).state, "live");
  assert.equal(C.liveState(null, { nowMs: 20000, generated_at_ms: 8000 }).state, "stale");
  assert.equal(C.liveState({ source: "live" }, { nowMs: 20000, generated_at_ms: 8000 }).state, "stale");
  // the clock wins over a frozen _meta.age_ms (poll failures still turn the feed STALE)
  assert.equal(C.liveState({ source: "live", age_ms: 120, stale: false }, { nowMs: 20000, generated_at_ms: 8000 }).state, "stale");
  assert.equal(C.liveState({ source: "live", age_ms: 120, stale: false }, { nowMs: 8300, generated_at_ms: 8000 }).state, "live");
});
check("reconcileTape / reconcileKeys: prepend, remove, stable order, dedupe", () => {
  const r = C.reconcileTape([105, 104, 103], [{ number: 107 }, { number: 106 }, { number: 105 }, { number: 104 }]);
  assert.deepEqual(r.added.map((b) => b.number), [107, 106]);
  assert.deepEqual(r.removed, [103]);
  assert.deepEqual(r.order, [107, 106, 105, 104]);
  assert.equal(r.head, 107);
  const empty = C.reconcileTape([], [{ number: 3 }, { number: 2 }]);
  assert.deepEqual(empty.added.map((b) => b.number), [3, 2]);
  assert.deepEqual(empty.removed, []);
  const same = C.reconcileTape([3, 2], [{ number: 3 }, { number: 2 }]);
  assert.equal(same.added.length, 0);
  assert.equal(same.removed.length, 0);
  const rk = C.reconcileKeys(["a", "b"], [{ k: "c" }, { k: "a" }, { k: "c" }], (x) => x.k);
  assert.deepEqual(rk.keys, ["c", "a"]);
  assert.deepEqual(rk.added.map((x) => x.k), ["c"]);
  assert.deepEqual(rk.removed, ["b"]);
});
check("normalizeFeed: tolerant (sorts newest first, derives deep_blocks + stats)", () => {
  const raw = {
    blocks: [
      { number: 5, tx_count: 2, events: [{ kind: "Transfer", count: 1 }], selectors: [{ selector: "0xa9059cbb", name: "transfer", count: 2 }] },
      { number: 9, deep: { parallelism_x100: 450, conflicts: 1, critical_path: 2 }, tx_count: 9, selectors: [{ selector: "0xa9059cbb", name: "transfer", count: 3 }], contracts: [{ address: "0xabc", tx_count: 1, logs: 2 }] },
      null, { bogus: true }
    ], junk: 1
  };
  const f = C.normalizeFeed(raw, { nowMs: 1234 });
  assert.deepEqual(f.blocks.map((b) => b.number), [9, 5]);
  assert.equal(f.head, 9);
  assert.equal(f.generated_at_ms, 1234);
  assert.equal(f.deep_blocks.length, 1);
  assert.equal(f.deep_blocks[0].number, 9);
  assert.equal(f.stats.deep_parallelism_avg_x100, 450);
  assert.equal(f.stats.top_selectors[0].count, 5);
  assert.equal(f.stats.top_contracts[0].address, "0xabc");
  assert.equal(f.stats.deep_count, 1);
  assert.deepEqual(C.normalizeFeed(null, {}).blocks, []);
  assert.equal(C.normalizeFeed(null, { nowMs: 77 }).generated_at_ms, 77);
});
check("deepFromBlock: block-liveDemo / unlock / emo / activation → deep shape", () => {
  const d = C.deepFromBlock(load("block-demo"));
  assert.equal(d.matched, 46); assert.equal(d.total, 46);
  assert.equal(d.conflicts, 48); assert.equal(d.reexecutions, 33);
  assert.equal(d.critical_path, 7); assert.equal(d.waves, 7);
  assert.equal(d.parallelism_x100, 657);
  assert.equal(d.pages, 238); assert.equal(d.page_gas, 2205800);
  assert.equal(d.page_gas_pct_x10, 333);
  assert.equal(d.serial_equivalent, true);
  assert.ok(d.steps > 0 && d.gas_used > 0);
  const u = C.deepFromBlock(load("block-unlock"));
  assert.equal(u.matched, 98); assert.equal(u.critical_path, 26); assert.equal(u.parallelism_x100, 377);
  assert.equal(u.waves, 26); assert.equal(u.pages, 541); assert.equal(u.page_gas_pct_x10, 393);
  const emo = load("block-emo-day1");
  const e = C.deepFromBlock(emo);
  assert.equal(e.parallelism_x100, Math.round(emo.parallel.tx_count * 100 / emo.parallel.critical_path));
  assert.equal(e.page_gas_pct_x10, 567);
  const a = C.deepFromBlock(load("block-monad-ten"));
  assert.equal(a.parallelism_x100, 700); assert.equal(a.page_gas_pct_x10, 561);
  for (const n of ["block-815ba71", "block-815ba78", "block-815ba7c", "block-815ba7d"]) {
    const fx = load(n);
    const dd = C.deepFromBlock(fx);
    assert.equal(dd.matched, fx.replay.match);
    assert.equal(dd.conflicts, fx.parallel.conflicts);
    assert.ok(dd.parallelism_x100 > 0 && dd.pages > 0);
  }
  const x = C.deepFromBlock({});
  assert.equal(x.parallelism_x100, 0); assert.equal(x.serial_equivalent, false);
});
check("blockSig changes when deep replay arrives", () => {
  const b = { number: 1, tx_count: 9, events: [], selectors: [], contracts: [], transfers: [], txs: [] };
  const s1 = C.blockSig(b);
  const s2 = C.blockSig(Object.assign({}, b, { deep: { matched: 9, total: 9, steps: 1, conflicts: 1, reexecutions: 0, critical_path: 2, waves: 3, parallelism_x100: 450, pages: 3, page_gas: 1, page_gas_pct_x10: 100, serial_equivalent: true } }));
  assert.notEqual(s1, s2);
  assert.equal(s1, C.blockSig(Object.assign({}, b)));
  assert.equal(C.blockSig(null), "");
});
check("demo fixture: real-shaped capture — blocks, txs[], deep blocks, consistent stats", () => {
  assert.equal(liveDemo.schema, 1);
  // a baked `cyte live` capture (see bake_live_demo.mjs): newest-first window, max LIVE_FEED_MAX
  assert.ok(liveDemo.blocks.length >= 20 && liveDemo.blocks.length <= C.LIVE_FEED_MAX, "blocks " + liveDemo.blocks.length);
  assert.equal(liveDemo.head, liveDemo.blocks[0].number);
  assert.ok(["https://rpc.monad.xyz", "https://rpc2.monad.xyz"].includes(liveDemo.rpc));
  assert.ok(liveDemo.generated_at_ms > 1700000000000);
  for (let i = 0; i < liveDemo.blocks.length; i++) {
    const b = liveDemo.blocks[i];
    if (i > 0) assert.ok(b.number < liveDemo.blocks[i - 1].number, "newest first");
    assert.ok(/^0x[0-9a-f]{64}$/.test(b.hash));
    assert.ok(Array.isArray(b.txs) && b.txs.length === b.tx_count, "txs length = tx_count on #" + b.number);
    assert.ok(b.txs.length <= 64);
    assert.ok(b.tx_count > 0 && b.gas_used > 0 && Number.isInteger(b.timestamp) && Number.isInteger(b.ingested_at_ms));
    const types = { legacy: 0, access: 0, dynamic: 0, blob: 0, setcode: 0 };
    b.txs.forEach((t) => {
      assert.ok(/^0x[0-9a-f]{64}$/.test(t.hash));
      assert.ok(/^0x[0-9a-f]{40}$/.test(t.from));
      assert.ok(t.to === null || /^0x[0-9a-f]{40}$/.test(t.to));
      assert.ok(/^\d+$/.test(t.value));
      assert.ok(["legacy", "access", "dynamic", "blob", "setcode"].includes(t.type));
      assert.ok(t.selector === null || /^0x[0-9a-f]{8}$/.test(t.selector));
      assert.ok([null, "ok", "revert"].includes(t.status));
      assert.ok(Number.isInteger(t.gas_used) && Number.isInteger(t.logs));
      types[t.type]++;
    });
    for (const k of Object.keys(types)) assert.equal(Number(b.tx_types[k]) || 0, types[k], "tx_types." + k + " on #" + b.number);
    assert.equal(b.log_count, b.txs.reduce((s2, t) => s2 + t.logs, 0), "log_count = sum of tx logs on #" + b.number);
    assert.ok(b.decoded_log_count <= b.log_count);
    assert.equal(b.events.reduce((s2, e) => s2 + e.count, 0), b.decoded_log_count, "events = decoded logs on #" + b.number);
    assert.ok(b.selectors.length <= 6);
    assert.ok(b.selectors.every((x) => /^0x[0-9a-f]{8}$/.test(x.selector) && Number(x.count) > 0));
    assert.ok(b.contracts.length <= 5 && b.contracts.every((c) => /^0x[0-9a-f]{40}$/.test(c.address) && Number(c.tx_count) >= 0 && Number(c.logs) >= 0 && (Number(c.tx_count) > 0 || Number(c.logs) > 0)));
    assert.ok(Math.abs(b.utilization_pct_x10 - (b.gas_used * 1000) / b.gas_limit) <= 1, "utilization on #" + b.number);
    assert.ok(b.transfers.every((t) => /^0x[0-9a-f]{40}$/.test(t.token) && /^0x[0-9a-f]{40}$/.test(t.from) && /^0x[0-9a-f]{40}$/.test(t.to) && /^\d+$/.test(t.value) && Number.isInteger(t.log_index)));
    assert.equal(b.burnt_fee_wei, (BigInt(b.gas_used) * BigInt(b.base_fee_wei)).toString());
  }
  assert.ok(liveDemo.deep_blocks.length >= 2, "at least 2 deep-replayed blocks");
  assert.deepEqual(liveDemo.deep_blocks.map((b) => b.number), liveDemo.blocks.filter((b) => b.deep).map((b) => b.number));
  assert.ok(new Set(liveDemo.deep_blocks.map((b) => b.deep.parallelism_x100)).size >= 2, "deep blocks differ in parallelism");
  liveDemo.deep_blocks.forEach((b) => {
    const d = b.deep;
    assert.equal(d.matched, d.total);
    assert.ok(d.matched > 0 && d.matched <= b.tx_count);
    assert.ok(Math.abs(d.parallelism_x100 - (d.matched * 100) / d.critical_path) <= 1, "parallelism_x100 on #" + b.number);
    assert.equal(d.serial_equivalent, true);
    assert.ok(d.pages > 0 && d.steps > 0 && d.page_gas > 0 && d.critical_path >= 1 && d.waves >= d.critical_path && d.gas_used > 0);
  });
  const st = liveDemo.stats;
  assert.equal(st.window_blocks, 20);
  assert.ok(st.window_s > 0 && st.window_s <= 30);
  assert.ok(st.tps_x10 > 0 && st.gas_per_s > 0);
  assert.equal(st.deep_count, liveDemo.deep_blocks.length);
  assert.equal(st.deep_parallelism_avg_x100, Math.round(liveDemo.deep_blocks.reduce((s2, b) => s2 + b.deep.parallelism_x100, 0) / liveDemo.deep_blocks.length));
  assert.ok(st.top_selectors.length >= 1 && st.top_selectors.length <= 8);
  for (let i = 1; i < st.top_selectors.length; i++) assert.ok(st.top_selectors[i - 1].count >= st.top_selectors[i].count);
  assert.ok(st.top_contracts.length >= 1 && st.top_contracts.length <= 8);
  for (let i = 1; i < st.top_contracts.length; i++) assert.ok(st.top_contracts[i - 1].tx_count >= st.top_contracts[i].tx_count);
});
check("aggregateTxs: newest block first, tx-index order, capped, tolerant of missing txs", () => {
  const txs = C.aggregateTxs(liveDemo.blocks, 36);
  assert.equal(txs.length, 36);
  assert.equal(txs[0]._block, liveDemo.blocks[0].number);
  assert.equal(txs[0]._index, 0);
  assert.equal(txs[1]._index, 1);
  assert.equal(new Set(txs.map((t) => t._key)).size, 36);
  const noTxs = C.aggregateTxs([{ number: 1 }, { number: 2, txs: [{ hash: "0x" + "1".repeat(64) }] }], 10);
  assert.equal(noTxs.length, 1);
  assert.equal(noTxs[0]._block, 2);
  assert.equal(C.aggregateTxs(null, 5).length, 0);
});
check("deepSummary + latestTransfers", () => {
  const S = C.deepSummary(liveDemo);
  const nd = liveDemo.deep_blocks.length;
  assert.equal(S.count, nd);
  assert.equal(S.rows.length, nd);
  assert.equal(S.avg_x100, liveDemo.stats.deep_parallelism_avg_x100);
  assert.equal(S.rows[0].number, liveDemo.deep_blocks[0].number);
  const fl = C.latestTransfers(liveDemo.blocks, 10);
  assert.equal(fl.length, Math.min(10, liveDemo.blocks.reduce((s2, b) => s2 + b.transfers.length, 0)));
  assert.ok(fl.length > 0);
  assert.ok(fl.every((t) => t.token && t.from && t.to && t.value !== undefined));
  assert.equal(fl[0]._block, liveDemo.blocks[0].number);
  assert.equal(C.deepSummary({}).count, 0);
});
check("filters: event / selector / contract / status match blocks and txs", () => {
  const b = liveDemo.blocks[0];
  assert.ok(b.events.length > 0);
  const ev = b.events[0].kind;
  assert.ok(C.matchBlockFilter(b, { event: ev }));
  assert.ok(!C.matchBlockFilter(b, { event: "DefinitelyNotAnEvent" }));
  const sel = b.selectors[0].selector;
  assert.ok(C.matchBlockFilter(b, { selector: sel }));
  assert.ok(!C.matchBlockFilter(b, { selector: "0x00000000" }));
  const con = b.contracts[0].address;
  assert.ok(C.matchBlockFilter(b, { contract: con.toUpperCase().replace("0X", "0x") }));
  const dblock = liveDemo.deep_blocks[0];
  assert.ok(C.matchBlockFilter(dblock, { status: "deep" }));
  const plain = liveDemo.blocks.find((x) => !x.deep && !C.blockHasRevert(x));
  assert.ok(plain && !C.matchBlockFilter(plain, { status: "deep" }));
  const revBlock = liveDemo.blocks.find((x) => C.blockHasRevert(x));
  assert.ok(revBlock ? C.matchBlockFilter(revBlock, { status: "reverts" }) : true);
  assert.ok(C.matchTxFilter({ selector: "0xa9059cbb", to: null, status: "revert" }, { selector: "0xa9059cbb", status: "reverts" }));
  assert.ok(!C.matchTxFilter({ selector: "0xa9059cbb", to: null, status: "ok" }, { status: "reverts" }));
  assert.ok(C.matchTxFilter({ selector: null, to: null, status: "ok" }, { status: "clean" }));
  assert.equal(C.filterActive({}), false);
  assert.equal(C.filterActive({ status: "all" }), false);
  assert.equal(C.filterActive({ event: ev }), true);
  assert.equal(C.filterActive({ status: "deep" }), true);
});

// ---------------------------------------------------------------------------------------------
console.log("\n== Bloodwork helpers (BLOODWORK tab) ==");
const bwSamples = load("bloodwork-samples");
check("bw validation + spec helpers", () => {
  assert.equal(C.bwSpec("monad"), "monad"); assert.equal(C.bwSpec("CANCUN"), "cancun"); assert.equal(C.bwSpec(""), "monad"); assert.equal(C.bwSpec("bogus"), null);
  assert.deepEqual(C.bwValidateCode("0x60011E00"), { ok: true, value: "0x60011e00", bytes: 4 });
  assert.deepEqual(C.bwValidateCode("6001"), { ok: true, value: "0x6001", bytes: 2 });
  assert.deepEqual(C.bwValidateCode("0x"), { ok: true, value: "0x", bytes: 0 });
  assert.equal(C.bwValidateCode("").ok, false);
  assert.ok(C.bwValidateCode("0x123").error.includes("even number"));
  assert.ok(C.bwValidateCode("0xzz").error.includes("hex digits"));
  assert.equal(C.bwValidateCode("0x60 01").ok, false);
  assert.deepEqual(C.bwValidateAddress("0x754704BC059F8C67012FED69BC8A327A5AAFb603"), { ok: true, value: "0x754704bc059f8c67012fed69bc8a327a5aafb603" });
  assert.equal(C.bwValidateAddress("0x1234").ok, false);
  assert.ok(C.bwValidateAddress("").error.includes("contract address"));
});
check("Bloodwork review totals match each fixture and preserve the score floor", () => {
  for (const { report } of Object.values(bwSamples.samples)) {
    const view = C.bwViewModel(report);
    const math = Review.scoreMath(view);
    assert.ok(view.score === 100 ? math.includes("No deductions") : math.endsWith("= " + view.score));
  }
  assert.match(Review.scoreMath({score:0, counts:{bleed:7,warn:0,info:0}}), /Minimum 0/);
});
check("local comparisons track evidence changes, repeated rules and context separately", () => {
  const base = Review.snapshot(C.bwViewModel(bwSamples.samples.clz_cancun.report), {}, 1);
  const current = Review.snapshot(C.bwViewModel(bwSamples.samples.clz_monad.report), {}, 2);
  const diff = Review.compare(base, current);
  assert.deepEqual(diff.changedContext, ["spec"]);
  assert.deepEqual(diff.absent, ["invalid-opcode"]);
  assert.equal(diff.points, 1);
  assert.equal(diff.bytes, 0);
  const repeated = { ...base, findings: [...base.findings, base.findings[0]] };
  assert.deepEqual(Review.compare(base, repeated).changed, [base.findings[0].id]);
  assert.equal(Review.compare(repeated, { ...repeated, findings: repeated.findings.slice().reverse() }).changed.length, 0);
  assert.deepEqual(Review.compare(base, { ...base, findings: base.findings.map(f=>({...f,evidence:"new"})) }).changed, base.findings.map(f=>f.id));
});
check("export preserves findings and replay context without RPC credentials, bytecode or server paths", () => {
  const report = bwSamples.samples.usdc_tx.report;
  const view = C.bwViewModel({...report, _meta:{...report._meta,binary:"private-binary-path"}});
  const run = Review.snapshot(view, {rpc:"https://example.invalid/private-token",code:"private-hex",tx:"0x"+"aa".repeat(32)}, 1);
  assert.equal(run.findings.length,5);
  assert.equal(run.replay.match,true);
  assert.equal(run.network,"Custom RPC");
  const md = Review.markdown(run);
  for (const text of [md, JSON.stringify(run)]) {
    assert.doesNotMatch(text, /private-token|private-hex|private-binary-path/);
    assert.ok(text.includes("https://github.com/monad-developers/ultrafuzz"));
    assert.ok(text.includes(run.target));
  }
  assert.ok(md.includes("65/100") && md.includes("## Findings (5)"));
});
check("Bloodwork distinguishes ambiguous 20/32 byte hex without rejecting short programs", () => {
  for (const [n, kind] of [[20, "address"], [32, "tx"]]) {
    for (const prefix of ["0x", "0X", ""]) {
      const raw = " " + prefix + "aD".repeat(n) + " ";
      assert.equal(C.bwInputKind(raw), kind);
      assert.equal(C.bwValidateCode(raw).bytes, n);
    }
  }
  for (const raw of ["", "0x", "0x" + "ab".repeat(19), "0x" + "ab".repeat(33), "z".repeat(40)]) {
    assert.equal(C.bwInputKind(raw), null);
  }
});
check("Address lookups with no deployed code are unscored, including legacy reports", () => {
  const raw = bwSamples.samples.empty.report;
  for (const data of [raw, { ...raw, stats: {}, _meta: {code_bytes:0} }, {reason:"no_code"}]) {
    const v = C.bwViewModel(data, {mode:"address"});
    assert.equal(v.noCode, true);
    assert.equal(v.score, null);
    assert.equal(v.verdict.key, "empty");
  }
  assert.equal(C.bwViewModel(raw, {mode:"code"}).score, 100);
  assert.equal(C.bwViewModel(raw, {mode:"tx"}).score, 100);
});
check("bwViewModel: score, counts, verdict, grouped + numbered cases (real samples)", () => {
  const tx = C.bwViewModel(bwSamples.samples.usdc_tx.report, { engine: "server" });
  assert.equal(tx.valid, true); assert.equal(tx.score, 65); assert.deepEqual(tx.counts, { bleed: 1, warn: 4, info: 0 });
  assert.equal(tx.verdict.key, "bleed"); assert.equal(tx.verdict.label, "BLEEDING");
  assert.equal(tx.findings.length, 5);
  assert.deepEqual(tx.findings.map((f) => f.severity), ["bleed", "warn", "warn", "warn", "warn"]);
  assert.deepEqual(tx.findings.map((f) => f.id), ["page-hostile-traced-storage", "block-number-time", "extcodesize-eoa-check", "gas-opcode-assumptions", "page-hostile-static-storage"]);
  assert.deepEqual(tx.findings.map((f) => f.num), [1, 2, 3, 4, 5]);
  assert.deepEqual(tx.groups.map((g) => g.key + ":" + g.items.length), ["bleed:1", "warn:4"]);
  assert.equal(tx.mode, "tx"); assert.equal(tx.meta.replay_match, true); assert.equal(tx.meta.gas_used, 144985); assert.equal(tx.meta.receipt_gas_used, 147303);
  assert.equal(tx.stats.bytes, 1798); assert.equal(tx.stats.opcodes, 722); assert.equal(tx.stats.static_surplus_pages, 1);
  const eoa = C.bwViewModel(bwSamples.samples.eoa.report, {});
  assert.equal(eoa.score, 85); assert.equal(eoa.verdict.label, "BRUISED"); assert.equal(eoa.verdict.key, "warn"); assert.equal(eoa.groups.length, 1); assert.equal(eoa.groups[0].key, "warn");
  const clz = C.bwViewModel(bwSamples.samples.clz_cancun.report, {});
  assert.equal(clz.score, 98); assert.equal(clz.verdict.label, "CLEAN"); assert.deepEqual(clz.findings.map((f) => f.id), ["clz-non-portable", "invalid-opcode"]);
  const empty = C.bwViewModel(bwSamples.samples.empty.report, {});
  assert.equal(empty.score, 100); assert.equal(empty.verdict.label, "CLEAN"); assert.equal(empty.total, 0); assert.equal(empty.groups.length, 0);
  const addr = C.bwViewModel(bwSamples.samples.usdc_addr.report, {});
  assert.equal(addr.score, 80); assert.equal(addr.mode, "address"); assert.equal(addr.meta.code_bytes, 1798);
});
check("bwViewModel: tolerant of odd / partial payloads", () => {
  const v0 = C.bwViewModel(null, {});
  assert.equal(v0.score, 0); assert.equal(v0.findings.length, 0); assert.equal(v0.verdict.key, "clean");
  const v1 = C.bwViewModel({ score: 250, findings: [{ id: "x", severity: "BLEED", title: "T" }, { severity: "weird", detail: "d" }, null, "junk"], counts: { bleed: "nope" } }, { mode: "tx" });
  assert.equal(v1.score, 100);
  assert.equal(v1.findings.length, 2);
  assert.equal(v1.findings[0].severity, "bleed"); assert.equal(v1.findings[1].severity, "info"); assert.equal(v1.findings[1].id, "finding-2"); assert.equal(v1.findings[1].title, "");
  assert.deepEqual(v1.counts, { bleed: 1, warn: 0, info: 1 });
  assert.equal(v1.verdict.key, "bleed"); assert.equal(v1.mode, "tx");
  const v2 = C.bwViewModel({ tool: "bloodwork", score: -5, counts: { bleed: 0, warn: 1, info: 0 }, findings: [] }, { spec: "cancun" });
  assert.equal(v2.score, 0); assert.equal(v2.verdict.key, "warn"); assert.equal(v2.spec, "cancun"); assert.equal(v2.total, 0);
});
check("bw deep links + API query: round-trip, spec handling", () => {
  assert.equal(C.bwDeepLink({ mode: "code", code: "0x60011e00", spec: "cancun" }), "#bloodwork?code=0x60011e00&spec=cancun");
  assert.equal(C.bwDeepLink({ mode: "code", code: "0x6001", spec: "monad" }), "#bloodwork?code=0x6001");
  assert.equal(C.bwDeepLink({ mode: "tx", tx: "0x" + "ab".repeat(32), rpc: "https://rpc2.monad.xyz" }), "#bloodwork?tx=0x" + "ab".repeat(32) + "&rpc=https%3A%2F%2Frpc2.monad.xyz");
  assert.equal(C.bwDeepLink({ mode: "address", address: "0x" + "1".repeat(40) }), "#bloodwork?address=0x" + "1".repeat(40));
  assert.deepEqual(C.bwParseHashQuery("code=0x60011e00&spec=cancun"), { mode: "code", code: "0x60011e00", spec: "cancun", specExplicit: true, rpc: "" });
  const pt = C.bwParseHashQuery("tx=0xabc&rpc=https%3A%2F%2Frpc.monad.xyz");
  assert.equal(pt.mode, "tx"); assert.equal(pt.tx, "0xabc"); assert.equal(pt.rpc, "https://rpc.monad.xyz"); assert.equal(pt.spec, "monad");
  const pa = C.bwParseHashQuery("address=0xABC");
  assert.equal(pa.mode, "address"); assert.equal(pa.address, "0xABC");
  assert.equal(C.bwParseHashQuery("code=0x1&tx=0x2"), null);
  assert.equal(C.bwParseHashQuery(""), null); assert.equal(C.bwParseHashQuery("spec=cancun"), null);
  assert.equal(C.bwApiQuery({ mode: "code", code: "0x60011e00", spec: "cancun" }), "code=0x60011e00&spec=cancun");
  assert.equal(C.bwApiQuery({ mode: "code", code: "0x6001", spec: "monad" }), "code=0x6001");
  assert.equal(C.bwApiQuery({ mode: "tx", tx: "0xabc", rpc: "https://x" }), "tx=0xabc&rpc=https%3A%2F%2Fx");
  assert.equal(C.bwApiQuery({ mode: "address", address: "0xabc", spec: "monad" }), "address=0xabc");
});
check("bloodwork-samples fixture: 7 real reports, schema 1, sorted findings, score formula holds", () => {
  const S = bwSamples.samples;
  assert.deepEqual(Object.keys(S), ["eoa", "bleed", "clz_cancun", "clz_monad", "empty", "usdc_tx", "usdc_addr"]);
  const expected = { eoa: 85, bleed: 85, clz_cancun: 98, clz_monad: 99, empty: 100, usdc_tx: 65, usdc_addr: 80 };
  const rank = { bleed: 0, warn: 1, info: 2 };
  for (const [k, rep] of Object.entries(S)) {
    const r = rep.report;
    assert.equal(r.schema, 1, k); assert.equal(r.tool, "bloodwork", k);
    assert.equal(r.score, expected[k], k + " score");
    for (let i = 1; i < r.findings.length; i++) {
      const a = r.findings[i - 1], b = r.findings[i];
      assert.ok(rank[a.severity] < rank[b.severity] || (rank[a.severity] === rank[b.severity] && a.id <= b.id), k + " sorted at " + i);
    }
    const c = { bleed: 0, warn: 0, info: 0 };
    r.findings.forEach((f) => { c[f.severity]++; assert.ok(f.title && f.detail && f.fix && f.evidence, k + " finding fields " + f.id); });
    assert.deepEqual(r.counts, c, k + " counts");
    assert.equal(r.score, Math.max(0, 100 - 15 * c.bleed - 5 * c.warn - 1 * c.info), k + " score formula");
    for (const key of ["bytes", "metadata_bytes", "opcodes", "push0", "jumpdests", "invalid_opcodes", "truncated_push", "static_slots", "static_pages", "static_min_pages", "static_surplus_pages", "static_est_saving_gas"]) assert.ok(key in r.stats, k + " stats." + key);
  }
  assert.deepEqual(S.eoa.report.findings.map((f) => f.id), ["extcodesize-eoa-check", "origin-auth", "page-hostile-static-storage"]);
  assert.deepEqual(S.bleed.report.findings.map((f) => f.id), ["page-hostile-static-storage"]);
  assert.equal(S.bleed.report.counts.bleed, 1);
  assert.ok(S.bleed.report.findings[0].evidence.includes("est_saving_gas=16200"));
  assert.deepEqual(S.clz_cancun.report.findings.map((f) => f.id), ["clz-non-portable", "invalid-opcode"]);
  assert.deepEqual(S.clz_monad.report.findings.map((f) => f.id), ["clz-non-portable"]);
  assert.equal(S.empty.report.findings.length, 0);
  assert.equal(S.usdc_tx.report._meta.mode, "tx"); assert.equal(S.usdc_tx.report._meta.replay_match, true); assert.equal(S.usdc_tx.report._meta.gas_used, 144985); assert.equal(S.usdc_tx.report._meta.receipt_gas_used, 147303);
  assert.ok(S.usdc_tx.report.findings[0].evidence.includes("saving_gas=40500"));
  assert.equal(S.usdc_addr.report._meta.mode, "address"); assert.equal(S.usdc_addr.report._meta.code_bytes, 1798); assert.equal(S.usdc_addr.report.counts.bleed, 0); assert.equal(S.usdc_addr.report.counts.warn, 4);
  const byId = Object.fromEntries(C.BW_PRESETS.map((p) => [p.id, p]));
  assert.equal(byId.eoa.code, S.eoa.code); assert.equal(byId.bleed.code, S.bleed.code); assert.equal(byId.clz.code, S.clz_cancun.code); assert.equal(byId.clz.spec, "cancun");
  assert.equal(byId["usdc-tx"].tx, S.usdc_tx.tx); assert.equal(byId["usdc-addr"].address, S.usdc_addr.address);
});

// ---------------------------------------------------------------------------------------------
console.log(`\nlogic: ${passed} passed, ${failed} failed`);
if (failed) { console.error("failed:\n - " + failures.join("\n - ")); process.exit(1); }
