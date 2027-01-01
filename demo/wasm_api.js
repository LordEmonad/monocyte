// Monocyte offline demo — zero-import WASM loader + JSON simulation runner.
// Classic script: works from file:// in the browser and via require() in Node tests.
// Expects monocyte.wasm.js to have set globalThis.MONOCYTE_WASM = { base64, bytes, sha256, ... }.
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
    if (typeof TextDecoder !== "undefined") return new TextDecoder("utf-8").decode(bytes);
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("utf8");
  }

  // Wraps one instantiated monocyte.wasm module. Allocates the request / response buffers once
  // (blood_alloc(size, align) returns a byte offset in wasm memory); grows them only if needed.
  function Runner(wasmBytes, options) {
    var opts = options || {};
    this.module = new WebAssembly.Module(wasmBytes);
    this.imports = WebAssembly.Module.imports(this.module).map(function (i) { return i.module + "." + i.name; });
    if (this.imports.length !== 0) {
      throw new Error("monocyte.wasm must have zero imports, got: " + this.imports.join(", "));
    }
    this.exportsList = WebAssembly.Module.exports(this.module).map(function (e) { return e.name; });
    this.instance = new WebAssembly.Instance(this.module, {});
    this.exports = this.instance.exports;
    this.reqCap = opts.reqCap || (1 << 20);   // 1 MiB request buffer
    this.outCap = opts.outCap || (4 << 20);   // 4 MiB response buffer
    this.reqPtr = this.exports.blood_alloc(this.reqCap, 8);
    this.outPtr = this.exports.blood_alloc(this.outCap, 8);
    this.lenPtr = this.exports.blood_alloc(8, 8);
    if (!this.reqPtr || !this.outPtr || !this.lenPtr) throw new Error("wasm buffer allocation failed");
  }

  Runner.prototype.memoryBytes = function () {
    return new Uint8Array(this.exports.memory.buffer);
  };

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

  // Calls any JSON export (req_ptr, req_len, out_ptr, out_cap, out_len_ptr) -> status.
  Runner.prototype.callJsonExport = function (exportName, reqBytes, outPtr, outCap) {
    var fn = this.exports[exportName];
    if (typeof fn !== "function") throw new Error("wasm export missing: " + exportName);
    this.memoryBytes().set(reqBytes, this.reqPtr);
    var status = fn(this.reqPtr, reqBytes.length, outPtr, outCap, this.lenPtr);
    var outLen = new DataView(this.exports.memory.buffer).getUint32(this.lenPtr, true);
    return { status: status, outLen: outLen };
  };

  // Calls monad_simulate_json(req_ptr, req_len, out_ptr, out_cap, out_len_ptr) -> status.
  Runner.prototype.callRaw = function (reqBytes, outPtr, outCap) {
    return this.callJsonExport("monad_simulate_json", reqBytes, outPtr, outCap);
  };

  Runner.prototype.hasExport = function (exportName) {
    return typeof this.exports[exportName] === "function";
  };

  // Shared managed-buffer JSON call: grows request/response buffers and retries on truncation.
  // Returns { status, outLen, truncated, text, json, parseError }.
  Runner.prototype.jsonText = function (exportName, text) {
    var reqBytes = utf8Encode(text);
    this.ensureReq(reqBytes.length);
    var res = null;
    var attempts = 0;
    while (attempts < 4) {
      res = this.callJsonExport(exportName, reqBytes, this.outPtr, this.outCap);
      if (res.outLen <= this.outCap) break;
      this.ensureOut(res.outLen);
      attempts += 1;
    }
    var truncated = res.outLen > this.outCap;
    var copyLen = Math.min(res.outLen, this.outCap);
    var outText = utf8Decode(this.memoryBytes().slice(this.outPtr, this.outPtr + copyLen));
    var json = null;
    var parseError = null;
    try {
      json = JSON.parse(outText);
    } catch (e) {
      parseError = String(e);
    }
    return { status: res.status, outLen: res.outLen, truncated: truncated, text: outText, json: json, parseError: parseError };
  };

  // Runs request JSON text through monad_simulate_json using the managed buffers.
  Runner.prototype.simulateText = function (text) {
    return this.jsonText("monad_simulate_json", text);
  };

  // Bloodwork static scan (monad_bloodwork_json): request { spec, code } -> schema-1 report JSON.
  Runner.prototype.bloodworkText = function (text) {
    return this.jsonText("monad_bloodwork_json", text);
  };

  Runner.prototype.bloodwork = function (reqObj) {
    return this.bloodworkText(JSON.stringify(reqObj));
  };

  // Runs one-off raw JSON text through any export with a caller-chosen output capacity
  // (for truncation tests). Returns { status, outLen, cap, truncated, text, bytes }.
  Runner.prototype.jsonRaw = function (exportName, text, outCap) {
    var reqBytes = utf8Encode(text);
    this.ensureReq(reqBytes.length);
    var outPtr = this.exports.blood_alloc(outCap, 8);
    var res = this.callJsonExport(exportName, reqBytes, outPtr, outCap);
    var copyLen = Math.min(res.outLen, outCap);
    var bytes = this.memoryBytes().slice(outPtr, outPtr + copyLen);
    return {
      status: res.status,
      outLen: res.outLen,
      cap: outCap,
      truncated: res.outLen > outCap,
      text: utf8Decode(bytes),
      bytes: Array.from(bytes)
    };
  };

  // Runs request JSON text with a caller-chosen one-off output buffer capacity (for truncation tests).
  // Returns { status, outLen, cap, truncated, text, bytes }.
  Runner.prototype.simulateRaw = function (text, outCap) {
    return this.jsonRaw("monad_simulate_json", text, outCap);
  };

  Runner.prototype.bloodworkRaw = function (text, outCap) {
    return this.jsonRaw("monad_bloodwork_json", text, outCap);
  };

  // Runs a request object; returns the same shape as simulateText().
  Runner.prototype.simulate = function (reqObj) {
    return this.simulateText(JSON.stringify(reqObj));
  };

  function getMeta() {
    var meta = root.MONOCYTE_WASM;
    if (!meta || !meta.base64) {
      throw new Error("monocyte.wasm.js is not loaded (globalThis.MONOCYTE_WASM.base64 missing)");
    }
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
    getMeta: getMeta
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.MonocyteWasm = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
