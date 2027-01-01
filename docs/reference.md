# CLI and engine

[Quickstart](../README.md) · [Build from source](build.md) · [Verification](verification.md)

## Try a replay

Run from PowerShell in the repository root. The first two commands execute bytecode locally. The trace, pages, block, parallel and audit commands below use public Monad endpoints.

```powershell
$cyte = '.\dashboard\vendor\cyte.exe'
& $cyte run 600054 --spec monad
& $cyte run 600054 --spec cancun

$tx = '0xc69f0b7f0537140ba19944a169b115634f9b52cd3ba29d28c7095b3663bc781a'
& $cyte trace $tx --json --opcodes --limit 100
& $cyte pages $tx --advice
& $cyte block 135619956
& $cyte par 135619956 --workers 4 --runs 15
& $cyte audit 37735613
```

On an Apple silicon Mac, the [installed app](build.md#mac-with-apple-silicon) includes the same CLI.

```sh
cyte="$HOME/Applications/Monocyte.app/Contents/Helpers/cyte"
"$cyte" run 600054 --spec monad
"$cyte" block 135619956
```

The CLI uses `/usr/bin/curl` on macOS and `curl.exe` on Windows for read-only JSON-RPC on chain 143. The default [RPC client](../cli/rpc.blood) tries `rpc.monad.xyz`, `rpc2.monad.xyz`, `rpc-mainnet.monadinfra.com` and `rpc1.monad.xyz` in order on eligible failures. Use `--rpc URL` on supported commands to pin one provider. Replay requires the appropriate `debug_trace*` method with `prestateTracer`.

## Commands

```text
cyte run <hex-bytecode> [--calldata HEX] [--gas N] [--spec cancun|constantinople|frontier|monad] [--trace]
cyte trace <txhash> [--rpc URL] [--json] [--opcodes] [--limit N]
cyte block <block-number|latest|hash> [--rpc URL] [--json] [--max N] [--no-parallel] [--verbose]
cyte pages <txhash> [--rpc URL] [--json] [--top N] [--pages] [--advice]
cyte serve [--port N] [--no-open] [--dir PATH] [--live] [--live-dir PATH]
cyte live [--rpc URL] [--interval MS] [--out DIR] [--deep-every K] [--max-blocks N] [--once] [--json] [--quiet]
cyte bloodwork <hex|@file> [--json] [--spec SPEC] | --tx <txhash> [--rpc URL] | --address <0x…> [--rpc URL]
cyte audit [<block> | <start>..<end> | --latest N] [--rpc URL] [--json] [--report FILE] [--verbose]
cyte par <block> [--workers N] [--max N] [--rpc URL] [--runs R] [--json]
cyte par --synth N [--workers W] [--max N] [--synth-iters K] [--runs R] [--json]
cyte verify-vectors <vectors-dir>
cyte verify-state-tests <path> [--filter SUBSTR] [--max-failures N]
cyte bench
cyte version
```

- `trace` and `pages` compare status and logs. `block` also checks serial equivalence unless `--no-parallel` is supplied. `audit` reports mismatches and fetch failures separately.
- `par` runs the parallel executor and compares final state and transaction outcomes to serial execution. Compare wall-clock timings with the [benchmark method](verification.md#parallel-replay).
- `live` polls the chain in batches, writes a rolling feed and periodically runs deeper replay. `serve --live` starts the feed alongside the dashboard.
- `bloodwork` accepts raw runtime bytecode or an explicit `--address` or `--tx` mode. Review the evidence and limitations in [Bloodwork](../dashboard/README.md#bloodwork).
- For replay and audit, exit code 0 means the checks passed. Code 1 indicates a mismatch or fetch error and 2 indicates invalid usage. Bloodwork also exits with 1 for a Bleed finding.

## Historical replay

The [timestamp selector](../types.blood) chooses the execution rules from the block header for trace, block, page, parallel, audit, transaction scans and deep live replays. Raw bytecode execution with `--spec monad` uses Monad Ten. MIP-8 page maps on earlier revisions are modeled projections. Historical execution uses the original per-slot costs.

| Revision | Mainnet activation | Foundation | Rule deltas vs `MonadTen` |
|---|---|---|---|
| **`MonadEight`** (`MONAD_EIGHT`) | 2025-11-20 14:30 UTC (`1_763_649_000`) | Prague | quadratic memory; per-slot EIP-2200/3529 `SSTORE` with 8,100 cold; MODEXP EIP-2565; `CLZ` inactive; no `0x1001`; init-selfdestruct reserve exemption off |
| **`MonadNine`** (`MONAD_NINE`) | 2026-03-19 14:30 UTC (`1_773_930_600`) | Osaka | MIP-3 linear memory + 8 MiB cap; `CLZ`; EIP-7823/7883 MODEXP; `0x1001` present/warm; init-selfdestruct exemption on; storage still per-slot |
| **`MonadTen`** (`MONAD_TEN`) | 2026-09-02 14:30 UTC (`1_788_359_400`) | Osaka | MIP-8 pages only (the difference vs `MonadNine`) |

## Library

The [core package](../package.blood) and [Wasm adapter](../wasm/package.blood) have empty capability lists. Host access for RPC and HTTP belongs in [the CLI](../cli/package.blood). The core depends on [blood-u256](https://github.com/jackrdye/blood-u256) and [blood-eth-abi](https://github.com/blood-finance/blood-eth-abi), both pinned at v0.1.0.


```blood
// package.blood: Dep { name: "monocyte", source: .Path { path: "..." }, caps: [] }
let res = monocyte.run_bytecode(monocyte.SpecId.MonadTen, code, [], 100_000)
let evm = monocyte.Evm.new(monocyte.SpecId.MonadTen)
// Historical specs: SpecId.MonadEight / MonadNine / MonadTen; monocyte.monad_spec_for_timestamp(ts) / monocyte.spec_for_block_timestamp(ts)
// Transaction mode: Evm.transact(tx), Evm.transact_readonly(tx), Evm.transact_recording(tx, commit)
// Custom env/state:   Evm.with_env(monocyte.SpecId.MonadTen, block, state)
// Analysis:           monocyte.analyze_parallel(...)   (monad_parallel.blood)
//                     monocyte.analyze_pages_from_result(...) / monocyte.advise_pages_from_result(...)  (monad_pages.blood)
// Bloodwork:          monocyte.analyze_bytecode(spec, code), monocyte.bloodwork_json(report),
//                     monocyte.bloodwork_pages_findings(advice), monocyte.bloodwork_with_findings(base, extra)
```

`SpecId.MonadTen`, `MonadNine` and `MonadEight` all have `has_monad() == true` and `has_cancun() == true`; branch on `has_monad()` for Monad rules and `has_monad_nine()` / `has_monad_ten()` for fork gates (`has_mip3_memory`, `has_mip4_reserve`, `has_mip8_pages`, `has_clz`, …).

### 0-import WebAssembly

`monocyte.wasm` is **356,374 bytes** (348.0 KiB; 130.4 KiB gzip); the module has zero imports. Exports:

| Export | Signature (wasm) | Purpose |
|---|---|---|
| `evm_run_cancun_fib` / `evm_run_monad_fib` | `(i64) -> i64` | Run Fib(n) bytecode, return low 64 bits of the result word |
| `evm_exec_bytecode` / `monad_exec_bytecode` | `(i32,i32,i32,i32,i64,i32,i32,i32,i32) -> i32` | `code(ptr,len), calldata(ptr,len), gas(i64), out(ptr,len), gas_used*, out_len*` → status `0`=success, `1`=revert, `2`=halt |
| `monad_simulate_json` | `(i32,i32,i32,i32,i32) -> i32` | JSON request → JSON result (frame mode or full tx mode, optional opcode trace); returns `3` for invalid request |
| `monad_bloodwork_json` | `(i32,i32,i32,i32,i32) -> i32` | JSON request `{ spec?, code }` → schema-1 Bloodwork JSON report (`spec` optional, default `"monad"`; `code` required hex with or without `0x`); returns `0` on a report, `3` for invalid request; `out_len*` receives the full length (same grow-retry truncation semantics as `monad_simulate_json`) |
| `blood_alloc` / `blood_free` | `(i32,i32) -> i32` / `(i32,i32) -> ()` | Bump allocator for request/response buffers |
| `__wasm_call_ctors` / `__blood_last_trap_ptr` | `() -> ()` / `() -> i32` | Module init / Blood runtime trap info |

`monad_simulate_json` takes `{ spec, code, calldata, gas, storage, accounts, tx, trace }` and returns `{ ok, status, halt_reason?, gas_used, gas_refunded, output, logs, steps? }`; full request/response schema is in [`demo/README.md`](../demo/README.md).

## Monad Ten rules in the engine

| Monad rule | Status |
|---|---|
| **Storage pages** (MIP-8): 128 slots/page (`page = slot >> 7`); warmth per `(address, page)`, propagates to children, rolls back on revert; EIP-2930 key warms its whole page | ✅ |
| **`SLOAD`** 8,100 first access to a page / 100 warm | ✅ |
| **`SSTORE`** page model: 100 base + 8,000 page load + 2,800 first value-changing write to page + 17,000 per new high-water mark of page net slot growth; EIP-2200 2,300 sentry; write/growth counters and warmth roll back at checkpoint; no refunds | ✅ |
| **Cold account access** 10,100 (`BALANCE`, `EXTCODE*`, `CALL*`, `SELFDESTRUCT`); warm 100 | ✅ |
| **Linear memory**: `floor(words / 2)` held as a delta; **8 MiB cap** cumulative across the call stack (ancestors' active memory); `MemoryLimitOOG` exceptional halt | ✅ |
| **Precompile repricing**: ecrecover 6,000 · ecAdd 300 · ecMul 30,000 · ecPairing 225,000 + 170,000/pair · blake2f 2×rounds · KZG point eval 200,000 | ✅ |
| **`P256VERIFY` (`0x0100`, EIP-7951)**: 6,900 gas, exactly 160-byte input, valid → 32-byte `1`, invalid/wrong length → empty success (`p256.blood`, pure Blood) | ✅ |
| **`MODEXP` (`0x05`)**: EIP-7823 length bounds (≤ 1024, else failure) + EIP-7883 pricing (`max(500, mult·iter)`) — MonadNine+; MonadEight uses EIP-2565 | ✅ |
| **BLS12-381 (`0x0b–0x11`, EIP-2537)**: G1ADD, G1MSM, G2ADD, G2MSM, pairing, map-Fp, map-Fp2 — verified against anvil | ✅ |
| **EIP-7702 type-4 txs**: authorization-list processing; `0xef0100 ‖ addr` designator; delegated `CALL`/`CALLCODE`/`DELEGATECALL`/`STATICCALL` resolution; delegated → Ethereum-precompile empty success / Monad-precompile reject; `CREATE`/`CREATE2` banned in delegated context → `Halt NotActivated` | ✅ |
| **Reserve-balance adjudication**: 10 MON / thresholds / dip → `ReserveBalanceViolation` rollback keeping fees, nonce and authorizations (init-selfdestruct exemption on MonadNine+) | ✅ |
| **Reserve precompile `0x1001`**: `dippedIntoReserve()` (`0x3a61584e`), CALL-only, 100 gas, error strings — present/warm on MonadNine+ only | ✅ |
| **Staking precompile `0x1000`** (reads): 10 read selectors — `getEpoch()`, `getProposerValId()`, `getValidator(uint64)`, `getDelegator(uint64,address)`, `getWithdrawalRequest(uint64,address,uint8)`, `getConsensusValidatorSet(uint32)`, `getSnapshotValidatorSet(uint32)`, `getExecutionValidatorSet(uint32)`, `getDelegations(address,uint64)`, `getDelegators(uint64,address)` (100–814,000 gas, exact slot layout/ABI); unknown/write selectors → canonical 40,000-gas `method not supported` fallback; no staking writes/syscalls | ✅ reads |
| **Code / initcode limits**: 131,072 B deployed code · 262,144 B initcode (tx and `CREATE`/`CREATE2`) | ✅ |
| **Transaction types**: 0 / 1 / 2 / 4 accepted; **type-3 blob txs rejected**; per-tx gas cap **30,000,000** (even with a 150M block gas limit) | ✅ |
| **Tx-validity balance check**: reject only when `balance < gas_limit × effective_gas_price` — `tx.value` and `max_fee_per_gas` are excluded from validity; an unaffordable value transfer fails during execution instead (found by `cyte audit`, fixed; Ethereum specs keep the stricter rule) | ✅ |
| **EIP-7623 calldata floor** (validity check only): `gas_limit ≥ 21,000 + 10·(zero_bytes + 4·nonzero_bytes)` | ✅ |
| **Charge-on-limit settlement**: sender pays `gas_limit × effective_gas_price` upfront with **no unused-gas refund** and no gas refund counter; beneficiary paid `(price − base_fee) × gas_limit` (reported `gas_used` stays execution gas) | ✅ |
| **`CLZ` (`0x1E`, EIP-7939)**: gas 5, `CLZ(0) = 256` (MonadNine+) | ✅ |
| **`BLOBHASH` → 0**, **`BLOBBASEFEE` → 1** (no blobs on Monad) | ✅ |
| Active precompile set `0x01..=0x11`, `0x0100`, `0x1000`, `0x1001` (Nine+); prewarmed at tx start | ✅ |
| **EIP-3541** `0xEF` prefix, EIP-3860 initcode word cost 2, deposit 200/byte, EIP-6780 selfdestruct (cold beneficiary surcharge **10,100** on Monad), EIP-1153 transient storage, EIP-5656 `MCOPY`, EIP-3529/2200 (replaced by the page model on MonadTen) | ✅ |
| **Regression schedules**: Cancun / Constantinople / Frontier retained (63 inherited tests + 61/61 VMTests) | ✅ |

See [known limitations](verification.md#limitations) before interpreting these results.
