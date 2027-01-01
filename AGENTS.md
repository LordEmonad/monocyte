# Monocyte — Agent & Contributor Guide

Pure-Blood Monad EVM (historical `MonadEight` / `MonadNine` + `MONAD_TEN` / MIP-8), forked from `blood-finance/blood-evm` v0.2.0 (MIT OR Apache-2.0).
Core `caps: []`, zero C, zero FFI, zero floats, 0-import Wasm. CLI `cyte` (run/trace/block/pages/par/audit/live/bloodwork/serve), Wasm `monocyte_wasm` (incl. `monad_bloodwork_json`), offline demo, local 8-tab dashboard with Network pulse.

## 1. Fast Orientation & Gates

```sh
blood check --all-errors                 # must be `ok: check` (root, cli, wasm)
blood test --release --engine native     # 303 / 303 (dev engine has a 1 MiB stack limit: use --release --engine native)
blood lint                               # 0 findings — run from a path WITHOUT spaces (tool refuses blood-lint.json under spaces)
```

Use a no-space NTFS checkout and link native outputs to a no-space folder on Windows.
See [Build and test](docs/build.md) for CLI and Wasm builds, profile-guided optimization and the offline test suite.
See [Dashboard](dashboard/README.md) for local and live operation.

## 2. File Map

### Core (`monocyte` package, `caps: []`, deps `blood-u256` + `blood-eth-abi`)
- `types.blood` — `SpecId { Frontier, Constantinople, Cancun, MonadEight, MonadNine, MonadTen }` (chronological),
  `TxEnv` (incl. `auth_list`), `BlockEnv`, `ExecResult`. Mainnet timestamp constants + `monad_spec_for_timestamp(ts)` /
  `spec_for_block_timestamp(ts)` mirror monad-revm `from_mainnet_timestamp` (Eight `1_763_649_000` → Nine `1_773_930_600` →
  Ten `1_788_359_400`; pre-Nine timestamps map to Eight). `has_monad()` == Eight/Nine/Ten; `has_monad_nine()` == Nine/Ten;
  `has_monad_ten()` == Ten; feature aliases `has_mip3_memory`, `has_mip4_reserve`, `has_mip8_pages`, `has_clz`,
  `has_eip7702`, `has_eip2537`, `has_eip7623`, `has_eip7951`; note `has_cancun()` is also true for all Monad variants
  (Prague/Osaka-based) — branch on the `has_monad*` / fork predicates wherever specs differ.
- `gas.blood` — Ethereum schedules + Monad constants (`MONAD_*`), `memory_cost_for`/`memory_expansion_cost(spec, …)`
  (MIP-3 linear + 8 MiB cap only for `has_monad_nine()`; MonadEight quadratic), `sload_cost`, `monad_sstore_cost`
  (MIP-8 page model, MonadTen only), `eip2200_sstore_cost(..., cold_cost)` + MonadEight/MonadNine per-slot SSTORE arms
  (cold add 8,100; set 20,000/28,100; reset 2,900/11,000; no-op 100/8,200; dirty 100/8,200; sentry ≤2300),
  `max_code_size`/`max_initcode_size`, repriced precompiles (MODEXP min 200 EIP-2565 on Eight vs EIP-7883 min 500 on Nine+).
- `state.blood` — accounts, storage, transient storage, journal/checkpoints; `storage_warm_key(spec, addr, slot)` page-aligns
  only when `has_monad_ten()` (per-slot warmth Eight/Nine, incl. access lists); `begin_tx` warms `0x1001` only when
  `has_monad_nine()` (`0x01..=0x11`, `0x0100`, `0x1000` on all Monad); `WorldState.page_states`
  (`PageState { written, net, high }`, journaled as `JournalEntry.PageStateChange`); `WorldState.reserve_allow_init_selfdestruct`
  flag (reset in `new`/`begin_tx`/`finalize_tx`; gates the MonadNine+ init-selfdestruct exemption).
- `interpreter.blood` — opcode loop and call/create frames; memory helpers take `spec` + `ancestor_mem_bytes`
  (8 MiB cumulative cap checked only `has_monad_nine()`); page `SLOAD`/`SSTORE` only `has_monad_ten()` (pre-Ten falls through
  to per-slot `sstore_cost`); `CLZ` (0x1E) active only `has_monad_nine()` (MonadEight halts `NotActivated`, other non-Monad
  `InvalidOpcode`); `BLOBHASH`→0, `BLOBBASEFEE`→1 on Monad; `SELFDESTRUCT` cold-beneficiary surcharge 10,100 on Monad
  (2,600 Ethereum); EIP-7702 delegated execution: delegated calls to Ethereum precompiles (`0x01..=0x11`, `0x0100`)
  execute empty code (success, all child gas returned), delegated calls to Monad-native precompiles (`0x1000`, `0x1001`)
  are **rejected** (flag 0, all forwarded gas consumed) — canonical monad-revm; anvil v1.11.0 diverges here (known oracle
  divergence, do not "fix" toward anvil); reserve precompile CALL route gated `has_monad_nine()`.
- `evm.blood` — tx validation (type 0/1/2/4, blob tx rejected on Monad, 30M tx gas cap, EIP-7623 calldata floor,
  **balance check: Monad requires only `balance >= gas_limit * effective_gas_price`** — value and `max_fee_per_gas` are
  excluded from validity, an unaffordable value transfer fails during execution; non-Monad specs keep the Ethereum
  `value + gas_limit * max_fee_per_gas` rule), intrinsic gas, charge-on-limit settlement on Monad (no unused-gas refund;
  beneficiary paid on gas limit; refunds zeroed for all Monad specs), EIP-7702 auth-list processing, reserve adjudication
  hook (top-level reserve precompile route gated `has_monad_nine()`; sets `reserve_allow_init_selfdestruct = spec.has_monad_nine()`
  before `reserve_init`); entry points `Evm.new`, `Evm.with_env`, `Evm.execute_frame`, `Evm.transact`, `Evm.transact_readonly`,
  `Evm.transact_recording`, `run_bytecode`; `Evm.with_env(spec, …)` used by audit/block for historical replay.
- `precompiles.blood` — `0x01..0x0a` with Monad repricing, MODEXP EIP-7823/7883 only `has_monad_nine()` (MonadEight uses
  EIP-2565/BERLIN pricing + min 200), dispatch to P256 (`0x0100`), BLS12-381 (`0x0b..=0x11`), staking (`0x1000`) on all
  Monad, reserve (`0x1001`) only `has_monad_nine()`.
- `p256.blood` / `p256_tests.blood` — pure-Blood NIST P-256 ECDSA verifier (EIP-7951) + official vectors.
- `bls_precompiles.blood` / `bls_precompiles_tests.blood` — EIP-2537 BLS12-381 precompiles `0x0b..=0x11`
  (G1ADD, G1MSM, G2ADD, G2MSM, pairing, map-Fp, map-Fp2).
- `eip7702.blood` / `eip7702_tests.blood` — type-4 authorization lists, `0xef0100 ‖ addr` delegation resolution.
- `reserve_balance.blood` / `reserve_balance_tests.blood` — reserve-balance adjudication (10 MON / thresholds / dip →
  `ReserveBalanceViolation` rollback keeping fees/nonce/auths); init-selfdestruct exemption requires
  `state.reserve_allow_init_selfdestruct` (off on MonadEight, on MonadNine+).
- `staking.blood` / `staking_tests.blood` — staking precompile `0x1000` **read selectors (10)**: `getEpoch`,
  `getProposerValId`, `getValidator`, `getDelegator`, `getWithdrawalRequest`, `getConsensusValidatorSet`,
  `getSnapshotValidatorSet`, `getExecutionValidatorSet`, `getDelegations`, `getDelegators` (100–814,000 gas; exact slots /
  ABI / non-payable guard / input-size decode); unknown/write selectors → canonical 40,000-gas `method not supported`
  fallback. No staking writes/syscalls.
- `monad_pages.blood` / `monad_pages_tests.blood` — MIP-8 storage-page heat map + per-page gas attribution
  (`analyze_pages`, `analyze_pages_from_result`, `PageReport`) + page-packing advisor (`advise_pages`,
  `advise_pages_from_result`, `ContractAdvice`: distinct slots/pages, min pages, cold loads, surplus pages, est. wasted
  cold loads, est. saving gas — an upper-bound heuristic, not a layout claim). Use the replay spec from the header for historical gas attribution.
- `monad_parallel.blood` / `monad_parallel_tests.blood` — `analyze_parallel`: conflict graph, waves, re-executions,
  critical path, `serial_equivalent` check (analysis pass: 3 executions/tx + deep copies, single-threaded). Its ratios are
  conflict-wave upper bounds, not wall-clock.
- `bloodwork.blood` / `bloodwork_tests.blood` — pure-Blood contract scanner: 14 static rules
  + 1 dynamic trace rule, severities `BloodworkSeverity { Bleed, Warn, Info }`, score
  `max(0, 100 − 15·bleed − 5·warn − 1·info)`; report model `BloodworkFinding`, `BloodworkReport` + stats;
  public API `analyze_bytecode(spec, code)`, `bloodwork_json(rep)` (schema 1, `tool:"bloodwork"`, findings sorted by
  severity rank then id, counts/score/summary recomputed), `bloodwork_pages_findings(advice)` (dynamic bridge from
  `ContractAdvice`), `bloodwork_with_findings(base, extra)`, `bloodwork_sorted_findings`,
  `bloodwork_count_findings`, `bloodwork_score`; constants `BLOODWORK_SCHEMA = 1`, `BLOODWORK_TINY_CALL_GAS = 10_000`,
  `BLOODWORK_NUMBER_WINDOW = 8`. Static rules: `block-number-time`, `page-hostile-static-storage`,
  `extcodesize-eoa-check`, `stipend-call-storage`, `gas-opcode-assumptions`, `origin-auth`, `fee-model-assumptions`,
  `weak-randomness`, `selfdestruct-semantics`, `blob-opcode-no-blobs`, `create-in-delegated-context`, `clz-non-portable`,
  `code-size-over-ethereum-limit`, `invalid-opcode`; dynamic: `page-hostile-traced-storage`. Pure (`caps: []`, no floats).
- `bloodwork_tests.blood` — 30 Bloodwork tests (positive/negative bytecode per rule, disassembler/PUSH/truncated/CBOR
  metadata, slot scatter, CLZ Monad vs Cancun, 24 KB/128 KB band, invalid opcodes, exact JSON, ordering/escaping, score
  bounds, dynamic bridge + merge).
- `historical_tests.blood` — 9 network-free historical fork tests: schedule/feature truth matrix, memory fork, pre-MIP-8
  vs page SSTORE/SLOAD, MODEXP/precompile set, warm sets/storage pages, reserve init-selfdestruct exemption gate, CLZ
  gating, tx validity cap/floor/7702, MonadTen/Cancun regression.
- `secp256k1.blood`, `bn254.blood`, `bls12_381.blood`, `crypto.blood` — inherited pure-Blood crypto.
- `mpt.blood` / `mpt_tests.blood` — Ethereum Merkle-Patricia trie (inherited; not Monad's page trie).
- `monad_tests.blood` — Monad conformance vectors (docs cost examples + `anvil --network monad` probes).
- `fuzz_fixes_tests.blood` — regressions for fuzz-found fixes (EIP-7702 delegated precompile semantics; Monad SELFDESTRUCT
  cold beneficiary 10,100).
- `balance_check_tests.blood` — regressions for the audit-found Monad tx-validity balance rule (Monad vs Cancun).
- `evm_tests.blood`, `bn254_tests.blood`, `kzg_tests.blood`, `bench_tests.blood` — inherited Ethereum/crypto/bench tests
  (`bench_tests.blood` holds `bench_*` functions only).

### CLI (`cyte` package, caps `[.Stdio, .Env, .Fs, .Process, .Net, .Scheduler, .Clock, .Random]`; deps include the Blood `http` package + its transitive `html`/`schedule`/`tls`/`tls.io`)
- `cli/main.blood` — entry, dispatch, `run`, `verify-vectors`, `verify-state-tests`, `bench`, `version`; dispatches
  `trace`, `block`, `pages`, `serve`, `audit`, `par`, `live`, `bloodwork` (`provide { std.tasks.PoolTasks }`).
  `parse_spec_strict` accepts `frontier | constantinople | cancun | monad` (aliases monad-ten/monad_ten/monadten);
  historical replays select their spec from the block timestamp. `--spec monad` selects Monad Ten.
- `cli/rpc.blood` — JSON-RPC client using system curl on Windows and macOS with endpoint fallback
  `rpc.monad.xyz → rpc2.monad.xyz → rpc-mainnet.monadinfra.com → rpc1.monad.xyz` (`--rpc URL` pins;
  `rpc3.monad.xyz` lacks `debug_*`); parses tx/receipt/header/prestate (`authorizationList`, `prestateTracer`);
  `fetch_block_replay` (sequential) + batch helpers `rpc_batch_item`, `rpc_call_batch` (each fallback endpoint tried
  once per call, optional total budget, poll timeout 3 s / total 4 s, deep timeout 4 s / total 5 s), `rpc_batch_get`,
  `fetch_block_replay_batched` (one 3-call batch: block + receipts + `debug_traceBlockByNumber` prestate → `BlockReplayData`).
- `cli/trace_cmd.blood` — `cyte trace <txhash>` replay + status/log comparison + `--json` / `--opcodes` / `--limit`;
  always records tracing so the call tree appears; JSON adds `selector*`, `revert_reason*`, `call_tree_frames`,
  `call_tree`, `log_decodes` (additive).
- `cli/calltree.blood` — call-frame tree builder (`build_call_tree`, `build_call_tree_with_root`) + log decoders
  (ERC-20/1155/721, WETH, Uniswap V2/V3, EIP-3009, Ownable/Roles, Paused), revert decoders (`Error(string)`,
  `Panic(uint256)`), selector registry (~33 signatures via runtime keccak256); `log_event_kind` (wraps `decode_log`,
  collapses `SwapV2`/`SwapV3` → `Swap`), `log_erc20_transfer` (decoded ERC-20 `Transfer` extraction for the live feed).
- `cli/block_cmd.blood` — `cyte block`: per-tx replay with the timestamp-resolved spec (`monad_spec_for_timestamp`, same
  spec for `analyze_parallel`), block-start base-state reconstruction, parallel analysis, page heat map, JSON/table
  formatters, `is_system_tx`; CLI/JSON contract unchanged; page heat remains an MIP-8/MonadTen analysis.
- `cli/pages_cmd.blood` — `cyte pages`: per-`(address, page)` storage gas attribution + `--advice` packing table +
  additive JSON `"advice"`.
- `cli/par_cmd.blood` + `cli/par_exec.blood` — `cyte par`: measured apply-recorded parallel executor on real OS threads
  (`std.tasks`/`PoolTasks` + `std.sync.Channel`), real-block mode + `--synth` worker sweep. Workers run
  `transact_recording(commit=true)` on private scratch and return a semantic delta (balances/nonces/exists/code, storage
  cells pre/post incl. deletes, selfdestruct victims); commit applies deltas in block order unless a read was dirtied, then
  re-executes serially. One-time semantic state encoding (`par_encode_state`, ~0.85 MB) + bit-packed 1-bit-per-code-byte
  JUMPDEST table; pipelined commit (commit tx i as soon as result i arrives); `parallel_ms` = exposed wait (pipeline window
  − main-thread commit, not comparable to the old barrier table); strict equivalence (final state via `states_equal` + full
  per-tx `ExecutionResult`: outcome/reason/output/gas_used/gas_refunded/gas_remaining/tx_invalid/created_address/logs/trace
  length), `serial_equivalent`; default workers `par_default_workers() = min(4, Tasks.width())`; explicit `--workers
  1/2/4/8/16/32`; synthetic sweep still enumerates `1 2 4 8 16` on pool width; reports serial/setup/parallel/commit/total
  medians, reexecutions, honesty caveats.
- `cli/audit_cmd.blood` — `cyte audit`: corpus replay over blocks/ranges/`--latest N`; resolves spec per block from
  `data.block.timestamp` (`monad_spec_for_timestamp`) and replays each tx with `Evm.with_env(spec, …)`; status + structural
  log compare; system txs skipped; additive `spec` JSON field / console `spec=` / Markdown `Spec` column; exit 0 clean /
  1 mismatches or fetch error / 2 usage.
- `cli/live_cmd.blood` — `cyte live`: pure-Blood live mainnet ingestor. Batched polling: head poll = one batch of
  `eth_getBlockByNumber("latest", true)` + `eth_getBlockReceipts("latest")`; catch-up `live_fetch_many` ≤10 blocks per
  batch; deep = `fetch_block_replay_batched` (one 3-call batch). Decodes tx-type mix, selectors (`lookup_selector`), log
  kinds (`log_event_kind`), ERC-20 transfers (`log_erc20_transfer`), contracts, events, and per-block `txs[]` (≤64:
  hash/from/to/value/type/selector/selector_name/status/gas_used/logs); writes rolling `feed.json` atomically (schema 1
  keys `schema, generated_at_ms, rpc, head, blocks, deep_blocks, stats`); `--interval` default 400 ms (≥10),
  `--deep-every` default 16 (0 disables), `--max-blocks` default 40 (1..=200), `--once`, `--json`, `--quiet`; deep skipped
  when fallback was used / iteration ≥1.5 s / no new block and never on consecutive iterations; deep failure sets
  `deep: null` + `deep_error` and never stops ingest; poll-failure backoff 350 → 750 → 1500 → 3000 ms (logs at attempt 1
  and every 10th) without skipping blocks; never crashes the loop; usage errors exit 2, loop/`--once` returns 0.
- `cli/bloodwork_cmd.blood` — `cyte bloodwork <hex|@file> [--json] [--spec SPEC] | --tx <txhash> [--rpc URL] |
  --address <0x…> [--rpc URL]`; static `analyze_bytecode` / `bloodwork_json`; `--tx` reuses `fetch_tx_replay_checked` +
  trace + `advise_pages_from_result` → `bloodwork_pages_findings` → `bloodwork_with_findings`; `--address` fetches
  `eth_getCode`; exit 0 no Bleed (and replay match for `--tx`) / 1 Bleed or replay mismatch or fetch error / 2 usage;
  `--json` prints only the report; text mode prints score, findings (BLEED/WARN/INFO), evidence, stats (or tx context).
- `cli/serve_cmd.blood` — `cyte serve`: Blood HTTP server (`http.App` + `http.serve`, binds 127.0.0.1 only) serving
  `dashboard/` static + `/api/health|fixtures|trace|block|pages|live|live/blocks|live/status|bloodwork`; live endpoints call
  the CLI commands in-process with stdout captured; JSON = CLI `--json` + `_meta`; `--live` spawns
  `<same exe> live --out <live dir> --quiet` as a child (`std.sys.spawn_io`/`IoChild`, aborted on normal exit; same console
  group); `--live-dir PATH` override (default `<dir>/data/live`; `cyte live` default out `live_default_out`);
  `GET /api/live` → feed + `_meta{command,source,age_ms,stale,binary}` (404 `live feed not running`, 500 unreadable);
  `/api/live/blocks?limit=N` (default 20, 1..40, 400 bad values, 404 missing); `/api/live/status` always 200
  (`running/age_ms/stale/head/rpc/blocks/generated_at_ms`, zeros/false when missing); `/api/bloodwork` mutually exclusive
  modes `code` (static, exact report JSON) / `tx` (report + `_meta{mode:"tx",replay_match,gas_used,receipt_gas_used,exit_code,…}`)
  / `address` (report + `_meta{mode:"address",code_bytes,…}`), optional `spec` (default monad), optional `rpc` for live
  modes; missing/multiple mode → 400 `{"ok":false,"error":…}`.
- `cli/opcodes.blood` — opcode mnemonic table for trace output.
- `cli/fixtures/` — saved mainnet samples (tx/receipt/prestate/block + `live-block-sample.json` /
  `live-receipts-sample.json` for block 135,708,776) for offline tests.
- Tests (network-free): `cli/rpc_tests.blood` (15), `cli/block_tests.blood` (5), `cli/calltree_tests.blood` (15),
  `cli/serve_tests.blood` (17), `cli/audit_tests.blood` (6), `cli/par_tests.blood` (11), `cli/live_tests.blood` (11),
  `cli/bloodwork_cmd_tests.blood` (10).

### Wasm (`monocyte_wasm` package, `caps: []`)
- `wasm/wasm.blood` — exports `evm_run_cancun_fib`, `evm_run_monad_fib`, `evm_exec_bytecode`, `monad_exec_bytecode`,
  `monad_simulate_json` (JSON simulation API: frame mode and full tx mode, optional opcode trace; status `3` = bad request),
  `monad_bloodwork_json` (JSON request `{ spec?, code }` → `bloodwork_json(analyze_bytecode(spec, code))`; `spec` default
  `"monad"`, `code` required hex with/without `0x`; status `0` ok / `3` bad request; `out_len*` receives full length; same
  grow-retry truncation semantics as `monad_simulate_json`).
- `wasm/wasm_tests.blood` (1 inherited), `wasm/json_tests.blood` (16: 10 simulate + 6 Bloodwork).
- `wasm/package.blood` — `caps: []`; its `ffi:` block only declares Blood export symbols.

### Dashboard, examples and tools
- `dashboard/` contains Overview, Live, Bloodwork, Trace, Block replay, Storage pages, Lab and Receipts.
- `dashboard/pulse.js` draws Network pulse from sampled transactions. Positions represent addresses.
- `dashboard/vendor/cyte.exe` is the Windows x64 profile-guided build. Check the exact hash in `docs/verification.md`.
- `macos/` hosts the dashboard in AppKit and WebKit on Apple silicon. Use `tools/build_macos.sh` to build a self-contained app and [verify it](docs/build.md#build-and-test-without-installing). The app owns separate `cyte serve` and `cyte live` processes and stores session data outside the signed bundle.
- `demo/` provides the offline lab. The two embedded Wasm copies use the same zero-import module.
- `tools/check_release.mjs` verifies the release fixtures and artifact hashes. `tools/build_pgo.ps1` and `tools/bench_replay.mjs` build and benchmark the native CLI.
- `vectors/` contains 61 Ethereum VMTests. The inherited comparison harness is in `bench/compare/`.
- `dashboard/data/receipts.json` preserves recorded benchmark results. External research logs and development dumps are outside this checkout.

### Test suite composition (303 total = 63 inherited + 240 new; 26 test files)

| File | Tests | File | Tests |
|---|---:|---|---:|
| `evm_tests.blood` | 35 | `monad_tests.blood` | 14 |
| `bn254_tests.blood` | 10 | `p256_tests.blood` | 5 |
| `kzg_tests.blood` | 8 | `monad_parallel_tests.blood` | 13 |
| `mpt_tests.blood` | 9 | `monad_pages_tests.blood` | 18 |
| `wasm/wasm_tests.blood` | 1 | `bls_precompiles_tests.blood` | 9 |
| `cli/rpc_tests.blood` | 15 | `cli/block_tests.blood` | 5 |
| `wasm/json_tests.blood` | 16 | `eip7702_tests.blood` | 12 |
| `reserve_balance_tests.blood` | 8 | `staking_tests.blood` | 10 |
| `cli/calltree_tests.blood` | 15 | `cli/serve_tests.blood` | 17 |
| `cli/audit_tests.blood` | 6 | `cli/par_tests.blood` | 11 |
| `fuzz_fixes_tests.blood` | 2 | `balance_check_tests.blood` | 4 |
| `bloodwork_tests.blood` | 30 | `cli/bloodwork_cmd_tests.blood` | 10 |
| `cli/live_tests.blood` | 11 | `historical_tests.blood` | 9 |

## 3. Hard Invariants

- Core `caps: []`, zero FFI, zero floats (no C in the engine or Wasm module); Cancun/Constantinople/Frontier behaviour must
  stay regression-green (63 inherited tests + 61/61 VMTests). CLI-side deps (HTTP server, tasks) stay in `cli/`, never core.
- 0-import WASM: do not introduce imports/host calls into `wasm/` builds; `WebAssembly.Module.imports(mod) === []`.
- `blood lint` at 0 findings; keep `bench_*` in `bench_tests.blood`.
- **Historical specs must stay gated per the monad-revm schedule and `MonadTen` must stay byte-identical**:
  - `MonadEight` (Prague; mainnet `1_763_649_000` = 2025-11-20 14:30 UTC): quadratic memory; per-slot EIP-2200/3529
    `SSTORE` with 8,100 cold; MODEXP EIP-2565; `CLZ` inactive (`NotActivated`); no `0x1001` (absent, not warm);
    init-selfdestruct reserve exemption off.
  - `MonadNine` (Osaka; mainnet `1_773_930_600` = 2026-03-19 14:30 UTC): MIP-3 linear memory + 8 MiB cap; `CLZ`;
    MODEXP EIP-7823/7883; `0x1001` present/warm; init-selfdestruct exemption on; storage still per-slot.
  - `MonadTen` (Osaka; mainnet `1_788_359_400` = 2026-09-02 14:30 UTC): MIP-8 pages only — the difference vs `MonadNine`.
  - `monad_spec_for_timestamp` / `spec_for_block_timestamp` mirror monad-revm `from_mainnet_timestamp`; `cyte audit` and
    `cyte block`, `trace`, `pages`, `par`, transaction scans and deep live replays auto-select. Pre-MonadEight is not implemented.
- `SpecId.has_cancun()` is true for all Monad variants; branch on `has_monad()` / `has_monad_nine()` / `has_monad_ten()` /
  feature predicates (`has_mip3_memory`, `has_mip4_reserve`, `has_mip8_pages`, `has_clz`, …).
- Page state and warmth are per `(address, page)` on MonadTen and must roll back on `REVERT` and exceptional child halt
  (values, warmth, `written`, `net`, `high`); shared on successful child calls. Pre-Ten warmth is per exact slot (incl.
  access lists).
- Charge-on-limit settlement: no unused-gas refund, beneficiary paid on the gas limit, reported `gas_used` = execution gas;
  refund counter zeroed for all Monad specs.
- Monad tx-validity balance: reject only `balance < gas_limit * effective_gas_price`; never add `tx.value` or
  `max_fee_per_gas` to the Monad check; Ethereum specs keep the stricter rule.
- EIP-7702: delegated calls to Ethereum precompiles = empty success (all child gas returned); delegated calls to Monad
  native precompiles `0x1000`/`0x1001` = rejected (flag 0, forwarded gas consumed). Anvil is the divergent oracle here.
- `SELFDESTRUCT` cold beneficiary on Monad costs `MONAD_GAS_COLD_ACCOUNT_ACCESS` (10,100), not 2,600.
- CLI RPC access only through system curl in `cli/rpc.blood` (`curl.exe` on Windows, `/usr/bin/curl` on Mac). The core has no net capability. `trace`/`block`/`pages`/
  `audit`/`bloodwork` compare status + logs against receipts (Monad receipt `gasUsed == gasLimit`), and report mismatches —
  never hide them. `serve` binds 127.0.0.1 only; its live JSON must equal CLI `--json` + `_meta`.
- **Bloodwork core `caps: []` pure**: 14 static + 1 dynamic (trace) rule; severities Bleed/Warn/Info; score
  `max(0, 100 − 15·bleed − 5·warn − 1·info)`; schema-1 JSON (`tool:"bloodwork"`, findings sorted by severity rank then id,
  counts/score/summary recomputed from findings); no capabilities/FFI/floats; CLI exit 0 no Bleed / 1 Bleed or replay
  mismatch or fetch error / 2 usage.
- **Live ingestor uses batched RPC and must never crash the loop**: head poll is one 2-call batch
  (`eth_getBlockByNumber("latest", true)` + `eth_getBlockReceipts("latest")`), catch-up batches ≤10 blocks, deep fetch is
  one 3-call batch (`fetch_block_replay_batched`); poll-failure backoff 350 → 750 → 1500 → 3000 ms (logs at attempt 1 and
  every 10th) without skipping blocks; deep skipped when fallback was used / iteration ≥1.5 s / no new block and never on
  consecutive iterations; deep failures set `deep: null` (+ optional `deep_error`) and never stop ingest; integer math only,
  no floats.
- **Live feed contract** (`feed.json`, schema 1): top-level keys exactly `schema, generated_at_ms, rpc, head, blocks,
  deep_blocks, stats`; LiveBlock keys `number, hash, timestamp, ingested_at_ms, tx_count, gas_used, gas_limit,
  utilization_pct_x10, base_fee_wei, burnt_fee_wei, tx_types, log_count, decoded_log_count, events, selectors, contracts,
  transfers, txs, deep` (+ optional `deep_error`); `txs[]` in tx-index order, ≤64 entries (first 64; `tx_count` stays full),
  keys `hash, from, to, value, type, selector, selector_name, status, gas_used, logs`; `utilization_pct_x10 =
  gas_used * 1000 / gas_limit` (tenths of a percent); `page_gas_pct_x10 = page_gas * 1000 / gas_used`;
  `parallelism_x100 = analyzed_txs * 100 / critical_path`; `tps_x10 = sum_tx * 10000 / span_ms`; `gas_per_s =
  sum_gas * 1000 / span_ms` over the last ≤20 blocks; `deep_blocks` derived from the ring (deep != null, newest first,
  max 24); system txs skipped in deep.
- **`/api/live*` contract**: `GET /api/live` → feed + `_meta{command,source,age_ms,stale,binary}` (404
  `{"ok":false,"error":"live feed not running"}` when absent; 500 unreadable); `/api/live/blocks?limit=N` default 20,
  1..40 (400 non-integer / out of range), 404 when missing; `/api/live/status` always 200
  `{running, age_ms, stale, head, rpc, blocks, generated_at_ms}` (zeros / false / true-stale when missing). Node
  `serve.mjs` mirrors the same shapes (file proxy, no ingestor spawn); `--live-dir` override in both.
- **`/api/bloodwork` modes**: mutually exclusive `code` (static, exact `bloodwork_json` report JSON), `tx` (report +
  `_meta{mode:"tx",replay_match,gas_used,receipt_gas_used,exit_code,…}`), `address` (report +
  `_meta{mode:"address",code_bytes,…}`); optional `spec` default monad; optional `rpc` for live modes; missing/multiple
  mode → 400 `{"ok":false,"error":…}`.
- **Par apply-recorded commit must keep strict equivalence** (`states_equal` final state + full per-tx result: outcome/
  reason/output/gas_used/gas_refunded/gas_remaining/tx_invalid/created_address/logs/trace length) and report
  `serial_equivalent`; workers run `transact_recording(commit=true)` on private scratch and return semantic deltas
  (balances/nonces/exists/code, storage cells pre/post incl. deletes, selfdestruct victims); commit applies deltas in block
  order unless a read was dirtied → serial re-execution; default workers `min(4, Tasks.width())`; `parallel_ms` is exposed
  wait under pipelining (not comparable to the old barrier table); `analyze_parallel` and `cyte par` must keep
  `serial_equivalent` verified and report phases honestly (conflict-wave ratios are upper bounds; `advise_pages` estimates
  are upper bounds).
- When a test count or artifact changes, update the corresponding docs, hashes and claim lists together. Distinguish the bundled profile-guided build from earlier size-optimized builds. Preserve historical measurements as snapshots.

## 4. Known gaps

- The replay commands select Monad Eight, Nine or Ten from the block timestamp. Earlier revisions are unsupported. MIP-8 maps for pre-Ten blocks are projections.
- Staking precompile `0x1000` is **reads only** (10 selectors); no staking writes, syscalls or block rewards.
- In the 98-transaction workload, 84 transactions re-execute. Check serial and parallel medians for each build before making performance claims.
- `cyte serve` is a single-threaded poll loop (a live replay blocks other requests ~1–4 s); `%2F` in paths → 400.
  `--live` child runs in the same console group (Ctrl+C / closing console terminates both; a forced `TerminateProcess` of
  only the parent can leave the child).
- `cyte live` is polling via public RPC batch (**no websockets**); public RPC endpoints are shared and rate-limited/throttled
  in bursts (`rpc2`/`monadinfra`/`rpc1` occasionally 429 or slow) — fallback + backoff keeps the feed alive but lag spikes
  occur and deep entries can carry `deep_error`; header timestamps are whole seconds (rates/windows use local
  `ingested_at_ms`); `utilization_pct_x10` is tenths of a percent; `deep_blocks` only shows deep blocks still in the
  40-block ring; Node fallback proxies `/api/live*` but does not spawn the ingestor.
- EIP-7702 / reserve-balance edge cases partly verified against spec/revm/OCaml rather than a live oracle (`anvil --network
  monad` does not enforce reserve balance and diverges on 7702-delegated native precompiles); block-level prior
  sender/authority history is not modelled in `Evm`'s API.
- Bloodwork rules are static heuristics / upper bounds: opcode-presence flags, straight-line abstract stack only
  (constants across blocks missed; runtime keys/calldata not tracked), CBOR metadata trim heuristic, unreachable code
  scanned, no source/ABI/storage-layout/control-flow knowledge; dynamic finding inherits `ContractAdvice`'s upper-bound
  caveat (≥10% of storage gas threshold).
- No archive state, no Monad page-trie state roots (`mpt.blood` is Ethereum MPT); block-level rules (base-fee controller,
  headers, trie/page commitments, staking syscalls, block rewards) out of scope.
- No signing / wallet / broadcast; RPC paths are read-only (`trace`, `block`, `pages`, `par`, `audit`, `live`,
  `bloodwork --tx/--address`). System txs skipped in block replay and live deep replay.
- Fuzz campaign covers core opcodes, CALL family, CREATE/CREATE2/collision, precompiles `0x01–0x11`/`0x0100`/`0x1001`,
  LOG0–4 and EIP-7702 (1,500 cases; 1,494 MATCH, 0 engine mismatches, 6 known oracle divergences); not exhaustive.
- EEST fixtures not bundled (16,847/16,847 Cancun inherited); VMTests 61/61 run in-tree.
- There is no head-to-head runtime benchmark against monad-revm or revm. The in-process CLI benchmark uses Cancun.
- Website / public hosting is not included yet (local dashboard + local Blood API only, 127.0.0.1).
- "All Blood" exceptions include CLI HTTPS via system curl and the Swift Mac window. `cyte serve` uses the pure-Blood `http` package.
  The demo and dashboard use HTML, CSS and JavaScript. Windows: native link output and `blood lint` fail under paths containing spaces.
  Unaudited pre-alpha Blood — simulation/education/tooling only, never custody.
