// Monocyte Dashboard — pure client-side logic (formatting, trace gas accounting, call trees,
// decoded logs, block/wave layout, page heat + packing advice, Lab helpers, fixture links).
// Classic script: attaches globalThis.MonocyteCharts and exports for Node tests. Zero DOM.
(function (root) {
  "use strict";

  // ------------------------------------------------------------------------------------------
  // Small utilities
  // ------------------------------------------------------------------------------------------
  function esc(s) {
    return String(s === null || s === undefined ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  function clamp(x, lo, hi) { return x < lo ? lo : (x > hi ? hi : x); }
  function clamp01(x) { return clamp(Number(x) || 0, 0, 1); }

  function fmtInt(n) {
    if (n === null || n === undefined || n === "") return "—";
    const num = Number(n);
    if (!isFinite(num)) return "—";
    const neg = num < 0;
    const s = String(Math.abs(Math.trunc(num))).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    return (neg ? "-" : "") + s;
  }

  function fmtDec(n, digits) {
    const num = Number(n);
    if (!isFinite(num)) return "—";
    return num.toFixed(digits === undefined ? 1 : digits);
  }

  function fmtBytes(n) {
    const num = Number(n);
    if (!isFinite(num)) return "—";
    if (num >= 1073741824) return (num / 1073741824).toFixed(2) + " GiB";
    if (num >= 1048576) return (num / 1048576).toFixed(2) + " MiB";
    if (num >= 1024) return (num / 1024).toFixed(1) + " KiB";
    return fmtInt(num) + " B";
  }

  // "1.39 MB" -> { value: "1.39", unit: "MB" }
  function splitDisplay(display) {
    const m = /^\s*([0-9][0-9.,]*)\s*(.*)$/.exec(String(display || ""));
    if (!m) return { value: String(display || "—"), unit: "" };
    return { value: m[1], unit: m[2].trim() };
  }

  // 0x1234…abcd — keeps the 0x prefix on the left side. Short inputs are returned unchanged.
  function shortHex(hex, lead, tail) {
    if (typeof hex !== "string") return "—";
    const l = lead === undefined ? 6 : lead;
    const t = tail === undefined ? 4 : tail;
    const prefixed = /^0x/i.test(hex);
    const body = prefixed ? hex.slice(2) : hex;
    if (body.length <= l + t + 1) return hex;
    return (prefixed ? "0x" : "") + body.slice(0, l) + "…" + body.slice(-t);
  }

  function shortAddr(addr) { return shortHex(addr, 4, 4); }
  function shortHash(hash) { return shortHex(hash, 6, 4); }

  function fmtUtc(unixSeconds) {
    const n = Number(unixSeconds);
    if (!isFinite(n) || n <= 0) return "—";
    try {
      return new Date(n * 1000).toISOString().slice(0, 19).replace("T", " ") + " UTC";
    } catch (e) { return "—"; }
  }

  function fmtMs(ms) {
    const n = Number(ms);
    if (!isFinite(n)) return "—";
    if (n >= 1000) return (n / 1000).toFixed(2) + " s";
    if (n >= 100) return fmtInt(Math.round(n)) + " ms";
    if (n >= 10) return (Math.round(n * 10) / 10) + " ms";
    return (Math.round(n * 100) / 100) + " ms";
  }

  function hexToBigInt(v) {
    try {
      if (typeof v === "bigint") return v;
      if (typeof v === "number") return BigInt(Math.trunc(v));
      if (typeof v !== "string") return null;
      const s = v.trim();
      if (/^0x[0-9a-f]+$/i.test(s)) return BigInt(s);
      if (/^-?\d+$/.test(s)) return BigInt(s);
      return null;
    } catch (e) { return null; }
  }

  // Wei (hex/decimal string) -> "15.0729 MON" (up to 6 decimals, trimmed).
  function weiToMon(v) {
    const wei = hexToBigInt(v);
    if (wei === null) return "—";
    const neg = wei < 0n;
    const abs = neg ? -wei : wei;
    const base = 1000000000000000000n;
    const whole = abs / base;
    let frac = (abs % base).toString().padStart(18, "0").slice(0, 6).replace(/0+$/, "");
    if (whole === 0n && frac === "" && abs > 0n) return "<0.000001 MON";
    const w = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    return (neg ? "-" : "") + w + (frac ? "." + frac : "") + " MON";
  }

  // Add a small non-negative integer to a 0x-hex quantity (used for slot_end = slot_start + 127).
  function hexAdd(hex, n) {
    const b = hexToBigInt(hex);
    if (b === null) return null;
    return "0x" + (b + BigInt(n)).toString(16);
  }

  function pct(part, whole) {
    const p = Number(part), w = Number(whole);
    if (!isFinite(p) || !isFinite(w) || w <= 0) return 0;
    return Math.round((p / w) * 1000) / 10;
  }

  function pctText(part, whole) {
    return pct(part, whole).toFixed(1) + "%";
  }

  // Log-scale bar position in [0.05, 1] for values > 0.
  function logPos(value, min, max) {
    const v = Math.max(Number(value) || 0, 1e-9);
    const lo = Math.max(Number(min) || 1e-9, 1e-9);
    const hi = Math.max(Number(max) || lo * 10, lo * 1.0001);
    const t = (Math.log10(v) - Math.log10(lo)) / (Math.log10(hi) - Math.log10(lo));
    return clamp(0.05 + 0.95 * clamp01(t), 0.05, 1);
  }

  // Deterministic unsigned 32-bit hash (FNV-1a) + PRNG for schematic page layouts.
  function hashSeed(str) {
    let h = 2166136261 >>> 0;
    const s = String(str || "");
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
    return h >>> 0;
  }
  function mulberry32(a) {
    let x = (a >>> 0) || 1;
    return function () {
      x = (x + 0x6D2B79F5) | 0;
      let t = Math.imul(x ^ (x >>> 15), 1 | x);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // ------------------------------------------------------------------------------------------
  // Input validation (mirrors serve.mjs / cli/serve_cmd.blood)
  // ------------------------------------------------------------------------------------------
  const RE_TX = /^0x[0-9a-fA-F]{64}$/;
  const RE_BLOCK_ID = /^(latest|earliest|pending|safe|finalized|0x[0-9a-fA-F]{1,64}|[0-9]{1,20})$/;
  const RE_RPC = /^https?:\/\/[^\s"'<>]{1,500}$/i;

  function validateTx(raw) {
    const value = String(raw === null || raw === undefined ? "" : raw).trim();
    if (!value) return { ok: false, error: "Paste a transaction hash first — 0x followed by 64 hex digits." };
    if (!RE_TX.test(value)) return { ok: false, error: "Invalid transaction hash — tx must be 0x followed by 64 hex digits." };
    return { ok: true, value };
  }
  function validateBlockId(raw) {
    const value = String(raw === null || raw === undefined ? "" : raw).trim();
    if (!value) return { ok: false, error: "Enter a block number, 0x-prefixed block hash/number, or latest." };
    if (!RE_BLOCK_ID.test(value)) return { ok: false, error: "Invalid block id — use a block number, 0x-prefixed hash/number, or latest." };
    return { ok: true, value };
  }
  function validateRpc(raw) {
    const value = String(raw === null || raw === undefined ? "" : raw).trim();
    if (!value) return { ok: true, value: "" };
    if (!RE_RPC.test(value)) return { ok: false, error: "RPC override must be an http(s):// URL." };
    return { ok: true, value };
  }
  function validateMax(raw) {
    const value = String(raw === null || raw === undefined ? "" : raw).trim();
    if (!value) return { ok: true, value: null };
    if (!/^\d{1,12}$/.test(value)) return { ok: false, error: "Max txs must be a whole number between 1 and 100000." };
    const n = Number(value);
    if (!Number.isInteger(n) || n < 1 || n > 100000) return { ok: false, error: "Max txs must be between 1 and 100000." };
    return { ok: true, value: n };
  }

  // ------------------------------------------------------------------------------------------
  // Opcode trace normalization + gas accounting
  // ------------------------------------------------------------------------------------------
  const OP_CATEGORIES = {
    storage: ["SLOAD", "SSTORE", "TLOAD", "TSTORE"],
    memory: ["MLOAD", "MSTORE", "MSTORE8", "MSIZE", "MCOPY", "KECCAK256", "SHA3", "CALLDATALOAD", "CALLDATACOPY", "CALLDATASIZE", "CODECOPY", "CODESIZE", "RETURNDATACOPY", "RETURNDATASIZE"],
    arith: ["ADD", "MUL", "SUB", "DIV", "SDIV", "MOD", "SMOD", "ADDMOD", "MULMOD", "EXP", "SIGNEXTEND", "LT", "GT", "SLT", "SGT", "EQ", "ISZERO", "AND", "OR", "XOR", "NOT", "BYTE", "SHL", "SHR", "SAR", "CLZ"],
    stack: ["POP"],
    control: ["JUMP", "JUMPI", "JUMPDEST", "PC", "GAS"],
    call: ["CALL", "CALLCODE", "DELEGATECALL", "STATICCALL", "CREATE", "CREATE2"],
    env: ["ADDRESS", "BALANCE", "ORIGIN", "CALLER", "CALLVALUE", "GASPRICE", "EXTCODESIZE", "EXTCODECOPY", "EXTCODEHASH", "COINBASE", "TIMESTAMP", "NUMBER", "DIFFICULTY", "PREVRANDAO", "GASLIMIT", "CHAINID", "SELFBALANCE", "BASEFEE", "BLOBHASH", "BLOBBASEFEE"],
    log: ["LOG0", "LOG1", "LOG2", "LOG3", "LOG4"],
    halt: ["STOP", "RETURN", "REVERT", "INVALID", "SELFDESTRUCT"]
  };
  const OP_CAT = {};
  Object.keys(OP_CATEGORIES).forEach(function (cat) {
    OP_CATEGORIES[cat].forEach(function (op) { OP_CAT[op] = cat; });
  });

  function opCategory(op) {
    const o = String(op || "").toUpperCase();
    if (OP_CAT[o]) return OP_CAT[o];
    if (/^PUSH\d*$/.test(o) || /^DUP\d+$/.test(o) || /^SWAP\d+$/.test(o)) return "stack";
    if (/^LOG\d+$/.test(o)) return "log";
    return "other";
  }

  function isStorageOp(op) {
    const o = String(op || "").toUpperCase();
    return o === "SLOAD" || o === "SSTORE";
  }

  // Accepts both schemas:
  //   cyte trace --json:  { pc, opcode, op, gas_left, sp, top, mem, depth }
  //   wasm simulate_json: { pc, op, gas_remaining, depth, stack_depth, mem_size, top }
  function normalizeSteps(raw) {
    if (!Array.isArray(raw)) return [];
    return raw.map(function (s) {
      s = s || {};
      const gas = s.gas_left !== undefined ? Number(s.gas_left) : Number(s.gas_remaining);
      const sp = s.sp !== undefined ? Number(s.sp) : (s.stack_depth !== undefined ? Number(s.stack_depth) : 0);
      const mem = s.mem !== undefined ? Number(s.mem) : (s.mem_size !== undefined ? Number(s.mem_size) : 0);
      return {
        pc: Number(s.pc) || 0,
        op: String(s.op || (s.opcode !== undefined ? "0x" + Number(s.opcode).toString(16) : "?")),
        opcode: s.opcode !== undefined ? Number(s.opcode) : null,
        gas: isFinite(gas) ? gas : 0,
        sp: isFinite(sp) ? sp : 0,
        mem: isFinite(mem) ? mem : 0,
        depth: Number(s.depth) || 0,
        top: s.top === undefined ? null : s.top
      };
    });
  }

  // delta[i] = gas before step i − gas before step i+1. The last step uses the final gas remaining
  // only when the trace is complete (all steps present); otherwise its delta is unknown (null).
  function gasDeltas(steps, opts) {
    const o = opts || {};
    const n = steps.length;
    const out = new Array(n);
    for (let i = 0; i < n; i++) {
      if (i + 1 < n) out[i] = steps[i].gas - steps[i + 1].gas;
      else if (o.complete && o.finalGas !== null && o.finalGas !== undefined && isFinite(Number(o.finalGas))) out[i] = steps[i].gas - Number(o.finalGas);
      else out[i] = null;
    }
    return out;
  }

  // Net gas attributed to each opcode, sorted by gas desc. Negative net values are preserved
  // (they appear when a child frame returns unused gas) but never get a negative bar length.
  function aggregateGasByOpcode(steps, deltas) {
    const map = Object.create(null);
    let total = 0;
    for (let i = 0; i < steps.length; i++) {
      const op = steps[i].op;
      if (!map[op]) map[op] = { op: op, gas: 0, count: 0 };
      map[op].count += 1;
      const d = deltas[i];
      if (d !== null && d !== undefined && isFinite(d)) {
        map[op].gas += d;
        total += d;
      }
    }
    const rows = Object.keys(map).map(function (k) { return map[k]; });
    rows.forEach(function (r) { r.pct = total > 0 ? (r.gas / total) * 100 : 0; r.bar = Math.max(0, r.gas); });
    rows.sort(function (a, b) { return b.gas - a.gas || b.count - a.count || a.op.localeCompare(b.op); });
    return { rows: rows, total: total };
  }

  function parsePcQuery(q) {
    const s = String(q || "").trim();
    if (/^0x[0-9a-f]+$/i.test(s)) return parseInt(s.slice(2), 16);
    if (/^\d+$/.test(s)) return parseInt(s, 10);
    return null;
  }

  // filter: { query, storageOnly, depth, range:[lo,hi] } → array of step indices that match, in order.
  function filterSteps(steps, filter) {
    const f = filter || {};
    const q = String(f.query || "").trim();
    const qUpper = q.toUpperCase();
    const stepIdx = /^#\d+$/.test(q) ? parseInt(q.slice(1), 10) : null;
    const pc = stepIdx === null && q ? parsePcQuery(q) : null;
    const wantOp = q && stepIdx === null && pc === null ? qUpper : null;
    const depthOn = f.depth !== undefined && f.depth !== null && f.depth !== "" && f.depth !== "all" && f.depth !== "any";
    const depth = depthOn ? Number(f.depth) : null;
    const storageOnly = !!f.storageOnly;
    const hasRange = Array.isArray(f.range) && f.range.length === 2 && isFinite(Number(f.range[0])) && isFinite(Number(f.range[1]));
    const lo = hasRange ? Math.min(Number(f.range[0]), Number(f.range[1])) : 0;
    const hi = hasRange ? Math.max(Number(f.range[0]), Number(f.range[1])) : steps.length - 1;
    const out = [];
    for (let i = 0; i < steps.length; i++) {
      if (hasRange && (i < lo || i > hi)) continue;
      const s = steps[i];
      if (storageOnly && !isStorageOp(s.op)) continue;
      if (depthOn && s.depth !== depth) continue;
      if (stepIdx !== null && i !== stepIdx) continue;
      if (pc !== null && s.pc !== pc) continue;
      if (wantOp && s.op.toUpperCase().indexOf(wantOp) === -1) continue;
      out.push(i);
    }
    return out;
  }

  function storageOpIndices(steps) {
    const out = [];
    for (let i = 0; i < steps.length; i++) if (isStorageOp(steps[i].op)) out.push(i);
    return out;
  }

  // Next storage op strictly after `from` (dir=+1) or strictly before `from` (dir=-1). -1 if none.
  function nextStorageOp(steps, from, dir) {
    const d = dir < 0 ? -1 : 1;
    for (let i = from + d; i >= 0 && i < steps.length; i += d) {
      if (isStorageOp(steps[i].op)) return i;
    }
    return -1;
  }

  function analyzeTrace(rawSteps, opts) {
    const steps = normalizeSteps(rawSteps);
    const deltas = gasDeltas(steps, opts || {});
    const agg = aggregateGasByOpcode(steps, deltas);
    const maxDelta = deltas.reduce(function (m, d) { return d !== null && d > m ? d : m; }, 0);
    let maxDepth = 0;
    for (let i = 0; i < steps.length; i++) if (steps[i].depth > maxDepth) maxDepth = steps[i].depth;
    return {
      steps: steps,
      deltas: deltas,
      byOpcode: agg.rows,
      attributedGas: agg.total,
      maxDelta: maxDelta,
      maxDepth: maxDepth,
      storageOps: storageOpIndices(steps)
    };
  }

  // Top 12 opcodes by gas + aggregated "Other".
  function topOpcodeRows(byOpcode, n) {
    const limit = n === undefined ? 12 : n;
    const rows = Array.isArray(byOpcode) ? byOpcode : [];
    if (rows.length <= limit) {
      return rows.map(function (r) { return { op: r.op, gas: r.gas, count: r.count, pct: r.pct, other: false }; });
    }
    const head = rows.slice(0, limit).map(function (r) { return { op: r.op, gas: r.gas, count: r.count, pct: r.pct, other: false }; });
    const rest = rows.slice(limit);
    const gas = rest.reduce(function (s, r) { return s + r.gas; }, 0);
    const count = rest.reduce(function (s, r) { return s + r.count; }, 0);
    const totalPct = rest.reduce(function (s, r) { return s + r.pct; }, 0);
    head.push({ op: "Other (" + rest.length + ")", gas: gas, count: count, pct: totalPct, other: true });
    return head;
  }

  // Hottest single steps by gas delta (positive deltas only).
  function hottestSteps(steps, deltas, n) {
    const out = [];
    for (let i = 0; i < steps.length; i++) {
      const d = deltas[i];
      if (d !== null && d !== undefined && d > 0) out.push({ index: i, op: steps[i].op, pc: steps[i].pc, gas: steps[i].gas, delta: d, depth: steps[i].depth });
    }
    out.sort(function (a, b) { return b.delta - a.delta || a.index - b.index; });
    return out.slice(0, n === undefined ? 6 : n);
  }

  // ------------------------------------------------------------------------------------------
  // Call tree + decoded logs + selector + revert
  // ------------------------------------------------------------------------------------------
  // Returns normalized frames (additive fields from cli/calltree.blood) plus a single synthetic
  // root frame when an older cyte build did not emit call_tree.
  function callTreeFrames(data) {
    const d = data || {};
    const raw = Array.isArray(d.call_tree) ? d.call_tree : [];
    const hasTree = raw.length > 0;
    let frames;
    if (hasTree) {
      frames = raw.map(function (f, i) {
        const gasIn = Number(f.gas_in) || 0;
        const gasOut = Number(f.gas_out) || 0;
        const steps = Number(f.steps) || 0;
        return {
          index: f.index !== undefined ? Number(f.index) : i,
          order: i,
          depth: Math.max(0, Number(f.depth) || 0),
          parent: f.parent === undefined ? null : f.parent,
          address: String(f.address || ""),
          kind: String(f.kind || (i === 0 ? "root" : "call")).toLowerCase(),
          entry_step: Number(f.entry_step) || 0,
          exit_step: Number(f.exit_step) || 0,
          steps: steps,
          gas_in: gasIn,
          gas_out: gasOut,
          gas_used: Math.max(0, gasIn - gasOut),
          outcome: String(f.outcome || "ok").toLowerCase()
        };
      });
    } else {
      const steps = Number(d.step_count) || (Array.isArray(d.steps) ? d.steps.length : 0);
      const gasIn = Number(d.gas_used) || 0;
      const status = String(d.status || "success").toLowerCase();
      frames = [{
        index: 0, order: 0, depth: 0, parent: null,
        address: String(d.to || ""), kind: "root",
        entry_step: 0, exit_step: Math.max(0, steps - 1), steps: steps,
        gas_in: gasIn, gas_out: 0, gas_used: gasIn,
        outcome: status === "revert" ? "revert" : (status === "halt" ? "halt" : "ok")
      }];
    }
    const rootUsed = frames.length ? Math.max(1, frames[0].gas_used) : 1;
    let maxDepth = 0;
    let reverted = 0;
    frames.forEach(function (f) {
      f.share = clamp01(f.gas_used / rootUsed);
      if (f.depth > maxDepth) maxDepth = f.depth;
      if (f.outcome === "revert") reverted += 1;
    });
    return { frames: frames, count: frames.length, hasTree: hasTree, maxDepth: maxDepth, reverted: reverted };
  }

  function frameRange(frame) {
    if (!frame) return null;
    const a = Number(frame.entry_step), b = Number(frame.exit_step);
    if (!isFinite(a) || !isFinite(b)) return null;
    return [Math.min(a, b), Math.max(a, b)];
  }

  function selectorInfo(data) {
    const d = data || {};
    const selector = d.selector ? String(d.selector) : null;
    const name = d.selector_name ? String(d.selector_name) : null;
    const signature = d.selector_signature ? String(d.selector_signature) : null;
    if (!selector) return { selector: null, name: null, signature: null, label: null, known: false };
    return {
      selector: selector,
      name: name,
      signature: signature,
      label: name ? selector + " · " + name : selector + " · unknown selector",
      known: !!name
    };
  }

  function revertInfo(data) {
    const d = data || {};
    const kind = d.revert_reason_kind ? String(d.revert_reason_kind) : null;
    const reason = d.revert_reason ? String(d.revert_reason) : null;
    const status = String(d.status || "").toLowerCase();
    return {
      kind: kind,
      reason: reason,
      active: !!kind || status === "revert",
      title: kind === "error" ? "Reverted · Error(string)" : kind === "panic" ? "Reverted · Panic(uint256)" : kind === "raw" ? "Reverted · raw return data" : kind === "empty" ? "Reverted · no reason given" : (status === "revert" ? "Reverted" : ""),
      text: reason || (status === "revert" ? "The transaction reverted." : "")
    };
  }

  // "Transfer(from 0x…, to 0x…, value 100)" -> { kind, args:[{k,v}] }. Returns null if not parseable.
  function parseDecodedLog(text) {
    const s = String(text || "").trim();
    const m = /^([A-Za-z_][A-Za-z0-9_]*)\((.*)\)$/.exec(s);
    if (!m) return null;
    const kind = m[1];
    const body = m[2].trim();
    const args = [];
    if (body) {
      let depth = 0, cur = "";
      const parts = [];
      for (let i = 0; i < body.length; i++) {
        const ch = body[i];
        if (ch === "(" || ch === "[" || ch === "{") depth++;
        else if (ch === ")" || ch === "]" || ch === "}") depth = Math.max(0, depth - 1);
        if (ch === "," && depth === 0) { parts.push(cur.trim()); cur = ""; }
        else cur += ch;
      }
      if (cur.trim()) parts.push(cur.trim());
      parts.forEach(function (p) {
        const sp = p.indexOf(" ");
        if (sp > 0) args.push({ k: p.slice(0, sp), v: p.slice(sp + 1).trim() });
        else args.push({ k: "value", v: p });
      });
    }
    return { kind: kind, args: args };
  }

  const TOPIC_LABELS = {
    "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef": "Transfer(address,address,uint256)",
    "0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925": "Approval(address,address,uint256)",
    "0x98de503528ee59b575ef0c0a2576a82497bfc029a5685b209e9ec333479b10a5": "AuthorizationUsed(address,bytes32)",
    "0x40e9cecb9f5f1f1c5b9c97dec2917b7ee92e57ba5563708daca94dd84ad7112f": "Swap (pool)"
  };
  function topicLabel(topic0) {
    return TOPIC_LABELS[String(topic0 || "").toLowerCase()] || null;
  }

  // Joins logs[] with log_decodes[] (by index) into card models.
  function logCards(data) {
    const d = data || {};
    const logs = Array.isArray(d.logs) ? d.logs : [];
    const decodes = Array.isArray(d.log_decodes) ? d.log_decodes : [];
    const byIndex = Object.create(null);
    decodes.forEach(function (dec) { if (dec && dec.index !== undefined) byIndex[Number(dec.index)] = dec; });
    return logs.map(function (l, i) {
      const dec = byIndex[i] || null;
      const parsed = dec && dec.text ? parseDecodedLog(dec.text) : null;
      const t0 = (Array.isArray(l.topics) && l.topics[0]) || "";
      const label = topicLabel(t0);
      const kind = parsed ? parsed.kind : (dec && dec.kind ? String(dec.kind) : (label ? label.replace(/\s*\(.*$/, "").trim() : "Log" + Math.max(0, (l.topics || []).length - 1)));
      return {
        index: i,
        address: String(l.address || ""),
        topics: Array.isArray(l.topics) ? l.topics : [],
        data: String(l.data || "0x"),
        decoded: parsed,
        text: dec && dec.text ? String(dec.text) : null,
        kind: kind,
        label: label,
        known: !!(parsed || label),
        dataBytes: Math.max(0, (String(l.data || "0x").length - 2) / 2)
      };
    });
  }

  // ------------------------------------------------------------------------------------------
  // Block: waves, conflicts, matrix, replay pairing, presets
  // ------------------------------------------------------------------------------------------
  function pairParallelWithReplay(block) {
    const par = (block && block.parallel) || {};
    const ptxs = Array.isArray(par.txs) ? par.txs : [];
    const rtxs = (block && block.replay && Array.isArray(block.replay.txs)) ? block.replay.txs.filter(function (t) { return !t.system; }) : [];
    return ptxs.map(function (p, i) {
      const r = rtxs[i] || null;
      return { par: p, tx: r, txIndex: r ? r.index : null, hash: r ? r.tx : null, parIndex: i };
    });
  }

  // One row per replay tx (including system rows), joined with the parallel record when present.
  function txTableRows(block) {
    const b = block || {};
    const rtxs = (b.replay && Array.isArray(b.replay.txs)) ? b.replay.txs : [];
    const ptxs = (b.parallel && Array.isArray(b.parallel.txs)) ? b.parallel.txs : [];
    const rows = [];
    let pi = 0;
    rtxs.forEach(function (t, i) {
      const sys = !!t.system;
      const p = sys ? null : (ptxs[pi] || null);
      const parIndex = sys ? null : (p ? pi : null);
      if (!sys) pi += 1;
      rows.push({
        order: i,
        index: t.index !== undefined ? t.index : i,
        tx: t.tx || "",
        system: sys,
        status: t.status || "",
        status_detail: t.status_detail || "",
        matched: t.matched === true,
        status_match: t.status_match === true,
        logs_match: t.logs_match === true,
        tx_invalid: t.tx_invalid === true,
        gas_used: Number(t.gas_used) || 0,
        receipt_gas_used: Number(t.receipt_gas_used) || 0,
        steps: Number(t.steps) || 0,
        logs_replayed: Number(t.logs_replayed) || 0,
        logs_expected: Number(t.logs_expected) || 0,
        prestate_accounts: Number(t.prestate_accounts) || 0,
        prestate_slots: Number(t.prestate_slots) || 0,
        mismatch_reason: t.mismatch_reason || "",
        parIndex: parIndex,
        wave: p ? Number(p.wave) || 0 : null,
        reexecuted: !!(p && p.reexecuted),
        reads: p ? Number(p.reads) || 0 : 0,
        writes: p ? Number(p.writes) || 0 : 0,
        conflicts: p && Array.isArray(p.conflict_with) ? p.conflict_with.slice() : []
      });
    });
    return rows;
  }

  function waveLayout(parallel) {
    const par = parallel || {};
    const ptxs = Array.isArray(par.txs) ? par.txs : [];
    const nWaves = Math.max(0, Number(par.max_wave) || 0) + 1;
    const waveCount = ptxs.length ? Math.max(nWaves, ptxs.reduce(function (m, t) { return Math.max(m, Number(t.wave) || 0); }, 0) + 1) : (Array.isArray(par.waves) ? par.waves.length : 0);
    const waves = [];
    for (let w = 0; w < waveCount; w++) waves.push({ wave: w, txs: [] });
    ptxs.forEach(function (t) {
      const w = Number(t.wave) || 0;
      if (!waves[w]) waves[w] = { wave: w, txs: [] };
      waves[w].txs.push(t);
    });
    return {
      waves: waves,
      count: waves.length,
      waveCounts: waves.map(function (w) { return w.txs.length; }),
      jsonWaves: Array.isArray(par.waves) ? par.waves : []
    };
  }

  function conflictEdges(parallel) {
    const ptxs = (parallel && Array.isArray(parallel.txs)) ? parallel.txs : [];
    const edges = [];
    ptxs.forEach(function (t, i) {
      (Array.isArray(t.conflict_with) ? t.conflict_with : []).forEach(function (j) {
        if (Number.isInteger(j) && j >= 0 && j < ptxs.length && j !== i) edges.push({ from: i, to: j });
      });
    });
    return edges;
  }

  function conflictLines(parallel) {
    const ptxs = (parallel && Array.isArray(parallel.txs)) ? parallel.txs : [];
    const lines = [];
    ptxs.forEach(function (t, i) {
      const c = Array.isArray(t.conflict_with) ? t.conflict_with : [];
      if (c.length) lines.push("tx[" + i + "] conflicted with [" + c.join(", ") + "] (wave " + t.wave + ")");
    });
    return lines;
  }

  function parallelism(parallel) {
    const par = parallel || {};
    const ptxs = Array.isArray(par.txs) ? par.txs : [];
    const txCount = Number.isFinite(Number(par.tx_count)) ? Number(par.tx_count) : ptxs.length;
    const criticalPath = Number(par.critical_path) || 0;
    const raw = criticalPath > 0 ? txCount / criticalPath : 0;
    const speedup = Math.round(raw * 100) / 100;
    const computedText = criticalPath > 0 ? speedup.toFixed(1) + "×" : "—";
    const jsonRaw = par.speedup_up_to !== undefined && par.speedup_up_to !== null ? String(par.speedup_up_to).trim() : "";
    const fromJson = /^\d+(\.\d+)?$/.test(jsonRaw) ? jsonRaw : null;
    const speedupText = fromJson ? fromJson + "×" : computedText;
    return {
      txCount: txCount,
      criticalPath: criticalPath,
      speedup: speedup,
      speedupText: speedupText,
      computedText: computedText,
      fromJson: fromJson,
      conflicts: Number(par.conflicts) || 0,
      reexecutions: Number(par.reexecutions) || 0,
      maxWave: Number(par.max_wave) || 0,
      serialEquivalent: par.serial_equivalent === true,
      ran: par.ran === true
    };
  }

  // Lower-triangular conflict matrix cells (row = tx i, col = tx j it conflicted with).
  function conflictMatrix(parallel) {
    const ptxs = (parallel && Array.isArray(parallel.txs)) ? parallel.txs : [];
    const edges = conflictEdges(parallel);
    const seen = Object.create(null);
    edges.forEach(function (e) { seen[e.from + "," + e.to] = true; });
    const maxOut = ptxs.reduce(function (m, t) { return Math.max(m, (t.conflict_with || []).length); }, 0);
    return { n: ptxs.length, edges: edges, edgeCount: edges.length, uniqueEdges: Object.keys(seen).length, maxOut: maxOut, seen: seen };
  }

  // Historical + recent block presets (display numbers), cross-checked against fixtures in tests.
  const BLOCK_PRESETS = [
    { fixture: "block-unlock", id: "0x771254d", name: "MON unlock day", kicker: "124,855,629 · 2026-11-24", match: 98, total: 98, speedup: "3.7×", conflicts: 478, group: "history" },
    { fixture: "block-emo-day1", id: "0x23fccbd", name: "$EMO launch day", kicker: "37,735,613 · 2025-11-24", match: 53, total: 53, speedup: "10.6×", conflicts: 23, group: "history" },
    { fixture: "block-monad-ten", id: "0x60a842d", name: "MONAD_TEN activation", kicker: "101,352,493 · 2026-09-02", match: 14, total: 14, speedup: "7.0×", conflicts: 6, group: "history" },
    { fixture: "block-demo", id: "0x8156574", name: "Recent · 0x8156574", kicker: "135,619,956", match: 46, total: 46, speedup: "6.5×", conflicts: 48, group: "recent" },
    { fixture: "block-815ba71", id: "0x815ba71", name: "Recent · 0x815ba71", kicker: "135,641,713", match: 24, total: 24, speedup: "1.1×", conflicts: 161, group: "recent" },
    { fixture: "block-815ba78", id: "0x815ba78", name: "Recent · 0x815ba78", kicker: "135,641,720", match: 14, total: 14, speedup: "2.3×", conflicts: 15, group: "recent" },
    { fixture: "block-815ba7d", id: "0x815ba7d", name: "Recent · 0x815ba7d", kicker: "135,641,725", match: 12, total: 12, speedup: "1.3×", conflicts: 37, group: "recent" },
    { fixture: "block-815ba7c", id: "0x815ba7c", name: "Recent · 0x815ba7c", kicker: "135,641,724", match: 7, total: 7, speedup: "1.4×", conflicts: 10, group: "recent" }
  ];

  const FIXTURE_LINKS = {
    trace: [
      { fixture: "trace-usdc", label: "USDC transferWithAuthorization", short: "USDC transfer", sub: "1,674 steps · 3 frames · 2 decoded logs", pages: "pages-usdc" },
      { fixture: "trace-swap", label: "DEX swap", short: "DEX swap", sub: "9,482 steps · 21 frames · 3 logs", pages: "pages-swap" },
      { fixture: "trace-aggregator", label: "DEX aggregator", short: "Aggregator", sub: "19,628 steps · 33 frames · 9 logs", pages: "pages-aggregator" }
    ],
    pages: [
      { fixture: "pages-usdc", label: "USDC transferWithAuthorization", short: "USDC transfer", sub: "6 pages · 51.7% page gas · 40,500 saveable" },
      { fixture: "pages-swap", label: "DEX swap", short: "DEX swap", sub: "19 pages · 12.8% · no wasted cold pages" },
      { fixture: "pages-aggregator", label: "DEX aggregator", short: "Aggregator", sub: "33 pages · 9 contracts · 194,400 saveable (32.7%)" }
    ]
  };

  // ------------------------------------------------------------------------------------------
  // Pages
  // ------------------------------------------------------------------------------------------
  function pageHeat(pages) {
    const arr = Array.isArray(pages) ? pages : [];
    let maxGas = 0, totalGas = 0;
    arr.forEach(function (p) {
      const g = Number(p.gas) || 0;
      if (g > maxGas) maxGas = g;
      totalGas += g;
    });
    return {
      maxGas: maxGas,
      totalGas: totalGas,
      items: arr.map(function (p, i) {
        const gas = Number(p.gas) || 0;
        const heat = maxGas > 0 ? gas / maxGas : 0;
        const level = heat >= 0.75 ? 4 : heat >= 0.45 ? 3 : heat >= 0.2 ? 2 : (gas > 0 ? 1 : 0);
        return {
          rank: i + 1,
          address: p.address,
          page: p.page,
          slot_start: p.slot_start,
          slot_end: hexAdd(p.slot_start, 127),
          reads: Number(p.reads) || 0,
          writes: Number(p.writes) || 0,
          gas: gas,
          cold_loads: Number(p.cold_loads) || 0,
          pct_gas: p.pct_gas,
          heat: heat,
          level: level,
          share: totalGas > 0 ? gas / totalGas : 0
        };
      })
    };
  }

  // 128-cell schematic layout for one MIP-8 page. Positions are hash-seeded from the page id +
  // slot_start (the CLI reports counts, not slot offsets) — counts are exact, positions schematic.
  // state: 0 empty, 1 read, 2 write; cold: first `cold_loads` touched cells.
  function pageGrid(page) {
    const p = page || {};
    const reads = Math.max(0, Number(p.reads) || 0);
    const writes = Math.max(0, Number(p.writes) || 0);
    const touched = Math.min(128, reads + writes);
    const coldLoads = Math.min(touched, Math.max(0, Number(p.cold_loads) || 0));
    const writeN = Math.min(writes, touched);
    const rnd = mulberry32(hashSeed(String(p.page || "") + "|" + String(p.slot_start || "") + "|" + String(p.address || "")));
    const chosen = [];
    const seen = Object.create(null);
    let guard = 0;
    while (chosen.length < touched && guard < 4096) {
      guard++;
      const idx = Math.floor(rnd() * 128) % 128;
      if (!seen[idx]) { seen[idx] = true; chosen.push(idx); }
    }
    chosen.sort(function (a, b) { return a - b; });
    const cells = [];
    for (let i = 0; i < 128; i++) cells.push({ i: i, state: 0, cold: false });
    chosen.forEach(function (idx, k) {
      cells[idx].state = k < writeN ? 2 : 1;
      cells[idx].cold = k < coldLoads;
    });
    return { cells: cells, touched: touched, reads: reads, writes: writes, coldLoads: coldLoads };
  }

  // Page-packing advisor summary from `advice[]` (upper bound). Resilient to missing advice.
  function adviceSummary(advice, gasUsed, storageGas) {
    const arr = Array.isArray(advice) ? advice : [];
    const rows = arr.map(function (a) {
      return {
        address: String(a.address || ""),
        distinct_slots: Number(a.distinct_slots) || 0,
        distinct_pages: Number(a.distinct_pages) || 0,
        min_pages: Number(a.min_pages) || 1,
        cold_loads: Number(a.cold_loads) || 0,
        surplus_pages: Number(a.surplus_pages) || 0,
        est_wasted_cold_loads: Number(a.est_wasted_cold_loads) || 0,
        est_saving_gas: Number(a.est_saving_gas) || 0,
        storage_gas: Number(a.storage_gas) || 0
      };
    });
    rows.sort(function (a, b) { return b.est_saving_gas - a.est_saving_gas || b.storage_gas - a.storage_gas || b.distinct_pages - a.distinct_pages; });
    const totalSaving = rows.reduce(function (s, r) { return s + r.est_saving_gas; }, 0);
    const totalSlots = rows.reduce(function (s, r) { return s + r.distinct_slots; }, 0);
    const totalPages = rows.reduce(function (s, r) { return s + r.distinct_pages; }, 0);
    const totalCold = rows.reduce(function (s, r) { return s + r.cold_loads; }, 0);
    const wastedCold = rows.reduce(function (s, r) { return s + r.est_wasted_cold_loads; }, 0);
    const savers = rows.filter(function (r) { return r.est_saving_gas > 0; });
    rows.forEach(function (r) { r.share = totalSaving > 0 ? r.est_saving_gas / totalSaving : 0; });
    return {
      hasAdvice: Array.isArray(advice),
      rows: rows,
      savers: savers,
      contracts: rows.length,
      totalSlots: totalSlots,
      totalPages: totalPages,
      totalCold: totalCold,
      wastedCold: wastedCold,
      totalSaving: totalSaving,
      pctOfTx: pct(totalSaving, gasUsed),
      top: rows.length ? rows[0] : null,
      storageGas: Number(storageGas) || 0
    };
  }

  // ------------------------------------------------------------------------------------------
  // Lab compare helpers
  // ------------------------------------------------------------------------------------------
  function labDelta(monadGas, cancunGas) {
    const a = Number(monadGas), b = Number(cancunGas);
    if (!isFinite(a) || !isFinite(b)) return { delta: 0, abs: 0, direction: "same", text: "No gas data", word: "same" };
    const delta = a - b;
    if (delta === 0) return { delta: 0, abs: 0, direction: "same", word: "identical", text: "Identical gas on both specs" };
    const abs = Math.abs(delta);
    return {
      delta: delta,
      abs: abs,
      direction: delta > 0 ? "more" : "less",
      word: delta > 0 ? "costs" : "saves",
      text: (delta > 0 ? "+" : "−") + fmtInt(abs) + " gas on Monad vs Cancun"
    };
  }

  function fmtSigned(n) {
    const num = Number(n);
    if (!isFinite(num)) return "—";
    if (num === 0) return "0";
    return (num > 0 ? "+" : "−") + fmtInt(Math.abs(num));
  }

  // The wasm JSON response reports gas_used but no final gas_remaining. The frame's final gas is
  // (effective gas limit − gas used), where the limit is tx.gas when in tx mode and is capped at
  // 30,000,000 by monad_simulate_json. Used for the last step's Δgas in Lab traces.
  function parseQuantity(v, fallback) {
    if (v === undefined || v === null || v === "") return fallback;
    if (typeof v === "number") return isFinite(v) ? Math.trunc(v) : fallback;
    const s = String(v).trim();
    if (/^0x[0-9a-f]+$/i.test(s)) { try { return Number(BigInt(s)); } catch (e) { return fallback; } }
    if (/^\d+$/.test(s)) return Number(s);
    return fallback;
  }

  function wasmFinalGas(req, res) {
    const r = req || {};
    const limitRaw = r.tx && r.tx.gas !== undefined && r.tx.gas !== null ? r.tx.gas : r.gas;
    const limit = Math.min(parseQuantity(limitRaw, 1000000), 30000000);
    const used = Number(res && res.gas_used) || 0;
    return Math.max(0, limit - used);
  }

  // Shorten a 32-byte word for table display: 0x1234…abcd (lead 6, tail 4)
  function shortWord(w) { return w ? shortHex(String(w), 6, 4) : "—"; }

  // ------------------------------------------------------------------------------------------
  // Live feed helpers (LIVE tab): ages, units, feed state, reconciliation, filters, deep replay
  // ------------------------------------------------------------------------------------------
  const LIVE_STALE_MS = 5000;
  const LIVE_FEED_MAX = 40;
  const LIVE_TX_STREAM_MAX = 36;

  function trimZeros(s) { return s.indexOf(".") >= 0 ? s.replace(/\.?0+$/, "") : s; }

  // Ticking age without the suffix: "0.8s" · "12.3s" · "42s" · "2m 05s" · "1h 04m"
  function fmtAgeTick(ms) {
    const n = Number(ms);
    if (!isFinite(n) || n < 0) return "—";
    if (n < 9950) return (Math.round(n / 100) / 10).toFixed(1) + "s";
    const s = Math.round(n / 1000);
    if (s < 60) return s + "s";
    const m = Math.floor(s / 60);
    if (m < 60) return m + "m " + String(s % 60).padStart(2, "0") + "s";
    return Math.floor(m / 60) + "h " + String(m % 60).padStart(2, "0") + "m";
  }
  function fmtAge(ms) {
    const t = fmtAgeTick(ms);
    return t === "—" ? t : t + " ago";
  }

  // tps_x10 = 240 -> "24.0"
  function fmtTps(x10) {
    const n = Number(x10);
    return isFinite(n) ? (n / 10).toFixed(1) : "—";
  }
  // utilization_pct_x10 / page_gas_pct_x10 = tenths of a percent: 196 -> "19.6%"
  function fmtUtil(x10) {
    const n = Number(x10);
    return isFinite(n) ? (n / 10).toFixed(1) + "%" : "—";
  }
  function fmtPageGasPct(x10) { return fmtUtil(x10); }
  // parallelism_x100 = 450 -> "4.50×"
  function fmtParallelX100(x100) {
    const n = Number(x100);
    return isFinite(n) && n > 0 ? (n / 100).toFixed(2) + "×" : "—";
  }
  function fmtGasCompact(n) {
    const v = Number(n);
    if (!isFinite(v) || v < 0) return "—";
    if (v >= 1e9) return trimZeros((v / 1e9).toFixed(2)) + "B";
    if (v >= 1e6) return trimZeros((v / 1e6).toFixed(2)) + "M";
    if (v >= 1e3) return trimZeros((v / 1e3).toFixed(1)) + "K";
    return fmtInt(v);
  }
  // wei string -> "100 gwei" / "1.5 gwei" / "<0.001 gwei"
  function fmtWeiGwei(v) {
    const wei = hexToBigInt(v);
    if (wei === null) return "—";
    const neg = wei < 0n;
    const abs = neg ? -wei : wei;
    const g = 1000000000n;
    const whole = abs / g;
    const frac = (abs % g).toString().padStart(9, "0").slice(0, 3).replace(/0+$/, "");
    if (whole === 0n && frac === "" && abs > 0n) return "<0.001 gwei";
    return (neg ? "-" : "") + whole.toString() + (frac ? "." + frac : "") + " gwei";
  }
  function weiNonZero(v) {
    const b = hexToBigInt(v);
    return b !== null && b !== 0n;
  }
  function hostOfRpc(rpc) {
    const s = String(rpc || "").trim();
    if (!s) return "—";
    try { return new URL(s).host || s; } catch (e) { return s.replace(/^https?:\/\//i, "").split("/")[0] || s; }
  }

  const TOKEN_LABELS = {
    "0x754704bc059f8c67012fed69bc8a327a5aafb603": "USDC",
    "0x3bd359c1119da7da1d913d1c4d2b7c461115433a": "WMON"
  };
  function tokenLabel(addr) {
    const k = String(addr || "").toLowerCase();
    return TOKEN_LABELS[k] || null;
  }

  function txSelectorLabel(tx) {
    const t = tx || {};
    if (t.selector_name) return String(t.selector_name);
    if (t.selector) return String(t.selector);
    if (t.to === null || t.to === undefined || t.to === "") return "create";
    return "—";
  }
  function txStatusOk(tx) { const s = String((tx && tx.status) || "").toLowerCase(); return s === "ok" || s === "success" || s === "1"; }
  function txStatusBad(tx) { const s = String((tx && tx.status) || "").toLowerCase(); return s === "revert" || s === "reverted" || s === "fail" || s === "failed" || s === "0"; }
  function txKey(tx, blockNumber, index) { return String(blockNumber) + ":" + String(index) + ":" + String((tx && tx.hash) || ""); }

  // Newest-first transaction stream across incoming blocks (tx-index order inside a block).
  function aggregateTxs(blocks, limit) {
    const out = [];
    const max = Number(limit) > 0 ? Number(limit) : LIVE_TX_STREAM_MAX;
    const arr = Array.isArray(blocks) ? blocks : [];
    for (let bi = 0; bi < arr.length && out.length < max; bi++) {
      const b = arr[bi];
      if (!b || !Array.isArray(b.txs)) continue;
      for (let i = 0; i < b.txs.length && out.length < max; i++) {
        const t = b.txs[i];
        if (!t || typeof t !== "object") continue;
        out.push(Object.assign({}, t, { _block: Number(b.number), _index: i, _key: txKey(t, b.number, i) }));
      }
    }
    return out;
  }

  // Generic keyed reconciliation: what to prepend (newest first), what to drop, final key order.
  function reconcileKeys(prevKeys, items, keyFn) {
    const prev = Array.isArray(prevKeys) ? prevKeys.map(String) : [];
    const prevSet = new Set(prev);
    const seen = new Set();
    const added = [], removed = [], keys = [];
    (Array.isArray(items) ? items : []).forEach(function (it) {
      const k = String(keyFn(it));
      if (seen.has(k)) return;
      seen.add(k);
      keys.push(k);
      if (!prevSet.has(k)) added.push(it);
    });
    prev.forEach(function (k) { if (!seen.has(k)) removed.push(k); });
    return { added: added, removed: removed, keys: keys };
  }
  function reconcileTape(prevNums, blocks) {
    const r = reconcileKeys(prevNums, Array.isArray(blocks) ? blocks : [], function (b) { return String(b.number); });
    return { added: r.added, removed: r.removed.map(Number), order: r.keys.map(Number), head: r.keys.length ? Number(r.keys[0]) : null };
  }

  function normalizeBlock(b) {
    if (!b || typeof b !== "object") return null;
    const number = Number(b.number);
    if (!isFinite(number)) return null;
    const out = Object.assign({}, b);
    out.number = number;
    out.tx_count = Number.isFinite(Number(b.tx_count)) ? Number(b.tx_count) : (Array.isArray(b.txs) ? b.txs.length : 0);
    out.gas_used = Number(b.gas_used) || 0;
    out.gas_limit = Number(b.gas_limit) || 0;
    out.log_count = Number(b.log_count) || 0;
    out.decoded_log_count = Number(b.decoded_log_count) || 0;
    out.events = Array.isArray(b.events) ? b.events.filter(function (e) { return e && e.kind; }) : [];
    out.selectors = Array.isArray(b.selectors) ? b.selectors.filter(function (s) { return s && s.selector; }) : [];
    out.contracts = Array.isArray(b.contracts) ? b.contracts.filter(function (c) { return c && c.address; }) : [];
    out.transfers = Array.isArray(b.transfers) ? b.transfers.filter(function (t) { return t && typeof t === "object"; }) : [];
    out.tx_types = b.tx_types && typeof b.tx_types === "object" ? b.tx_types : {};
    out.deep = b.deep && typeof b.deep === "object" ? b.deep : null;
    if (Array.isArray(b.txs)) out.txs = b.txs.filter(function (t) { return t && typeof t === "object"; });
    else delete out.txs;
    return out;
  }

  function deriveTopSelectors(blocks) {
    const m = new Map();
    (blocks || []).forEach(function (b) {
      (b.selectors || []).forEach(function (s) {
        const cur = m.get(s.selector) || { selector: s.selector, name: s.name === undefined ? null : s.name, count: 0 };
        cur.count += Number(s.count) || 0;
        if (!cur.name && s.name) cur.name = s.name;
        m.set(s.selector, cur);
      });
    });
    return Array.from(m.values()).sort(function (a, b) { return b.count - a.count || String(a.selector).localeCompare(String(b.selector)); }).slice(0, 8);
  }
  function deriveTopContracts(blocks) {
    const m = new Map();
    (blocks || []).forEach(function (b) {
      (b.contracts || []).forEach(function (c) {
        const k = String(c.address).toLowerCase();
        const cur = m.get(k) || { address: c.address, tx_count: 0, logs: 0 };
        cur.tx_count += Number(c.tx_count) || 0;
        cur.logs += Number(c.logs) || 0;
        m.set(k, cur);
      });
    });
    return Array.from(m.values()).sort(function (a, b) { return b.tx_count - a.tx_count || b.logs - a.logs || String(a.address).localeCompare(String(b.address)); }).slice(0, 8);
  }

  // Tolerant feed normalizer: newest-first blocks, deep_blocks derived when absent, stats defaults.
  function normalizeFeed(raw, opts) {
    opts = opts || {};
    const src = raw && typeof raw === "object" ? raw : {};
    let blocks = Array.isArray(src.blocks) ? src.blocks.map(normalizeBlock).filter(Boolean) : [];
    blocks.sort(function (a, b) { return b.number - a.number; });
    if (blocks.length > 80) blocks = blocks.slice(0, 80);
    let deepBlocks = Array.isArray(src.deep_blocks) ? src.deep_blocks.map(normalizeBlock).filter(Boolean) : [];
    if (!deepBlocks.length) deepBlocks = blocks.filter(function (b) { return !!b.deep; });
    deepBlocks.sort(function (a, b) { return b.number - a.number; });
    const st = src.stats && typeof src.stats === "object" ? src.stats : {};
    const num = function (v, d) { const n = Number(v); return isFinite(n) ? n : d; };
    const derSel = Array.isArray(st.top_selectors) && st.top_selectors.length ? st.top_selectors.filter(function (x) { return x && x.selector; }) : deriveTopSelectors(blocks);
    const derCon = Array.isArray(st.top_contracts) && st.top_contracts.length ? st.top_contracts.filter(function (x) { return x && x.address; }) : deriveTopContracts(blocks);
    const avg = deepBlocks.length ? Math.round(deepBlocks.reduce(function (s, b) { return s + (Number(b.deep && b.deep.parallelism_x100) || 0); }, 0) / deepBlocks.length) : 0;
    const stats = {
      tps_x10: num(st.tps_x10, 0),
      gas_per_s: num(st.gas_per_s, 0),
      window_blocks: num(st.window_blocks, 0),
      window_s: num(st.window_s, 0),
      deep_count: num(st.deep_count, deepBlocks.length),
      deep_parallelism_avg_x100: num(st.deep_parallelism_avg_x100, avg) || avg,
      top_selectors: derSel,
      top_contracts: derCon
    };
    const gen = Number(src.generated_at_ms);
    return {
      schema: Number(src.schema) || 1,
      generated_at_ms: isFinite(gen) && gen > 0 ? gen : (opts.nowMs || Date.now()),
      rpc: typeof src.rpc === "string" ? src.rpc : "",
      head: Number.isFinite(Number(src.head)) && src.head !== null && src.head !== "" ? Number(src.head) : (blocks[0] ? blocks[0].number : null),
      blocks: blocks,
      deep_blocks: deepBlocks,
      stats: stats,
      _meta: src._meta && typeof src._meta === "object" ? src._meta : null
    };
  }

  // LIVE / STALE / DEMO / OFFLINE from _meta (+ generated_at_ms fallback for static fixtures).
  // meta.source === "none" -> offline; stale when meta.stale or age >= 5000 ms.
  function liveState(meta, opts) {
    opts = opts || {};
    const now = Number.isFinite(Number(opts.nowMs)) ? Number(opts.nowMs) : Date.now();
    if (opts.demo) return { state: "demo", label: "DEMO SNAPSHOT", ageMs: 0, stale: false, source: "demo" };
    const gen = Number(opts.generated_at_ms);
    if (!meta || typeof meta !== "object") {
      const age = isFinite(gen) && gen > 0 ? Math.max(0, now - gen) : 0;
      const stale = age >= LIVE_STALE_MS;
      return { state: stale ? "stale" : "live", label: stale ? "STALE" : "LIVE", ageMs: age, stale: stale, source: "unknown" };
    }
    const src = String(meta.source === undefined || meta.source === null ? "live" : meta.source).toLowerCase();
    if (src === "none" || src === "offline") return { state: "offline", label: "OFFLINE", ageMs: 0, stale: true, source: src };
    const metaAge = Number.isFinite(Number(meta.age_ms)) ? Math.max(0, Number(meta.age_ms)) : 0;
    const clockAge = isFinite(gen) && gen > 0 ? Math.max(0, now - gen) : 0;
    const age = Math.max(metaAge, clockAge);
    const stale = meta.stale === true || age >= LIVE_STALE_MS;
    return { state: stale ? "stale" : "live", label: stale ? "STALE" : "LIVE", ageMs: age, stale: stale, source: src };
  }

  // The deep-replay panel shape derived from a full `cyte block --json` document (GET /api/block).
  function deepFromBlock(doc) {
    const d = doc || {};
    const replay = d.replay || {};
    const par = d.parallel || {};
    const pages = d.pages || {};
    const txCount = Number.isFinite(Number(par.tx_count)) ? Number(par.tx_count) : (Number(d.txs) || 0);
    const cp = Number(par.critical_path) || 0;
    const waves = Array.isArray(par.waves) ? par.waves.length : (Number.isFinite(Number(par.max_wave)) ? Number(par.max_wave) + 1 : 0);
    const pageGas = Number(pages.storage_gas) || 0;
    const totalGas = Number(pages.total_gas) || Number(replay.gas_used) || 0;
    const pctText = parseFloat(String(pages.storage_pct === undefined || pages.storage_pct === null ? "" : pages.storage_pct));
    const pctX10 = isFinite(pctText) ? Math.round(pctText * 10) : (totalGas > 0 ? Math.round((pageGas * 1000) / totalGas) : 0);
    return {
      matched: Number(replay.match) || 0,
      total: Number(replay.total) || 0,
      steps: Number(replay.steps) || 0,
      gas_used: Number(replay.gas_used) || Number(d.gas_used) || 0,
      conflicts: Number(par.conflicts) || 0,
      reexecutions: Number(par.reexecutions) || 0,
      critical_path: cp,
      waves: waves,
      tx_count: txCount,
      parallelism_x100: cp > 0 ? Math.round((txCount * 100) / cp) : 0,
      pages: Number(pages.page_count) || 0,
      page_gas: pageGas,
      page_gas_pct_x10: pctX10,
      serial_equivalent: par.serial_equivalent === true
    };
  }

  // Row signature: when this changes for a block number, its tape row (and open inspector) re-render.
  function blockSig(b) {
    if (!b) return "";
    const d = b.deep;
    return [
      b.number, b.tx_count, b.gas_used, b.log_count, b.decoded_log_count,
      (b.events || []).map(function (e) { return e.kind + ":" + e.count; }).join(","),
      (b.selectors || []).map(function (s) { return s.selector + ":" + s.count; }).join(","),
      (b.contracts || []).map(function (c) { return c.address + ":" + c.tx_count + ":" + c.logs; }).join(","),
      (b.transfers || []).length,
      Array.isArray(b.txs) ? b.txs.length : -1,
      Array.isArray(b.txs) ? b.txs.map(function (t) { return (t.status || "") + ":" + (t.hash || ""); }).join(",") : "",
      d ? [d.matched, d.total, d.steps, d.gas_used, d.conflicts, d.reexecutions, d.critical_path, d.waves, d.parallelism_x100, d.pages, d.page_gas, d.page_gas_pct_x10, d.serial_equivalent].join("/") : ""
    ].join("|");
  }

  // Parallelism index rows + honest average for the side rail.
  function deepSummary(feed) {
    const f = feed || {};
    const stats = f.stats || {};
    const blocks = Array.isArray(f.deep_blocks) ? f.deep_blocks : [];
    const rows = blocks.filter(function (b) { return b && b.deep; }).map(function (b) {
      const d = b.deep;
      return {
        number: Number(b.number),
        parallelism_x100: Number(d.parallelism_x100) || 0,
        conflicts: Number(d.conflicts) || 0,
        reexecutions: Number(d.reexecutions) || 0,
        critical_path: Number(d.critical_path) || 0,
        waves: Number(d.waves) || 0,
        pages: Number(d.pages) || 0,
        page_gas_pct_x10: Number(d.page_gas_pct_x10) || 0,
        tx_count: Number(b.tx_count) || 0,
        matched: Number(d.matched) || 0,
        total: Number(d.total) || 0,
        steps: Number(d.steps) || 0,
        serial_equivalent: d.serial_equivalent === true
      };
    });
    const avg = rows.length ? Math.round(rows.reduce(function (s, r) { return s + r.parallelism_x100; }, 0) / rows.length) : 0;
    const fromStats = Number(stats.deep_parallelism_avg_x100) || 0;
    return { rows: rows, avg_x100: fromStats || avg, computed_avg_x100: avg, count: rows.length };
  }

  // Latest token transfers across the newest blocks.
  function latestTransfers(blocks, limit) {
    const out = [];
    const max = Number(limit) > 0 ? Number(limit) : 12;
    (Array.isArray(blocks) ? blocks : []).forEach(function (b) {
      if (!b || out.length >= max) return;
      (b.transfers || []).forEach(function (t) {
        if (out.length >= max || !t) return;
        out.push(Object.assign({}, t, { _block: Number(b.number), _key: String(b.number) + ":" + String(t.log_index === undefined ? out.length : t.log_index) + ":" + String(t.token || "") }));
      });
    });
    return out;
  }

  // Filters (flood navigation): event kind / selector / contract / status.
  function blockHasEvent(b, kind) { return (b && Array.isArray(b.events) ? b.events : []).some(function (e) { return e.kind === kind; }); }
  function blockHasSelector(b, sel) { return (b && Array.isArray(b.selectors) ? b.selectors : []).some(function (s) { return s.selector === sel; }); }
  function blockHasContract(b, addr) { const a = String(addr).toLowerCase(); return (b && Array.isArray(b.contracts) ? b.contracts : []).some(function (c) { return String(c.address).toLowerCase() === a; }); }
  function blockHasRevert(b) { return !!(b && Array.isArray(b.txs) && b.txs.some(txStatusBad)); }
  function filterActive(f) {
    f = f || {};
    return !!(f.event || f.selector || f.contract || (f.status && f.status !== "all"));
  }
  function matchBlockFilter(b, f) {
    f = f || {};
    if (!b) return false;
    if (f.event && !blockHasEvent(b, f.event)) return false;
    if (f.selector && !blockHasSelector(b, f.selector)) return false;
    if (f.contract && !blockHasContract(b, f.contract)) return false;
    if (f.status === "deep" && !b.deep) return false;
    if (f.status === "reverts" && !blockHasRevert(b)) return false;
    return true;
  }
  function matchTxFilter(t, f) {
    f = f || {};
    if (!t) return false;
    if (f.selector && String(t.selector || "") !== String(f.selector)) return false;
    if (f.contract && String(t.to || "").toLowerCase() !== String(f.contract).toLowerCase()) return false;
    if (f.status === "reverts" && !txStatusBad(t)) return false;
    if (f.status === "clean" && txStatusBad(t)) return false;
    return true;
  }

  // ------------------------------------------------------------------------------------------
  // BLOODWORK helpers (contract scanner tab)
  // ------------------------------------------------------------------------------------------
  const BW_SPECS = ["monad", "cancun", "constantinople", "frontier"];
  const BW_SEVERITIES = ["bleed", "warn", "info"];
  const BW_SEV_RANK = { bleed: 0, warn: 1, info: 2 };
  const BW_PRESETS = [
    { id: "eoa", label: "EOA checks + ORIGIN", sub: "score 85 · 3 warn", mode: "code", spec: "monad", code: "0x3260013b506000545060c8545000" },
    { id: "bleed", label: "3-page static storage", sub: "BLEED · 2 surplus pages", mode: "code", spec: "monad", code: "0x60005450608054506101005450" },
    { id: "clz", label: "CLZ, Monad-only", sub: "98 on cancun · 99 on monad", mode: "code", spec: "cancun", code: "0x60011e00" },
    { id: "empty", label: "Empty runtime", sub: "0 bytes · offline example", mode: "code", spec: "monad", code: "0x" },
    { id: "usdc-tx", label: "USDC tx", sub: "score 65 · 1 BLEED · live replay", mode: "tx", tx: "0xc69f0b7f0537140ba19944a169b115634f9b52cd3ba29d28c7095b3663bc781a" },
    { id: "usdc-addr", label: "USDC contract", sub: "score 80 · 4 warn · eth_getCode", mode: "address", address: "0x754704bc059f8c67012fed69bc8a327a5aafb603" }
  ];

  function bwSpec(raw) {
    const s = String(raw === undefined || raw === null || raw === "" ? "monad" : raw).trim().toLowerCase();
    return BW_SPECS.indexOf(s) !== -1 ? s : null;
  }
  // Hex bytecode: optional 0x, even length, hex only. "0x" (empty runtime) is valid.
  function bwValidateCode(raw) {
    const s = String(raw === undefined || raw === null ? "" : raw).trim();
    if (!s) return { ok: false, error: "Paste runtime bytecode as hex (with or without 0x) — e.g. 0x60011e00." };
    const body = /^0x/i.test(s) ? s.slice(2) : s;
    if (!/^[0-9a-fA-F]*$/.test(body)) return { ok: false, error: "Invalid bytecode: hex digits 0-9 and a-f only (with or without 0x)." };
    if (body.length % 2 !== 0) return { ok: false, error: "Invalid bytecode: hex must have an even number of digits (one byte = two hex digits)." };
    return { ok: true, value: "0x" + body.toLowerCase(), bytes: body.length / 2 };
  }
  // Short bytecode can have exactly the same shape as an address or transaction hash.
  // Identify the ambiguity without choosing whether the input can leave the browser.
  function bwInputKind(raw) {
    const value = String(raw || "").trim().replace(/^0x/i, "");
    if (/^[a-f0-9]{40}$/i.test(value)) return "address";
    if (/^[a-f0-9]{64}$/i.test(value)) return "tx";
    return null;
  }
  function bwValidateAddress(raw) {
    const s = String(raw === undefined || raw === null ? "" : raw).trim();
    if (!s) return { ok: false, error: "Paste a contract address (0x + 40 hex digits)." };
    if (!/^0x[0-9a-fA-F]{40}$/.test(s)) return { ok: false, error: "Invalid address: expected 0x followed by 40 hex digits." };
    return { ok: true, value: s.toLowerCase() };
  }
  function bwSeverity(raw) {
    const s = String(raw || "").trim().toLowerCase();
    return BW_SEV_RANK[s] !== undefined ? s : "info";
  }
  function bwStats(raw) {
    const s = raw && typeof raw === "object" ? raw : {};
    const num = function (k) { const n = Number(s[k]); return isFinite(n) ? n : 0; };
    return {
      bytes: num("bytes"), metadata_bytes: num("metadata_bytes"), opcodes: num("opcodes"), push0: num("push0"),
      jumpdests: num("jumpdests"), invalid_opcodes: num("invalid_opcodes"), truncated_push: s.truncated_push === true,
      static_slots: num("static_slots"), static_pages: num("static_pages"), static_min_pages: num("static_min_pages"),
      static_surplus_pages: num("static_surplus_pages"), static_est_saving_gas: num("static_est_saving_gas")
    };
  }
  function bwVerdictFor(counts) {
    const c = counts || { bleed: 0, warn: 0, info: 0 };
    if (c.bleed > 0) return { key: "bleed", label: "BLEEDING", line: "Check each Bleed finding against your actual execution path before deployment." };
    if (c.warn > 0) return { key: "warn", label: "BRUISED", line: "Review the warnings and check which ones apply to your contract." };
    if (c.info > 0) return { key: "clean", label: "CLEAN", line: "Only informational notes matched. A score cannot establish security." };
    return { key: "clean", label: "CLEAN", line: "No compatibility rules matched. A score cannot establish security." };
  }
  // Tolerant view model for a Bloodwork report: sorted findings (bleed → warn → info, then id), counts,
  // verdict, stats, groups and case numbers. Never throws on partial / odd payloads.
  function bwViewModel(raw, opts) {
    opts = opts || {};
    const r = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
    const meta = r._meta && typeof r._meta === "object" ? r._meta : null;
    const findings = Array.isArray(r.findings) ? r.findings.filter(function (f) { return f && typeof f === "object"; }).map(function (f, i) {
      const sev = bwSeverity(f.severity);
      return {
        id: String(f.id === undefined || f.id === null || f.id === "" ? "finding-" + (i + 1) : f.id),
        severity: sev, rank: BW_SEV_RANK[sev],
        title: String(f.title === undefined || f.title === null ? "" : f.title),
        detail: String(f.detail === undefined || f.detail === null ? "" : f.detail),
        fix: String(f.fix === undefined || f.fix === null ? "" : f.fix),
        evidence: String(f.evidence === undefined || f.evidence === null ? "" : f.evidence)
      };
    }) : [];
    findings.sort(function (a, b) { return a.rank - b.rank || a.id.localeCompare(b.id); });
    findings.forEach(function (f, i) { f.num = i + 1; });
    const recount = { bleed: 0, warn: 0, info: 0 };
    findings.forEach(function (f) { recount[f.severity] += 1; });
    const rc = r.counts && typeof r.counts === "object" ? r.counts : null;
    const counts = rc && BW_SEVERITIES.every(function (k) { return rc[k] !== null && rc[k] !== "" && rc[k] !== undefined && isFinite(Number(rc[k])); })
      ? { bleed: Number(rc.bleed), warn: Number(rc.warn), info: Number(rc.info) } : recount;
    const scoreNum = Number(r.score);
    const score = r.score !== null && r.score !== "" && r.score !== undefined && isFinite(scoreNum) ? Math.max(0, Math.min(100, Math.round(scoreNum))) : 0;
    const specRaw = r.spec === undefined || r.spec === null || r.spec === "" ? opts.spec : r.spec;
    const spec = bwSpec(specRaw) || "monad";
    const stats = bwStats(r.stats);
    const groups = BW_SEVERITIES.map(function (k) {
      return { key: k, label: k.toUpperCase(), items: findings.filter(function (f) { return f.severity === k; }) };
    }).filter(function (g) { return g.items.length > 0; });
    const mode = opts.mode === "tx" || opts.mode === "address" ? opts.mode : (meta && (meta.mode === "tx" || meta.mode === "address") ? meta.mode : "code");
    // Older servers can return an empty static report after eth_getCode returns 0x.
    const noCode = mode === "address" && (meta?.code_bytes === 0 || r.stats?.bytes === 0 || r.reason === "no_code");
    if (noCode) return {
      raw: r, valid: false, noCode: true, mode, spec, meta, stats, score: null, summary: "No deployed code",
      verdict: { key: "empty", label: "No deployed code" }, counts, findings: [], groups: [], total: 0
    };
    return {
      raw: r, valid: r.tool === "bloodwork", spec: spec, summary: String(r.summary === undefined || r.summary === null ? "" : r.summary),
      score: score, counts: counts, recount: recount, findings: findings, groups: groups, stats: stats,
      verdict: bwVerdictFor(counts), meta: meta, mode: mode, engine: String(opts.engine || ""), total: findings.length
    };
  }
  function bwVerdict(report) { return bwViewModel(report, {}).verdict; }
  function bwFindings(report) { return bwViewModel(report, {}).findings; }

  // Deep links: #bloodwork?code=0x…&spec=cancun · #bloodwork?tx=0x…[&rpc=…] · #bloodwork?address=0x…[&rpc=…]
  function bwDeepLink(t) {
    t = t || {};
    const mode = t.mode === "tx" || t.mode === "address" ? t.mode : "code";
    const q = new URLSearchParams();
    const sp = bwSpec(t.spec) || "monad";
    if (mode === "tx") { q.set("tx", String(t.tx || "").trim()); if (t.rpc) q.set("rpc", String(t.rpc).trim()); if (sp !== "monad") q.set("spec", sp); }
    else if (mode === "address") { q.set("address", String(t.address || "").trim()); if (t.rpc) q.set("rpc", String(t.rpc).trim()); if (sp !== "monad") q.set("spec", sp); }
    else { q.set("code", String(t.code || "0x").trim()); if (sp !== "monad" || t.specExplicit) q.set("spec", sp); }
    return "#bloodwork?" + q.toString();
  }
  function bwParseHashQuery(query) {
    const s = String(query || "").replace(/^\?/, "");
    if (!s) return null;
    let q;
    try { q = new URLSearchParams(s); } catch (e) { return null; }
    const rpc = (q.get("rpc") || "").trim();
    const tx = (q.get("tx") || "").trim();
    const address = (q.get("address") || "").trim();
    const code = q.get("code");
    const n = (code !== null ? 1 : 0) + (tx ? 1 : 0) + (address ? 1 : 0);
    if (n !== 1) return null;
    if (code !== null) {
      const spec = bwSpec(q.get("spec") || "monad") || "monad";
      return { mode: "code", code: code.trim(), spec: spec, specExplicit: q.has("spec"), rpc: "" };
    }
    if (tx) return { mode: "tx", tx: tx, spec: bwSpec(q.get("spec")) || "monad", rpc: rpc };
    return { mode: "address", address: address, spec: bwSpec(q.get("spec")) || "monad", rpc: rpc };
  }
  // Query string for GET /api/bloodwork (same params the Blood server + Node proxy accept).
  function bwApiQuery(t) {
    t = t || {};
    const q = new URLSearchParams();
    if (t.mode === "tx") q.set("tx", String(t.tx || "").trim());
    else if (t.mode === "address") q.set("address", String(t.address || "").trim());
    else q.set("code", String(t.code || "0x").trim());
    const sp = bwSpec(t.spec) || "monad";
    if (sp !== "monad") q.set("spec", sp);
    if (t.mode !== "code" && t.rpc) q.set("rpc", String(t.rpc).trim());
    return q.toString();
  }

  // ------------------------------------------------------------------------------------------
  // Exports
  // ------------------------------------------------------------------------------------------
  const api = {
    esc: esc, clamp: clamp, clamp01: clamp01, hashSeed: hashSeed, mulberry32: mulberry32,
    fmtInt: fmtInt, fmtDec: fmtDec, fmtBytes: fmtBytes, splitDisplay: splitDisplay, fmtSigned: fmtSigned,
    shortHex: shortHex, shortAddr: shortAddr, shortHash: shortHash, shortWord: shortWord,
    fmtUtc: fmtUtc, fmtMs: fmtMs, hexToBigInt: hexToBigInt, weiToMon: weiToMon, hexAdd: hexAdd,
    pct: pct, pctText: pctText, logPos: logPos, parseQuantity: parseQuantity, wasmFinalGas: wasmFinalGas,
    validateTx: validateTx, validateBlockId: validateBlockId, validateRpc: validateRpc, validateMax: validateMax,
    opCategory: opCategory, isStorageOp: isStorageOp, normalizeSteps: normalizeSteps,
    gasDeltas: gasDeltas, aggregateGasByOpcode: aggregateGasByOpcode, topOpcodeRows: topOpcodeRows,
    hottestSteps: hottestSteps, parsePcQuery: parsePcQuery,
    filterSteps: filterSteps, storageOpIndices: storageOpIndices, nextStorageOp: nextStorageOp,
    analyzeTrace: analyzeTrace, topicLabel: topicLabel,
    callTreeFrames: callTreeFrames, frameRange: frameRange, selectorInfo: selectorInfo, revertInfo: revertInfo,
    parseDecodedLog: parseDecodedLog, logCards: logCards,
    pairParallelWithReplay: pairParallelWithReplay, txTableRows: txTableRows, waveLayout: waveLayout,
    conflictEdges: conflictEdges, conflictLines: conflictLines, parallelism: parallelism, conflictMatrix: conflictMatrix,
    BLOCK_PRESETS: BLOCK_PRESETS, FIXTURE_LINKS: FIXTURE_LINKS,
    pageHeat: pageHeat, pageGrid: pageGrid, adviceSummary: adviceSummary, labDelta: labDelta,
    LIVE_STALE_MS: LIVE_STALE_MS, LIVE_FEED_MAX: LIVE_FEED_MAX, LIVE_TX_STREAM_MAX: LIVE_TX_STREAM_MAX,
    fmtAgeTick: fmtAgeTick, fmtAge: fmtAge, fmtTps: fmtTps, fmtUtil: fmtUtil, fmtPageGasPct: fmtPageGasPct,
    fmtParallelX100: fmtParallelX100, fmtGasCompact: fmtGasCompact, fmtWeiGwei: fmtWeiGwei, weiNonZero: weiNonZero,
    hostOfRpc: hostOfRpc, tokenLabel: tokenLabel, txSelectorLabel: txSelectorLabel, txStatusOk: txStatusOk, txStatusBad: txStatusBad, txKey: txKey,
    aggregateTxs: aggregateTxs, reconcileKeys: reconcileKeys, reconcileTape: reconcileTape, normalizeBlock: normalizeBlock,
    normalizeFeed: normalizeFeed, liveState: liveState, deepFromBlock: deepFromBlock, blockSig: blockSig,
    deepSummary: deepSummary, latestTransfers: latestTransfers, deriveTopSelectors: deriveTopSelectors, deriveTopContracts: deriveTopContracts,
    blockHasEvent: blockHasEvent, blockHasSelector: blockHasSelector, blockHasContract: blockHasContract, blockHasRevert: blockHasRevert,
    filterActive: filterActive, matchBlockFilter: matchBlockFilter, matchTxFilter: matchTxFilter,
    BW_SPECS: BW_SPECS, BW_SEVERITIES: BW_SEVERITIES, BW_PRESETS: BW_PRESETS,
    bwSpec: bwSpec, bwInputKind: bwInputKind, bwValidateCode: bwValidateCode, bwValidateAddress: bwValidateAddress, bwSeverity: bwSeverity, bwStats: bwStats,
    bwVerdictFor: bwVerdictFor, bwVerdict: bwVerdict, bwViewModel: bwViewModel, bwFindings: bwFindings,
    bwDeepLink: bwDeepLink, bwParseHashQuery: bwParseHashQuery, bwApiQuery: bwApiQuery
  };

  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.MonocyteCharts = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
