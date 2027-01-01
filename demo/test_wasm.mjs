#!/usr/bin/env node
// Offline test for the Monocyte demo. Loads demo/monocyte.wasm.js the same way index.html does,
// instantiates the wasm (asserting zero imports), checks the legacy exports, then runs every
// preset request through monad_simulate_json asserting expected statuses, gas, outputs, trace
// steps, logs, error handling and output-buffer truncation.
//
// Run: node demo/test_wasm.mjs
import { createRequire } from "node:module";
import { readFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..");

require("./monocyte.wasm.js");
const presets = require("./presets.js");
const wasmApi = require("./wasm_api.js");

let passed = 0;
let failed = 0;
function check(name, cond, detail) {
  if (cond) {
    passed += 1;
    console.log("  ok   " + name);
  } else {
    failed += 1;
    console.error("  FAIL " + name + (detail ? " — " + detail : ""));
  }
}
function fmtVal(v) {
  if (typeof v === "bigint") return v.toString() + "n";
  try {
    const s = JSON.stringify(v);
    return s === undefined ? String(v) : s;
  } catch (e) {
    return String(v);
  }
}
function eq(name, actual, expected) {
  check(name, actual === expected, "expected " + fmtVal(expected) + ", got " + fmtVal(actual));
}

console.log("monocyte demo wasm tests");

// --- 1. Embedded module -----------------------------------------------------------------
const meta = globalThis.MONOCYTE_WASM;
check("monocyte.wasm.js sets globalThis.MONOCYTE_WASM", !!(meta && meta.base64));
const wasmBytes = wasmApi.decodeBase64(meta.base64);
const mod = new WebAssembly.Module(wasmBytes);
const imports = WebAssembly.Module.imports(mod);
const exportNames = WebAssembly.Module.exports(mod).map((e) => e.name);
eq("imports === []", imports.length, 0);
check("meta.bytes matches decoded size", meta.bytes === wasmBytes.length, `${meta.bytes} vs ${wasmBytes.length}`);
eq("meta.sha256 matches embedded bytes", createHash("sha256").update(wasmBytes).digest("hex"), meta.sha256);
for (const name of ["evm_run_cancun_fib", "evm_run_monad_fib", "evm_exec_bytecode", "monad_exec_bytecode", "monad_simulate_json"]) {
  check("exports " + name, exportNames.includes(name));
}
const buildWasm = path.resolve(repoRoot, "..", "build", "monocyte.wasm");
if (existsSync(buildWasm)) {
  const built = readFileSync(buildWasm);
  eq("demo/monocyte.wasm.js in sync with build/monocyte.wasm", createHash("sha256").update(built).digest("hex"), meta.sha256);
} else {
  console.log("  note build/monocyte.wasm not found — skipping sync check");
}

const runner = wasmApi.createRunner();
check("runner has zero imports", runner.imports.length === 0);

// --- 2. Legacy exports remain intact ------------------------------------------------------
eq("evm_run_monad_fib(10) == 55", runner.exports.evm_run_monad_fib(10n), 55n);
eq("evm_run_cancun_fib(10) == 55", runner.exports.evm_run_cancun_fib(10n), 55n);
(function legacyExec() {
  const ex = runner.exports;
  // PUSH1 42 PUSH0 MSTORE PUSH1 32 PUSH0 RETURN
  const code = Uint8Array.from([0x60, 0x2a, 0x5f, 0x52, 0x60, 0x20, 0x5f, 0xf3]);
  const codePtr = ex.blood_alloc(code.length, 8);
  const outPtr = ex.blood_alloc(32, 8);
  const gasPtr = ex.blood_alloc(8, 8);
  const lenPtr = ex.blood_alloc(8, 8);
  new Uint8Array(ex.memory.buffer).set(code, codePtr);
  const st = ex.evm_exec_bytecode(codePtr, code.length, 0, 0, 100000n, outPtr, 32, gasPtr, lenPtr);
  const dv = new DataView(ex.memory.buffer);
  const gas = dv.getBigUint64(gasPtr, true);
  const len = dv.getUint32(lenPtr, true);
  const out = Array.from(new Uint8Array(ex.memory.buffer).slice(outPtr, outPtr + 32));
  eq("evm_exec_bytecode status", st, 0);
  eq("evm_exec_bytecode gas", gas, 16n);
  eq("evm_exec_bytecode out_len", len, 32);
  eq("evm_exec_bytecode output word", out[31], 0x2a);
})();

// --- 3. Every preset on both specs: exact expected gas / status / output ------------------
for (const preset of presets.PRESETS) {
  for (const spec of ["monad", "cancun"]) {
    const expect = preset.expect[spec];
    const res = runner.simulate(presets.buildRequest(preset, spec, false));
    const tag = `${preset.id} [${spec}]`;
    eq(tag + " status code", res.status, 0);
    check(tag + " JSON parsed", !!res.json && res.parseError === null, res.parseError || "");
    if (!res.json) continue;
    eq(tag + " ok", res.json.ok, true);
    eq(tag + " status", res.json.status, expect.status);
    eq(tag + " gas_used", res.json.gas_used, expect.gas);
    if ("output" in expect) eq(tag + " output", res.json.output, expect.output);
    if ("halt_reason" in expect) eq(tag + " halt_reason", res.json.halt_reason, expect.halt_reason);
    else check(tag + " no halt_reason", !("halt_reason" in res.json));
    check(tag + " logs array", Array.isArray(res.json.logs));
    eq(tag + " logs empty", res.json.logs.length, 0);
    check(tag + " steps omitted without trace", !("steps" in res.json));
    check(tag + " output is 0x hex", typeof res.json.output === "string" && res.json.output.startsWith("0x"));
    eq(tag + " gas_refunded is number", typeof res.json.gas_refunded, "number");
  }
}

// --- 4. Trace -----------------------------------------------------------------------------
for (const preset of presets.PRESETS) {
  const res = runner.simulate(presets.buildRequest(preset, "monad", true));
  const j = res.json;
  const tag = `${preset.id} [monad trace]`;
  check(tag + " steps array", !!j && Array.isArray(j.steps), j ? "" : res.parseError);
  if (!j || !Array.isArray(j.steps)) continue;
  if (preset.code) check(tag + " has steps", j.steps.length > 0, "len=" + j.steps.length);
  else eq(tag + " no-code steps", j.steps.length, 0);
  if (j.steps.length > 0) {
    const s = j.steps[0];
    check(
      tag + " step fields",
      typeof s.pc === "number" &&
        typeof s.op === "string" &&
        typeof s.gas_remaining === "number" &&
        typeof s.depth === "number" &&
        typeof s.stack_depth === "number" &&
        typeof s.mem_size === "number" &&
        (s.top === null || typeof s.top === "string"),
      JSON.stringify(s)
    );
    eq(tag + " first op", s.op, "PUSH1");
  }
  eq(tag + " gas matches no-trace", j.gas_used, preset.expect.monad.gas);
}
(function traceDetails() {
  const r = runner.simulate(presets.buildRequest(presets.presetById("sload-pages"), "monad", true));
  eq("sload-pages trace step count", r.json.steps.length, 9);
  eq("sload-pages step[0] top null", r.json.steps[0].top, null);
  const sload = r.json.steps[1];
  eq("sload-pages step[1] op", sload.op, "SLOAD");
  eq("sload-pages step[1] pc", sload.pc, 2);
  eq("sload-pages step[1] gas_remaining", sload.gas_remaining, 99997);
  eq("sload-pages step[1] top", sload.top, "0x0000000000000000000000000000000000000000000000000000000000000000");
  const txr = runner.simulate(presets.buildRequest(presets.presetById("tx-sstore"), "monad", true));
  eq("tx-sstore trace step count", txr.json.steps.length, 6);
  eq("tx-sstore first step gas_remaining", txr.json.steps[0].gas_remaining, 79000); // 100,000 - 21,000 intrinsic
})();

// --- 5. Logs, revert, calldata -----------------------------------------------------------
(function logsAndRevert() {
  const r = runner.simulate({ spec: "monad", code: "0x63deadbeef600052602a6004601ca100", gas: 100000 });
  check("log request ok", !!(r.json && r.json.ok === true), r.parseError || JSON.stringify(r.json));
  eq("logs length", r.json.logs.length, 1);
  const lg = r.json.logs[0];
  eq("log address", lg.address, "0x0000000000000000000000000000000000000042");
  eq("log topic", lg.topics[0], "0x000000000000000000000000000000000000000000000000000000000000002a");
  eq("log data", lg.data, "0xdeadbeef");

  const rv = runner.simulate({ spec: "monad", code: "0x60ab5f5360015ffd", gas: 100000 });
  eq("revert ok", rv.json.ok, true);
  eq("revert status", rv.json.status, "revert");
  eq("revert output", rv.json.output, "0xab");

  const cd = runner.simulate({
    spec: "monad",
    code: "0x60003560005260206000f3",
    calldata: "0x000000000000000000000000000000000000000000000000000000000000002a",
    gas: 100000,
  });
  eq("calldata output", cd.json.output, "0x000000000000000000000000000000000000000000000000000000000000002a");
})();

// --- 6. Invalid requests -----------------------------------------------------------------
(function invalid() {
  const badJson = runner.simulateText("{not json");
  eq("bad JSON status code", badJson.status, 3);
  eq("bad JSON ok", badJson.json.ok, false);
  check("bad JSON error", typeof badJson.json.error === "string" && badJson.json.error.startsWith("invalid JSON: "), badJson.json.error);

  const badHex = runner.simulate({ code: "0xzz" });
  eq("bad code hex status code", badHex.status, 3);
  eq("bad code hex ok", badHex.json.ok, false);
  eq("bad code hex error", badHex.json.error, "invalid 'code' hex");

  const badSpec = runner.simulate({ spec: "berlin", code: "0x00" });
  check("bad spec error", badSpec.json.ok === false && /invalid 'spec'/.test(badSpec.json.error), badSpec.json.error);

  const badStore = runner.simulate({ code: "0x00", storage: [1, 2] });
  check("bad storage error", badStore.json.ok === false && /invalid 'storage'/.test(badStore.json.error), badStore.json.error);
})();

// --- 7. Output-buffer truncation ---------------------------------------------------------
(function truncation() {
  const text = JSON.stringify({ code: "0x600054", gas: 100000 });
  const full = runner.simulateText(text);
  const tiny = runner.simulateRaw(text, 8);
  eq("tiny status code", tiny.status, 0);
  eq("tiny truncated", tiny.truncated, true);
  eq("tiny outLen equals full length", tiny.outLen, full.outLen);
  eq("tiny prefix", tiny.text, '{"ok":tr');
  const exact = runner.simulateRaw(text, full.outLen);
  eq("exact fit not truncated", exact.truncated, false);
  eq("exact fit text equals full", exact.text, full.text);

  const badTiny = runner.simulateRaw("{oops", 4);
  eq("bad tiny status code", badTiny.status, 3);
  check("bad tiny truncated", badTiny.truncated === true && badTiny.outLen > 4);
  eq("bad tiny prefix", badTiny.text, '{"ok');
})();

// --- 8. Tx-mode rejection, gas default & cap ---------------------------------------------
(function txAndGas() {
  // Monad validity only checks balance >= gas_limit * effective_gas_price (value excluded), so
  // gasPrice is set to 1 gwei (21,000 * 1 gwei > 0 wei balance) to trigger InvalidTransaction.
  const r = runner.simulate({
    spec: "monad",
    accounts: [{ address: "0x00000000000000000000000000000000000000aa", balance: "0x0" }],
    tx: { from: "0x00000000000000000000000000000000000000aa", to: "0x00000000000000000000000000000000000000bb", value: "0x10", gas: 21000, gasPrice: "0x3b9aca00" },
  });
  eq("tx invalid status", r.json.status, "halt");
  eq("tx invalid reason", r.json.halt_reason, "InvalidTransaction");
  eq("tx_invalid flag", r.json.tx_invalid, true);
  eq("tx invalid gas_used", r.json.gas_used, 0);

  // Zero gas price + zero balance: fees are covered (0), so the tx is valid and the unaffordable
  // value transfer fails during execution instead (charge-on-limit burns the full gas limit).
  const rv = runner.simulate({
    spec: "monad",
    accounts: [{ address: "0x00000000000000000000000000000000000000aa", balance: "0x0" }],
    tx: { from: "0x00000000000000000000000000000000000000aa", to: "0x00000000000000000000000000000000000000bb", value: "0x10", gas: 21000 },
  });
  eq("value shortfall status", rv.json.status, "halt");
  eq("value shortfall reason", rv.json.halt_reason, "OutOfGas");
  eq("value shortfall gas_used", rv.json.gas_used, 21000);
  check("value shortfall not tx_invalid", rv.json.tx_invalid === undefined);

  // Infinite loop `JUMPDEST PUSH1 0 JUMP` burns the whole gas limit.
  const d = runner.simulate({ code: "0x5b600056" });
  eq("default gas used 1,000,000", d.json.gas_used, 1000000);
  eq("default gas status", d.json.status, "halt");
  eq("default gas halt reason", d.json.halt_reason, "OutOfGas");
  const cap = runner.simulate({ code: "0x5b600056", gas: 999999999999 });
  eq("gas capped at 30,000,000", cap.json.gas_used, 30000000);
})();

// --- 9. Bloodwork static scan (monad_bloodwork_json) --------------------------------------
(function bloodwork() {
  if (!exportNames.includes("monad_bloodwork_json")) {
    console.log("  note monad_bloodwork_json not in embedded wasm — skipping Bloodwork checks (rebuild build/monocyte.wasm and demo/monocyte.wasm.js)");
    return;
  }
  const origin = runner.bloodwork({ code: "0x3200" });
  eq("bloodwork origin status code", origin.status, 0);
  check("bloodwork origin JSON parsed", !!origin.json && origin.parseError === null, origin.parseError || "");
  eq("bloodwork schema", origin.json.schema, 1);
  eq("bloodwork tool", origin.json.tool, "bloodwork");
  eq("bloodwork default spec", origin.json.spec, "monad");
  eq("bloodwork origin score", origin.json.score, 95);
  eq("bloodwork origin summary", origin.json.summary, "0 bleed, 1 warn, 0 info; score 95/100 (monad)");
  eq("bloodwork origin finding id", origin.json.findings[0].id, "origin-auth");
  eq("bloodwork origin finding severity", origin.json.findings[0].severity, "warn");
  eq("bloodwork origin finding title", origin.json.findings[0].title, "tx.origin authentication (ORIGIN)");
  eq("bloodwork origin evidence", origin.json.findings[0].evidence, "ORIGIN x1 at pc 0");
  eq("bloodwork origin bytes", origin.json.stats.bytes, 2);
  eq("bloodwork origin opcodes", origin.json.stats.opcodes, 2);

  // CLZ: monad vs cancun spec override.
  const clzM = runner.bloodwork({ code: "0x60011e00" });
  eq("bloodwork clz monad spec", clzM.json.spec, "monad");
  eq("bloodwork clz monad score", clzM.json.score, 99);
  eq("bloodwork clz monad counts info", clzM.json.counts.info, 1);
  eq("bloodwork clz monad invalid opcodes", clzM.json.stats.invalid_opcodes, 0);
  eq("bloodwork clz monad finding", clzM.json.findings[0].id, "clz-non-portable");
  const clzC = runner.bloodwork({ spec: "cancun", code: "0x60011e00" });
  eq("bloodwork clz cancun spec", clzC.json.spec, "cancun");
  eq("bloodwork clz cancun score", clzC.json.score, 98);
  eq("bloodwork clz cancun counts info", clzC.json.counts.info, 2);
  eq("bloodwork clz cancun invalid opcodes", clzC.json.stats.invalid_opcodes, 1);
  eq("bloodwork clz cancun finding 0", clzC.json.findings[0].id, "clz-non-portable");
  eq("bloodwork clz cancun finding 1", clzC.json.findings[1].id, "invalid-opcode");

  // Static storage pages: slots 0, 128, 256 -> 3 pages, 2 surplus -> Bleed.
  const pages = runner.bloodwork({ code: "0x60005450608054506101005450" });
  eq("bloodwork pages score", pages.json.score, 85);
  eq("bloodwork pages bleed count", pages.json.counts.bleed, 1);
  eq("bloodwork pages finding id", pages.json.findings[0].id, "page-hostile-static-storage");
  eq("bloodwork pages finding severity", pages.json.findings[0].severity, "bleed");
  eq("bloodwork pages static pages", pages.json.stats.static_pages, 3);
  eq("bloodwork pages surplus pages", pages.json.stats.static_surplus_pages, 2);
  eq("bloodwork pages est saving", pages.json.stats.static_est_saving_gas, 16200);

  // Other specs accepted.
  const fr = runner.bloodwork({ spec: "frontier", code: "0x00" });
  eq("bloodwork frontier spec", fr.json.spec, "frontier");
  eq("bloodwork frontier score", fr.json.score, 100);

  // Invalid requests -> status 3 with ok:false.
  const noCode = runner.bloodwork({ spec: "monad" });
  eq("bloodwork missing code status", noCode.status, 3);
  eq("bloodwork missing code ok", noCode.json.ok, false);
  eq("bloodwork missing code error", noCode.json.error, "missing 'code'");
  const badHex = runner.bloodwork({ code: "0xzz" });
  eq("bloodwork bad hex status", badHex.status, 3);
  eq("bloodwork bad hex error", badHex.json.error, "invalid 'code' hex");
  const badSpec = runner.bloodwork({ spec: "berlin", code: "0x00" });
  eq("bloodwork bad spec status", badSpec.status, 3);
  check("bloodwork bad spec error", /invalid 'spec'/.test(badSpec.json.error), badSpec.json.error);
  const badJson = runner.bloodworkText("{oops");
  eq("bloodwork bad JSON status", badJson.status, 3);
  eq("bloodwork bad JSON ok", badJson.json.ok, false);

  // Truncation: out_len carries full length, prefix copied, exact retry identical.
  const text = JSON.stringify({ code: "0x4360010350600054506080545032506000600060006000600160026108fcf15000" });
  const full = runner.bloodworkText(text);
  eq("bloodwork full status", full.status, 0);
  eq("bloodwork full score", full.json.score, 70);
  eq("bloodwork full findings", full.json.findings.length, 4);
  const tiny = runner.bloodworkRaw(text, 8);
  eq("bloodwork tiny status", tiny.status, 0);
  eq("bloodwork tiny truncated", tiny.truncated, true);
  eq("bloodwork tiny outLen equals full length", tiny.outLen, full.outLen);
  eq("bloodwork tiny prefix", tiny.text, '{"schema');
  const exact = runner.bloodworkRaw(text, full.outLen);
  eq("bloodwork exact fit not truncated", exact.truncated, false);
  eq("bloodwork exact fit text equals full", exact.text, full.text);
  const errTiny = runner.bloodworkRaw("{oops", 4);
  eq("bloodwork bad tiny status", errTiny.status, 3);
  check("bloodwork bad tiny truncated", errTiny.truncated === true && errTiny.outLen > 4);
  eq("bloodwork bad tiny prefix", errTiny.text, '{"ok');
})();

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
