#!/usr/bin/env node
// Monocyte Dashboard — tiny local server (zero npm deps, Node >= 18).
//
//   node dashboard/serve.mjs [--port 8756] [--no-open]
//
// Serves dashboard/ static files on http://127.0.0.1:<port> (localhost only) and proxies a few
// JSON endpoints to the cyte CLI (spawned with an args array, 180 s timeout):
//
//   GET /api/health                      -> { ok, cyte, source, version, ... }
//   GET /api/bloodwork?code=0x..[&spec=..]  -> static scan (report JSON, no _meta)
//   GET /api/bloodwork?tx=0x..[&spec=..&rpc=..]      -> live replay + static scan + traced page findings (+ _meta)
//   GET /api/bloodwork?address=0x..[&spec=..&rpc=..] -> eth_getCode + static scan (+ _meta)
//   GET /api/live                        -> <live-dir>/feed.json + _meta (404 "live feed not running" when absent)
//   GET /api/live/blocks?limit=N         -> { blocks, head, _meta }
//   GET /api/live/status                 -> { running, age_ms, stale, head, rpc, blocks, generated_at_ms }
//   GET /api/trace?tx=0x..&rpc=..        -> cyte trace <tx> --json --opcodes --limit 200000
//   GET /api/block?id=<num|latest|hash>&max=N&rpc=.. -> cyte block <id> --json [--max N]
//   GET /api/pages?tx=0x..&rpc=..        -> cyte pages <tx> --json
//   GET /api/fixtures                    -> index of dashboard/data/*.json
//   GET /api/fixtures/<name>             -> saved fixture JSON (saved replays, zero network)
//
// The server prefers "<blood monad>/build/cyte.exe" (two levels up from dashboard/) when present
// and falls back to the vendored snapshot at dashboard/vendor/cyte.exe.

import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.join(HERE, "data");
const VENDOR_DIR = path.join(HERE, "vendor");
const DEFAULT_PORT = 8756;
const CYTE_TIMEOUT_MS = 180_000;

// ---------------------------------------------------------------------------------------------
// CLI args
// ---------------------------------------------------------------------------------------------
function parseArgs(argv) {
  const opts = { port: DEFAULT_PORT, open: true, liveDir: path.join(DATA_DIR, "live"), cyte: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--no-open") opts.open = false;
    else if (a === "--open") opts.open = true;
    else if (a === "--cyte") {
      const v = argv[++i];
      if (v === undefined) fail("--cyte needs a file path");
      opts.cyte = path.resolve(v);
    } else if (a.startsWith("--cyte=")) {
      opts.cyte = path.resolve(a.slice("--cyte=".length));
    } else if (a === "--live-dir") {
      const v = argv[++i];
      if (v === undefined) fail("--live-dir needs a directory");
      opts.liveDir = path.resolve(v);
    } else if (a.startsWith("--live-dir=")) {
      opts.liveDir = path.resolve(a.slice("--live-dir=".length));
    } else if (a === "--port" || a === "-p") {
      const v = argv[++i];
      if (v === undefined) fail("--port needs a value (1-65535)");
      opts.port = parsePort(v);
    } else if (a.startsWith("--port=")) opts.port = parsePort(a.slice(7));
    else if (a === "--help" || a === "-h") {
      console.log("usage: node dashboard/serve.mjs [--port 8756] [--no-open] [--live-dir <dir>] [--cyte <cyte.exe>]");
      process.exit(0);
    } else fail(`unknown option '${a}' (try --help)`);
  }
  return opts;
}

function parsePort(v) {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > 65535) fail(`invalid port '${v}' (expected 1-65535)`);
  return n;
}

function fail(msg) {
  console.error(`serve: ${msg}`);
  process.exit(2);
}

const OPTIONS = parseArgs(process.argv.slice(2));

// ---------------------------------------------------------------------------------------------
// cyte binary discovery
// ---------------------------------------------------------------------------------------------
function findCyte() {
  const exe = process.platform === "win32" ? "cyte.exe" : "cyte";
  // Explicit override (--cyte or MONOCYTE_CYTE) wins — used by tests with a freshly built binary.
  const explicit = OPTIONS.cyte || process.env.MONOCYTE_CYTE || null;
  if (explicit) {
    try {
      if (existsSync(explicit) && statSync(explicit).isFile()) return { file: explicit, source: "explicit --cyte", label: path.basename(explicit) };
    } catch { /* fall through */ }
  }
  const builds = [exe, process.platform === "win32" ? "cyte-pgo.exe" : "cyte-pgo"].map(name => ({
    file: path.resolve(HERE, "..", "..", "build", name), source: "live build", label: "../../build/" + name
  }));
  const modified = c => { try { return statSync(c.file).mtimeMs; } catch { return -1; } };
  const candidates = [
    // Sibling build dir of the monocyte repo: D:\...\blood monad\build\cyte.exe
    ...builds.sort((a,b) => modified(b) - modified(a)),
    // In case somebody puts build/ inside the monocyte repo itself
    { file: path.resolve(HERE, "..", "build", exe), source: "live build", label: "../build/" + exe },
    // Frozen snapshot copied into dashboard/vendor/ so a mid-rebuild build/ cannot break the UI
    { file: path.join(VENDOR_DIR, exe), source: "vendored snapshot", label: "vendor/" + exe },
  ];
  for (const c of candidates) {
    try {
      if (existsSync(c.file) && statSync(c.file).isFile()) return c;
    } catch { /* keep looking */ }
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// Process helpers
// ---------------------------------------------------------------------------------------------
const activeChildren = new Set();

function runCyte(args, { timeoutMs = CYTE_TIMEOUT_MS, binary = null } = {}) {
  return new Promise((resolve) => {
    const found = binary || findCyte();
    if (!found) {
      resolve({
        code: null, timedOut: false, elapsedMs: 0, stdout: "", stderr: "",
        spawnError: "cyte.exe not found (looked for ../../build/cyte.exe, ../build/cyte.exe, vendor/cyte.exe)",
      });
      return;
    }
    const started = Date.now();
    let child;
    try {
      child = spawn(found.file, args, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    } catch (e) {
      resolve({ code: null, timedOut: false, elapsedMs: 0, stdout: "", stderr: "", spawnError: String(e && e.message ? e.message : e) });
      return;
    }
    activeChildren.add(child);
    const out = [];
    const err = [];
    let timedOut = false;
    let settled = false;
    let killTimer = null;

    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill(); } catch { /* ignore */ }
      // On Windows child.kill() may not take down the curl grandchild; taskkill /T /F does.
      if (process.platform === "win32" && child.pid) {
        try {
          const tk = spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
          tk.on("error", () => {});
        } catch { /* ignore */ }
      }
      killTimer = setTimeout(() => finish("SIGKILL"), 1500);
    }, timeoutMs);

    function finish(code, signal) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      activeChildren.delete(child);
      resolve({
        code: code === null || code === undefined ? null : code,
        signal: signal || null,
        timedOut,
        elapsedMs: Date.now() - started,
        stdout: Buffer.concat(out).toString("utf8"),
        stderr: Buffer.concat(err).toString("utf8"),
        spawnError: null,
        binary: found,
      });
    }

    child.stdout.on("data", (c) => out.push(c));
    child.stderr.on("data", (c) => err.push(c));
    child.on("error", (e) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      activeChildren.delete(child);
      resolve({ code: null, timedOut: false, elapsedMs: Date.now() - started, stdout: Buffer.concat(out).toString("utf8"), stderr: Buffer.concat(err).toString("utf8"), spawnError: String(e && e.message ? e.message : e), binary: found });
    });
    child.on("close", (code, signal) => finish(code, signal));
  });
}

function parseJsonLoose(text) {
  if (typeof text !== "string") return null;
  const t = text.trim();
  if (!t) return null;
  try { return JSON.parse(t); } catch { /* fall through */ }
  // Tolerate stray log lines before/after the single JSON object.
  const start = t.indexOf("{");
  const end = t.lastIndexOf("}");
  if (start >= 0 && end > start) {
    try { return JSON.parse(t.slice(start, end + 1)); } catch { /* fall through */ }
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// HTTP helpers
// ---------------------------------------------------------------------------------------------
function sendJson(res, status, obj) {
  const body = Buffer.from(JSON.stringify(obj), "utf8");
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": body.length,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(body);
}

function sendError(res, status, error, extra = {}) {
  sendJson(res, status, { ok: false, error, ...extra });
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".ico": "image/x-icon",
  ".wasm": "application/wasm",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/plain; charset=utf-8",
  ".map": "application/json; charset=utf-8",
};

// ---------------------------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------------------------
const RE_TX = /^0x[0-9a-fA-F]{64}$/;
const RE_BLOCK_ID = /^(latest|earliest|pending|safe|finalized|0x[0-9a-fA-F]{1,64}|[0-9]{1,20})$/;
const RE_RPC = /^https?:\/\/[^\s"'<>]{1,500}$/i;
const RE_FIXTURE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,80}$/;

function intParam(raw, name, min, max, fallback) {
  if (raw === null || raw === undefined || raw === "") return { value: fallback };
  if (!/^\d{1,12}$/.test(raw)) return { error: `'${name}' must be an integer` };
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) return { error: `'${name}' must be in ${min}..${max}` };
  return { value: n };
}

// Wraps a cyte JSON run into an HTTP response. Exit code 1 with parseable ok:true JSON is a
// *successful* replay that reported a mismatch (status/logs) — not an HTTP error.
function respondWithCyte(res, run, { command, id, idName }) {
  const base = { command, [idName]: id };
  if (run.spawnError) {
    return sendError(res, 503, `cannot run cyte: ${run.spawnError}`, base);
  }
  if (run.timedOut) {
    return sendError(res, 504, `cyte ${command} timed out after ${Math.round(CYTE_TIMEOUT_MS / 1000)} s`, { ...base, stderr: tail(run.stderr, 1200) });
  }
  const json = parseJsonLoose(run.stdout);
  if (json && json.ok === true) {
    json._meta = {
      command,
      elapsed_ms: run.elapsedMs,
      exit_code: run.code,
      binary: run.binary ? run.binary.label : null,
      source: run.binary ? run.binary.source : null,
      fetched_at: new Date().toISOString(),
    };
    return sendJson(res, 200, json);
  }
  if (json && json.ok === false) {
    const msg = typeof json.error === "string" && json.error ? json.error : `cyte ${command} failed`;
    const isNotFound = /not found|null result/i.test(msg);
    return sendJson(res, isNotFound ? 404 : 502, {
      ok: false,
      command,
      [idName]: id,
      error: msg,
      stderr: tail(run.stderr, 1200),
      exit_code: run.code,
      elapsed_ms: run.elapsedMs,
    });
  }
  const detail = run.stderr.trim() || run.stdout.trim();
  return sendJson(res, 502, {
    ok: false,
    command,
    [idName]: id,
    error: `cyte ${command} returned no parseable JSON` + (detail ? `: ${tail(detail, 300)}` : ` (exit ${run.code})`),
    stderr: tail(run.stderr, 1200),
    stdout: tail(run.stdout, 500),
    exit_code: run.code,
    elapsed_ms: run.elapsedMs,
  });
}

function tail(s, n) {
  const t = String(s || "").trim();
  return t.length > n ? "…" + t.slice(-n) : t;
}

// ---------------------------------------------------------------------------------------------
// API routes
// ---------------------------------------------------------------------------------------------
async function handleHealth(res) {
  const found = findCyte();
  if (!found) {
    return sendJson(res, 503, { ok: false, error: "cyte.exe not found (../../build, ../build, vendor/)", cyte: null });
  }
  const run = await runCyte(["version"], { timeoutMs: 15_000, binary: found });
  const versionLine = (run.stdout.trim().split(/\r?\n/)[0] || "").slice(0, 160);
  if (run.spawnError || run.code !== 0 || !versionLine) {
    return sendJson(res, 503, {
      ok: false,
      error: `cyte version failed: ${run.spawnError || tail(run.stderr, 300) || "exit " + run.code}`,
      cyte: found.label,
      cytePath: found.file,
      source: found.source,
    });
  }
  let wasm = null;
  try {
    const embed = readFileSync(path.join(HERE, "wasm_embed.js"), "utf8");
    const b = /bytes:\s*(\d+)/.exec(embed);
    const h = /sha256:\s*"([0-9a-f]{64})"/.exec(embed);
    if (b) wasm = { bytes: Number(b[1]), sha256: h ? h[1] : null };
  } catch { /* wasm_embed.js missing — Lab will show a hint */ }
  return sendJson(res, 200, {
    ok: true,
    cyte: found.label,
    cytePath: found.file,
    source: found.source,
    version: versionLine,
    node: process.version,
    port: OPTIONS.port,
    wasm,
    local_only: true,
  });
}

async function handleTrace(res, url) {
  const tx = url.searchParams.get("tx") || "";
  const rpc = (url.searchParams.get("rpc") || "").trim();
  const lim = intParam(url.searchParams.get("limit"), "limit", 1, 200_000, 200_000);
  if (!RE_TX.test(tx)) return sendError(res, 400, "tx must be 0x followed by 64 hex digits", { command: "trace", tx });
  if (rpc && !RE_RPC.test(rpc)) return sendError(res, 400, "rpc must be an http(s):// URL", { command: "trace" });
  if (lim.error) return sendError(res, 400, lim.error, { command: "trace" });
  const args = ["trace", tx, "--json", "--opcodes", "--limit", String(lim.value)];
  if (rpc) args.push("--rpc", rpc);
  const run = await runCyte(args);
  return respondWithCyte(res, run, { command: "trace", id: tx, idName: "tx" });
}

async function handleBlock(res, url) {
  const id = (url.searchParams.get("id") || "").trim();
  const rpc = (url.searchParams.get("rpc") || "").trim();
  const max = intParam(url.searchParams.get("max"), "max", 1, 100_000, null);
  if (!id) return sendError(res, 400, "missing 'id' (block number, 0x… hash, or latest)", { command: "block" });
  if (!RE_BLOCK_ID.test(id)) return sendError(res, 400, "id must be a block number, 0x-prefixed block hash/number, or latest", { command: "block", block: id });
  if (rpc && !RE_RPC.test(rpc)) return sendError(res, 400, "rpc must be an http(s):// URL", { command: "block" });
  if (max.error) return sendError(res, 400, max.error, { command: "block" });
  const args = ["block", id, "--json"];
  if (max.value !== null) args.push("--max", String(max.value));
  if (rpc) args.push("--rpc", rpc);
  const run = await runCyte(args);
  return respondWithCyte(res, run, { command: "block", id, idName: "block" });
}

async function handlePages(res, url) {
  const tx = (url.searchParams.get("tx") || "").trim();
  const rpc = (url.searchParams.get("rpc") || "").trim();
  if (!RE_TX.test(tx)) return sendError(res, 400, "tx must be 0x followed by 64 hex digits", { command: "pages", tx });
  if (rpc && !RE_RPC.test(rpc)) return sendError(res, 400, "rpc must be an http(s):// URL", { command: "pages" });
  const args = ["pages", tx, "--json"];
  if (rpc) args.push("--rpc", rpc);
  const run = await runCyte(args);
  return respondWithCyte(res, run, { command: "pages", id: tx, idName: "tx" });
}

// ---------------------------------------------------------------------------------------------
// LIVE feed (same contract as `cyte serve`: feed.json written by `cyte live`)
// ---------------------------------------------------------------------------------------------
function readLiveFeed() {
  const file = path.join(OPTIONS.liveDir, "feed.json");
  try {
    if (!existsSync(file)) return null;
    const j = JSON.parse(readFileSync(file, "utf8"));
    return j && typeof j === "object" && !Array.isArray(j) ? j : null;
  } catch { return null; }
}

function liveMeta(feed) {
  const now = Date.now();
  const gen = Number(feed && feed.generated_at_ms) || 0;
  const age = gen > 0 ? Math.max(0, now - gen) : 0;
  return {
    command: "cyte live",
    source: gen > 0 ? "live" : "none",
    age_ms: age,
    stale: gen <= 0 || age >= 5000,
    binary: "node serve.mjs",
  };
}

function handleLive(res) {
  const feed = readLiveFeed();
  if (!feed) return sendError(res, 404, "live feed not running");
  return sendJson(res, 200, { ...feed, _meta: liveMeta(feed) });
}

function handleLiveBlocks(res, url) {
  const feed = readLiveFeed();
  if (!feed) return sendError(res, 404, "live feed not running");
  const lim = intParam(url.searchParams.get("limit"), "limit", 1, 200, 40);
  if (lim.error) return sendError(res, 400, lim.error, { command: "live" });
  const blocks = Array.isArray(feed.blocks) ? feed.blocks.slice(0, lim.value) : [];
  return sendJson(res, 200, { blocks, head: feed.head === undefined ? null : feed.head, _meta: liveMeta(feed) });
}

function handleLiveStatus(res) {
  const feed = readLiveFeed();
  if (!feed) {
    return sendJson(res, 200, { running: false, age_ms: null, stale: true, head: null, rpc: null, blocks: 0, generated_at_ms: null });
  }
  const meta = liveMeta(feed);
  return sendJson(res, 200, {
    running: true,
    age_ms: meta.age_ms,
    stale: meta.stale,
    head: feed.head === undefined ? null : feed.head,
    rpc: feed.rpc || null,
    blocks: Array.isArray(feed.blocks) ? feed.blocks.length : 0,
    generated_at_ms: feed.generated_at_ms || null,
  });
}

const BW_SPECS = ["monad", "cancun", "constantinople", "frontier"];
const RE_ADDRESS = /^0x[0-9a-fA-F]{40}$/;

// GET /api/bloodwork?code|tx|address[&spec=…][&rpc=…] — Node proxy over `cyte bloodwork … --json`.
// Mirrors the Blood server: report JSON + additive _meta on success (exit 0 or 1 with a report),
// 400 on bad params, 404 when the node/RPC reports not-found, 502/503 otherwise.
async function handleBloodwork(res, url) {
  const codeRaw = url.searchParams.get("code");
  const txRaw = (url.searchParams.get("tx") || "").trim();
  const addrRaw = (url.searchParams.get("address") || "").trim();
  const specRaw = (url.searchParams.get("spec") || "").trim().toLowerCase();
  const rpc = (url.searchParams.get("rpc") || "").trim();
  const modes = [codeRaw !== null, !!txRaw, !!addrRaw].filter(Boolean).length;
  if (modes === 0) return sendError(res, 400, "missing mode: pass one of code, tx or address");
  if (modes > 1) return sendError(res, 400, "specify only one of code, tx or address");
  if (specRaw && !BW_SPECS.includes(specRaw)) return sendError(res, 400, `invalid spec '${specRaw}' (expected monad|cancun|constantinople|frontier)`);
  const spec = specRaw || "monad";
  const args = ["bloodwork"];
  let mode, idVal, idKey;
  if (codeRaw !== null) {
    const c = codeRaw.trim();
    if (!c) return sendError(res, 400, "missing 'code' hex bytecode");
    const body = /^0x/i.test(c) ? c.slice(2) : c;
    if (!/^[0-9a-fA-F]*$/.test(body) || body.length % 2 !== 0) return sendError(res, 400, "invalid 'code' hex bytecode (expected even-length hex, with or without 0x)");
    idVal = "0x" + body.toLowerCase();
    args.push(idVal, "--json");
    mode = "code"; idKey = "code";
    if (spec !== "monad") args.push("--spec", spec);
  } else if (txRaw) {
    if (!RE_TX.test(txRaw)) return sendJson(res, 400, { ok: false, error: "tx must be 0x followed by 64 hex digits", command: "bloodwork", tx: txRaw });
    if (rpc && !RE_RPC.test(rpc)) return sendJson(res, 400, { ok: false, error: "rpc must be an http(s):// URL", command: "bloodwork" });
    args.push("--tx", txRaw, "--json");
    mode = "tx"; idVal = txRaw; idKey = "tx";
    if (spec !== "monad") args.push("--spec", spec);
    if (rpc) args.push("--rpc", rpc);
  } else {
    if (!RE_ADDRESS.test(addrRaw)) return sendJson(res, 400, { ok: false, error: "address must be 0x followed by 40 hex digits", command: "bloodwork", address: addrRaw });
    if (rpc && !RE_RPC.test(rpc)) return sendJson(res, 400, { ok: false, error: "rpc must be an http(s):// URL", command: "bloodwork" });
    args.push("--address", addrRaw, "--json");
    mode = "address"; idVal = addrRaw; idKey = "address";
    if (spec !== "monad") args.push("--spec", spec);
    if (rpc) args.push("--rpc", rpc);
  }
  const run = await runCyte(args);
  if (run.spawnError) return sendError(res, 503, `cannot run cyte: ${run.spawnError}`, { command: "bloodwork" });
  if (run.timedOut) return sendError(res, 504, `cyte bloodwork timed out after ${Math.round(CYTE_TIMEOUT_MS / 1000)} s`, { command: "bloodwork" });
  const json = parseJsonLoose(run.stdout);
  // The current CLI rejects empty address lookups. Older bundled builds emit an empty static report.
  if (mode === "address" && (json?.stats?.bytes === 0 || /^cyte: No deployed code at /i.test((run.stderr || "").trim()))) {
    return sendJson(res, 404, { ok: false, command: "bloodwork", reason: "no_code", address: idVal, code_bytes: 0, error: "No deployed code at this address" });
  }
  if (json && json.tool === "bloodwork") {
    if (mode !== "code") {
      json._meta = {
        ...(mode === "tx" && json._meta ? json._meta : {}),
        command: "cyte bloodwork", elapsed_ms: run.elapsedMs, exit_code: run.code,
        binary: run.binary ? run.binary.label : null, source: run.binary ? run.binary.source : null,
        fetched_at: new Date().toISOString(), mode: mode,
      };
      if (mode === "address") { json._meta.address = idVal; json._meta.code_bytes = Number(json.stats && json.stats.bytes) || 0; }
    }
    return sendJson(res, 200, json);
  }
  const msg = json && typeof json.error === "string" && json.error ? json.error : ((run.stderr || "").trim() || (run.stdout || "").trim() || `cyte bloodwork returned no report (exit ${run.code})`);
  const status = /not found|null result/i.test(msg) ? 404 : 502;
  return sendJson(res, status, { ok: false, command: "bloodwork", [idKey]: idVal, error: msg.slice(0, 600), stderr: tail(run.stderr, 1200), exit_code: run.code, elapsed_ms: run.elapsedMs });
}

function listFixtures() {
  let entries = [];
  try {
    entries = readdirSync(DATA_DIR, { withFileTypes: true })
      .filter((d) => d.isFile() && d.name.endsWith(".json"))
      .map((d) => {
        const st = statSync(path.join(DATA_DIR, d.name));
        return { name: d.name.replace(/\.json$/, ""), file: d.name, bytes: st.size, mtime: st.mtime.toISOString() };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  } catch { /* no data dir */ }
  return entries;
}

function handleFixturesIndex(res) {
  sendJson(res, 200, { ok: true, fixtures: listFixtures() });
}

function handleFixture(res, rawName) {
  const name = rawName.replace(/\.json$/i, "");
  if (!RE_FIXTURE.test(name) || name.includes("..")) return sendError(res, 400, "invalid fixture name");
  const file = path.join(DATA_DIR, name + ".json");
  if (!existsSync(file)) return sendError(res, 404, `fixture '${name}' not found`, { fixtures: listFixtures().map((f) => f.name) });
  try {
    const body = readFileSync(file);
    res.writeHead(200, {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Length": body.length,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    });
    res.end(body);
  } catch (e) {
    sendError(res, 500, `cannot read fixture: ${e.message}`);
  }
}

// ---------------------------------------------------------------------------------------------
// Static files
// ---------------------------------------------------------------------------------------------
function serveStatic(req, res, pathname) {
  let rel;
  try {
    rel = decodeURIComponent(pathname);
  } catch {
    return sendError(res, 400, "bad URL encoding");
  }
  if (rel === "/" || rel === "") rel = "/index.html";
  // Never serve the vendored binary or dotfiles through the static file server.
  if (rel.startsWith("/vendor/") || rel === "/vendor" || rel.includes("/.")) {
    return sendError(res, 404, "not found");
  }
  const resolved = path.resolve(HERE, "." + rel);
  if (resolved !== HERE && !resolved.startsWith(HERE + path.sep)) {
    return sendError(res, 403, "forbidden");
  }
  let st;
  try {
    st = statSync(resolved);
  } catch {
    return sendError(res, 404, "not found");
  }
  if (!st.isFile()) return sendError(res, 404, "not found");
  const type = MIME[path.extname(resolved).toLowerCase()] || "application/octet-stream";
  let body;
  try {
    body = readFileSync(resolved);
  } catch (e) {
    return sendError(res, 500, `read failed: ${e.message}`);
  }
  res.writeHead(200, {
    "Content-Type": type,
    "Content-Length": body.length,
    "Cache-Control": "no-cache",
    "X-Content-Type-Options": "nosniff",
  });
  if (req.method === "HEAD") res.end();
  else res.end(body);
}

// ---------------------------------------------------------------------------------------------
// Server
// ---------------------------------------------------------------------------------------------
const server = createServer(async (req, res) => {
  let url;
  try {
    url = new URL(req.url, `http://127.0.0.1:${OPTIONS.port}`);
  } catch {
    return sendError(res, 400, "bad request URL");
  }
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.setHeader("Allow", "GET, HEAD");
    return sendError(res, 405, "method not allowed");
  }
  try {
    const p = url.pathname;
    if (p === "/api/health") return await handleHealth(res);
    if (p === "/api/live") return handleLive(res);
    if (p === "/api/live/blocks") return handleLiveBlocks(res, url);
    if (p === "/api/live/status") return handleLiveStatus(res);
    if (p === "/api/bloodwork") return await handleBloodwork(res, url);
    if (p === "/api/trace") return await handleTrace(res, url);
    if (p === "/api/block") return await handleBlock(res, url);
    if (p === "/api/pages") return await handlePages(res, url);
    if (p === "/api/fixtures" || p === "/api/fixtures/") return handleFixturesIndex(res);
    if (p.startsWith("/api/fixtures/")) return handleFixture(res, p.slice("/api/fixtures/".length));
    if (p.startsWith("/api/")) return sendError(res, 404, `unknown API route ${p}`);
    return serveStatic(req, res, p);
  } catch (e) {
    console.error("[error]", e);
    if (!res.headersSent) sendError(res, 500, `internal error: ${e && e.message ? e.message : e}`);
    else res.end();
  }
});

function openBrowser(url) {
  try {
    if (process.platform === "win32") {
      spawn("cmd", ["/c", "start", "", url], { detached: true, stdio: "ignore", windowsHide: true }).unref();
    } else if (process.platform === "darwin") {
      spawn("open", [url], { detached: true, stdio: "ignore" }).unref();
    } else {
      spawn("xdg-open", [url], { detached: true, stdio: "ignore" }).unref();
    }
  } catch { /* opening the browser is best-effort */ }
}

function shutdown() {
  for (const child of activeChildren) {
    try { child.kill(); } catch { /* ignore */ }
  }
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 400).unref();
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

server.on("error", (e) => {
  if (e && e.code === "EADDRINUSE") {
    console.error(`serve: port ${OPTIONS.port} is already in use — try: node dashboard/serve.mjs --port ${OPTIONS.port + 1}`);
  } else {
    console.error("serve: server error:", e && e.message ? e.message : e);
  }
  process.exit(1);
});

server.listen(OPTIONS.port, "127.0.0.1", () => {
  const url = `http://127.0.0.1:${OPTIONS.port}`;
  const found = findCyte();
  console.log("");
  console.log("  MONOCYTE · MONAD IN ITS BLOOD");
  console.log(`  dashboard  ${url}`);
  console.log(`  cyte       ${found ? found.file + "  (" + found.source + ")" : "NOT FOUND — only fixtures/Lab will work"}`);
  console.log(`  bind       127.0.0.1 only · local · zero network deps (live replays use cyte + Monad RPC)`);
  console.log("  stop       Ctrl+C");
  console.log("");
  if (OPTIONS.open) openBrowser(url);
});
