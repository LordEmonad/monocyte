#!/usr/bin/env node
// Cross-check the exact files that ship. Does not start cyte, contact an RPC or download packages.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const load = createRequire(import.meta.url);
const root = new URL("../", import.meta.url);
const bytes = path => readFileSync(new URL(path, root));
const sha = data => createHash("sha256").update(data).digest("hex");
const saved = name => JSON.parse(bytes("dashboard/data/" + name + ".json"));

const results = saved("receipts");
const docs = bytes("docs/verification.md").toString("utf8");
const cli = bytes("dashboard/vendor/cyte.exe");
assert.equal(sha(cli), results.parallel.buildComparison.candidateSha256, "CLI differs from measured build");
assert.ok(docs.includes(sha(cli)), "Document the bundled CLI hash");
assert.ok(docs.includes(cli.length.toLocaleString("en-US")), "Document the bundled CLI size");

const dash = load("../dashboard/wasm_embed.js");
const demo = load("../demo/monocyte.wasm.js");
assert.equal(dash.base64, demo.base64, "The dashboard and demo must embed the same engine");
const wasm = Buffer.from(dash.base64, "base64");
for (const meta of [dash, demo]) {
  assert.equal(wasm.length, meta.bytes);
  assert.equal(sha(wasm), meta.sha256);
}
assert.ok(docs.includes(sha(wasm)), "Document the decoded Wasm hash");
assert.ok(docs.includes(wasm.length.toLocaleString("en-US")), "Document the decoded Wasm size");
const mod = new WebAssembly.Module(wasm);
assert.deepEqual(WebAssembly.Module.imports(mod), []);
for (const name of ["monad_simulate_json", "monad_bloodwork_json"]) {
  assert.ok(WebAssembly.Module.exports(mod).some(e => e.kind === "function" && e.name === name), name);
}
console.log("Verified Windows CLI and both zero-import Wasm copies");

const trace = saved("trace-usdc");
const pages = saved("pages-usdc");
const block = saved("block-demo");
assert.equal(pages.tx, trace.tx);
assert.equal(block.block, trace.block);
assert.equal(pages.block, trace.block);
assert.equal(block.block, 135619956);
const tx = block.replay.txs.find(t => t.tx === trace.tx);
assert.ok(tx && !tx.system && tx.matched);
for (const result of [tx, trace, pages]) {
  assert.ok(result.status_match && result.logs_match);
  assert.equal(result.gas_used, 144985);
  assert.equal(result.receipt_gas_used, 147303);
}
assert.equal(trace.steps.length, 1674);
assert.equal(trace.steps.length, tx.steps);
assert.equal(trace.call_tree_frames, 3);
assert.equal(trace.logs.length, 2);
assert.equal(pages.pages.length, 6);
assert.equal(pages.pages.reduce((sum, p) => sum + p.gas, 0), 75100);
assert.equal(pages.storage_gas, 75100);
assert.equal(pages.storage_gas_pct, "51.7%");
assert.equal(block.replay.match, 46);
assert.equal(block.replay.mismatches, 0);
assert.equal(block.system_skipped, 1);
assert.equal(block.parallel.waves.length, 7);
assert.equal(block.parallel.waves.reduce((sum, n) => sum + n, 0), block.replay.match);
assert.equal(block.parallel.serial_equivalent, true);
console.log("Verified the walkthrough across Trace, Storage pages and Block replay");

const historic = saved("block-emo-day1");
assert.equal(historic.block, 37735613);
assert.equal(historic.spec, "monad-eight");
assert.equal(historic.replay.match, 53);
const sum = key => results.audit.eras.reduce((total, row) => total + row[key], 0);
assert.equal(sum("blocks"), 58);
assert.equal(sum("clean"), 58);
assert.equal(sum("checked"), 1304);
assert.equal(sum("matched"), 1304);
assert.equal(sum("mismatches"), 0);
console.log("Verified the historical fixture and saved corpus totals");
