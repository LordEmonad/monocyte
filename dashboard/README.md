# Monocyte dashboard

[Quickstart](../README.md) · [Build guide](../docs/build.md) · [CLI reference](../docs/reference.md) · [Verification](../docs/verification.md)

Use **1** through **8** to switch views, **Ctrl+K** or **⌘K** to search views and Lab examples, and **Esc** to dismiss quick jump or an open detail. Export JSON saves the current view’s document. Reports may contain the input you supplied. Review files before sharing.

The desktop app opens one window and starts a private `cyte live` helper. It reads the helper’s feed directly. Closing the window stops the child processes. Choose **Recorded** to stop ingestion and browse the included snapshot. Use **Go live** to reconnect.

![Overview with recorded throughput, gas and recent blocks](../docs/screens/overview.png)

## Network pulse

Choose **Live → Network pulse** and drag to rotate. Paths represent sender and destination addresses. Positions have no geographic meaning. Up to 180 paths are sampled. Select **Stop rotation** for a still view.

Select a block from Overview or the activity chart to pause the feed. Filter by method, address, status or hash. Open a row to copy a hash, trace the transaction or map its pages. The feed lists up to 64 transactions per block. Totals cover the whole block.

![Network pulse and block activity](../docs/screens/pulse.png)

## Bloodwork

Choose bytecode, transaction or address input. Raw runtime code runs locally. Transaction and address lookups use the CLI. Saved reports open offline. Pin a report to compare the score and finding count, filter findings by severity and export Markdown or JSON. Findings require independent review.

![Saved report with evidence and packing advice](../docs/screens/bloodwork.png)

## Trace

Choose **USDC → Call tree**, then select a frame. Filter its instructions by opcode or program counter. Select an instruction to inspect its stack top and gas difference to the next same-depth step. Check status and log agreement before interpreting the trace.

![USDC call tree](../docs/screens/calls.png)

## Block replay

Choose a saved example or supply a block number, hash or `latest`. Select **Conflict matrix** to inspect transaction pairs. Rows in the transaction table include system entries. The matrix uses the parallel analyzer’s non-system indices. [Measured times](../docs/verification.md#parallel-replay) are separate from theoretical wave counts.

![USDC wave chart](../docs/screens/block.png)
![Transaction pair selected in the conflict matrix](../docs/screens/matrix.png)

## Storage pages

Each Monad Ten page covers 128 slots within one address. Inspect cold loads, reads and writes before reviewing packing estimates. Earlier revisions use per-slot warmth, so their page maps are projections.

![USDC storage map](../docs/screens/pages.png)

## Lab

Run one of nine examples under both Monad Ten and Cancun. Change bytecode, gas or calldata. The state field accepts optional comma-separated [JSON members](../demo/README.md) for accounts, storage and transaction inputs. Select **Run both** to refresh the comparison.

![Native Lab comparison](../docs/screens/lab.png)

## Receipts

Review the historical audit, measured runtimes, limitations and reproduction commands. These are [recorded results](../docs/verification.md). Opening this view does not rerun the benchmarks.

## Local API

Run `cyte serve --no-open` for the separate loopback API at `127.0.0.1:8756`. Add `--live` to start ingestion, or `--live-dir PATH` to point to a feed you already have. The desktop app does not require the API server.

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
