// Node 20+. Run from anywhere with two local cyte executables.
// Each CLI invocation times replay internally. RPC, parsing and verification stay outside those timers.
import { execFile } from "node:child_process";
import { once } from "node:events";
import { access } from "node:fs/promises";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { isDeepStrictEqual, parseArgs, promisify } from "node:util";

const run = promisify(execFile);
const blocks = [["0x8156574", 46], ["0x771254d", 98]];
const usage = "node tools/bench_replay.mjs BASELINE CANDIDATE [--workers 4] [--runs 15] [--repeats 3]";

function options() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      workers: { type: "string", default: "4" },
      runs: { type: "string", default: "15" },
      repeats: { type: "string", default: "3" },
      help: { type: "boolean", short: "h" }
    }
  });
  if (values.help) {
    console.log(usage);
    return;
  }
  if (positionals.length !== 2) throw Error(usage);
  for (const [key, max] of Object.entries({ workers: 64, runs: 1000, repeats: 1000 })) {
    if (!/^\d+$/.test(values[key]) || +values[key] < 1 || +values[key] > max) {
      throw Error(`--${key} must be an integer from 1 to ${max}`);
    }
  }
  return { bins: positionals.map(p => resolve(p)), ...values };
}

// Fetch each response once. Keep the original bytes, even for JSON numbers outside JS's safe range.
async function capture(block) {
  const requests = [
    ["eth_getBlockByNumber", [block, true]],
    ["eth_getBlockReceipts", [block]],
    ["debug_traceBlockByNumber", [block, { tracer: "prestateTracer" }]]
  ];
  for (const host of ["rpc.monad.xyz", "rpc2.monad.xyz", "rpc-mainnet.monadinfra.com", "rpc1.monad.xyz"]) {
    const frozen = new Map();
    try {
      for (const [method, params] of requests) {
        const response = await fetch(`https://${host}`, {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
          signal: AbortSignal.timeout(25000)
        });
        if (!response.ok) throw Error(`HTTP ${response.status}`);
        const bytes = Buffer.from(await response.arrayBuffer());
        const data = JSON.parse(bytes);
        if (data.error || data.result == null || data.id !== 1) throw Error(`${method} unavailable`);
        frozen.set(JSON.stringify([method, params]), bytes);
      }
      console.log(`Captured #${Number(block)} from ${host}`);
      return frozen;
    } catch (err) {
      console.warn(`${host} unavailable for ${block} (${err.message})`);
    }
  }
  throw Error(`Could not capture ${block} from the public Monad endpoints`);
}

// Only serve these exact requests on loopback. Nothing is forwarded to the network.
function replayServer(frozen) {
  return createServer(async (req, res) => {
    try {
      if (req.method !== "POST" || req.url !== "/") throw Error();
      let body = "";
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 1024) throw Error();
      }
      const { method, params, id } = JSON.parse(body);
      const response = frozen.get(JSON.stringify([method, params]));
      if (id !== 1 || !response) throw Error();
      res.writeHead(200, { "Content-Type": "application/json", "Content-Length": response.length });
      res.end(response);
    } catch {
      res.writeHead(400).end();
    }
  });
}

function median(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const i = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[i] : (sorted[i - 1] + sorted[i]) / 2;
}

async function compare([block, count], rpc, { bins, workers, runs, repeats }) {
  let expected;
  const samples = [[], []];
  const args = ["par", block, "--workers", workers, "--runs", runs, "--rpc", rpc, "--json"];
  for (let pair = 0; pair < repeats; pair++) {
    for (const index of pair % 2 ? [1, 0] : [0, 1]) {
      const { stdout } = await run(bins[index], args, { windowsHide: true, timeout: 300000 });
      const { serial_ms, parallel_total_ms, setup_ms, parallel_ms, commit_ms,
        speedup, speedup_x100, min, ...result } = JSON.parse(stdout);
      const label = `${bins[index]} on ${block}, pair ${pair + 1}`;
      if (result.ok !== true || result.serial_equivalent !== true ||
          result.block !== Number(block) || result.tx_count !== count || result.txs?.length !== count ||
          result.workers !== +workers || result.runs !== +runs || result.spec !== "monad-ten") {
        throw Error(`Unexpected replay or failed serial equivalence for ${label}`);
      }
      if (![serial_ms, parallel_total_ms].every(t => Number.isFinite(t) && t > 0)) {
        throw Error(`Invalid timing for ${label}`);
      }
      expected ??= result;
      if (!isDeepStrictEqual(expected, result)) throw Error(`Non-timing replay output changed for ${label}`);
      samples[index].push({ serial_ms, parallel_total_ms, speedup });
    }
  }
  for (const [key, mode] of [["serial_ms", "Serial"], ["parallel_total_ms", "Parallel"]]) {
    const [a, b] = samples.map(group => median(group.map(row => row[key])));
    console.log(`${Number(block)}  ${count}  ${mode.padEnd(8)}  ${a.toFixed(2).padStart(9)}  ${b.toFixed(2).padStart(9)}  ${(a / b).toFixed(3)}×`);
  }
  const [oldRatio, newRatio] = samples.map(group => median(group.map(row => row.speedup)));
  console.log(`Parallel vs serial A ${oldRatio.toFixed(2)}×, B ${newRatio.toFixed(2)}×. Re-executions ${expected.reexecutions}/${count}.`);
}

async function main() {
  const opts = options();
  if (!opts) return;
  const { bins, workers, runs, repeats } = opts;
  for (const path of bins) await access(path);
  const frozen = new Map();
  for (const [block] of blocks) {
    for (const [key, bytes] of await capture(block)) frozen.set(key, bytes);
  }
  const server = replayServer(frozen);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const rpc = `http://127.0.0.1:${server.address().port}`;
    console.log(`A = ${bins[0]}\nB = ${bins[1]}`);
    console.log(`Workers = ${workers}, alternating pairs = ${repeats}, median of ${runs}-run medians, RPC excluded`);
    console.log("Block      Tx  Mode           A ms       B ms     A/B");
    for (const block of blocks) await compare(block, rpc, opts);
    console.log("A/B above 1 means the candidate took less time for that mode.");
    console.log("All runs passed serial equivalence and matched across builds on every non-timing field.");
  } finally {
    server.close();
  }
}

main().catch(err => {
  console.error(err.message);
  process.exitCode = 1;
});
