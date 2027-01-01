# Results and limitations

[Build and test](build.md) · [Raw dashboard measurements](../dashboard/data/receipts.json) · [CLI](reference.md)

## What a match means

Monocyte replays a transaction against the prestate returned by RPC and compares the resulting **status and emitted logs** to the receipt. A match does not establish equality of all state, fees or consensus behavior. The replay reports execution gas. Monad charges the gas limit, so the receipt can show a different number.

The saved audit covers **58 mainnet blocks and 1,304 non-system transactions** across Monad Eight, Nine and Ten. All 1,304 matched on status and logs. The [audit table](../dashboard/data/receipts.json) breaks down the sample by era. System transactions are excluded.

![Saved audit counts by era](screens/audit.png)

### Check the example by hand

1. In [trace-usdc.json](../dashboard/data/trace-usdc.json), compare `gas_used` (144,985) to `receipt_gas_used` (147,303). Check `status_match` and `logs_match`.
2. In [pages-usdc.json](../dashboard/data/pages-usdc.json), sum the six page gas amounts to get **75,100**. The dashboard truncates the share of execution gas to **51.7%**. Packing advice is an upper bound.
3. In [block-demo.json](../dashboard/data/block-demo.json), look up the same hash in `replay.txs`. The block has 47 entries and one skipped system transaction. All 46 user transactions matched.

The [native self-test](../desktop/main.blood) verifies these relationships offline. To perform a fresh replay of specific blocks, use `cyte audit 135619956` and `cyte audit 37735613`. A provider must serve historical receipts and prestate traces.

## Parallel replay

The table compares two builds of Monocyte on one Windows 11 machine with an Intel Core i9-14900HX. Each cell is the median of five 15-run medians. The benchmark alternates the builds, reuses the same captured inputs, excludes RPC time and checks serial equivalence. Four workers ran the parallel path.

| Block | User txs | Baseline serial | Baseline parallel | Optimized serial | Optimized parallel |
| --- | ---: | ---: | ---: | ---: | ---: |
| 135,619,956 | 46 | 30.32 ms | 21.57 ms | 22.26 ms | **16.83 ms** |
| 124,855,629 | 98 | 53.86 ms | 56.23 ms | **39.31 ms** | 42.14 ms |

On the first block, parallel execution beat the optimized serial path. On the second, 84 of 98 transactions required re-execution and serial won. The wave chart estimates available concurrency from dependencies. It cannot predict wall-clock speed.

The baseline and candidate hashes are recorded at `parallel.buildComparison` in [receipts.json](../dashboard/data/receipts.json). The baseline executable is excluded from the checkout. To compare any two local builds, set their paths explicitly. Public RPC is needed once to capture inputs for each block.

```powershell
node tools/bench_replay.mjs .\build\cyte.exe .\dashboard\vendor\cyte.exe --workers 4 --runs 15 --repeats 5
```

![Measured timing comparison and separate historical pipeline results](screens/performance.png)

The dashboard also contains earlier build snapshots. In particular, the older 1.70 MiB CLI measurement and 1.39× parallel result describe earlier builds. These figures do not measure a speed advantage over another EVM.

## Historical artifacts

| Artifact | Bytes | SHA-256 |
| --- | ---: | --- |
| Windows x64 CLI 0.3 | 2,587,648 | `6ac54641012dfddfc303a87aea0b6daca130f5f180883aca0cea283a27ad7862` |
| Wasm in the 0.3 browser demo | 356,374 | `51806f5de2e6774901a84ce921c9bc9c10077cd92c639ef3b03f11f6e75e9d58` |

The Wasm hash covers the decoded bytes. The module has zero imports. The [0.3 source archive](https://github.com/LordEmonad/monocyte/tree/ebef6cbb0cb815ce6323bfc2050c2f8d609218db) preserves these measurements and benchmark tools. New desktop archives have their own SHA-256 file in the release. Build from source if you prefer to run a locally compiled binary.

## Limitations

- The engine covers Monad Eight through Ten. Earlier rules are outside the implementation. Per-slot storage predates Monad Ten, so earlier block page maps are projections under MIP-8.
- Staking support covers ten read selectors. Staking writes, system calls, block rewards and full state-root validation are outside this implementation.
- Replay uses transaction-level RPC snapshots. Block-level sender and authority history is incomplete. Public providers may prune historical data or limit debug methods.
- Bloodwork is a heuristic scanner. A clean result cannot certify a contract. The historical differential fuzz run recorded 1,494 direct matches out of 1,500 cases, with six known differences against the Anvil oracle.
- The external differential harness, its full run logs and the complete state-test corpus are separate research artifacts. The dashboard preserves their recorded summaries. The [build guide](build.md) lists checks available in this checkout.
