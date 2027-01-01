#!/usr/bin/env node
// Bakes a REAL capture of `cyte live` into dashboard/data/live-demo.json (the DEMO SNAPSHOT feed).
//   node dashboard/bake_live_demo.mjs <path-to-feed.json> [--out dashboard/data/live-demo.json]
// Keeps the newest 40 blocks (window max) + their deep replays, validates the shape the LIVE tab
// depends on, and rewrites stats.deep_count / deep_parallelism_avg_x100 from the kept deep blocks.
// (make_live_demo.mjs remains the zero-network synthetic fallback if no capture is on hand.)
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const C = require("./charts.js");

const argv = process.argv.slice(2);
const input = argv.find((a) => !a.startsWith("--"));
if (!input) { console.error("usage: node dashboard/bake_live_demo.mjs <feed.json> [--out <file>]"); process.exit(2); }
const outIdx = argv.indexOf("--out");
const outFile = outIdx >= 0 && argv[outIdx + 1] ? argv[outIdx + 1] : path.join(HERE, "data", "live-demo.json");

const src = JSON.parse(readFileSync(input, "utf8"));
const blocks = (Array.isArray(src.blocks) ? src.blocks : []).slice().sort((a, b) => b.number - a.number).slice(0, C.LIVE_FEED_MAX);
if (blocks.length < 8) { console.error("bake_live_demo: feed has too few blocks (" + blocks.length + ")"); process.exit(1); }
for (const b of blocks) {
  if (!Number.isFinite(Number(b.number)) || !/^0x[0-9a-f]{64}$/i.test(b.hash || "")) { console.error("bake_live_demo: bad block " + b.number); process.exit(1); }
  if (!Array.isArray(b.txs) || b.txs.length !== Number(b.tx_count)) { console.error("bake_live_demo: block " + b.number + " lacks txs[] — capture with a live-enabled cyte"); process.exit(1); }
}
const deep_blocks = blocks.filter((b) => b.deep);
const deepAvg = deep_blocks.length ? Math.round(deep_blocks.reduce((s, b) => s + (Number(b.deep.parallelism_x100) || 0), 0) / deep_blocks.length) : 0;
const stats = Object.assign({}, src.stats || {}, {
  deep_count: deep_blocks.length,
  deep_parallelism_avg_x100: deepAvg
});
const out = {
  schema: 1,
  generated_at_ms: Number(src.generated_at_ms) || Date.now(),
  rpc: src.rpc || "https://rpc.monad.xyz",
  head: blocks[0].number,
  blocks,
  deep_blocks,
  stats
};
writeFileSync(outFile, JSON.stringify(out) + "\n");
console.log(`bake_live_demo: wrote ${outFile}`);
console.log(`  captured head #${out.head} · ${blocks.length} blocks · ${blocks.reduce((s, b) => s + b.tx_count, 0)} txs · ${deep_blocks.length} deep (${deep_blocks.map((b) => "#" + b.number + " " + C.fmtParallelX100(b.deep.parallelism_x100)).join(", ") || "none"}) · avg ${C.fmtParallelX100(deepAvg)} · ${C.fmtTps(stats.tps_x10)} tps`);
