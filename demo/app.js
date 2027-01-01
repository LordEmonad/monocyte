// Monocyte offline demo — page controller (classic script, no build step, no network).
(function () {
  "use strict";

  var MAX_TRACE_ROWS = 500;
  var presetsApi = window.MonocytePresets;
  var wasmApi = window.MonocyteWasm;
  var runner = null;
  var activeSpec = "monad";
  var activePresetId = null;

  function $(id) { return document.getElementById(id); }

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = String(text);
    return e;
  }

  function fmt(n) {
    return typeof n === "number" && isFinite(n) ? n.toLocaleString("en-US") : String(n);
  }

  function fmtBytes(n) {
    if (n < 1024) return n + " B";
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " KB";
    return (n / (1024 * 1024)).toFixed(2) + " MB";
  }

  function shortHex(hex) {
    if (!hex) return "—";
    if (hex.length <= 22) return hex;
    return hex.slice(0, 10) + "…" + hex.slice(-6);
  }

  function specLabel(spec) {
    return spec === "monad" ? "Monad" : "Cancun";
  }

  // ---------------------------------------------------------------------------
  // Request collection
  // ---------------------------------------------------------------------------

  function parseJsonField(id, label, kind) {
    var raw = $(id).value.trim();
    if (raw === "") return { ok: true, value: undefined };
    var parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (e) {
      return { ok: false, error: label + " is not valid JSON: " + e.message };
    }
    if (kind === "object" && (parsed === null || typeof parsed !== "object" || Array.isArray(parsed))) {
      return { ok: false, error: label + " must be a JSON object." };
    }
    if (kind === "array" && !Array.isArray(parsed)) {
      return { ok: false, error: label + " must be a JSON array." };
    }
    return { ok: true, value: parsed };
  }

  function collectBaseRequest() {
    var gasRaw = $("gas").value.trim();
    var gas = Number(gasRaw);
    if (gasRaw === "" || !isFinite(gas) || gas < 0 || Math.floor(gas) !== gas) {
      return { ok: false, error: "Gas limit must be a non-negative integer." };
    }
    var req = { gas: gas };
    var code = $("code").value.trim();
    if (code !== "") req.code = code;
    var calldata = $("calldata").value.trim();
    if (calldata !== "") req.calldata = calldata;

    var storage = parseJsonField("storage", "Storage pre-state", "object");
    if (!storage.ok) return storage;
    if (storage.value !== undefined) req.storage = storage.value;

    var accounts = parseJsonField("accounts", "Accounts", "array");
    if (!accounts.ok) return accounts;
    if (accounts.value !== undefined) req.accounts = accounts.value;

    var tx = parseJsonField("tx", "Tx", "object");
    if (!tx.ok) return tx;
    if (tx.value !== undefined) req.tx = tx.value;

    if ($("trace").checked) req.trace = true;
    return { ok: true, request: req };
  }

  // ---------------------------------------------------------------------------
  // Rendering: results
  // ---------------------------------------------------------------------------

  function stat(label, value, big) {
    var s = el("div", "stat" + (big ? " big" : ""));
    s.appendChild(el("span", "k", label));
    s.appendChild(el("span", "v", value));
    return s;
  }

  function buildTraceTable(steps) {
    var frag = document.createDocumentFragment();
    var wrap = el("div", "table-wrap");
    var table = el("table", "trace-table");
    var thead = document.createElement("thead");
    var hrow = document.createElement("tr");
    ["#", "pc", "op", "gas left", "depth", "stack", "mem B", "top"].forEach(function (h) {
      hrow.appendChild(el("th", "", h));
    });
    thead.appendChild(hrow);
    table.appendChild(thead);
    var tbody = document.createElement("tbody");
    var n = Math.min(steps.length, MAX_TRACE_ROWS);
    for (var i = 0; i < n; i++) {
      var s = steps[i];
      var tr = document.createElement("tr");
      tr.appendChild(el("td", "dim", i));
      tr.appendChild(el("td", "num", s.pc));
      var opCls = "op";
      if (s.op === "SLOAD" || s.op === "SSTORE") opCls += " hot";
      else if (s.op === "CLZ" || s.op === "KECCAK256") opCls += " acc";
      else if (s.op === "REVERT" || s.op === "INVALID") opCls += " bad";
      tr.appendChild(el("td", opCls, s.op));
      tr.appendChild(el("td", "num", fmt(s.gas_remaining)));
      tr.appendChild(el("td", "num", s.depth));
      tr.appendChild(el("td", "num", s.stack_depth));
      tr.appendChild(el("td", "num", fmt(s.mem_size)));
      var topTd = el("td", "top", shortHex(s.top));
      if (s.top) topTd.title = s.top;
      tr.appendChild(topTd);
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    wrap.appendChild(table);
    frag.appendChild(wrap);
    if (steps.length > MAX_TRACE_ROWS) {
      frag.appendChild(el("div", "table-foot", "Showing first " + fmt(MAX_TRACE_ROWS) + " of " + fmt(steps.length) + " steps."));
    }
    return frag;
  }

  function buildResultCard(entry, traceOn) {
    var spec = entry.spec;
    var out = entry.out;
    var j = out && out.json;
    var card = el("article", "result");
    card.setAttribute("data-spec", spec);

    var head = el("header", "result-head");
    var name = el("div", "spec-name");
    name.appendChild(el("span", "spec-dot " + spec));
    name.appendChild(document.createTextNode(specLabel(spec)));
    name.appendChild(el("small", "", spec === "monad" ? "MONAD_TEN" : "CANCUN"));
    head.appendChild(name);

    if (!j) {
      head.appendChild(el("span", "pill err", "error"));
      card.appendChild(head);
      var why = out && out.parseError ? out.parseError : "no JSON response";
      var extra = traceOn ? " If trace was on for a long-running loop, turn trace off: opcode traces can exhaust WebAssembly memory." : "";
      card.appendChild(el("div", "alert", "WASM call failed: " + why + "." + extra));
      return card;
    }

    if (!j.ok) {
      head.appendChild(el("span", "pill err", "invalid request"));
      card.appendChild(head);
      card.appendChild(el("div", "alert", j.error || "Invalid request."));
      return card;
    }

    var status = j.status;
    head.appendChild(el("span", "pill " + (status === "success" ? "ok" : status === "revert" ? "warn" : "halt"), status));
    card.appendChild(head);

    var stats = el("div", "stats");
    stats.appendChild(stat("gas used", fmt(j.gas_used), true));
    stats.appendChild(stat("gas refunded", fmt(j.gas_refunded || 0)));
    stats.appendChild(stat("output", ((j.output.length - 2) / 2) + " B"));
    stats.appendChild(stat("logs", String((j.logs || []).length)));
    if (traceOn && Array.isArray(j.steps)) stats.appendChild(stat("steps", fmt(j.steps.length)));
    card.appendChild(stats);

    if (status === "halt") {
      var hr = el("div", "kv");
      hr.appendChild(el("span", "k", "halt reason"));
      hr.appendChild(el("span", "v halt", j.halt_reason || "unknown"));
      card.appendChild(hr);
    }
    if (j.tx_invalid) {
      var ti = el("div", "kv");
      ti.appendChild(el("span", "k", "tx"));
      ti.appendChild(el("span", "v halt", "rejected before execution (InvalidTransaction)"));
      card.appendChild(ti);
    }
    if (out.truncated) card.appendChild(el("div", "alert", "Response truncated by the output buffer."));

    var outBlock = el("div", "block");
    outBlock.appendChild(el("div", "k", "output"));
    outBlock.appendChild(el("pre", "hex" + (j.output === "0x" ? " empty" : ""), j.output));
    card.appendChild(outBlock);

    if (j.logs && j.logs.length > 0) {
      var lb = el("div", "block");
      lb.appendChild(el("div", "k", "logs (" + j.logs.length + ")"));
      j.logs.forEach(function (log) {
        var item = el("div", "log");
        item.appendChild(el("div", "log-line", "address " + log.address));
        (log.topics || []).forEach(function (t, ti) {
          item.appendChild(el("div", "log-line", "topic" + ti + "  " + t));
        });
        item.appendChild(el("div", "log-line", "data    " + log.data));
        lb.appendChild(item);
      });
      card.appendChild(lb);
    }

    if (traceOn && Array.isArray(j.steps)) {
      var det = el("details", "block trace");
      det.open = j.steps.length > 0;
      det.appendChild(el("summary", "", "trace · " + fmt(j.steps.length) + (j.steps.length === 1 ? " step" : " steps")));
      if (j.steps.length === 0) {
        det.appendChild(el("div", "muted-note", "No opcodes executed (no code at the target)."));
      } else {
        det.appendChild(buildTraceTable(j.steps));
      }
      card.appendChild(det);
    }

    return card;
  }

  function buildCompareSummary(results) {
    var m = results[0];
    var c = results[1];
    var mj = m.out && m.out.json;
    var cj = c.out && c.out.json;
    var bar = el("div", "compare-bar");
    if (!mj || !cj || !mj.ok || !cj.ok) {
      bar.appendChild(el("span", "cmp-text", "Comparison unavailable — fix the request error below."));
      return bar;
    }
    var mDesc = mj.status === "success" ? fmt(mj.gas_used) + " gas" : mj.status + (mj.halt_reason ? " (" + mj.halt_reason + ")" : "") + " · " + fmt(mj.gas_used) + " gas";
    var cDesc = cj.status === "success" ? fmt(cj.gas_used) + " gas" : cj.status + (cj.halt_reason ? " (" + cj.halt_reason + ")" : "") + " · " + fmt(cj.gas_used) + " gas";
    var line = el("div", "cmp-line");
    line.appendChild(el("span", "cmp-tag monad", "Monad"));
    line.appendChild(el("span", "", mDesc));
    line.appendChild(el("span", "cmp-sep", "vs"));
    line.appendChild(el("span", "cmp-tag cancun", "Cancun"));
    line.appendChild(el("span", "", cDesc));
    bar.appendChild(line);

    if (mj.status === "success" && cj.status === "success" && cj.gas_used > 0) {
      var diff = mj.gas_used - cj.gas_used;
      var verdict = el("div", "cmp-verdict");
      if (diff === 0) {
        verdict.textContent = "Same gas on both specs.";
      } else if (diff > 0) {
        verdict.textContent = "Monad costs " + fmt(diff) + " more gas (" + (mj.gas_used / cj.gas_used).toFixed(2) + "× Cancun).";
      } else {
        verdict.textContent = "Monad is " + fmt(-diff) + " gas cheaper (" + (cj.gas_used / mj.gas_used).toFixed(2) + "× less than Cancun).";
      }
      bar.appendChild(verdict);
    }
    return bar;
  }

  function renderResults(results, traceOn) {
    var root = $("results");
    root.textContent = "";
    var compare = results.length > 1;
    if (compare) root.appendChild(buildCompareSummary(results));
    var grid = el("div", "result-grid" + (compare ? " compare" : ""));
    results.forEach(function (entry) {
      grid.appendChild(buildResultCard(entry, traceOn));
    });
    root.appendChild(grid);
  }

  function renderError(message) {
    var root = $("results");
    root.textContent = "";
    var card = el("article", "result");
    var head = el("header", "result-head");
    head.appendChild(el("div", "spec-name", "Simulation"));
    head.appendChild(el("span", "pill err", "error"));
    card.appendChild(head);
    card.appendChild(el("div", "alert", message));
    root.appendChild(card);
  }

  // ---------------------------------------------------------------------------
  // Bloodwork (static Monad-compatibility scan of the editor bytecode)
  // ---------------------------------------------------------------------------

  function bwPillClass(sev) {
    return sev === "bleed" ? "bleed" : sev === "warn" ? "warn" : "info";
  }

  function buildBwFinding(f) {
    var item = el("div", "bw-finding " + f.severity);
    var head = el("div", "bw-finding-head");
    head.appendChild(el("span", "pill " + bwPillClass(f.severity), f.severity));
    head.appendChild(el("span", "bw-finding-id", f.id));
    head.appendChild(el("span", "bw-finding-title", f.title));
    item.appendChild(head);
    var detail = el("div", "bw-line");
    detail.appendChild(el("b", "", "detail"));
    detail.appendChild(document.createTextNode(f.detail));
    item.appendChild(detail);
    var fix = el("div", "bw-line");
    fix.appendChild(el("b", "", "fix"));
    fix.appendChild(document.createTextNode(f.fix));
    item.appendChild(fix);
    var ev = el("div", "bw-line evidence");
    ev.appendChild(el("b", "", "evidence"));
    ev.appendChild(document.createTextNode(f.evidence));
    item.appendChild(ev);
    return item;
  }

  function renderBloodwork(out) {
    var root = $("bloodwork-out");
    root.textContent = "";
    var j = out && out.json;
    if (!j) {
      root.appendChild(el("div", "alert", "Bloodwork wasm call failed: " + (out && out.parseError ? out.parseError : "no JSON response") + "."));
      return;
    }
    if (!j.ok) {
      root.appendChild(el("div", "alert", j.error || "Invalid request."));
      return;
    }
    var head = el("div", "bw-head");
    head.appendChild(el("span", "bw-score", j.score + "/100"));
    var counts = j.counts || { bleed: 0, warn: 0, info: 0 };
    head.appendChild(
      el(
        "span",
        "pill " + (counts.bleed > 0 ? "bleed" : counts.warn > 0 ? "warn" : "ok"),
        counts.bleed + " bleed · " + counts.warn + " warn · " + counts.info + " info"
      )
    );
    head.appendChild(el("span", "bw-summary", j.summary + (out.truncated ? " · response truncated" : "")));
    root.appendChild(head);

    var stats = el("div", "stats");
    stats.appendChild(stat("bytes", fmt(j.stats.bytes)));
    stats.appendChild(stat("opcodes", fmt(j.stats.opcodes)));
    stats.appendChild(stat("static slots", fmt(j.stats.static_slots)));
    stats.appendChild(stat("pages", fmt(j.stats.static_pages)));
    stats.appendChild(stat("surplus pages", fmt(j.stats.static_surplus_pages)));
    stats.appendChild(stat("est. saving", fmt(j.stats.static_est_saving_gas) + " gas"));
    root.appendChild(stats);

    if (!j.findings || j.findings.length === 0) {
      root.appendChild(el("div", "muted-note", "No findings — clean bill of health on " + j.spec + "."));
      return;
    }
    j.findings.forEach(function (f) {
      root.appendChild(buildBwFinding(f));
    });
  }

  function runBloodwork() {
    if (!runner) return;
    var root = $("bloodwork-out");
    if (!root) return;
    if (!runner.hasExport("monad_bloodwork_json")) {
      root.textContent = "";
      root.appendChild(el("div", "muted-note", "monad_bloodwork_json is not in the embedded wasm — rebuild build/monocyte.wasm and run node demo/build_demo.mjs."));
      return;
    }
    var code = $("code").value.trim();
    if (code === "") {
      root.textContent = "";
      root.appendChild(el("div", "muted-note", "Enter bytecode to scan."));
      return;
    }
    var out;
    try {
      out = runner.bloodwork({ spec: activeSpec, code: code });
    } catch (e) {
      root.textContent = "";
      root.appendChild(el("div", "alert", "Bloodwork call failed: " + String(e && e.message ? e.message : e) + "."));
      return;
    }
    renderBloodwork(out);
  }

  // ---------------------------------------------------------------------------
  // Running
  // ---------------------------------------------------------------------------

  function run() {
    var formErr = $("form-error");
    formErr.hidden = true;
    formErr.textContent = "";
    if (!runner) {
      renderError("WebAssembly runner is not available: " + (window.__monocyteInitError || "unknown error"));
      return;
    }
    runBloodwork();
    var collected = collectBaseRequest();
    if (!collected.ok) {
      formErr.textContent = collected.error;
      formErr.hidden = false;
      renderError(collected.error);
      return;
    }
    var base = collected.request;
    var traceOn = !!base.trace;
    var compare = $("compare").checked;
    var specs = compare ? ["monad", "cancun"] : [activeSpec];
    var results = specs.map(function (spec) {
      var req = {};
      Object.keys(base).forEach(function (k) { req[k] = base[k]; });
      req.spec = spec;
      var out;
      try {
        out = runner.simulate(req);
      } catch (e) {
        out = { status: -1, json: null, parseError: String(e && e.message ? e.message : e), truncated: false };
      }
      return { spec: spec, out: out };
    });
    renderResults(results, traceOn);
  }

  // ---------------------------------------------------------------------------
  // Presets & form wiring
  // ---------------------------------------------------------------------------

  function expectedHint(preset) {
    if (!preset.expect) return "";
    function one(spec) {
      var e = preset.expect[spec];
      if (!e) return "";
      var txt = specLabel(spec) + " " + e.status;
      if (e.halt_reason) txt += " (" + e.halt_reason + ")";
      txt += " · " + fmt(e.gas) + " gas";
      return txt;
    }
    return "Expected: " + one("monad") + "  |  " + one("cancun") + ".";
  }

  function loadPreset(preset) {
    activePresetId = preset.id;
    $("code").value = preset.code || "";
    $("calldata").value = preset.calldata || "";
    $("gas").value = preset.gas || presetsApi.DEFAULT_GAS;
    $("storage").value = preset.storage && Object.keys(preset.storage).length ? JSON.stringify(preset.storage, null, 2) : "";
    $("accounts").value = preset.accounts && preset.accounts.length ? JSON.stringify(preset.accounts, null, 2) : "";
    $("tx").value = preset.tx ? JSON.stringify(preset.tx, null, 2) : "";
    if (preset.trace !== undefined) $("trace").checked = !!preset.trace;
    $("adv").open = !!(preset.tx || (preset.accounts && preset.accounts.length));
    $("preset-note").textContent = preset.note + " " + expectedHint(preset);
    var chips = $("presets").querySelectorAll("button");
    for (var i = 0; i < chips.length; i++) {
      chips[i].classList.toggle("active", chips[i].getAttribute("data-preset") === preset.id);
    }
    run();
  }

  function buildPresetChips() {
    var box = $("presets");
    presetsApi.PRESETS.forEach(function (preset) {
      var b = el("button", "chip", preset.title);
      b.type = "button";
      b.setAttribute("data-preset", preset.id);
      b.title = preset.note;
      b.addEventListener("click", function () { loadPreset(preset); });
      box.appendChild(b);
    });
  }

  function setSpec(spec) {
    activeSpec = spec;
    var btns = $("spec-seg").querySelectorAll("button");
    for (var i = 0; i < btns.length; i++) {
      btns[i].classList.toggle("active", btns[i].getAttribute("data-spec") === spec);
    }
  }

  function init() {
    buildPresetChips();
    $("spec-seg").querySelectorAll("button").forEach(function (b) {
      b.addEventListener("click", function () {
        setSpec(b.getAttribute("data-spec"));
        run();
      });
    });
    $("run").addEventListener("click", function () { run(); });
    $("bw-run").addEventListener("click", function () { runBloodwork(); });
    $("code").addEventListener("input", function () { runBloodwork(); });
    $("compare").addEventListener("change", function () { run(); });
    $("trace").addEventListener("change", function () { run(); });
    $("editor-card").addEventListener("keydown", function (e) {
      if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
        e.preventDefault();
        run();
      }
    });

    try {
      runner = wasmApi.createRunner();
    } catch (e) {
      window.__monocyteInitError = String(e && e.message ? e.message : e);
      $("wasm-meta").textContent = "wasm failed to load: " + window.__monocyteInitError;
      renderError("Could not instantiate monocyte.wasm: " + window.__monocyteInitError);
      $("preset-note").textContent = "Build demo/monocyte.wasm.js with: node demo/build_demo.mjs";
      return;
    }

    var meta = runner.meta || {};
    $("wasm-meta").textContent =
      "wasm " + fmtBytes(meta.bytes || 0) +
      " · " + runner.imports.length + " imports" +
      " · " + runner.exportsList.filter(function (n) { return n.indexOf("monad_") === 0 || n.indexOf("evm_") === 0; }).length + " EVM exports" +
      (meta.sha256 ? " · sha256 " + meta.sha256.slice(0, 12) : "");

    loadPreset(presetsApi.PRESETS[0]);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
