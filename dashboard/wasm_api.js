// Monocyte Dashboard — zero-import WASM loader + JSON simulation runner for the Lab tab.
// Classic script: works over http://127.0.0.1:8756 and via require() in Node tests.
// Expects wasm_embed.js to have set globalThis.MONOCYTE_WASM = { base64, bytes, sha256, imports, exports }.
// Calls monad_simulate_json(req_ptr, req_len, out_ptr, out_cap, out_len_ptr) -> status with
// managed buffers (blood_alloc) and automatic grow + retry when a response is truncated.
(function (root) {
  "use strict";

  function decodeBase64(b64) {
    if (typeof Buffer !== "undefined" && typeof Buffer.from === "function") {
      var buf = Buffer.from(b64, "base64");
      return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    }
    if (typeof atob !== "function") throw new Error("no base64 decoder available");
    var bin = atob(b64);
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function utf8Encode(str) {
    if (typeof TextEncoder !== "undefined") return new TextEncoder().encode(str);
    var b = Buffer.from(str, "utf8");
    return new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
  }

  function utf8Decode(bytes) {
    if (typeof TextDecoder !== "undefined") return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("utf8");
  }

  function Runner(wasmBytes, options) {
    var opts = options || {};
    this.module = new WebAssembly.Module(wasmBytes);
    this.imports = WebAssembly.Module.imports(this.module).map(function (i) { return i.module + "." + i.name; });
    if (this.imports.length !== 0) throw new Error("monocyte.wasm must have zero imports, got: " + this.imports.join(", "));
    this.exportsList = WebAssembly.Module.exports(this.module).map(function (e) { return e.name; });
    this.hasSimulate = this.exportsList.indexOf("monad_simulate_json") !== -1;
    this.hasBloodwork = this.exportsList.indexOf("monad_bloodwork_json") !== -1;
    this.instance = new WebAssembly.Instance(this.module, {});
    this.exports = this.instance.exports;
    this.reqCap = opts.reqCap || (1 << 20);   // 1 MiB request buffer
    this.outCap = opts.outCap || (4 << 20);   // 4 MiB response buffer
    this.reqPtr = this.exports.blood_alloc(this.reqCap, 8);
    this.outPtr = this.exports.blood_alloc(this.outCap, 8);
    this.lenPtr = this.exports.blood_alloc(8, 8);
    if (!this.reqPtr || !this.outPtr || !this.lenPtr) throw new Error("wasm buffer allocation failed");
  }

  Runner.prototype.memoryBytes = function () { return new Uint8Array(this.exports.memory.buffer); };

  Runner.prototype.ensureReq = function (n) {
    if (n > this.reqCap) {
      this.reqCap = Math.ceil(n * 1.5) + 1024;
      this.reqPtr = this.exports.blood_alloc(this.reqCap, 8);
    }
  };

  Runner.prototype.ensureOut = function (n) {
    if (n > this.outCap) {
      this.outCap = Math.ceil(n * 1.25) + 4096;
      this.outPtr = this.exports.blood_alloc(this.outCap, 8);
    }
  };

  // Calls any export with the shared ASCIIZ-free JSON ABI: fn(req_ptr, req_len, out_ptr, out_cap, out_len_ptr) -> status.
  Runner.prototype.callExport = function (name, reqBytes, outPtr, outCap) {
    var fn = this.exports[name];
    if (typeof fn !== "function") throw new Error("wasm export '" + name + "' is missing in this build");
    this.memoryBytes().set(reqBytes, this.reqPtr);
    var status = fn(this.reqPtr, reqBytes.length, outPtr, outCap, this.lenPtr);
    // Re-read the DataView after the call: wasm memory may have grown (detached buffer).
    var outLen = new DataView(this.exports.memory.buffer).getUint32(this.lenPtr, true);
    return { status: status, outLen: outLen };
  };
  Runner.prototype.callRaw = function (reqBytes, outPtr, outCap) {
    return this.callExport("monad_simulate_json", reqBytes, outPtr, outCap);
  };

  // Runs request JSON text against an export with managed buffers (grows + retries on truncation).
  Runner.prototype.invokeText = function (name, text) {
    var reqBytes = utf8Encode(String(text));
    this.ensureReq(reqBytes.length);
    var res = null;
    var attempts = 0;
    while (attempts < 6) {
      res = this.callExport(name, reqBytes, this.outPtr, this.outCap);
      if (res.outLen <= this.outCap) break;
      this.ensureOut(res.outLen);
      attempts += 1;
    }
    var truncated = res.outLen > this.outCap;
    var copyLen = Math.min(res.outLen, this.outCap);
    var outText = utf8Decode(this.memoryBytes().slice(this.outPtr, this.outPtr + copyLen));
    var json = null;
    var parseError = null;
    try { json = JSON.parse(outText); } catch (e) { parseError = String(e); }
    return { status: res.status, outLen: res.outLen, truncated: truncated, text: outText, json: json, parseError: parseError };
  };

  // monad_simulate_json — request JSON text → { status, outLen, truncated, text, json, parseError }.
  Runner.prototype.simulateText = function (text) { return this.invokeText("monad_simulate_json", text); };
  Runner.prototype.simulate = function (reqObj) { return this.simulateText(JSON.stringify(reqObj)); };

  // monad_bloodwork_json — { spec, code } → schema-1 Bloodwork report (status 0) or { ok:false, error } (status 3).
  Runner.prototype.bloodworkText = function (text) {
    if (!this.hasBloodwork) throw new Error("monad_bloodwork_json export is missing in this wasm build");
    return this.invokeText("monad_bloodwork_json", text);
  };
  Runner.prototype.bloodwork = function (reqObj) { return this.bloodworkText(JSON.stringify(reqObj)); };

  // True when the embedded wasm metadata advertises an export (no compilation needed).
  function hasExport(name, meta) {
    var m = meta || root.MONOCYTE_WASM;
    return !!(m && Array.isArray(m.exports) && m.exports.indexOf(name) !== -1);
  }

  function getMeta() {
    var meta = root.MONOCYTE_WASM;
    if (!meta || !meta.base64) throw new Error("wasm_embed.js is not loaded (globalThis.MONOCYTE_WASM.base64 missing)");
    return meta;
  }

  function createRunner(options) {
    var meta = getMeta();
    var runner = new Runner(decodeBase64(meta.base64), options);
    runner.meta = meta;
    return runner;
  }

  var api = {
    Runner: Runner,
    createRunner: createRunner,
    decodeBase64: decodeBase64,
    utf8Encode: utf8Encode,
    utf8Decode: utf8Decode,
    getMeta: getMeta,
    hasExport: hasExport
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.MonocyteWasm = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
