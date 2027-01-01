#!/usr/bin/env node
// SYNTHETIC FALLBACK for dashboard/data/live-demo.json — the baked DEMO SNAPSHOT for the LIVE tab.
// The shipped data/live-demo.json is a REAL mainnet capture baked with bake_live_demo.mjs; run this
// script only when you need a zero-network synthetic feed of the same shape (schema 1 + txs[]):
// Deterministic, real-shaped feed (schema 1 + per-block txs[]), zero network:
//   node dashboard/make_live_demo.mjs
// 32 consecutive Monad-shaped blocks ending at #135,706,774 with realistic tx mixes,
// decoded event histograms, selectors, contracts, token transfers, per-tx rows and
// 4 deep replay blocks (conflict-wave analysis) with different parallelism.
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const C = require("./charts.js");

const HEAD = 135706774;
const BLOCK_COUNT = 32;
const BLOCK_MS = 400;
const GEN_MS = 1798755700420;

const hexOf = (s, n) => createHash("sha256").update(s).digest("hex").slice(0, n);
const hash32 = (s) => "0x" + hexOf(s, 64);
const addrOf = (s) => "0x" + hexOf(s, 40);

// Real Monad mainnet addresses seen in the captured fixtures (+ WMON).
const A = {
  USDC: "0x754704bc059f8c67012fed69bc8a327a5aafb603",
  WMON: "0x3bd359c1119da7da1d913d1c4d2b7c461115433a",
  ROUTER: "0xeb31378cf78587b81b501ae4cc948072951bb334",
  AGG: "0xd32edf6642d917dbbe7b8bf8e5d6f5df6a9fff58",
  AGG2: "0x1b68626dca36c7fe922fd2d55e4f631d962de19c",
};
const CONTRACTS = [
  A.USDC, A.WMON, A.ROUTER, A.AGG, A.AGG2,
  "0x264123a9b96cc1193944cc25c188f1bd3dfa670e",
  "0x188d586ddcf52439676ca21a244753fa19f9ea8e",
  "0xe2047ee3bddb5c99ae428ab83df63f8730698e30",
  "0x9d1c7a732b0e906ef1dda79d8409579ba2d1d83d",
  "0x34b6552d57a35a1d042ccae1951bd1c370112a6f",
  "0xabec6aeab037b77c09a2a99264f9c81a35b02649",
  "0xf92c9317ec8b7ed80910cfb5beca00b23ee7d2bb",
  "0x615dd3b9445a94334c1579f68115042d77cc7c44",
  "0x851145eaefdc37956b08da829fa31722199f3f07",
  "0x6c112942774346420ccf9050925b731b947c40ed",
  "0x76c6851ea0b2741eedcbbed240715e8817e85583",
  "0xd33c9ec5fb1a4a4ebff3253470a42c63ce65d688",
  "0xae8e0cf4a9ff696b5f6ec0b1339200eb4c09e422",
  "0x184aeb41d3cb27801f2b3f1925e25b650d38672b",
];
const WALLETS = [
  "0xa2e8d7ba5dc2718711e5b0c9f46b3db3787e4787",
  "0x1995159c8d4df2268a17c0169a80f0e7d11a7424",
  "0x95d181c4f8778ad81a5b9764446cb1985ee4304c",
  "0x655ebd7ced789a23dcb5786215c60f5c9f2b4c53",
  "0x7a356e0ac502e991e3f953ff8b7fe9d35a07a337",
];
const UNKNOWN_SELECTORS = ["0xe5cdc7c7", "0xec571c6a", "0xf3cd914c", "0xa5841194", "0x48c89491", "0xdf592f7d", "0x91dd7346", "0x11da60b4", "0x1e2eaeaf", "0xdcaefc47"];
const KNOWN_SELECTORS = [
  { selector: "0xa9059cbb", name: "transfer" },
  { selector: "0x095ea7b3", name: "approve" },
  { selector: "0x23b872dd", name: "transferFrom" },
  { selector: "0x38ed1739", name: "swapExactTokensForTokens" },
  { selector: "0xd0e30db0", name: "deposit" },
  { selector: "0x2e1a7d4d", name: "withdraw" },
  { selector: "0xe3ee160e", name: "transferWithAuthorization" },
  { selector: "0xa22cb465", name: "setApprovalForAll" },
  { selector: "0xac9650d8", name: "multicall" },
  { selector: "0xd505accf", name: "permit" },
];

const TOKEN_TX_COUNTS = [14, 28, 9, 22, 17, 35, 6, 12, 41, 19, 8, 24, 15, 31, 11, 5, 18, 26, 13, 21, 7, 16, 29, 10, 23, 12, 36, 8, 17, 14, 9, 20];
const DEEP_PLAN = {
  0: { cp: 3, waves: 4, pct: 276 },
  4: { cp: 11, waves: 13, pct: 331 },
  11: { cp: 4, waves: 5, pct: 402 },
  19: { cp: 8, waves: 9, pct: 214 }
};

const rnd = C.mulberry32(C.hashSeed("monocyte-live-demo-v1"));
const pick = (arr) => arr[Math.floor(rnd() * arr.length)];
const int = (lo, hi) => lo + Math.floor(rnd() * (hi - lo + 1));

function monWei(whole, frac) {
  const f = String(frac || 0).replace(/[^0-9]/g, "").slice(0, 18).padEnd(18, "0");
  return (BigInt(whole) * 10n ** 18n + BigInt(f || "0")).toString();
}

// One synthetic transaction + its logs (events), transfers and gas.
function makeTx(number, i) {
  const roll = rnd();
  const from = rnd() < 0.72 ? pick(WALLETS) : addrOf(`wallet:${number}:${i}`);
  let type = "dynamic";
  const tr = rnd();
  if (tr < 0.12) type = "legacy"; else if (tr < 0.15) type = "access"; else if (tr < 0.23) type = "blob"; else if (tr < 0.28) type = "setcode";
  const ok = rnd() > 0.032;
  let to = pick(CONTRACTS), selector = null, selectorName = null, value = "0", gas = 45000, events = [], transfers = [], logs = 0;

  if (roll < 0.2) {
    // ERC-20 transfer
    to = rnd() < 0.62 ? A.USDC : (rnd() < 0.7 ? A.WMON : pick(CONTRACTS));
    selector = "0xa9059cbb"; selectorName = "transfer"; gas = int(42000, 74000);
    const toAddr = rnd() < 0.7 ? pick(WALLETS) : addrOf(`rcpt:${number}:${i}`);
    const amount = to === A.USDC ? String(int(100, 90000) * 10000) : monWei(int(0, 40), int(100000, 999999) * 1000);
    events = ["Transfer"];
    transfers = [{ token: to, from: from, to: toAddr, value: amount, log_index: 0 }];
    logs = 1;
  } else if (roll < 0.31) {
    // DEX swap via the router (unknown selector, like the captured trace-swap)
    to = A.ROUTER;
    const known = rnd() < 0.45;
    selector = known ? "0x38ed1739" : "0xdd8d36ab"; selectorName = known ? "swapExactTokensForTokens" : null;
    gas = int(118000, 240000);
    const mid = addrOf(`pool:${number}:${i}`);
    const usdcIn = String(int(120, 4200) * 1000000);
    const wmonOut = monWei(int(0, 9), int(100000, 999999) * 1000);
    events = ["Transfer", "Transfer", "Swap"];
    transfers = [
      { token: A.USDC, from: from, to: mid, value: usdcIn, log_index: 0 },
      { token: A.WMON, from: mid, to: from, value: wmonOut, log_index: 1 }
    ];
    logs = rnd() < 0.4 ? 4 : 3;
  } else if (roll < 0.41) {
    // aggregator / multicall (two hops)
    to = rnd() < 0.6 ? A.AGG : A.AGG2;
    const known = rnd() < 0.35;
    selector = known ? "0xac9650d8" : "0x0c7abd22"; selectorName = known ? "multicall" : null;
    gas = int(165000, 390000);
    const mid = addrOf(`pool:${number}:${i}:m`);
    events = ["Transfer", "Swap", "Transfer"];
    transfers = [
      { token: A.USDC, from: from, to: mid, value: String(int(50, 9000) * 1000000), log_index: 0 },
      { token: A.WMON, from: mid, to: pick(WALLETS), value: monWei(int(0, 12), int(100000, 999999)), log_index: 2 }
    ];
    logs = 3 + (rnd() < 0.3 ? 1 : 0);
  } else if (roll < 0.48) {
    // WMON deposit / withdraw
    to = A.WMON; selector = "0xd0e30db0"; selectorName = "deposit";
    value = monWei(int(1, 24), int(1000, 999999) * 1000); gas = int(45000, 61000);
    events = ["Deposit"]; logs = 1;
    if (rnd() < 0.3) { selector = "0x2e1a7d4d"; selectorName = "withdraw"; value = "0"; events = ["Withdrawal"]; }
  } else if (roll < 0.55) {
    // plain MON send (no selector, legacy-ish)
    to = pick(WALLETS); value = monWei(int(0, 18), int(1000, 999999) * 1000); gas = 21000;
    if (type === "dynamic") type = "legacy";
  } else if (roll < 0.64) {
    // transferWithAuthorization (USDC)
    to = A.USDC; selector = "0xe3ee160e"; selectorName = "transferWithAuthorization"; gas = int(92000, 128000);
    const toAddr = pick(WALLETS);
    events = ["AuthorizationUsed", "Transfer"];
    transfers = [{ token: A.USDC, from: from, to: toAddr, value: String(int(10, 1500) * 1000000), log_index: 1 }];
    logs = 2;
  } else if (roll < 0.71) {
    // approve / setApprovalForAll / permit
    const which = rnd();
    if (which < 0.5) { selector = "0x095ea7b3"; selectorName = "approve"; events = ["Approval"]; gas = int(44000, 52000); to = rnd() < 0.6 ? A.USDC : A.WMON; }
    else if (which < 0.8) { selector = "0xa22cb465"; selectorName = "setApprovalForAll"; events = ["ApprovalForAll"]; gas = int(44000, 49000); }
    else { selector = "0xd505accf"; selectorName = "permit"; events = ["Approval"]; gas = int(68000, 92000); to = A.USDC; }
    logs = 1;
  } else if (roll < 0.77) {
    // contract creation
    to = null; selector = null; selectorName = null; gas = int(310000, 1450000); type = "dynamic";
    if (rnd() < 0.35) { events = ["Transfer"]; logs = 1; } // ERC-20 mint on deploy
  } else if (roll < 0.84) {
    // transferFrom
    to = rnd() < 0.65 ? A.USDC : pick(CONTRACTS); selector = "0x23b872dd"; selectorName = "transferFrom"; gas = int(52000, 86000);
    const toAddr = pick(WALLETS);
    events = ["Transfer"];
    transfers = [{ token: to, from: pick(WALLETS), to: toAddr, value: String(int(10, 600) * 1000000), log_index: 0 }];
    logs = 1;
  } else {
    // unknown contract call (very common on mainnet)
    to = pick(CONTRACTS); selector = pick(UNKNOWN_SELECTORS); selectorName = null; gas = int(36000, 285000);
    if (rnd() < 0.34) { events = [pick(["Transfer", "Approval", "Swap", "Sync"])]; logs = 1 + (rnd() < 0.2 ? 1 : 0); }
  }

  if (!ok) {
    // reverted: no logs, no transfers
    events = []; transfers = []; logs = 0;
    gas = Math.max(24000, Math.round(gas * 0.42));
  }
  return {
    hash: hash32(`tx:${number}:${i}`),
    from: from,
    to: to,
    value: value,
    type: type,
    selector: selector,
    selector_name: selectorName,
    status: ok ? "ok" : "revert",
    gas_used: gas,
    logs: logs,
    _events: events,
    _transfers: transfers
  };
}

function buildBlock(i) {
  const number = HEAD - i;
  const ingested = GEN_MS - i * BLOCK_MS - int(8, 62);
  const timestamp = Math.floor(ingested / 1000);
  const count = TOKEN_TX_COUNTS[i % TOKEN_TX_COUNTS.length];
  const raw = [];
  for (let k = 0; k < count; k++) raw.push(makeTx(number, k));
  // guarantee at least one revert + one create + one setcode in some blocks for texture
  if (i % 5 === 2 && raw.length > 3) { raw[1].status = "revert"; raw[1].logs = 0; raw[1]._events = []; raw[1]._transfers = []; }
  if (i % 7 === 0 && raw.length > 4) raw[2] = Object.assign(makeTx(number, 2), { to: null, selector: null, selector_name: null, type: "dynamic", status: "ok", logs: 0, _events: [], _transfers: [] });
  if (i % 6 === 3 && raw.length > 5) raw[4].type = "setcode";

  const txTypes = { legacy: 0, access: 0, dynamic: 0, blob: 0, setcode: 0 };
  const eventsMap = new Map(), selMap = new Map(), conMap = new Map();
  const transfers = [];
  let logCount = 0, decodedCount = 0, gasUsed = 0;

  const txs = raw.map((t) => {
    const ev = t._events, tr = t._transfers;
    delete t._events; delete t._transfers;
    txTypes[t.type] = (txTypes[t.type] || 0) + 1;
    gasUsed += t.gas_used + 21000;
    logCount += t.logs; decodedCount += ev.length;
    ev.forEach((k) => eventsMap.set(k, (eventsMap.get(k) || 0) + 1));
    if (t.selector) {
      const key = t.selector;
      const cur = selMap.get(key) || { selector: t.selector, name: t.selector_name, count: 0 };
      cur.count++; selMap.set(key, cur);
    }
    if (t.to) {
      const cur = conMap.get(t.to) || { address: t.to, tx_count: 0, logs: 0 };
      cur.tx_count++; cur.logs += t.logs; conMap.set(t.to, cur);
    }
    tr.forEach((x) => transfers.push({ token: x.token, from: x.from, to: x.to, value: x.value, log_index: x.log_index }));
    return t;
  });

  const events = Array.from(eventsMap.entries()).map(([kind, c]) => ({ kind: kind, count: c })).sort((a, b) => b.count - a.count || a.kind.localeCompare(b.kind));
  const selectors = Array.from(selMap.values()).sort((a, b) => b.count - a.count || a.selector.localeCompare(b.selector));
  const contracts = Array.from(conMap.values()).sort((a, b) => b.tx_count - a.tx_count || b.logs - a.logs || a.address.localeCompare(b.address));

  const gasLimit = 150000000;
  const block = {
    number: number,
    hash: hash32(`block:${number}:monocyte-demo`),
    timestamp: timestamp,
    ingested_at_ms: ingested,
    tx_count: txs.length,
    gas_used: gasUsed,
    gas_limit: gasLimit,
    utilization_pct_x10: Math.round((gasUsed * 1000) / gasLimit),
    base_fee_wei: "100000000000",
    burnt_fee_wei: (BigInt(gasUsed) * 100000000000n).toString(),
    tx_types: txTypes,
    log_count: logCount,
    decoded_log_count: decodedCount,
    events: events,
    selectors: selectors,
    contracts: contracts,
    transfers: transfers.slice(0, 24),
    txs: txs,
    deep: null
  };

  const plan = DEEP_PLAN[i];
  if (plan) {
    const cp = Math.min(plan.cp, Math.max(2, Math.floor(txs.length / 2) || 2));
    const pct = plan.pct;
    const pageGas = Math.round((gasUsed * pct) / 1000);
    block.deep = {
      matched: txs.length,
      total: txs.length,
      steps: txs.length * int(1400, 2600) + int(120, 900),
      gas_used: gasUsed,
      conflicts: Math.max(1, Math.round(txs.length * (0.7 + rnd() * 0.9))),
      reexecutions: Math.max(0, txs.length - cp - int(0, 2)),
      critical_path: cp,
      waves: Math.max(cp, plan.waves),
      parallelism_x100: Math.round((txs.length * 100) / cp),
      pages: 18 + txs.length * int(2, 4) + int(0, 12),
      page_gas: pageGas,
      page_gas_pct_x10: pct,
      serial_equivalent: true
    };
  }
  return block;
}

const blocks = [];
for (let i = 0; i < BLOCK_COUNT; i++) blocks.push(buildBlock(i));

const deepBlocks = blocks.filter((b) => b.deep);
const win = blocks.slice(0, 20);
const winTxs = win.reduce((s, b) => s + b.tx_count, 0);
const winGas = win.reduce((s, b) => s + b.gas_used, 0);
const windowS = 8;

const selAgg = new Map(), conAgg = new Map();
blocks.forEach((b) => {
  b.selectors.forEach((s) => {
    const cur = selAgg.get(s.selector) || { selector: s.selector, name: s.name, count: 0 };
    cur.count += s.count; if (cur.name === null && s.name) cur.name = s.name; selAgg.set(s.selector, cur);
  });
  b.contracts.forEach((c) => {
    const cur = conAgg.get(c.address) || { address: c.address, tx_count: 0, logs: 0 };
    cur.tx_count += c.tx_count; cur.logs += c.logs; conAgg.set(c.address, cur);
  });
});

const feed = {
  schema: 1,
  generated_at_ms: GEN_MS,
  rpc: "https://rpc.monad.xyz",
  head: blocks[0].number,
  blocks: blocks,
  deep_blocks: deepBlocks,
  stats: {
    tps_x10: Math.round((winTxs * 10) / windowS),
    gas_per_s: Math.round(winGas / windowS),
    window_blocks: 20,
    window_s: windowS,
    deep_count: deepBlocks.length,
    deep_parallelism_avg_x100: Math.round(deepBlocks.reduce((s, b) => s + b.deep.parallelism_x100, 0) / deepBlocks.length),
    top_selectors: Array.from(selAgg.values()).sort((a, b) => b.count - a.count || a.selector.localeCompare(b.selector)).slice(0, 8),
    top_contracts: Array.from(conAgg.values()).sort((a, b) => b.tx_count - a.tx_count || b.logs - a.logs || a.address.localeCompare(b.address)).slice(0, 8)
  }
};

const out = path.join(HERE, "data", "live-demo.json");
writeFileSync(out, JSON.stringify(feed) + "\n");
console.log(`make_live_demo: wrote ${out}`);
console.log(`  head #${feed.head} · ${blocks.length} blocks · ${blocks.reduce((s, b) => s + b.tx_count, 0)} txs · ${deepBlocks.length} deep · avg ${(feed.stats.deep_parallelism_avg_x100 / 100).toFixed(2)}× · ${(feed.stats.tps_x10 / 10).toFixed(1)} tps · gas/s ${feed.stats.gas_per_s}`);
