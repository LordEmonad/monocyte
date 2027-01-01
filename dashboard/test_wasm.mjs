#!/usr/bin/env node
// Node tests for the embedded monocyte.wasm (dashboard/wasm_embed.js) via dashboard/wasm_api.js:
// zero imports, monad_simulate_json present, all 9 presets match demo/presets.js numbers on both
// specs, trace steps, error handling, and buffer truncation retry.
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const meta = require("./wasm_embed.js");
const W = require("./wasm_api.js");
const P = require("./presets.js");

let passed = 0, failed = 0;
function check(name, fn) {
  try { fn(); passed++; }
  catch (e) { failed++; console.error(`FAIL  ${name}\n      ${e.message}`); }
}

const bytes = W.decodeBase64(meta.base64);
check("embedded wasm metadata", () => {
  assert.equal(meta.imports.length, 0);
  assert.ok(meta.exports.includes("monad_simulate_json"));
  assert.ok(meta.exports.includes("monad_bloodwork_json"));
  assert.equal(bytes.length, meta.bytes);
  assert.equal(createHash("sha256").update(bytes).digest("hex"), meta.sha256);
});
// compare against the live build if it is present (informational — drift is flagged, not fatal)
const buildWasm = path.resolve(here, "..", "..", "build", "monocyte.wasm");
const liveHash = existsSync(buildWasm) ? createHash("sha256").update(readFileSync(buildWasm)).digest("hex") : null;
console.log(`embedded wasm: ${meta.bytes} B  sha256 ${meta.sha256.slice(0, 16)}…  source ${meta.source}`);
console.log(`live build:    ${liveHash ? liveHash.slice(0, 16) + "…" : "(not found)"}  ${liveHash === null ? "" : liveHash === meta.sha256 ? "MATCH" : "DIFFERS — run node dashboard/build_assets.mjs"}`);

let runner;
check("createRunner (zero imports enforced)", () => {
  runner = W.createRunner();
  assert.deepEqual(runner.imports, []);
});

check("all 9 presets on Monad + Cancun match expected numbers", () => {
  assert.equal(runner.outCap, 4 << 20);
  for (const preset of P.PRESETS) {
    for (const spec of ["monad", "cancun"]) {
      const exp = preset.expect[spec];
      const res = runner.simulate(P.buildRequest(preset, spec, false));
      assert.equal(res.truncated, false, `${preset.id}/${spec} truncated`);
      assert.equal(res.parseError, null, `${preset.id}/${spec} parse error ${res.parseError}`);
      assert.equal(res.status, 0, `${preset.id}/${spec} export status ${res.status}`);
      const j = res.json;
      assert.ok(j && j.ok === true, `${preset.id}/${spec} json.ok`);
      assert.equal(j.status, exp.status, `${preset.id}/${spec} status`);
      assert.equal(j.gas_used, exp.gas, `${preset.id}/${spec} gas`);
      if (exp.halt_reason) assert.equal(j.halt_reason, exp.halt_reason, `${preset.id}/${spec} halt_reason`);
      if (exp.output !== undefined) assert.equal(j.output, exp.output, `${preset.id}/${spec} output`);
      if (j.status === "success") assert.equal(j.gas_refunded, 0, `${preset.id}/${spec} refunded`);
    }
  }
});

check("trace mode returns steps (wasm schema)", () => {
  const res = runner.simulate(P.buildRequest(P.presetById("sload-cold"), "monad", true));
  assert.equal(res.status, 0);
  const j = res.json;
  assert.ok(Array.isArray(j.steps) && j.steps.length >= 2);
  const s0 = j.steps[0];
  for (const k of ["pc", "op", "gas_remaining", "depth", "stack_depth", "mem_size"]) assert.ok(k in s0, `step missing ${k}`);
  assert.equal(j.steps[0].op, "PUSH1");
  assert.ok(j.steps.some((s) => s.op === "SLOAD"));
  // normalized through charts.js (wasm response has gas_used, not final gas_remaining)
  const C = require("./charts.js");
  const req = P.buildRequest(P.presetById("sload-cold"), "monad", true);
  const finalGas = C.wasmFinalGas(req, j);
  assert.equal(finalGas, 100000 - 8103);
  const a = C.analyzeTrace(j.steps, { complete: true, finalGas: finalGas });
  assert.equal(a.attributedGas, j.gas_used);
  assert.deepEqual(a.deltas, [3, 8100]);
  assert.ok(a.storageOps.length >= 1);
});

check("trace mode: tx-sstore includes intrinsic in gas_used but not in steps", () => {
  const preset = P.presetById("tx-sstore");
  const req = P.buildRequest(preset, "monad", true);
  const j = runner.simulate(req).json;
  assert.equal(j.ok, true);
  assert.equal(j.gas_used, 66012);
  assert.ok(Array.isArray(j.steps) && j.steps.length > 4);
  const C = require("./charts.js");
  const a = C.analyzeTrace(j.steps, { complete: true, finalGas: C.wasmFinalGas(req, j) });
  assert.equal(a.attributedGas + 21000, j.gas_used); // 21,000 intrinsic + execution steps
  assert.equal(C.wasmFinalGas({ gas: "0x186a0" }, { gas_used: 1000 }), 99000);
  assert.equal(C.wasmFinalGas({ gas: 50000000, tx: { gas: 100000 } }, { gas_used: 21000 }), 79000);
});

check("CLZ halts on Cancun with InvalidOpcode / zero output", () => {
  const j = runner.simulate(P.buildRequest(P.presetById("clz"), "cancun", false)).json;
  assert.equal(j.status, "halt");
  assert.equal(j.halt_reason, "InvalidOpcode");
  assert.equal(j.output, "0x");
});

check("invalid request -> { ok:false, error } with export status 3", () => {
  const res = runner.simulate({ spec: "monad", code: "0x123" });
  assert.equal(res.status, 3);
  assert.equal(res.json.ok, false);
  assert.match(res.json.error, /hex/i);
});

check("garbage JSON request text -> parseable error", () => {
  const res = runner.simulateText("{not json");
  assert.equal(res.status, 3);
  assert.equal(res.json.ok, false);
});

check("truncation retry: tiny initial out buffer grows transparently", () => {
  const small = W.createRunner({ outCap: 64 });
  const res = small.simulate(P.buildRequest(P.presetById("sload-pages"), "monad", true));
  assert.equal(res.truncated, false);
  assert.equal(res.parseError, null);
  assert.equal(res.json.gas_used, 16315);
  assert.ok(small.outCap > 64);
});

check("large request buffer (accounts JSON) grows transparently", () => {
  const big = W.createRunner({ reqCap: 16 });
  const res = big.simulate(P.buildRequest(P.presetById("tx-transfer"), "monad", false));
  assert.equal(res.status, 0);
  assert.equal(res.json.gas_used, 21000);
  assert.ok(big.reqCap > 16);
});

check("zero-import enforcement rejects modules with imports", () => {
  // hand-built wasm importing env.f: (module (import "env" "f" (func)) ) — minimal bytes
  const mod = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, 0x01, 0x04, 0x01, 0x60, 0x00, 0x00, 0x02, 0x09, 0x01, 0x03, 0x65, 0x6e, 0x76, 0x01, 0x66, 0x00, 0x00]);
  assert.throws(() => new W.Runner(mod), /zero imports/);
});

check("bloodwork export: static scans match the real reference reports", () => {
  assert.equal(runner.hasBloodwork, true);
  const samples = JSON.parse(readFileSync(path.join(here, "data", "bloodwork-samples.json"), "utf8")).samples;
  for (const key of ["eoa", "bleed", "clz_cancun", "clz_monad", "empty"]) {
    const s = samples[key];
    const res = runner.bloodwork({ spec: s.spec, code: s.code });
    assert.equal(res.truncated, false, key + " truncated");
    assert.equal(res.parseError, null, key + " parse error");
    assert.equal(res.status, 0, key + " status");
    assert.deepEqual(res.json, s.report, key + " report mismatch vs captured server output");
  }
});
check("bloodwork export: invalid requests → status 3 + { ok:false, error }", () => {
  const badHex = runner.bloodwork({ spec: "monad", code: "0x123" });
  assert.equal(badHex.status, 3); assert.equal(badHex.json.ok, false); assert.match(badHex.json.error, /hex/i);
  const badSpec = runner.bloodwork({ spec: "bogus", code: "0x6001" });
  assert.equal(badSpec.status, 3); assert.equal(badSpec.json.ok, false); assert.match(badSpec.json.error, /spec/i);
  const missing = runner.bloodwork({ spec: "monad" });
  assert.equal(missing.status, 3); assert.equal(missing.json.ok, false); assert.match(missing.json.error, /code/i);
  const empty = runner.bloodworkText("");
  assert.equal(empty.status, 3); assert.equal(empty.json.ok, false);
});
check("bloodwork export: tiny out buffer grows transparently (truncation retry)", () => {
  const small = W.createRunner({ outCap: 64 });
  const res = small.bloodwork({ spec: "monad", code: "0x60005450608054506101005450" });
  assert.equal(res.truncated, false);
  assert.equal(res.parseError, null);
  assert.equal(res.json.score, 85);
  assert.equal(res.json.counts.bleed, 1);
  assert.ok(small.outCap > 64);
});
check("wasm metadata advertises the bloodwork export (hasExport)", () => {
  assert.equal(W.hasExport("monad_bloodwork_json"), true);
  assert.equal(W.hasExport("monad_simulate_json"), true);
  assert.equal(W.hasExport("nope"), false);
  assert.equal(W.hasExport("monad_bloodwork_json", { exports: ["monad_simulate_json"] }), false);
  assert.equal(W.hasExport("monad_bloodwork_json", { exports: ["monad_bloodwork_json"] }), true);
});

console.log(`\n${passed} checks passed, ${failed} failed`);
if (failed) process.exit(1);
