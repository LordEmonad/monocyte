// Monocyte offline demo — presets and request builder.
// Classic script (no ES modules) so index.html works when opened directly from disk (file://).
// Also exports via module.exports so Node tests can reuse the exact same requests.
(function (root) {
  "use strict";

  var DEFAULT_GAS = 1000000;

  var FROM = "0x00000000000000000000000000000000000000aa";
  var TO = "0x0000000000000000000000000000000000000042";
  var BOB = "0x00000000000000000000000000000000000000bb";
  var ONE_ETH = "0xde0b6b3a7640000"; // 1e18 wei

  var PRESETS = [
    {
      id: "sload-cold",
      title: "SLOAD: one cold slot",
      note: "First touch of a storage slot. Monad warms a whole 128-slot page (8,100 for the first slot); Ethereum warms one slot at a time (2,100).",
      code: "0x600054",
      gas: 100000,
      expect: {
        monad: { status: "success", gas: 8103 },
        cancun: { status: "success", gas: 2103 }
      }
    },
    {
      id: "sload-pages",
      title: "SLOAD: same page vs new page",
      note: "SLOAD slots 0, 1 and 200. Slots 0 and 1 share Monad page 0 (8,100 + 100); slot 200 is page 1 (8,100). Ethereum pays per slot: 2,100 × 3.",
      code: "0x600054506001545060c85450",
      gas: 100000,
      expect: {
        monad: { status: "success", gas: 16315 },
        cancun: { status: "success", gas: 6315 }
      }
    },
    {
      id: "sstore-seq",
      title: "SSTORE: fresh slot, then next fresh slot in the same page (27,900 → 17,100)",
      note: "First fresh slot pays 100 + 8,000 page load + 2,800 page write + 17,000 growth (27,900). The second fresh slot hits the already-written page: only 17,100. Monad total 45,012; Ethereum pays 22,100 per cold fresh slot.",
      code: "0x60016000556002600155",
      gas: 100000,
      expect: {
        monad: { status: "success", gas: 45012 },
        cancun: { status: "success", gas: 44212 }
      }
    },
    {
      id: "sstore-overwrite",
      title: "SSTORE: overwrite preseeded slot (10,900)",
      note: "Slot 0 is preseeded to 0x2a and overwritten with 7: 100 + 8,000 page load + 2,800 page write (10,900, no growth charge). Ethereum charges 2,100 cold + 2,900 dirty write.",
      code: "0x6007600055",
      gas: 100000,
      storage: { "0x0": "0x2a" },
      expect: {
        monad: { status: "success", gas: 10906 },
        cancun: { status: "success", gas: 5006 }
      }
    },
    {
      id: "clz",
      title: "CLZ (0x1E)",
      note: "EIP-7939 count-leading-zeros: CLZ(1) = 255, returned as a 32-byte word. 5 gas on Monad (20 total); 0x1E is an invalid opcode on Cancun.",
      code: "0x60011e60005260206000f3",
      gas: 100000,
      expect: {
        monad: { status: "success", gas: 20, output: "0x00000000000000000000000000000000000000000000000000000000000000ff" },
        cancun: { status: "halt", halt_reason: "InvalidOpcode", gas: 100000, output: "0x" }
      }
    },
    {
      id: "memory-256",
      title: "Memory: 256 words (linear) vs Ethereum",
      note: "MSTORE reaching 8,192 bytes (256 words). Monad charges a linear floor(words / 2) = 128 expansion gas (137 total); Ethereum's quadratic formula charges 896 (905 total).",
      code: "0x6001611fe052",
      gas: 100000,
      expect: {
        monad: { status: "success", gas: 137 },
        cancun: { status: "success", gas: 905 }
      }
    },
    {
      id: "keccak-arith",
      title: "Keccak/arith sanity",
      note: "Store 0x2a, hash the 32-byte word with KECCAK256, return the hash. Same digest on both specs; Monad skips Ethereum's 3 gas charge for the first memory word.",
      code: "0x602a600052602060002060005260206000f3",
      gas: 100000,
      expect: {
        monad: { status: "success", gas: 63, output: "0xbeced09521047d05b8960b7e7bcc1d1292cf3e4b2a6b63f48335cbde5f7545d2" },
        cancun: { status: "success", gas: 66, output: "0xbeced09521047d05b8960b7e7bcc1d1292cf3e4b2a6b63f48335cbde5f7545d2" }
      }
    },
    {
      id: "tx-sstore",
      title: "Tx mode: two SSTOREs + 21,000 intrinsic gas",
      note: "Runs a full transaction (Evm.transact): 21,000 intrinsic + 45,012 execution = 66,012 on Monad; 21,000 + 44,212 = 65,212 on Cancun.",
      code: "0x60016000556002600155",
      gas: 100000,
      accounts: [{ address: FROM, balance: ONE_ETH }],
      tx: { from: FROM, to: TO, gas: 100000, gasPrice: "0x0" },
      expect: {
        monad: { status: "success", gas: 66012 },
        cancun: { status: "success", gas: 65212 }
      }
    },
    {
      id: "tx-transfer",
      title: "Tx mode: value transfer (21,000 gas)",
      note: "A plain 0x10 wei transfer from a funded account: 21,000 intrinsic gas, no code, success on both specs.",
      gas: 21000,
      accounts: [
        { address: FROM, balance: ONE_ETH },
        { address: BOB, balance: "0x0" }
      ],
      tx: { from: FROM, to: BOB, value: "0x10", gas: 21000, gasPrice: "0x0" },
      expect: {
        monad: { status: "success", gas: 21000 },
        cancun: { status: "success", gas: 21000 }
      }
    }
  ];

  // Builds the JSON request object for the given preset (or any partial spec) and spec id.
  function buildRequest(preset, spec, trace) {
    var req = { spec: spec || "monad", gas: preset.gas || DEFAULT_GAS };
    if (preset.code) req.code = preset.code;
    if (preset.calldata) req.calldata = preset.calldata;
    if (preset.storage && Object.keys(preset.storage).length > 0) req.storage = preset.storage;
    if (preset.accounts && preset.accounts.length > 0) req.accounts = preset.accounts;
    if (preset.tx) req.tx = preset.tx;
    if (trace) req.trace = true;
    return req;
  }

  function presetById(id) {
    for (var i = 0; i < PRESETS.length; i++) {
      if (PRESETS[i].id === id) return PRESETS[i];
    }
    return null;
  }

  var api = { PRESETS: PRESETS, DEFAULT_GAS: DEFAULT_GAS, buildRequest: buildRequest, presetById: presetById };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.MonocytePresets = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
