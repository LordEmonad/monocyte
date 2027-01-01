#!/usr/bin/env node
// Monocyte Dashboard asset builder.
//
//   node dashboard/build_assets.mjs                 # rebuild wasm_embed.js from build/monocyte.wasm
//   node dashboard/build_assets.mjs --fixtures      # + regenerate data/{block-demo,trace-*,pages-*}.json
//   node dashboard/build_assets.mjs --only-fixtures # only regenerate data fixtures (no wasm embed)
//   node dashboard/build_assets.mjs --wasm <file> --cyte <file> --fixtures
//
// Source lookup (first existing wins):
//   wasm: ../../build/monocyte.wasm  (i.e. "blood monad/build/monocyte.wasm"), ../build/monocyte.wasm
//   cyte: ../../build/cyte.exe, ../build/cyte.exe, dashboard/vendor/cyte.exe
// If the live build/ binary exists it is copied to dashboard/vendor/cyte.exe as the frozen fallback.
//
// The embedded wasm is verified to have ZERO imports and the monad_simulate_json export before
// being written as base64 into dashboard/wasm_embed.js. receipts.json's wasm size/sha256 are
// synced to the embedded module so the Receipts tab never lies about the module in this page.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..");
const DATA_DIR = path.join(HERE, "data");
const VENDOR_DIR = path.join(HERE, "vendor");
const RECEIPTS_PATH = path.join(DATA_DIR, "receipts.json");

const USDC_TX = "0xc69f0b7f0537140ba19944a169b115634f9b52cd3ba29d28c7095b3663bc781a";
const SWAP_TX = "0x0d8f048507855e31a9d5d9d15bc1d6f4c5757180d858b2f95acaf8f77b5c48f0";
const AGG_TX = "0x65afdacc6f6f9078421a234e23308331e73f8e96b37942460b9ee1badeb5b9ff";

const FIXTURES = [
  {
    name: "block-demo",
    args: ["block", "0x8156574", "--json"],
    desc: "Block #135619956 (0x8156574): 47 txs, 46/46 match, 48 conflicts, 238 pages",
  },
  { name: "block-815ba71", args: ["block", "0x815ba71", "--json"], desc: "Block #135641713 (0x815ba71): 24/24 match, 161 conflicts, 20 re-executions" },
  { name: "block-815ba78", args: ["block", "0x815ba78", "--json"], desc: "Block #135641720 (0x815ba78): 14/14 match, 15 conflicts" },
  { name: "block-815ba7d", args: ["block", "0x815ba7d", "--json"], desc: "Block #135641725 (0x815ba7d): 12/12 match, 37 conflicts" },
  { name: "block-815ba7c", args: ["block", "0x815ba7c", "--json"], desc: "Block #135641724 (0x815ba7c): 7/7 match, 10 conflicts" },
  {
    name: "block-unlock",
    args: ["block", "0x771254d", "--json"],
    desc: "MON unlock day — block #124855629 (0x771254d), 2026-11-24: 99 txs → 98/98 match, 478 conflicts, 85 re-executions, critical path 26 → 3.7×, 541 pages",
  },
  {
    name: "block-emo-day1",
    args: ["block", "0x23fccbd", "--json"],
    desc: "$EMO launch day — block #37735613 (0x23fccbd), 2025-11-24 (MONAD_EIGHT): 54 txs → 53/53 match, 23 conflicts → 10.6×, 334 pages",
  },
  {
    name: "block-monad-ten",
    args: ["block", "0x60a842d", "--json", "--rpc", "https://rpc2.monad.xyz"],
    desc: "MONAD_TEN activation — block #101352493 (0x60a842d), 2026-09-02: 15 txs → 14/14 match, 6 conflicts, critical path 2 → 7.0×, 330 pages (live replay of this old block needs rpc2.monad.xyz)",
  },
  {
    name: "trace-usdc",
    args: ["trace", USDC_TX, "--json", "--opcodes", "--limit", "200000"],
    desc: "USDC transferWithAuthorization (2 logs, 1,674 trace steps, 3 call frames, selector 0xe3ee160e, 2 decoded logs)",
  },
  {
    name: "trace-swap",
    args: ["trace", SWAP_TX, "--json", "--opcodes", "--limit", "200000"],
    desc: "DEX swap 0xeb31…b334 (3 logs, 9,482 trace steps, 21 call frames, 2 decoded Transfers, unknown selector 0xdd8d36ab)",
  },
  {
    name: "trace-aggregator",
    args: ["trace", AGG_TX, "--json", "--opcodes", "--limit", "200000"],
    desc: "DEX aggregator swap (9 logs, 19,628 trace steps, 33 call frames, 3 decoded Transfers) — replays via staking precompile 0x1000 getProposerValId()",
  },
  {
    name: "pages-usdc",
    args: ["pages", USDC_TX, "--json"],
    desc: "MIP-8 storage page heat + packing advice for the USDC transfer (6 pages, 51.7% storage gas, up to 40,500 gas saveable = 27.9% of tx)",
  },
  {
    name: "pages-swap",
    args: ["pages", SWAP_TX, "--json"],
    desc: "MIP-8 storage page heat + packing advice for the DEX swap (19 pages, 12.8% storage gas, 0 saveable cold loads)",
  },
  {
    name: "pages-aggregator",
    args: ["pages", AGG_TX, "--json"],
    desc: "MIP-8 storage page heat + packing advice for the DEX aggregator (33 pages, 9 contracts, 55.7% storage gas, up to 194,400 gas saveable = 32.7%)",
  },
];

// ---------------------------------------------------------------------------------------------
function usage() {
  console.log("usage: node dashboard/build_assets.mjs [--fixtures] [--only-fixtures] [--wasm FILE] [--cyte FILE]");
}

const opts = { fixtures: false, onlyFixtures: false, wasm: null, cyte: null };
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === "--fixtures") opts.fixtures = true;
  else if (a === "--only-fixtures") { opts.onlyFixtures = true; opts.fixtures = true; }
  else if (a === "--wasm") opts.wasm = argv[++i];
  else if (a === "--cyte") opts.cyte = argv[++i];
  else if (a === "--help" || a === "-h") { usage(); process.exit(0); }
  else { console.error(`build_assets: unknown option '${a}'`); usage(); process.exit(2); }
}

function firstExisting(candidates) {
  for (const c of candidates) {
    if (c && existsSync(c)) {
      try { if (statSync(c).isFile()) return c; } catch { /* ignore */ }
    }
  }
  return null;
}

function fmtBytes(n) {
  if (n >= 1024 * 1024) return (n / (1024 * 1024)).toFixed(2) + " MiB";
  if (n >= 1024) return (n / 1024).toFixed(1) + " KiB";
  return n + " B";
}

function findCyte() {
  const exe = process.platform === "win32" ? "cyte.exe" : "cyte";
  const name = process.platform === "win32" ? "cyte-pgo.exe" : "cyte-pgo";
  const builds = [exe, name].map(n => path.resolve(HERE, "..", "..", "build", n))
    .filter(f => existsSync(f) && statSync(f).isFile())
    .sort((a,b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  return firstExisting([
    opts.cyte,
    ...builds,
    path.resolve(HERE, "..", "build", exe),
    path.join(VENDOR_DIR, exe),
  ]);
}

// ---------------------------------------------------------------------------------------------
// 1) wasm → wasm_embed.js
// ---------------------------------------------------------------------------------------------
function buildWasmEmbed() {
  const wasmPath = firstExisting([
    opts.wasm,
    path.resolve(HERE, "..", "..", "build", "monocyte.wasm"),
    path.resolve(HERE, "..", "build", "monocyte.wasm"),
  ]);
  if (!wasmPath) {
    console.error("build_assets: monocyte.wasm not found (looked for ../../build/monocyte.wasm, ../build/monocyte.wasm)");
    console.error("              pass --wasm <path> or build it first.");
    process.exit(1);
  }
  const bytes = readFileSync(wasmPath);
  let mod;
  try {
    mod = new WebAssembly.Module(bytes);
  } catch (e) {
    console.error("build_assets: not a valid WebAssembly module: " + (e && e.message ? e.message : e));
    process.exit(1);
  }
  const imports = WebAssembly.Module.imports(mod);
  if (imports.length !== 0) {
    console.error("build_assets: monocyte.wasm must have ZERO imports, found: " + imports.map((i) => i.module + "." + i.name).join(", "));
    process.exit(1);
  }
  const exportsList = WebAssembly.Module.exports(mod).map((e) => e.name);
  for (const need of ["memory", "blood_alloc", "monad_simulate_json"]) {
    if (!exportsList.includes(need)) {
      console.error(`build_assets: monocyte.wasm is missing required export '${need}' — rebuild it from current sources.`);
      process.exit(1);
    }
  }
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const base64 = bytes.toString("base64");
  const relSource = path.relative(REPO_ROOT, wasmPath).split(path.sep).join("/");
  const builtAt = new Date().toISOString();
  const js =
    "// Generated by dashboard/build_assets.mjs — do not edit by hand.\n" +
    `// Source: ${relSource} (${bytes.length} bytes, sha256 ${sha256})\n` +
    "// Zero-import WebAssembly module embedded as base64 so the Lab tab works offline.\n" +
    "globalThis.MONOCYTE_WASM = {\n" +
    `  bytes: ${bytes.length},\n` +
    `  sha256: "${sha256}",\n` +
    "  imports: [],\n" +
    `  exports: ${JSON.stringify(exportsList)},\n` +
    `  source: ${JSON.stringify(relSource)},\n` +
    `  built_at: "${builtAt}",\n` +
    `  base64: "${base64}"\n` +
    "};\n" +
    'if (typeof module !== "undefined" && module.exports) module.exports = globalThis.MONOCYTE_WASM;\n';
  const outPath = path.join(HERE, "wasm_embed.js");
  writeFileSync(outPath, js, "utf8");
  console.log(`wasm     ${wasmPath}`);
  console.log(`size     ${bytes.length} bytes (${fmtBytes(bytes.length)})`);
  console.log(`sha256   ${sha256}`);
  console.log("imports  [] (zero-import verified)");
  console.log(`exports  ${exportsList.join(", ")}`);
  console.log(`wrote    dashboard/wasm_embed.js (${statSync(outPath).size} bytes)`);
  syncReceipts({ bytes: bytes.length, sha256, source: relSource });
}

// Keep receipts.json's wasm facts in sync with the module actually embedded in this page.
function syncReceipts({ bytes, sha256, source }) {
  if (!existsSync(RECEIPTS_PATH)) return;
  try {
    const r = JSON.parse(readFileSync(RECEIPTS_PATH, "utf8"));
    let changed = false;
    if (r.wasm) {
      if (r.wasm.bytes !== bytes) { r.wasm.bytes = bytes; changed = true; }
      if (r.wasm.sha256 !== sha256) { r.wasm.sha256 = sha256; changed = true; }
      if (r.wasm.source !== source) { r.wasm.source = source; changed = true; }
    }
    if (Array.isArray(r.footprint)) {
      for (const f of r.footprint) {
        if (f.id === "wasm") {
          if (f.bytes !== bytes) { f.bytes = bytes; f.display = fmtBytes(bytes); changed = true; }
          if (f.sha256 !== sha256) { f.sha256 = sha256; changed = true; }
          if (f.source !== source) { f.source = source; changed = true; }
        }
      }
    }
    if (changed) {
      writeFileSync(RECEIPTS_PATH, JSON.stringify(r, null, 2) + "\n", "utf8");
      console.log("synced   dashboard/data/receipts.json (wasm facts)");
    }
  } catch (e) {
    console.warn(`build_assets: could not sync receipts.json: ${e.message}`);
  }
}

// ---------------------------------------------------------------------------------------------
// 2) fixtures → data/*.json via the real cyte CLI (live Monad RPC)
// ---------------------------------------------------------------------------------------------
function runCyteJson(cyte, args) {
  const started = Date.now();
  const r = spawnSync(cyte, args, { encoding: "utf8", maxBuffer: 512 * 1024 * 1024, timeout: 180_000, windowsHide: true });
  const ms = Date.now() - started;
  if (r.error) throw new Error(`${args.join(" ")} failed to start: ${r.error.message}`);
  let json = null;
  try { json = JSON.parse((r.stdout || "").trim()); } catch { /* handled below */ }
  if (!json || json.ok !== true) {
    const why = json && json.error ? json.error : (r.stderr || r.stdout || "").trim().slice(0, 300) || `exit ${r.status}`;
    throw new Error(`${args.join(" ")} -> ${why}`);
  }
  return { json, ms, exit: r.status };
}

function buildFixtures() {
  const cyte = findCyte();
  if (!cyte) {
    console.error("build_assets: cyte.exe not found (../../build, ../build, vendor/)");
    process.exit(1);
  }
  mkdirSync(DATA_DIR, { recursive: true });
  console.log(`cyte     ${cyte}`);
  let failed = 0;
  for (const fx of FIXTURES) {
    const out = path.join(DATA_DIR, fx.name + ".json");
    try {
      let r;
      try {
        r = runCyteJson(cyte, fx.args);
      } catch (firstErr) {
        // Old blocks can fail on rpc.monad.xyz ("failed to recover the parent transactions context")
        // even though cyte lists fallbacks — retry pinned to rpc2.monad.xyz before giving up.
        if (fx.args[0] === "block" && !fx.args.includes("--rpc")) {
          r = runCyteJson(cyte, fx.args.concat(["--rpc", "https://rpc2.monad.xyz"]));
        } else throw firstErr;
      }
      const { json, ms, exit } = r;
      const text = JSON.stringify(json) + "\n";
      writeFileSync(out, text, "utf8");
      const extra =
        json.command === "trace" ? `${json.steps ? json.steps.length : 0} steps, gas_used=${json.gas_used}` :
        json.command === "block" ? `${json.replay.match}/${json.replay.total} match, ${json.pages.page_count} pages` :
        json.command === "pages" ? `${json.page_count} pages, storage_gas=${json.storage_gas}` : "";
      console.log(`fixture  ${fx.name.padEnd(12)} ${String(Buffer.byteLength(text)).padStart(8)} B  ${String(ms).padStart(5)} ms  exit=${exit}  ${extra}`);
    } catch (e) {
      failed += 1;
      console.error(`fixture  ${fx.name.padEnd(12)} FAILED: ${e.message}`);
    }
  }
  if (failed) {
    console.error(`build_assets: ${failed} fixture(s) failed (live Monad RPC needed for --fixtures).`);
    process.exit(1);
  }
  // Refresh the vendored CLI snapshot from the live build if present (frozen fallback).
  const live = firstExisting([path.resolve(HERE, "..", "..", "build", path.basename(cyte))]);
  const target = process.platform === "win32" ? "cyte.exe" : "cyte";
  if (live && path.resolve(cyte) === path.resolve(live)) {
    mkdirSync(VENDOR_DIR, { recursive: true });
    copyFileSync(live, path.join(VENDOR_DIR, target));
    console.log(`vendored dashboard/vendor/${target} (copied from ${live})`);
  }
}

// ---------------------------------------------------------------------------------------------
if (!opts.onlyFixtures) buildWasmEmbed();
if (opts.fixtures) buildFixtures();
if (!opts.onlyFixtures && !opts.fixtures) console.log("next     node dashboard/test_logic.mjs && node dashboard/test_wasm.mjs");
