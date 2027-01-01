// Exercise the bundled CLI against a loopback stub. No public RPC or API key.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

const cyte = resolve(process.argv[2] || "build.noindex/Monocyte.app/Contents/Helpers/cyte");
const fixture = name => JSON.parse(readFileSync(new URL("../cli/fixtures/" + name + ".json", import.meta.url)));
const block = fixture("live-block-sample");
const receipts = fixture("live-receipts-sample");
const responses = {
  eth_getBlockByNumber: block,
  eth_getBlockReceipts: receipts,
  eth_getCode: "0x60005400"
};
const calls = [];
function answer({ id, method }) {
  calls.push(method);
  return { jsonrpc: "2.0", id, result: responses[method] };
}
const server = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  const request = JSON.parse(body);
  const response = Array.isArray(request) ? request.map(answer) : answer(request);
  res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(response));
});
const scratch = mkdtempSync(join(tmpdir(), "monocyte mac test-"));
try {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const endpoint = "http://127.0.0.1:" + server.address().port;
  async function invoke(...args) {
    const { stdout } = await promisify(execFile)(cyte, [...args, "--rpc", endpoint, "--json"], {
      cwd: scratch, timeout: 15000, env: { PATH: "/usr/bin:/bin", TMPDIR: scratch }
    });
    return JSON.parse(stdout);
  }
  const head = await invoke("live", "--once", "--deep-every", "0", "--out", join(scratch, "live feed"));
  assert.equal(head.number, Number(block.number));
  assert.equal(head.tx_count, block.transactions.length);
  const feed = JSON.parse(readFileSync(join(scratch, "live feed", "feed.json")));
  assert.equal(feed.head, head.number);
  const scan = await invoke("bloodwork", "--address", "0x" + "11".repeat(20));
  assert.equal(scan.tool, "bloodwork");
  assert.deepEqual(calls, ["eth_getBlockByNumber", "eth_getBlockReceipts", "eth_getCode"]);
  assert.deepEqual(readdirSync(scratch), ["live feed"]);
  console.log("Verified single and batched RPC, a saved feed and scratch cleanup using macOS curl");
} finally {
  server.close();
  rmSync(scratch, { recursive: true, force: true });
}
