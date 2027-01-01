# Monocyte offline demo

**Open [`index.html`](index.html) directly in a browser (double-click).** No server, no network, no fetch —
the compiled `monocyte.wasm` is embedded as base64 in `monocyte.wasm.js` and every script is a classic
`<script src>` so the page works from `file://`.

> Pre-alpha research software. Simulation only, not audited. Never use for consensus or production funds.

## What it does

- Runs the real `monocyte.wasm` (0 imports, Monad-exact `MONAD_TEN` EVM in pure Blood) in your browser.
- Preset experiments with one click, editable fields for arbitrary bytecode / calldata / gas / storage /
  accounts / tx, a `Monad ↔ Cancun` spec switch, a **Compare Monad vs Cancun** side-by-side mode with gas
  delta, and an optional opcode step trace (first 500 rows shown + total count).
- **Bloodwork panel** — runs Monocyte's pure-Blood contract scanner on the current bytecode via
  `monad_bloodwork_json` (score 0–100, `BLEED` / `WARN` / `INFO` findings), fully offline in the tab.
- Presets:
  1. `SLOAD: one cold slot` — 8,103 vs 2,103
  2. `SLOAD: same page vs new page` — 16,315 vs 6,315
  3. `SSTORE: fresh slot, then next fresh slot in the same page (27,900 → 17,100)` — 45,012 vs 44,212
  4. `SSTORE: overwrite preseeded slot (10,900)` — 10,906 vs 5,006 (slot 0 preseeded to `0x2a`)
  5. `CLZ (0x1E)` — Monad success (20 gas), Cancun halt `InvalidOpcode`
  6. `Memory: 256 words (linear) vs Ethereum` — 137 vs 905
  7. `Keccak/arith sanity` — 63 vs 66, same digest
  8. `Tx mode: two SSTOREs + 21,000 intrinsic gas` — 66,012 vs 65,212
  9. `Tx mode: value transfer (21,000 gas)`

## Files

| File | Purpose |
| --- | --- |
| `index.html` | Page shell + styles (inline CSS, classic script tags). |
| `app.js` | UI controller: presets, form validation, rendering result cards / compare bar / trace table. |
| `presets.js` | Preset definitions, expected gas numbers, `buildRequest(preset, spec, trace)`. Shared with Node tests. |
| `wasm_api.js` | Base64 → wasm instantiation, buffer management, `Runner.simulate(req)` / `Runner.bloodwork(req)`. Shared with Node tests. |
| `monocyte.wasm.js` | **Generated** by `build_demo.mjs`: base64 wasm + byte size + sha256 + exports. |
| `build_demo.mjs` | Node script: verifies the wasm (zero imports, `monad_simulate_json` + `monad_bloodwork_json` exports) and rewrites `monocyte.wasm.js`. |
| `test_wasm.mjs` | Node test: loads the embedded wasm exactly like the page and asserts every preset, Bloodwork checks (`monad_bloodwork_json`) + API edge cases. |
| `test_wasm.mjs` | Node test: loads the embedded wasm exactly like the page and asserts every preset + API edge case. |

## Rebuilding

Follow the [source build guide](../docs/build.md#wasm). The same decoded Wasm bytes supply this demo and the dashboard.

## WASM exports (ABI)

`monocyte.wasm` has **zero imports** and exports `memory`, `blood_alloc(size, align)`, `blood_free`,
`__wasm_call_ctors`, `__blood_last_trap_ptr` plus:

| Export | Signature (wasm) |
| --- | --- |
| `evm_run_cancun_fib(n: u64) -> u64` | `(i64) -> i64` |
| `evm_run_monad_fib(n: u64) -> u64` | `(i64) -> i64` |
| `evm_exec_bytecode(code, calldata, gas_limit, mut out_buf, mut gas_used, mut out_len) -> u32` | `(i32,i32, i32,i32, i64, i32,i32, i32, i32) -> i32` |
| `monad_exec_bytecode(...)` | same as above |
| `monad_simulate_json(req_json, mut out_json, mut out_len) -> u32` | `(i32,i32, i32,i32, i32) -> i32` |
| `monad_bloodwork_json(req_json, mut out_json, mut out_len) -> u32` | `(i32,i32, i32,i32, i32) -> i32` |

`monad_simulate_json(req_ptr, req_len, out_ptr, out_cap, out_len_ptr)`:

- Writes the response JSON into `out_json` (truncated to `out_cap`), always stores the **full** response
  byte length at `out_len_ptr` (`u32` LE). If `out_len > out_cap`, the JSON was truncated — retry with a
  larger buffer (or read a prefix).
- Return code: `0` = a simulation result JSON was produced (inspect `status`; this includes reverts and
  halts), `3` = invalid request / unparseable JSON (`{"ok":false,"error":"…"}`).
- `wasm_api.js` allocates 1 MiB request / 4 MiB response buffers once, reuses them, and grows + retries
  transparently if a response does not fit.

`monad_bloodwork_json(req_ptr, req_len, out_ptr, out_cap, out_len_ptr)`:

- Request: `{"spec":"monad"|"cancun"|"constantinople"|"frontier","code":"0x…"}` (`spec` optional → `monad`;
  `code` required hex, `"0x"` = empty code).
- Response: the Bloodwork report JSON (`schema: 1`, `tool: "bloodwork"`, `summary`, `score` 0–100,
  `counts`, `findings[]`, `stats`) — see the [Bloodwork guide](../dashboard/README.md#bloodwork) and [rule definitions](../bloodwork.blood).
- Same truncation/buffer semantics and return codes as `monad_simulate_json` (`0` = report produced,
  `3` = invalid request → `{"ok":false,"error":"…"}`).

## JSON request schema (`monad_simulate_json`)

```jsonc
{
  "spec": "monad",            // "monad" (default; also monad-ten/monad_ten) | "cancun"
  "code": "0x…",              // bytecode to run (optional; default empty). Even-length hex, 0x optional.
  "calldata": "0x…",          // optional (default empty)
  "gas": 1000000,             // optional; default 1,000,000; capped at 30,000,000. Number or "0x…" / decimal string.
  "storage": {                // optional; pre-state storage of the target contract
    "0x0": "0x2a"             // slot => value; hex or decimal strings (or JSON numbers for values)
  },
  "accounts": [               // optional; pre-state accounts
    { "address": "0x<40 hex>", "balance": "0x…", "nonce": 0, "code": "0x…" }
  ],
  "tx": {                     // optional; when present -> full Evm.transact instead of raw frame execution
    "from": "0x…",            // default 0x00…00
    "to": "0x…",              // omit or null for contract creation (init code = tx.data ?? calldata)
    "value": "0x…",           // default 0 (hex or decimal, string or number)
    "gas": 100000,            // default = top-level "gas"; capped at 30,000,000
    "gasPrice": "0x…",        // default 0
    "nonce": 0,               // default 0 (must equal sender nonce in pre-state)
    "data": "0x…",            // optional; overrides top-level "calldata" as tx data
    "accessList": [ { "address": "0x…", "storageKeys": ["0x…"] } ],   // optional
    "maxPriorityFeePerGas": "0x…", "maxFeePerBlobGas": "0x…", "blobHashes": ["0x<32 bytes>"]  // optional
  },
  "trace": false              // optional; true also returns "steps" (opcode trace)
}
```

Modes:

- **Frame mode** (`tx` absent): mirrors `run_bytecode` — runs `code` at synthetic target
  `0x0000000000000000000000000000000000000042` (caller `0x…01`), **no** 21,000 intrinsic gas, no tx
  validation. `accounts` seeds balances/nonces/code (e.g. for `BALANCE`/`CALL`); `storage` seeds the
  target's slots; `code` replaces the target's code.
- **Transaction mode** (`tx` present): full `Evm.transact` — intrinsic gas (21,000 + calldata + access
  list), nonce/balance/fee/blob validation, value transfer, precompiles, coinbase settlement, Monad
  charge-on-limit rules. If top-level `code` is non-empty and `tx.to` is set, it is installed as the
  target's code (preserving the account's balance/nonce) before execution; otherwise the code from
  `accounts` is used. `storage` seeds `tx.to` (or the CREATE address when `to` is null).

## JSON response schema

Success / executed simulation (HTTP-style shape, no HTTP involved):

```jsonc
{
  "ok": true,
  "status": "success",        // "success" | "revert" | "halt"
  "halt_reason": "OutOfGas",  // only when status == "halt": plain HaltReason name (e.g. InvalidOpcode, InvalidTransaction, MemoryLimitOOG)
  "tx_invalid": true,         // only when Evm.transact rejected the tx before execution (status "halt", gas_used 0)
  "gas_used": 16315,          // decimal number
  "gas_refunded": 0,          // Cancun refund counter (capped); always 0 on Monad
  "output": "0x…",            // return data (revert data on "revert"; "0x" on halt)
  "logs": [                   // emitted logs (empty on revert/halt)
    { "address": "0x<40 hex>", "topics": ["0x<64 hex>"], "data": "0x…" }
  ],
  "steps": [                  // ONLY when "trace": true
    {
      "pc": 2, "op": "SLOAD", // mnemonic, or "0x1f" for unknown opcodes
      "gas_remaining": 99997, // gas left BEFORE executing this opcode
      "depth": 0, "stack_depth": 1, "mem_size": 0,
      "top": "0x<64 hex>"     // top of stack before execution, or null when stack is empty
    }
  ]
}
```

Invalid request (no simulation run; export returns `3`):

```json
{ "ok": false, "error": "invalid 'code' hex" }
```

Notes:

- `gas_used` on Monad tx mode is the execution gas actually consumed (`raw_used`, no unused-gas refund);
  Monad's charge-on-limit settlement is not mirrored in this number.
- With `trace: true`, every executed opcode is recorded. Long loops can generate millions of steps and
  exhaust WebAssembly memory — keep traces to short snippets (the page catches the trap and shows a hint).
- Request parsing is strict where it matters: addresses must be 20 bytes (40 hex chars), `code`/`calldata`
  must be even-length hex, storage/tx numbers accept `0x…` hex or decimal.
- Limits: no block-env overrides (default `BlockEnv`: gas limit 30M, basefee 0, chain id 1, coinbase 0),
  `storage` only seeds the target contract, unknown JSON fields are ignored.

## Testing

```powershell
node demo/test_wasm.mjs        # imports [], presets (Monad + Cancun), trace, logs, errors, truncation, Bloodwork
```

The test loads `monocyte.wasm.js` + `presets.js` + `wasm_api.js` exactly like `index.html`, checks the
embedded bytes against `../build/monocyte.wasm` when present (SHA-256), verifies the legacy exports are unchanged and the
Bloodwork export (`monad_bloodwork_json`) is present, and asserts the exact expected gas numbers for every
preset on both specs plus the Bloodwork checks (Bleed scan, CLZ on cancun, invalid requests, captured
report parity).
