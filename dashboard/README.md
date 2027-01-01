# Monocyte Dashboard

[Monocyte](../README.md) · [Build guide](../docs/build.md) · [CLI reference](../docs/reference.md) · [Verification](../docs/verification.md)

The dashboard runs on your computer. For the live feed, open **Open Monocyte Dashboard.bat** on Windows x64 or [install Monocyte.app](../docs/build.md#mac-with-apple-silicon) on Apple silicon. On a Mac, use **File → Open in Browser** to view the same session in your browser. Closing the app window stops the server and feed. To browse saved examples alone, run `node dashboard/serve.mjs` from the repo root. The links below assume the default port, 8756.

[![Network overview showing transactions per second, gas, event categories and block history](../docs/screens/overview.png)](http://127.0.0.1:8756/#overview)

Use **1** through **8** to switch views. Press **Ctrl+K** or **⌘K** to find an example or jump to a command. Press **Esc** to dismiss the palette or inspector.

## Network pulse

Open [Live](http://127.0.0.1:8756/#live) or the [recorded feed](http://127.0.0.1:8756/?demo=1#live), then select **Network pulse**. Drag to rotate the address map. Arcs connect senders to destinations. Positions come from addresses and carry no geographic meaning.

The activity strip shows recent blocks. Choose a block to inspect it, filter the transaction list or pause to hold the current view. Pulse samples up to 180 paths. The ingest feed keeps at most the first 64 transactions per block in its transaction list, while block totals include the full block.

![Live feed showing block activity, transaction flow and a parallelism index](../docs/screens/live.png)

## Bloodwork

[Open a sample scan](http://127.0.0.1:8756/?auto=1#bloodwork). Choose the input mode before scanning.

| Input | What happens |
| --- | --- |
| Bytecode | The local Wasm module disassembles runtime code. Paste the code itself, rather than a contract address. |
| Transaction | The CLI fetches the transaction, receipt and prestate, then replays it. The report can include dynamic page-packing advice. |
| Address | The CLI fetches deployed runtime bytecode with `eth_getCode` and scans it. |

Start at the highest severity, read the evidence and review the suggested fix. Pin a baseline to compare a change, then export the findings. A shared link can include your input. Review it before sharing.

![Bloodwork report with findings, evidence, suggested changes, comparison and export controls](../docs/screens/bloodwork.png)

Bloodwork has 14 static rules and one dynamic rule. The score counts findings by severity. Exploitability requires a separate assessment. Unreachable code can produce warnings, and runtime state can escape a static scan. For a deeper review, see [Ultrafuzz](https://github.com/monad-developers/ultrafuzz) and arrange an independent audit.

## Trace

[Open the USDC transfer](http://127.0.0.1:8756/?fixture=trace-usdc#trace). Compare the replayed status and logs against the receipt, select a call frame, then filter the opcode explorer for `SLOAD`. The gas remaining falls after a storage read. The difference between adjacent instructions shows the cost at that point.

![USDC transfer with three frames and two decoded events](../docs/screens/trace.png)

## Block replay

[Replay the example block](http://127.0.0.1:8756/?fixture=block-demo#block). The wave chart groups transactions that could execute together under the observed dependencies. A transaction in a later wave depends on earlier work. Click a cell in the conflict matrix to inspect the pair.

[Open the launch-day example](http://127.0.0.1:8756/?fixture=block-emo-day1#block) to see historical replay under Monad Eight. Page analysis uses the Monad Ten model. The [timing table](../docs/verification.md#parallel-replay) reports measured runtimes separately from theoretical headroom.

![Block replay metrics with a seven-wave chart](../docs/screens/block.png)

<details>
<summary>Inspect dependencies in the conflict matrix</summary>

![Selected transaction and its conflicts in the matrix](../docs/screens/matrix.png)

</details>

## Storage pages

[Map the transfer](http://127.0.0.1:8756/?fixture=pages-usdc#pages). Each Monad Ten page covers 128 slots for one address. Look for cold page loads, then inspect which pages account for the most gas. The packing estimate assumes a better layout is possible. Check whether a proposed change preserves your storage layout and contract behavior.

![Storage pages and page-packing estimates for the USDC transfer](../docs/screens/pages.png)

## Lab

[Run the CLZ preset](http://127.0.0.1:8756/?auto=1#lab) to compare Monad Ten and Cancun. Change the bytecode, gas budget or input data and inspect the first instruction where the results diverge. The embedded engine runs locally. The [standalone demo](../demo/README.md) documents the Wasm interface.

![Bytecode lab comparing the same CLZ program on two specs](../docs/screens/lab.png)

## Receipts

[View Receipts](http://127.0.0.1:8756/#receipts) to inspect the saved audit corpus, benchmarks and limitations. These are recorded results. A new install does not rerun the corpus. See [verification notes](../docs/verification.md) for build identities and scope.

## Local API

`cyte serve` and `node dashboard/serve.mjs` listen on `127.0.0.1`. The Blood server can start the ingestor with `--live`. The Node server reads an existing feed file. Both accept `--port`, `--no-open` and `--live-dir`.

| GET route | Result |
| --- | --- |
| `/api/health` | Local engine and server identity |
| `/api/fixtures` and `/api/fixtures/<name>` | Saved examples from [data](data/) |
| `/api/live/status` | Whether a feed file is available and how old it is |
| `/api/live` and `/api/live/blocks?limit=20` | Latest feed or recent blocks. A missing feed returns 404. |
| `/api/trace?tx=<hash>&limit=100` | Replay with opcode trace |
| `/api/pages?tx=<hash>` | Storage activity and packing estimates |
| `/api/block?id=<height>&max=50` | Block replay and dependencies |
| `/api/bloodwork?code=<hex>` | Static report |
| `/api/bloodwork?tx=<hash>` or `/api/bloodwork?address=<address>` | RPC-backed report |

Use public RPC endpoints with these examples. Treat URLs, copied links and exported reports as potentially shareable data. Avoid putting credentials in them.

To serve an existing feed on a separate port, run the following command from the repo root.

```sh
node dashboard/serve.mjs --port 8757 --live-dir dashboard/data/live --no-open
```

See [build and test](../docs/build.md) for offline checks, rebuilding Wasm and browser tests.
