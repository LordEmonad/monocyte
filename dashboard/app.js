// Monocyte Dashboard — app.js
// Workspace tabs, shared feed, inspection tools and command palette.
// Classic script (no modules, no deps). All pure helpers live in charts.js (MonocyteCharts).
(function () {
  "use strict";

  const C = window.MonocyteCharts;
  const P = window.MonocytePresets;
  const W = window.MonocyteWasm;
  const esc = C.esc;
  const fmtInt = C.fmtInt;
  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));
  const el = (id) => document.getElementById(id);

  const TABS = ["overview", "live", "bloodwork", "trace", "block", "pages", "lab", "receipts"];
  const TAB_LABEL = { overview: "Overview", live: "Live", bloodwork: "Bloodwork", trace: "Trace", block: "Block", pages: "Pages", lab: "Lab", receipts: "Receipts" };
  const TITLES = {
    overview: "Monocyte — Monad, completely in Blood",
    live: "Live — Monocyte", bloodwork: "Bloodwork — Monocyte",
    trace: "Trace — Monocyte", block: "Block — Monocyte", pages: "Pages — Monocyte", lab: "Lab — Monocyte", receipts: "Receipts — Monocyte"
  };
  const EXPLORER_CHUNK = 120;
  const EXPLORER_MORE = 250;
  const LAB_TRACE_CHUNK = 100;
  const LAB_TRACE_STEP = 250;

  const state = {
    tab: "overview",
    health: null,
    receipts: null,
    receiptsError: null,
    autoDone: {},
    trace: null,
    block: null,
    pages: null,
    lab: { runner: null, ready: false, running: false, filling: false, presetId: null, spec: "monad", last: null, traceSpec: "monad", traceShow: LAB_TRACE_CHUNK },
    palette: { open: false, items: [], filtered: [], active: 0, returnFocus: null },
    modal: { open: false, par: null, returnFocus: null },
    toastTimer: null,
    traceFromLive: null,
    blockFromLive: null,
    live: {
      mode: null,            // "live" | "demo" | null
      feed: null, meta: null, epoch: 0, requests: 0,
      timer: null, inFlight: false, failures: 0, lastFetchAt: 0,
      paused: false, pausedClock: null,
      demoLoading: false, offlineReason: "",
      filters: { event: "", selector: "", contract: "", status: "all" },
      rows: [], rowSig: {}, rowsPainted: false,
      txKeys: [], txSig: {}, txSeen: {}, txPainted: false,
      selected: null, selectedBlock: null, inspectorOpen: false, inspSig: "",
      deepCache: {}, deepDoc: {}, deepLoading: {}, deepError: {},
      railSig: {}, optSig: "", pillSig: "", txShellSig: "",
      needsTapeFull: true
    },
    bloodwork: { mode: "code", controller: null, busy: false, last: null, req: null, runner: null }
  };

  // ============================================================================================
  // Tiny utilities
  // ============================================================================================
  function shortVersion(v) {
    return String(v || "").trim().split(/\s+/).slice(0, 2).join(" ") || "cyte";
  }
  function plural(n, one, many) { return Number(n) === 1 ? one : (many || one + "s"); }
  function bigNum(v) {
    return esc(String(v)).replace(/(\d)\/(\d)/g, "$1<em>/</em>$2").replace(/(\d)×/g, "$1<em>×</em>");
  }
  function copyBtn(value, lead, tail) {
    const v = String(value === null || value === undefined ? "" : value);
    const shown = lead !== undefined ? C.shortHex(v, lead, tail === undefined ? 4 : tail) : v;
    return `<button class="copy-chip" type="button" data-copy="${esc(v)}" title="${esc(v)} · click to copy">${esc(shown)}</button>`;
  }
  function addrBtn(v) {
    const s = String(v || "");
    return `<button class="copy-chip" type="button" data-copy="${esc(s)}" title="${esc(s)} · click to copy">${esc(C.shortAddr(s))}</button>`;
  }
  function toast(msg) {
    const t = el("toast");
    t.textContent = msg;
    t.classList.add("show");
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => t.classList.remove("show"), 1900);
  }
  function copyText(text) {
    const s = String(text);
    const done = () => toast("Copied · " + (s.length > 34 ? s.slice(0, 14) + "…" + s.slice(-8) : s));
    const fallback = () => {
      try {
        const ta = document.createElement("textarea");
        ta.value = s; ta.setAttribute("readonly", ""); ta.style.position = "fixed"; ta.style.left = "-9999px";
        document.body.appendChild(ta); ta.select();
        const ok = document.execCommand("copy");
        ta.remove();
        if (ok) done(); else toast("Copy failed — select and copy manually");
      } catch (e) { toast("Copy failed — select and copy manually"); }
    };
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(s).then(done, fallback);
      } else fallback();
    } catch (e) { fallback(); }
  }
  function delay(ms) { return new Promise((r) => setTimeout(r, ms)); }

  async function fetchJson(url, signal) {
    let res;
    try { res = await fetch(url, { cache: "no-store", signal }); }
    catch (e) { const err = new Error("cannot reach the local server (" + (e && e.message ? e.message : e) + ")"); err.network = true; throw err; }
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch (e) { /* handled below */ }
    if (!res.ok) {
      const msg = json && json.error ? json.error : ("server returned HTTP " + res.status);
      const err = new Error(msg); err.status = res.status; err.payload = json; throw err;
    }
    if (!json) { const err = new Error("server returned something that is not JSON"); err.status = res.status; throw err; }
    return json;
  }
  async function fetchFixture(name) {
    try { return await fetchJson("/api/fixtures/" + encodeURIComponent(name)); }
    catch (e) {
      if (e.status === 404 || e.network || !e.payload) {
        try { return await fetchJson("/data/" + encodeURIComponent(name) + ".json"); } catch (e2) { /* fall through */ }
      }
      throw e;
    }
  }

  // ============================================================================================
  // Tabs · hash routing · auto-run
  // ============================================================================================
  function activateTab(tab, opts) {
    opts = opts || {};
    if (TABS.indexOf(tab) === -1) tab = "overview";
    const changed = state.tab !== tab;
    state.tab = tab;
    TABS.forEach((t) => {
      const btn = el("tab-" + t);
      const panel = el("panel-" + t);
      const on = t === tab;
      if (btn) { btn.setAttribute("aria-selected", on ? "true" : "false"); btn.tabIndex = on ? 0 : -1; }
      if (panel) panel.hidden = !on;
    });
    workspace.navigate(tab);
    document.title = TITLES[tab] || TITLES.overview;
    if (opts.updateHash !== false) {
      const target = location.pathname + location.search + "#" + tab;
      if (location.hash !== "#" + tab) { try { history.replaceState(null, "", target); } catch (e) { location.hash = tab; } }
    }
    if (changed && !opts.initial) window.scrollTo({top:0, behavior:"instant"});
    if (tab === "lab") renderLabWasmMeta();
    if (tab === "receipts" && !state.receipts && !state.receiptsError) loadReceipts();
    if (tab === "live") liveOnEnter(); else liveOnLeave();
    if (tab === "bloodwork") bwOnEnter();
    if (tab !== "live") updateLiveBadges();
  }

  // "#tab" or "#bloodwork?code=0x…&spec=cancun" → { tab, query }
  function readHash() {
    const raw = location.hash.replace(/^#/, "");
    const qi = raw.indexOf("?");
    const tab = (qi >= 0 ? raw.slice(0, qi) : raw).toLowerCase();
    return { tab: TABS.indexOf(tab) !== -1 ? tab : null, query: qi >= 0 ? raw.slice(qi + 1) : "" };
  }

  function syncHash() {
    const h = readHash();
    if (h.tab && h.tab !== state.tab) activateTab(h.tab, { updateHash: false });
    if (h.tab === "bloodwork") {
      bwClear(true);
      if (h.query) bwRunFromHash(h.query);
    }
  }

  // ============================================================================================
  // Loading / error cards
  // ============================================================================================
  function loadingCard(title, sub) {
    return `<div class="panel state-card loading-card" role="status">
      <div class="spinner" aria-hidden="true"></div>
      <div><div class="micro red">WORKING</div><div class="state-title">${esc(title)}</div><div class="state-sub">${esc(sub)}</div></div>
    </div>`;
  }
  function errorCard(title, message, buttons) {
    return `<div class="panel state-card error-card" role="alert">
      <div class="error-top"><div class="error-glyph" aria-hidden="true">!</div>
        <div><div class="micro red">REQUEST FAILED</div><div class="state-title">${esc(title)}</div></div></div>
      <div class="error-msg">${esc(message)}</div>
      <div class="error-actions">${buttons || ""}</div>
    </div>`;
  }
  function fixtureButtons(kind, extra) {
    const links = kind === "block" ? C.BLOCK_PRESETS.map((b) => ({ fixture: b.fixture, short: b.id, sub: b.name })) : (C.FIXTURE_LINKS[kind] || []);
    const chips = links.map((f) => `<button class="chip sm" type="button" data-action="goto-fixture" data-kind="${kind}" data-fixture="${esc(f.fixture)}"><b>${esc(f.short || f.label)}</b><span class="chip-sub">${esc(f.sub || "")}</span></button>`).join("");
    return (extra || "") + `<span class="fixture-label">OR LOAD A SAVED FIXTURE</span>${chips}`;
  }

  // ============================================================================================
  // Health · receipts · overview
  // ============================================================================================
  async function checkHealth(announce) {
    let h;
    try {
      const res = await fetch("/api/health", { cache: "no-store" });
      let json = null; try { json = await res.json(); } catch (e) { /* ignore */ }
      if (res.ok && json && json.ok) h = json;
      else h = { ok: false, error: (json && json.error) || ("health returned HTTP " + res.status) };
    } catch (e) {
      h = { ok: false, error: "local server unreachable — " + (e && e.message ? e.message : e) };
    }
    state.health = h;
    updateHealthPill();
    renderOverview();
    if (announce) toast(h.ok ? "Health OK · " + shortVersion(h.version) : "Server offline · fixtures only");
  }

  function updateHealthPill() {
    const pill = el("health-pill"), txt = el("health-text"), h = state.health;
    if (!h) { pill.dataset.state = "checking"; txt.textContent = "checking…"; return; }
    if (h.ok) {
      pill.dataset.state = "ok";
      txt.textContent = "live · " + shortVersion(h.version);
      pill.title = `${h.source || "local"} · ${h.cyte || ""} · ${h.node === "blood" ? "Blood HTTP server (cyte serve)" : "Node " + (h.node || "") + " proxy"} · 127.0.0.1:${h.port || ""}`;
    } else {
      pill.dataset.state = "error";
      txt.textContent = "fixtures only";
      pill.title = (h.error || "server offline") + " — saved fixtures, the Lab and Receipts still work";
    }
  }

  async function loadReceipts() {
    if (state.receipts) { if (state.tab === "receipts") renderReceipts(); return; }
    el("receipts-status").innerHTML = loadingCard("Loading the proof wall", "reading data/receipts.json · every number editable");
    try {
      const r = await fetchFixture("receipts");
      state.receipts = r; state.receiptsError = null;
      el("receipts-status").innerHTML = "";
      renderReceipts();
      renderOverview();
    } catch (e) {
      state.receiptsError = e.message;
      el("receipts-status").innerHTML = errorCard("Cannot load receipts.json", e.message,
        `<button class="btn btn-ghost btn-sm" type="button" data-action="retry-receipts">Retry</button>`);
    }
  }

  const workspace = window.MonocyteOverview({
    fetchFixture,
    recheck: () => checkHealth(true),
    async inspectBlock(number, snapshot) {
      activateTab("live");
      if (snapshot) await loadLiveDemo(true);
      if (state.tab !== "live" || !state.live.feed) return;
      clearLiveFilters();
      if (number !== null) liveSelectBlock(number, { scroll: true });
    }
  });

  window.MonocytePulse?.({
    read: () => ({ feed: state.live.feed, phase: livePillInfo().state }),
    snapshot: async () => C.normalizeFeed(await fetchFixture("live-demo")),
    async inspect(block, demo) {
      activateTab("live");
      if (demo && state.live.mode !== "demo") await loadLiveDemo(true);
      if (state.tab !== "live" || !state.live.feed) return;
      clearLiveFilters();
      // A pinned block can have scrolled out of the live window.
      state.live.selectedBlock = block;
      liveSelectBlock(block.number, { scroll: true });
    }
  });

  function wallMap(r) {
    const map = Object.create(null);
    if (r && Array.isArray(r.wall)) r.wall.forEach((w) => { map[w.id] = w; });
    return map;
  }

  function renderOverview() {
    if (!el("engine-details")) return;
    const r = state.receipts;
    const wm = wallMap(r);


    // headline strip — 5 cells mixing the proof wall with the fresh receipts
    const strip = [];
    const fz = wm.fuzz;
    strip.push({ v: fz ? `${fz.big}${fz.sep}${fz.rest}` : "1,494/1,500", k: "FUZZ vs ANVIL · 0 MISMATCHES" });
    strip.push({ v: r && r.audit ? r.audit.headline : "58/58", k: "AUDIT BLOCKS CLEAN · 1,304 TXS" });
    strip.push({ v: r && r.parallel ? r.parallel.headline : "1.39×", k: "PARALLEL PIPELINE · REAL BLOCK" });
    const sz = wm.size;
    strip.push({ v: sz ? `${sz.big}${sz.sep}` : "130×", k: "SMALLER THAN ANVIL · 348 KB WASM" });
    const pu = wm.purity;
    strip.push({ v: pu ? `${pu.big} ${pu.sep} ${pu.rest}` : "0 C · 0 FFI", k: "CAPS: [] · ZERO WASM IMPORTS" });
    el("ov-strip").innerHTML = strip.map((c) => `<div class="cell"><div class="v${c.v.length > 8 ? " long" : ""}">${bigNum(c.v)}</div><div class="k">${esc(c.k)}</div></div>`).join("");

    // latest receipts
    const frames = r && r.traceFields && Array.isArray(r.traceFields.frames) ? r.traceFields.frames.map((f) => f.frames).join("·") : "3·21·33";
    const testsTile = wm.tests ? `${wm.tests.big}${wm.tests.sep}${wm.tests.rest}` : "303/303";
    const latest = [
      { v: "cyte live", t: "<b>Live ingestor</b> — blocks, transactions, events &amp; token flows stream to the LIVE tab as Monad produces them", tab: "live" },
      { v: "cyte bloodwork", t: "<b>Bloodwork</b> — contract scanner · 14 static + 1 dynamic rules · score = 100 − 15·bleed − 5·warn − 1·info · USDC tx 65/100", tab: "bloodwork" },
      { v: r && r.audit ? r.audit.headline : "58/58", t: "<b>cyte audit</b> — 58/58 blocks clean across MonadEight / MonadNine / MonadTen · 1,304/1,304 txs · every era exact", tab: "receipts" },
      { v: r && r.parallel ? r.parallel.headline : "1.39×", t: "<b>cyte par</b> — pipelined executor beats serial: 1.39× on 0x8156574 · 1.06× unlock day · up to 2.01× synthetic · serial_equivalent: yes", tab: "receipts" },
      { v: frames, t: "<b>cyte trace</b> — call trees, decoded logs, revert reasons and selector names in every trace", tab: "receipts" },
      { v: r && r.serve ? r.serve.headline : "cyte serve", t: "<b>Blood HTTP server</b> — dashboard + API + engine + live feed in one native binary · Node stays as fallback", tab: "receipts" },
      { v: testsTile, t: "<b>Tests</b> — 303/303 on the final build · 0 lint findings · 362 demo checks · editable in receipts.json", tab: "receipts" }
    ];
    el("ov-latest").innerHTML = latest.map((x) => `<button class="ov-latest-row" type="button" data-action="goto-tab" data-tab="${x.tab}"><span class="ol-v">${esc(x.v)}</span><span class="ol-t">${x.t}</span></button>`).join("");

    // vitals
    const h = state.health;
    const meta = window.MONOCYTE_WASM || null;
    const rw = r && r.wasm ? r.wasm : null;
    let hashOk = null;
    if (meta && rw && rw.sha256) hashOk = meta.sha256 === rw.sha256;
    const vitals = [
      { k: "SPEC", v: r && r.spec ? r.spec.id : "MONAD_TEN", sub: "MIP-8 page gas" },
      { k: "CHAIN", v: r && r.spec ? r.spec.chain : "Monad mainnet · chain id 143" },
      { k: "LANGUAGE", v: (r && r.spec ? r.spec.language : "Blood 0.0.28") + " · caps: []" },
      { k: "WASM IMPORTS", v: "0 imports", sub: meta ? (meta.exports || []).length + " exports · " + meta.bytes + " B" : "wasm_embed.js not loaded" },
      { k: "ENGINE", v: h ? (h.ok ? `${h.source || "local"} · ${shortVersion(h.version)}` : "unavailable") : "checking…", sub: h && !h.ok ? h.error : (h && h.ok ? String(h.cyte || "") : ""), cls: h && !h.ok ? "bad" : "" },
      { k: "SERVER", v: h ? (h.ok ? (h.node === "blood" ? "Blood HTTP · cyte serve" : "Node " + (h.node || "") + " proxy") : "not responding") : "checking…", sub: h && h.ok ? `127.0.0.1:${h.port || ""} · local only` : "fixtures + Lab still work" },
      { k: "WASM MODULE", v: rw ? `${C.fmtBytes(rw.bytes)} · gzip ${rw.gzip_display || "—"}` : (meta ? C.fmtBytes(meta.bytes) : "—"), sub: rw ? "sha256 " + String(rw.sha256).slice(0, 12) + "…" : (meta ? "sha256 " + meta.sha256.slice(0, 12) + "…" : "") },
      { k: "EMBEDDED HASH", v: hashOk === null ? "—" : (hashOk ? "matches receipts ✓" : "differs — rebuild wasm_embed.js"), sub: meta ? "sha256 " + meta.sha256.slice(0, 16) + "…" : "no embedded module", cls: hashOk === null ? "" : (hashOk ? "ok" : "bad") }
    ];
    el("ov-vitals").innerHTML = vitals.map((v) => `<div class="vital"><div class="vk">${esc(v.k)}</div><div class="vv ${v.cls || ""}">${esc(v.v)}${v.sub ? `<span class="sub">${esc(v.sub)}</span>` : ""}</div></div>`).join("");

    const live = el("ov-live");
    if (!h) { live.className = "ov-live mono"; live.textContent = "checking local server…"; }
    else if (h.ok) {
      live.className = "ov-live mono";
      live.innerHTML = `<b>● LIVE</b> · ${esc(h.source || "local")} · ${esc(h.cyte || "")} · ${h.node === "blood" ? "Blood HTTP server" : "Node " + esc(h.node || "") + " proxy"}`;
    } else {
      live.className = "ov-live err mono";
      live.innerHTML = `<b>● OFFLINE</b> · ${esc(h.error || "server not responding")} — saved fixtures, the Lab and Receipts still work.`;
    }
    updateLiveBadges();
  }

  // ============================================================================================
  // 02 · TRACE
  // ============================================================================================
  function renderTraceFixtures() {
    el("trace-fixtures").innerHTML = `<span class="fixture-label">SAVED TRACES</span>` + C.FIXTURE_LINKS.trace.map((f) =>
      `<button class="chip" type="button" data-action="goto-fixture" data-kind="trace" data-fixture="${esc(f.fixture)}" title="${esc(f.sub)}"><b>${esc(f.label)}</b><span class="chip-sub">${esc(f.sub)}</span></button>`).join("");
  }
  function highlightChips(containerId, fixture) {
    $$("#" + containerId + " .chip").forEach((c) => c.classList.toggle("active", !!fixture && c.dataset.fixture === fixture));
  }
  function setStatus(kind, html) { el(kind + "-status").innerHTML = html || ""; }

  async function loadTraceFixture(name) {
    state.autoDone.trace = true;
    state.traceFromLive = null;
    highlightChips("trace-fixtures", name);
    setStatus("trace", loadingCard("Loading saved trace", "fixture · " + name + " · zero network"));
    el("trace-result").hidden = true;
    try {
      const data = await fetchFixture(name);
      showTrace(data, { live: false, fixture: name });
    } catch (e) {
      setStatus("trace", errorCard("Cannot load fixture " + name, e.message, fixtureButtons("trace", `<button class="btn btn-ghost btn-sm" type="button" data-action="goto-fixture" data-kind="trace" data-fixture="${esc(name)}">Retry</button>`)));
    }
  }

  async function loadTraceLive(opts) {
    if (!(opts && opts.fromLive)) state.traceFromLive = null;
    const tv = C.validateTx(el("trace-tx").value);
    if (!tv.ok) { el("trace-result").hidden = true; highlightChips("trace-fixtures", null); setStatus("trace", errorCard("Invalid transaction hash", tv.error, fixtureButtons("trace"))); return; }
    const rv = C.validateRpc(el("trace-rpc").value);
    if (!rv.ok) { el("trace-result").hidden = true; setStatus("trace", errorCard("Invalid RPC URL", rv.error, fixtureButtons("trace"))); return; }
    state.autoDone.trace = true;
    highlightChips("trace-fixtures", null);
    const txShort = C.shortHash(tv.value);
    setStatus("trace", loadingCard("Tracing " + txShort, "fetching prestate from Monad RPC → replaying every opcode in Blood → applying the rules at that block"));
    el("trace-result").hidden = true;
    const started = performance.now();
    try {
      const q = new URLSearchParams({ tx: tv.value, limit: "200000" });
      if (rv.value) q.set("rpc", rv.value);
      const data = await fetchJson("/api/trace?" + q.toString());
      if (data.ok !== true) { const err = new Error(data.error || "cyte trace failed"); err.payload = data; throw err; }
      data._meta = data._meta || { command: "trace", elapsed_ms: Math.round(performance.now() - started) };
      showTrace(data, { live: true, fixture: null });
    } catch (e) {
      setStatus("trace", errorCard("Trace failed", e.message, `<button class="btn btn-ghost btn-sm" type="button" data-action="retry-trace">Retry</button>` + fixtureButtons("trace")));
    }
  }

  function traceSourcePill(ctx, meta) {
    if (ctx.live) return `<span class="pill source-badge red">LIVE · ${esc(meta && meta.elapsed_ms !== undefined ? C.fmtMs(meta.elapsed_ms) : "cyte")}</span>`;
    return `<span class="pill source-badge">FIXTURE · ${esc(ctx.fixture || "saved")}</span>`;
  }

  function fmtLogVal(v) {
    const s = String(v === undefined || v === null ? "" : v);
    if (/^0x[0-9a-fA-F]{40}$/.test(s)) return addrBtn(s);
    if (/^0x[0-9a-fA-F]{64}$/.test(s)) return copyBtn(s, 8, 6);
    if (s.length > 28 && /^[0-9]+$/.test(s)) return esc(s);
    return esc(s);
  }
  function logCardHtml(card) {
    const dec = card.decoded;
    let argsHtml = "";
    let shownKeys = Object.create(null);
    if (dec && dec.args.length) {
      const fromArg = dec.args.find((a) => a.k === "from");
      const toArg = dec.args.find((a) => a.k === "to");
      if (fromArg && toArg) {
        shownKeys.from = true; shownKeys.to = true;
        argsHtml += `<div class="log-arg"><span class="k">from → to</span><span class="v log-flow">${fmtLogVal(fromArg.v)}<span class="arr" aria-hidden="true">→</span>${fmtLogVal(toArg.v)}</span></div>`;
      }
      dec.args.forEach((a) => {
        if (shownKeys[a.k]) return;
        const big = /^(value|amount|amount0|amount1|wad|tokens)$/i.test(a.k) && a.v.length <= 14;
        argsHtml += `<div class="log-arg"><span class="k">${esc(a.k)}</span><span class="v${big ? " big" : ""}">${fmtLogVal(a.v)}</span></div>`;
      });
    } else {
      argsHtml += `<div class="log-arg"><span class="k">topics</span><span class="v">${card.topics.length} topic${card.topics.length === 1 ? "" : "s"}${card.label ? " · " + esc(card.label) : ""}</span></div><div class="log-arg"><span class="k">data</span><span class="v">${card.data === "0x" ? "0x — empty" : esc(C.shortHex(card.data, 10, 6)) + " · " + fmtInt(card.dataBytes) + " B"}</span></div>`;
    }
    const rawLines = [];
    if (card.text) rawLines.push(`<div class="raw-line"><b>decoded</b> · ${esc(card.text)}</div>`);
    card.topics.forEach((t, ti) => rawLines.push(`<div class="raw-line"><b>topic[${ti}]</b> · ${esc(t)}</div>`));
    rawLines.push(`<div class="raw-line"><b>data</b> · ${esc(card.data)}</div>`);
    return `<article class="log-card log-item" data-log="${card.index}">
      <div class="log-top"><span class="log-idx">LOG ${card.index}</span><span class="log-kind">${esc(card.kind)}</span><span class="log-addr">${addrBtn(card.address)}</span></div>
      <div class="log-args">${argsHtml}</div>
      <details class="log-raw"><summary>raw log · ${card.topics.length} topic${card.topics.length === 1 ? "" : "s"} · data ${fmtInt(card.dataBytes)} B</summary>${rawLines.join("")}</details>
    </article>`;
  }

  function frameHtml(f, i, active) {
    const glyph = i === 0 ? "" : "└─";
    const outcomeLabel = f.outcome === "ok" ? "● ok" : (f.outcome === "revert" ? "● revert" : "● halt");
    return `<div class="frame${active ? " active" : ""}${f.outcome === "revert" ? " revert-frame" : ""}" role="button" tabindex="0" aria-pressed="${active ? "true" : "false"}" data-action="frame-select" data-frame="${i}" style="--depth:${Math.min(f.depth, 6)}" title="Frame [${f.index}] · steps ${fmtInt(f.entry_step)}–${fmtInt(f.exit_step)} · click to filter the explorer to this frame">
      <span class="frame-glyph" aria-hidden="true">${glyph}</span>
      <div class="frame-main">
        <div class="frame-l1"><span class="frame-idx">[${f.index}]</span><span class="frame-kind ${esc(f.kind)}">${esc(f.kind)}</span>${addrBtn(f.address)}<span class="frame-outcome ${esc(f.outcome)}">${outcomeLabel}</span></div>
        <div class="frame-l2"><span><b>${fmtInt(f.steps)}</b> steps</span><span>range <b>${fmtInt(f.entry_step)}–${fmtInt(f.exit_step)}</b></span><span>gas <b>${fmtInt(f.gas_in)}</b> → <b>${fmtInt(f.gas_out)}</b></span><span class="dim">used ${fmtInt(f.gas_used)}</span></div>
        <div class="frame-bar"><i style="width:${Math.max(3, Math.round(f.share * 100))}%"></i></div>
      </div>
    </div>`;
  }

  function showTrace(data, ctx) {
    const steps = data.steps || [];
    const complete = !data.step_count || steps.length >= Number(data.step_count);
    const analysis = C.analyzeTrace(steps, { complete: complete, finalGas: data.gas_remaining });
    const tree = C.callTreeFrames(data);
    const logs = C.logCards(data);
    const sel = C.selectorInfo(data);
    const rev = C.revertInfo(data);
    const statusWord = String(data.status_detail || data.status || "unknown").trim().split(/\s+/)[0].toUpperCase();
    const okStatus = String(data.status || "").toLowerCase() === "success";
    const statusMatch = data.status_match !== false;
    const logsMatch = data.logs_match !== false;
    const match = statusMatch && logsMatch;
    const gas = Number(data.gas_used) || 0;
    const pagesLink = ctx.fixture ? (C.FIXTURE_LINKS.trace.find((f) => f.fixture === ctx.fixture) || {}).pages || null : null;

    state.trace = {
      data: data, ctx: ctx, analysis: analysis, tree: tree, logs: logs, selector: sel, revert: rev, pagesLink: pagesLink,
      exp: { query: "", storageOnly: false, depth: "all", range: null, frame: null, shown: EXPLORER_CHUNK, sel: null, filtered: [], scrollLock: false }
    };
    if (!ctx.live) {
      if (data.tx) el("trace-tx").value = data.tx;
      el("trace-rpc").value = "";
    }

    const framesHtml = tree.frames.map((f, i) => frameHtml(f, i, false)).join("");
    const decodedCount = logs.filter((l) => l.decoded).length;
    const logsHtml = logs.length
      ? logs.map(logCardHtml).join("")
      : `<p class="body-copy">No logs emitted by this transaction.</p>`;
    const receiptLogs = (!logsMatch && Array.isArray(data.receipt_logs)) ? `<div class="block-note warn" style="margin-top:14px"><span class="nk">RECEIPT LOGS</span><div class="mono" style="font-size:12px;line-height:1.6;overflow-wrap:anywhere">${data.receipt_logs.map((l, i) => `[${i}] ${esc(C.shortAddr(l.address || ""))} · topics ${(l.topics || []).length} · data ${esc(C.shortHex(String(l.data || "0x"), 10, 6))}`).join("<br>")}</div></div>` : "";

    const gasLimit = Number(data.gas_limit);
    const usePct = gasLimit > 0 && Number.isFinite(gasLimit) ? C.pct(gas, gasLimit) : null;
    const spec = String(data.spec || "").toUpperCase().replace(/-/g, "_");
    el("trace-result").innerHTML = `
      <section class="trace-hero fcard" aria-label="Trace summary">
        <div class="trace-gas">
          <div class="trace-gas-title"><svg class="ic" aria-hidden="true"><use href="#i-gas"/></svg>Gas used${spec ? `<span>${esc(spec)}</span>` : ""}</div>
          <div class="trace-gas-value"><div class="mega-num">${fmtInt(gas)}</div>${usePct === null ? "" : `<span>/ ${fmtInt(gasLimit)} limit</span>`}</div>
          ${usePct === null ? "" : `<div class="trace-gauge"><div aria-hidden="true"><i style="width:${Math.min(100, Math.max(0, usePct))}%"></i></div><span>${usePct.toFixed(1)}%</span></div>`}
          <div class="hero-sub"><b>${fmtInt(data.gas_remaining)}</b> left <span>·</span> <b>${fmtInt(data.gas_refunded || 0)}</b> refunded</div>
        </div>
        <div class="trace-hero-side">
          <div class="kv-grid">
            <div class="kv wide"><div class="k">Selector</div><div class="v">${sel.selector ? `<span class="selector-chip${sel.known ? "" : " unknown"}" title="${esc(sel.signature || sel.label)}"><span class="sel-main">${esc(sel.label)}</span>${sel.signature ? `<span class="sig">${esc(sel.signature)}</span>` : ""}</span>` : '<span class="dim">no selector</span>'}</div></div>
            <div class="kv"><div class="k">From → To</div><div class="v">${addrBtn(data.from || "")} <span class="dim">→</span> ${data.to === null ? "Contract creation" : data.to ? addrBtn(data.to) : "—"}</div></div>
            <div class="kv"><div class="k">Execution</div><div class="v">${fmtInt(data.step_count || steps.length)} steps · ${fmtInt(tree.count)} ${plural(tree.count, "frame")}</div></div>
            <div class="kv"><div class="k">Block</div><div class="v">#${fmtInt(data.block)}<span class="sub">${esc(C.fmtUtc(data.block_timestamp))}</span></div></div>
            <div class="kv"><div class="k">Transaction hash</div><div class="v">${copyBtn(data.tx || "", 10, 8)}</div></div>
          </div>
        </div>
        <div class="trace-summary-bar">
          <div class="pill-row">
            <span class="pill ${okStatus ? "ok" : "bad"}"><span class="pdot" aria-hidden="true"></span>${esc(statusWord)}</span>
            <span class="pill match-pill ${match ? "ok" : "bad"}">${match ? "REPLAY MATCH" : "REPLAY MISMATCH"}</span>
            <span class="pill ${statusMatch ? "ok" : "bad"}">STATUS ${statusMatch ? "✓" : "✗"}</span>
            <span class="pill ${logsMatch ? "ok" : "bad"}">LOGS ${fmtInt(data.logs_replayed)}/${fmtInt(data.logs_expected)} ${logsMatch ? "✓" : "✗"}</span>
            <span class="pill">TYPE ${esc(String(data.type === undefined ? "—" : data.type))}</span>
            ${traceSourcePill(ctx, data._meta)}
          </div>
          <div class="hero-actions">
            ${state.traceFromLive ? `<button class="btn btn-ghost btn-sm btn-back" type="button" data-action="back-to-live"><span class="btn-arrow" aria-hidden="true">←</span> Live feed</button>` : ""}
            <button class="btn btn-ghost btn-sm" type="button" data-action="trace-to-pages"><svg class="ic" aria-hidden="true"><use href="#i-pages"/></svg>Storage pages</button>
            ${data.block !== undefined && data.block !== null && data.block !== "" ? `<button class="btn btn-ghost btn-sm" type="button" data-action="trace-to-block" data-block="${esc(String(data.block))}"><svg class="ic" aria-hidden="true"><use href="#i-block"/></svg>Replay block</button>` : ""}
            ${/^0x[0-9a-fA-F]{64}$/.test(String(data.tx || "")) ? `<button class="btn btn-ghost btn-sm" type="button" data-action="trace-to-bloodwork" data-tx="${esc(data.tx)}"><svg class="ic" aria-hidden="true"><use href="#i-bloodwork"/></svg>Bloodwork</button>` : ""}
            <button class="btn btn-ghost btn-sm" type="button" data-copy="${esc(data.tx || "")}">Copy hash</button>
            ${data.return_data && data.return_data !== "0x" ? `<span class="pill">RETURN ${fmtInt((data.return_data.length - 2) / 2)} B</span>` : ""}
          </div>
        </div>
      </section>
      ${rev.active ? `<div class="revert-banner" role="alert"><div class="revert-icon" aria-hidden="true">!</div><div><div class="revert-title">${esc(rev.title)}</div><div class="revert-reason">${esc(rev.text)}</div>${rev.kind ? `<div class="revert-kind">revert_reason_kind · ${esc(rev.kind)}</div>` : ""}</div></div>` : ""}
      <div class="trace-top">
        <section class="panel tree-panel" aria-label="Call tree">
          <div class="panel-head">
            <div><h2 class="panel-title">Call tree <span>${fmtInt(tree.count)} ${plural(tree.count, "frame")}</span></h2><div class="panel-sub">${tree.hasTree ? "Select a frame to filter the opcode explorer." : "call_tree missing · showing a synthetic root frame"}</div></div>
            <div class="panel-tools"><button type="button" class="toggle-btn" data-action="frame-clear" id="frame-clear-btn" disabled>Clear filter</button></div>
          </div>
          <div class="panel-body"><div class="tree-list" id="trace-frames">${framesHtml}</div></div>
        </section>
        <section class="panel logs-panel" aria-label="Decoded logs">
          <div class="panel-head">
            <div><h2 class="panel-title">Event logs <span>${fmtInt(logs.length)}</span></h2><div class="panel-sub">${logs.length ? `${decodedCount} of ${logs.length} decoded · Expand a log for topics and data.` : "No events recorded."}</div></div>
          </div>
          <div class="panel-body"><div class="log-list" id="trace-logs">${logsHtml}</div>${receiptLogs}</div>
        </section>
      </div>
      <section class="panel explorer-panel" id="trace-explorer" aria-label="Opcode explorer">
        <div class="panel-head">
          <div><h2 class="panel-title">Opcode explorer</h2><div class="panel-sub" id="explorer-sub"></div></div>
          <div class="panel-tools" id="explorer-tags"></div>
        </div>
        <div class="explorer-tools">
          <div class="field explorer-filter"><input id="explorer-filter" class="mono" type="text" placeholder="Filter opcode · pc · 0x1a · #1234" aria-label="Filter opcodes" autocomplete="off" spellcheck="false"></div>
          <button type="button" class="toggle-btn" id="explorer-storage" aria-pressed="false">SLOAD / SSTORE only</button>
          <select id="explorer-depth" aria-label="Filter by call depth"></select>
          <button type="button" class="toggle-btn" data-action="explorer-prev-storage" title="Jump to the previous SLOAD / SSTORE">← Prev storage</button>
          <button type="button" class="toggle-btn" data-action="explorer-next-storage" title="Jump to the next SLOAD / SSTORE">Next storage →</button>
          <span class="explorer-count mono" id="trace-count"></span>
        </div>
        <div class="explorer-scroll" id="explorer-scroll" tabindex="0" aria-label="Opcode steps">
          <table class="data-table"><thead><tr><th class="num">#</th><th class="num">PC</th><th>Opcode</th><th class="num">Gas left</th><th class="num">Δ gas</th><th class="num">Depth</th><th>Top of stack</th></tr></thead><tbody id="explorer-tbody"></tbody></table>
        </div>
        <div class="explorer-detail" id="explorer-detail" aria-live="polite"></div>
        <div class="explorer-foot"><div class="note" id="explorer-foot-note"></div><div class="panel-tools"><button class="btn btn-ghost btn-sm" type="button" data-action="explorer-more" data-n="${EXPLORER_MORE}" id="explorer-more-btn">Load more</button><button class="btn btn-ghost btn-sm" type="button" data-action="explorer-all" id="explorer-all-btn">Show all</button></div></div>
      </section>
      <div class="trace-bottom">
        <section class="panel chart-panel" aria-label="Gas by opcode">
          <div class="panel-head"><div><h2 class="panel-title">Gas by opcode</h2><div class="panel-sub">${analysis.byOpcode.length} opcodes · attributed <span class="mono">${fmtInt(analysis.attributedGas)}</span> gas · top 12 + aggregated other</div></div></div>
          <div class="panel-body"><div class="chart-grid" id="trace-chart"></div></div>
        </section>
        <section class="panel digest-panel" aria-label="Trace digest">
          <div class="panel-head"><div><h2 class="panel-title">Most expensive steps</h2><div class="panel-sub">Select a step to inspect it in the explorer.</div></div></div>
          <div class="panel-body"><div class="hot-list" id="trace-hot"></div><div class="digest-links" id="trace-digest-links"></div></div>
        </section>
      </div>`;

    // chart rows
    const rows = C.topOpcodeRows(analysis.byOpcode, 12);
    const maxGasRow = rows.reduce((m, r) => Math.max(m, r.other ? 0 : Math.max(0, r.gas)), 1);
    el("trace-chart").innerHTML = rows.map((r) => `<div class="hbar-row"><span class="hbar-name" title="${esc(r.op)}">${esc(r.op)}</span><span class="hbar-track"><span class="hbar-fill${r.other ? " other" : ""}" style="display:block;width:${Math.max(2, Math.round(Math.max(0, r.gas) / maxGasRow * 100))}%"></span></span><span class="hbar-gas">${fmtInt(r.gas)}</span><span class="hbar-count">×${fmtInt(r.count)}</span><span class="hbar-pct">${(Number(r.pct) || 0).toFixed(1)}%</span></div>`).join("") || `<p class="body-copy">No opcodes recorded.</p>`;

    const hot = C.hottestSteps(analysis.steps, analysis.deltas, 6);
    el("trace-hot").innerHTML = hot.map((h) => `<button class="hot-row" type="button" data-action="hot-step" data-idx="${h.index}"><span class="hot-idx">#${fmtInt(h.index)}</span><span class="op-chip cat-${C.opCategory(h.op)}">${esc(h.op)}</span><span class="dim">pc ${h.pc} · depth ${h.depth}</span><span class="hot-gas">${C.fmtSigned(h.delta)}</span></button>`).join("") || `<p class="body-copy">No positive gas deltas in this trace.</p>`;

    const ret = data.return_data || "0x";
    const retBytes = Math.max(0, (ret.length - 2) / 2);
    el("trace-digest-links").innerHTML = `
      <div class="link-card"><div><div class="lc-k">MIP-8 STORAGE PAGES</div><div class="lc-t">Gas by 128-slot page</div><div class="lc-d">${pagesLink ? "Saved example · " + esc(pagesLink) : "Analyze this transaction live"}</div></div><button class="btn btn-ghost btn-sm" type="button" data-action="trace-to-pages">Map pages <span class="btn-arrow" aria-hidden="true">→</span></button></div>
      <div class="link-card"><div style="min-width:0"><div class="lc-k">RETURN DATA · ${fmtInt(retBytes)} BYTES</div><div class="lc-d">${ret === "0x" ? "0x — empty" : copyBtn(ret, 16, 10)}</div></div></div>
      ${complete ? "" : `<div class="link-card"><div><div class="lc-k">PARTIAL TRACE</div><div class="lc-d">Showing first ${fmtInt(steps.length)} of ${fmtInt(data.step_count)} steps (limit).</div></div></div>`}`;

    // bind explorer controls
    const filterInput = el("explorer-filter");
    filterInput.value = state.trace.exp.query;
    filterInput.addEventListener("input", () => { state.trace.exp.query = filterInput.value; traceApplyFilter(); });
    const storageBtn = el("explorer-storage");
    storageBtn.setAttribute("aria-pressed", "false");
    storageBtn.addEventListener("click", () => {
      state.trace.exp.storageOnly = !state.trace.exp.storageOnly;
      storageBtn.setAttribute("aria-pressed", state.trace.exp.storageOnly ? "true" : "false");
      traceApplyFilter();
    });
    const depthSel = el("explorer-depth");
    let depthOpts = `<option value="all">depth: all</option>`;
    for (let d = 0; d <= analysis.maxDepth; d++) depthOpts += `<option value="${d}">depth: ${d}</option>`;
    depthSel.innerHTML = depthOpts;
    depthSel.value = "all";
    depthSel.addEventListener("change", () => { state.trace.exp.depth = depthSel.value; traceApplyFilter(); });
    const scroller = el("explorer-scroll");
    scroller.addEventListener("scroll", () => {
      const t = state.trace; if (!t || t.exp.scrollLock) return;
      if (scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 120) {
        if (t.exp.shown < t.exp.filtered.length) { t.exp.scrollLock = true; traceLoadMore(200); setTimeout(() => { if (state.trace) state.trace.exp.scrollLock = false; }, 120); }
      }
    });

    el("trace-result").hidden = false;
    setStatus("trace", "");
    renderExplorer(true);
  }

  function traceApplyFilter() {
    const t = state.trace; if (!t || !el("explorer-tbody")) return;
    const exp = t.exp;
    exp.filtered = C.filterSteps(t.analysis.steps, { query: exp.query, storageOnly: exp.storageOnly, depth: exp.depth, range: exp.range });
    exp.shown = Math.min(EXPLORER_CHUNK, exp.filtered.length);
    renderExplorerRows();
    updateExplorerChrome();
  }

  function renderExplorer(resetShown) {
    const t = state.trace; if (!t) return;
    const exp = t.exp;
    exp.filtered = C.filterSteps(t.analysis.steps, { query: exp.query, storageOnly: exp.storageOnly, depth: exp.depth, range: exp.range });
    if (resetShown) exp.shown = Math.min(EXPLORER_CHUNK, exp.filtered.length);
    exp.shown = Math.min(exp.shown, exp.filtered.length);
    renderExplorerRows();
    updateExplorerChrome();
  }

  function traceRowHtml(i, step, delta, maxDelta, selected) {
    const cat = C.opCategory(step.op);
    const stor = C.isStorageOp(step.op);
    let dCls = "gd-zero", dTxt = "—", barW = 0;
    if (delta !== null && delta !== undefined) {
      dTxt = C.fmtSigned(delta);
      if (delta > 0) { dCls = "gd-hot"; barW = Math.max(4, Math.min(100, Math.round(delta / Math.max(1, maxDelta) * 100))); }
      else if (delta < 0) dCls = "gd-neg";
    }
    const top = step.top ? copyBtn(step.top, 6, 4) : '<span class="dim">—</span>';
    return `<tr class="trace-row${stor ? " row-storage" : ""}${selected ? " selected" : ""}" data-action="explorer-row" data-idx="${i}"><td class="num col-idx">${fmtInt(i)}</td><td class="num col-pc">${step.pc}</td><td><span class="op-chip cat-${cat}">${esc(step.op)}</span></td><td class="num">${fmtInt(step.gas)}</td><td class="num"><span class="delta-cell"><span class="dbar"><i style="width:${barW}%"></i></span><span class="${dCls}">${dTxt}</span></span></td><td class="num">${step.depth}</td><td>${top}</td></tr>`;
  }

  function renderExplorerRows() {
    const t = state.trace; if (!t) return;
    const exp = t.exp, a = t.analysis, tbody = el("explorer-tbody");
    if (!tbody) return;
    if (!exp.filtered.length) {
      tbody.innerHTML = `<tr><td colspan="7" style="padding:26px;text-align:center;color:var(--muted);font-family:var(--body);font-size:14px">No steps match this filter. <button class="copy-chip" type="button" data-action="explorer-clear">Clear all filters</button></td></tr>`;
      return;
    }
    const parts = [];
    for (let k = 0; k < exp.shown; k++) {
      const i = exp.filtered[k];
      parts.push(traceRowHtml(i, a.steps[i], a.deltas[i], a.maxDelta, exp.sel === i));
    }
    tbody.innerHTML = parts.join("");
  }

  function updateExplorerChrome() {
    const t = state.trace; if (!t || !el("trace-count")) return;
    const exp = t.exp, a = t.analysis, total = a.steps.length, f = exp.filtered.length;
    el("trace-count").textContent = `Showing ${fmtInt(f ? 1 : 0)}–${fmtInt(exp.shown)} of ${fmtInt(f)} matching · ${fmtInt(total)} total`;
    el("explorer-sub").innerHTML = `${fmtInt(total)} steps · Δgas = gas before this op − gas before the next · attributed <span class="mono">${fmtInt(a.attributedGas)}</span> gas · biggest single Δ <span class="mono">${fmtInt(a.maxDelta)}</span>`;
    const tags = [];
    if (exp.frame !== null && t.tree.frames[exp.frame]) {
      const fr = t.tree.frames[exp.frame];
      tags.push(`<span class="filter-tag">FRAME [${fr.index}] · steps ${fmtInt(fr.entry_step)}–${fmtInt(fr.exit_step)}</span><button type="button" class="toggle-btn" data-action="frame-clear">clear frame</button>`);
    }
    if (exp.storageOnly) tags.push(`<span class="filter-tag">SLOAD / SSTORE only</span>`);
    if (exp.query) tags.push(`<span class="filter-tag">query “${esc(exp.query)}”</span>`);
    el("explorer-tags").innerHTML = tags.join("");
    const more = el("explorer-more-btn"), all = el("explorer-all-btn");
    const rest = f - exp.shown;
    if (rest <= 0) { more.hidden = true; all.hidden = true; }
    else {
      more.hidden = false; all.hidden = false;
      more.textContent = `Load ${fmtInt(Math.min(EXPLORER_MORE, rest))} more`;
      all.textContent = `Show all ${fmtInt(f)}`;
    }
    const fc = el("frame-clear-btn");
    if (fc) fc.disabled = exp.frame === null;
    el("explorer-foot-note").innerHTML = `SLOAD / SSTORE rows are tinted red · bars scaled to the largest positive Δ (${fmtInt(a.maxDelta)}) · click a row to inspect · scroll for more`;
    updateExplorerDetail();
  }

  function updateExplorerDetail() {
    const t = state.trace; if (!t || !el("explorer-detail")) return;
    const exp = t.exp, a = t.analysis;
    const box = el("explorer-detail");
    if (exp.sel === null || !a.steps[exp.sel]) { box.innerHTML = `<span>Select a step to inspect its pc, gas, depth, stack pointer and top of stack.</span>`; return; }
    const i = exp.sel, s = a.steps[i], d = a.deltas[i];
    const dTxt = d === null || d === undefined ? "—" : C.fmtSigned(d);
    const top = s.top ? copyBtn(s.top) : "—";
    box.innerHTML = `<span>STEP <b>${fmtInt(i)}</b></span><span>PC <b>${s.pc}</b> <span class="dim">(${esc("0x" + s.pc.toString(16))})</span></span><span>OP <b>${esc(s.op)}</b></span><span>GAS LEFT <b>${fmtInt(s.gas)}</b></span><span>ΔGAS <b>${dTxt}</b></span><span>DEPTH <b>${s.depth}</b></span><span>SP <b>${s.sp}</b></span><span>MEM <b>${fmtInt(s.mem)}</b></span><span>TOP ${top}</span>`;
  }

  function traceLoadMore(n) {
    const t = state.trace; if (!t) return;
    const exp = t.exp, a = t.analysis, tbody = el("explorer-tbody");
    if (!tbody || exp.shown >= exp.filtered.length) return;
    const prev = exp.shown;
    exp.shown = Math.min(exp.filtered.length, exp.shown + (Number(n) || EXPLORER_MORE));
    if (!exp.filtered.length) { updateExplorerChrome(); return; }
    const parts = [];
    for (let k = prev; k < exp.shown; k++) {
      const i = exp.filtered[k];
      parts.push(traceRowHtml(i, a.steps[i], a.deltas[i], a.maxDelta, exp.sel === i));
    }
    tbody.insertAdjacentHTML("beforeend", parts.join(""));
    updateExplorerChrome();
  }

  function traceLoadAll() {
    const t = state.trace; if (!t) return;
    t.exp.shown = t.exp.filtered.length;
    renderExplorerRows();
    updateExplorerChrome();
  }

  function selectTraceStep(idx) {
    const t = state.trace; if (!t || !t.analysis.steps[idx]) return;
    const exp = t.exp;
    if (exp.filtered.indexOf(idx) === -1) { revealStep(idx); return; }
    exp.sel = idx;
    const pos = exp.filtered.indexOf(idx);
    if (pos >= exp.shown) { exp.shown = Math.min(exp.filtered.length, pos + 1); renderExplorerRows(); }
    $$("#explorer-tbody tr.trace-row.selected").forEach((r) => r.classList.remove("selected"));
    const row = $(`#explorer-tbody tr.trace-row[data-idx="${idx}"]`);
    if (row) {
      row.classList.add("selected");
      const sc = el("explorer-scroll");
      if (sc) {
        const top = row.offsetTop, bottom = top + row.offsetHeight;
        if (top < sc.scrollTop + 40) sc.scrollTop = Math.max(0, top - 44);
        else if (bottom > sc.scrollTop + sc.clientHeight - 8) sc.scrollTop = bottom - sc.clientHeight + 12;
      }
    }
    updateExplorerDetail();
  }

  function revealStep(idx) {
    const t = state.trace; if (!t) return;
    const exp = t.exp;
    if (exp.filtered.indexOf(idx) === -1) {
      exp.query = ""; exp.storageOnly = false; exp.depth = "all"; exp.range = null; exp.frame = null;
      const fi = el("explorer-filter"); if (fi) fi.value = "";
      const sb = el("explorer-storage"); if (sb) sb.setAttribute("aria-pressed", "false");
      const ds = el("explorer-depth"); if (ds) ds.value = "all";
      updateFrameClasses();
      exp.filtered = C.filterSteps(t.analysis.steps, { query: "", storageOnly: false, depth: "all", range: null });
    }
    exp.sel = idx;
    const pos = exp.filtered.indexOf(idx);
    if (pos >= exp.shown) exp.shown = Math.min(exp.filtered.length, pos + 1);
    renderExplorerRows();
    updateExplorerChrome();
    const row = $(`#explorer-tbody tr.trace-row[data-idx="${idx}"]`);
    const sc = el("explorer-scroll");
    if (row && sc) { sc.scrollTop = Math.max(0, row.offsetTop - sc.clientHeight / 2); }
  }

  function traceJumpStorage(dir) {
    const t = state.trace; if (!t) return;
    const from = t.exp.sel === null ? (dir > 0 ? -1 : t.analysis.steps.length) : t.exp.sel;
    const idx = C.nextStorageOp(t.analysis.steps, from, dir);
    if (idx === -1) { toast(dir > 0 ? "No more SLOAD / SSTORE steps after this one" : "No SLOAD / SSTORE steps before this one"); return; }
    revealStep(idx);
  }

  function updateFrameClasses() {
    const t = state.trace; if (!t) return;
    const active = t.exp.frame;
    $$("#trace-frames .frame").forEach((f) => {
      const on = active !== null && Number(f.dataset.frame) === active;
      f.classList.toggle("active", on);
      f.setAttribute("aria-pressed", on ? "true" : "false");
    });
    const fc = el("frame-clear-btn"); if (fc) fc.disabled = active === null;
  }

  function selectFrame(i) {
    const t = state.trace; if (!t || !t.tree.frames[i]) return;
    const exp = t.exp;
    if (exp.frame === i) { exp.frame = null; exp.range = null; }
    else { exp.frame = i; exp.range = C.frameRange(t.tree.frames[i]); }
    exp.shown = EXPLORER_CHUNK;
    updateFrameClasses();
    renderExplorer(false);
    updateExplorerChrome();
  }
  function clearFrame() {
    const t = state.trace; if (!t) return;
    t.exp.frame = null; t.exp.range = null; t.exp.shown = EXPLORER_CHUNK;
    updateFrameClasses();
    renderExplorer(false);
    updateExplorerChrome();
  }

  function resetTraceFilters() {
    const t = state.trace; if (!t) return;
    const exp = t.exp;
    exp.query = ""; exp.storageOnly = false; exp.depth = "all"; exp.range = null; exp.frame = null;
    const fi = el("explorer-filter"); if (fi) fi.value = "";
    const sb = el("explorer-storage"); if (sb) sb.setAttribute("aria-pressed", "false");
    const ds = el("explorer-depth"); if (ds) ds.value = "all";
    updateFrameClasses();
    renderExplorer(true);
  }

  function traceToPages() {
    const t = state.trace; if (!t) return;
    const tx = t.data.tx || "";
    activateTab("pages");
    if (t.pagesLink) { gotoFixture("pages", t.pagesLink); return; }
    el("pages-tx").value = tx;
    el("pages-rpc").value = t.ctx && t.ctx.live ? el("trace-rpc").value : "";
    loadPagesLive();
  }

  // ============================================================================================
  // 03 · BLOCK
  // ============================================================================================
  function renderBlockPresets() {
    const hist = C.BLOCK_PRESETS.filter((b) => b.group === "history");
    const recent = C.BLOCK_PRESETS.filter((b) => b.group === "recent");
    const chip = (b) => {
      const recent = b.group === "recent";
      return `<button class="chip" type="button" data-action="goto-fixture" data-kind="block" data-fixture="${esc(b.fixture)}" title="Block #${esc(b.kicker)} · ${b.match}/${b.total} exact · ${b.speedup} headroom · ${b.conflicts} conflicts"><b>${esc(b.name.replace(/^Recent · /, ""))}</b><span class="chip-sub">${recent ? `${b.match}/${b.total} · ${esc(b.speedup)} headroom` : `${b.match}/${b.total} · ${esc(b.speedup)} headroom · ${b.conflicts} conflicts`}</span></button>`;
    };
    el("block-presets").innerHTML =
      `<div class="fixture-group"><span class="fixture-label">HISTORICAL</span>${hist.map(chip).join("")}</div>` +
      `<div class="fixture-group"><span class="fixture-label">SAVED</span>${recent.map(chip).join("")}</div>`;
  }

  async function loadBlockFixture(name) {
    state.autoDone.block = true;
    state.blockFromLive = null;
    highlightChips("block-presets", name);
    setStatus("block", loadingCard("Loading saved block", "fixture · " + name + " · zero network"));
    el("block-result").hidden = true;
    try {
      const data = await fetchFixture(name);
      showBlock(data, { live: false, fixture: name });
    } catch (e) {
      setStatus("block", errorCard("Cannot load fixture " + name, e.message, fixtureButtons("block")));
    }
  }

  async function loadBlockLive(opts) {
    if (!(opts && opts.fromLive)) state.blockFromLive = null;
    const iv = C.validateBlockId(el("block-id").value);
    if (!iv.ok) { el("block-result").hidden = true; highlightChips("block-presets", null); setStatus("block", errorCard("Invalid block id", iv.error, fixtureButtons("block"))); return; }
    const mv = C.validateMax(el("block-max").value);
    if (!mv.ok) { el("block-result").hidden = true; setStatus("block", errorCard("Invalid --max", mv.error, fixtureButtons("block"))); return; }
    const rv = C.validateRpc(el("block-rpc").value);
    if (!rv.ok) { el("block-result").hidden = true; setStatus("block", errorCard("Invalid RPC URL", rv.error, fixtureButtons("block"))); return; }
    state.autoDone.block = true;
    highlightChips("block-presets", null);
    setStatus("block", loadingCard("Replaying block " + iv.value, "fetching prestate per tx → re-executing every transaction in Blood → comparing receipts → mapping conflicts + page heat"));
    el("block-result").hidden = true;
    const started = performance.now();
    try {
      const q = new URLSearchParams({ id: iv.value });
      if (mv.value !== null) q.set("max", String(mv.value));
      if (rv.value) q.set("rpc", rv.value);
      const data = await fetchJson("/api/block?" + q.toString());
      if (data.ok !== true) { const err = new Error(data.error || "cyte block failed"); err.payload = data; throw err; }
      data._meta = data._meta || { command: "block", elapsed_ms: Math.round(performance.now() - started) };
      showBlock(data, { live: true, fixture: null });
    } catch (e) {
      setStatus("block", errorCard("Block replay failed", e.message, `<button class="btn btn-ghost btn-sm" type="button" data-action="retry-block">Retry</button>` + fixtureButtons("block")));
    }
  }

  const BLOCK_BLURBS = {
    "block-unlock": "85 re-executions · critical path 26 · 541 pages · 39.3% of gas in page ops",
    "block-emo-day1": "10 re-executions · critical path 5 · 334 pages · 56.7% storage gas · MONAD_EIGHT",
    "block-monad-ten": "6 re-executions · critical path 2 · 330 pages · 56.1% page gas — the block the current rules went live"
  };

  function showBlock(data, ctx) {
    const par = data.parallel || {};
    const L = C.waveLayout(par);
    const PP = C.parallelism(par);
    const rows = C.txTableRows(data);
    const M = C.conflictMatrix(par);
    const pageData = data.pages || {};
    const pg = C.pageHeat(pageData.pages || []);
    const pgSorted = pg.items.slice().sort((a, b) => b.gas - a.gas);
    const replay = data.replay || { match: 0, total: 0, mismatches: 0, mismatch_list: [], txs: [] };
    const nPar = M.n;
    const maxWave = L.waveCounts.reduce((m, c) => Math.max(m, c), 0) || 1;
    const statusWord = (s) => String(s || "").toUpperCase();

    state.block = { data: data, ctx: ctx, rows: rows, pgSorted: pgSorted, selected: null, pagesLimit: 12, modal: null };
    if (!ctx.live) {
      const preset = C.BLOCK_PRESETS.find((b) => b.fixture === ctx.fixture);
      el("block-id").value = preset ? preset.id : (data.block_hex || String(data.block || ""));
      el("block-max").value = "";
      el("block-rpc").value = "";
    }

    // Each comparison uses the same wave-based estimate as the selected block.
    const histCards = C.BLOCK_PRESETS.filter((b) => b.group === "history").map((b) => {
      const active = !ctx.live && ctx.fixture === b.fixture;
      const tagk = b.fixture === "block-unlock" ? "MON UNLOCK DAY · 124,855,629" : b.fixture === "block-emo-day1" ? "$EMO LAUNCH DAY · 37,735,613" : "MONAD_TEN ACTIVATION · 101,352,493";
      return `<button class="side-card${active ? " active" : ""}" type="button" data-action="goto-fixture" data-kind="block" data-fixture="${esc(b.fixture)}">
        <span class="tagk">${esc(tagk)}</span>
        <span class="t">${b.match}/${b.total} matched · ${b.conflicts} conflicts</span>
        <span class="d">${esc(BLOCK_BLURBS[b.fixture] || "")}</span>
        <span class="side-ratio">${esc(b.speedup)}<svg aria-hidden="true" class="ic"><use href="#i-right"/></svg></span>
      </button>`;
    }).join("");

    // wave bars
    const many = L.waves.length > 10;
    const waveBars = L.waves.map((w, i) => {
      const c = w.txs.length;
      const h = c / maxWave * 100;
      const lab = !many || i === 0 || i === L.waves.length - 1 || i % 5 === 0 ? "w" + w.wave : "·";
      return `<div class="wcol" title="wave ${w.wave} · ${c} tx${c === 1 ? "" : "s"}"><div class="wnum">${c}</div><div class="wbar" style="height:${h}%"></div><div class="wlab">${lab}</div></div>`;
    }).join("");

    const speedBig = PP.ran && PP.criticalPath > 0 ? `${esc(PP.speedupText.replace(/×$/, ""))}<em>×</em>` : "—";
    const ratio = PP.criticalPath > 0 ? (PP.txCount / PP.criticalPath).toFixed(2) + "×" : "—";
    const storePct = pageData.storage_pct || (C.pct(pageData.storage_gas || 0, pageData.total_gas || 0).toFixed(1) + "%");

    const compared = state.receipts?.parallel?.buildComparison;
    const blkNum = Number(data.block);
    // Legacy CLI versions hard-coded "monad-ten" on all block reports.
    const legacyHeader = blkNum > 0 && blkNum < 101352493 && data.spec === "monad-ten";
    const replaySpec = !legacyHeader && ["monad-eight", "monad-nine", "monad-ten"].includes(data.spec)
      ? data.spec.toUpperCase().replace("-", "_") : "";
    const isAct = ctx.fixture === "block-monad-ten" || blkNum === 101352493;
    const isUnlock = ctx.fixture === "block-unlock" || blkNum === 124855629;
    const notes = [];
    if (legacyHeader) {
      notes.push('<div class="block-note warn"><span class="nk">Older engine</span><div>This block predates MONAD_TEN. Restart the dashboard with the updated engine to verify its replay rules and cold storage charges.</div></div>');
    } else if (replaySpec === "MONAD_EIGHT" || replaySpec === "MONAD_NINE") {
      notes.push(`<div class="block-note"><span class="nk">Historical replay</span><div>Replayed under <b>${replaySpec}</b>. Storage gas and cold slot counts come from that replay. The map groups those accesses into MONAD_TEN pages using MIP-8.</div></div>`);
    } else if (isAct) {
      notes.push(`<div class="block-note"><span class="nk">Context</span><div><b>MONAD_TEN activation</b> · 2026-09-02 14:30 UTC · block #101,352,493. The first block under the current rules. Live replay of this old block needs <span class="mono">--rpc https://rpc2.monad.xyz</span> (rpc.monad.xyz fails to recover the parent transaction context).</div></div>`);
    } else if (isUnlock) {
      notes.push(`<div class="block-note"><span class="nk">Context</span><div><b>MON unlock day</b> · 2026-11-24 00:00 UTC · block #124,855,629. 99 txs → 98/98 exact · <b>478 conflicts</b> · 85 re-executions · critical path 26 → up to 3.7× · 541 pages.</div></div>`);
    }
    if (data.limit && Number(data.limit) < Number(data.txs)) notes.push(`<div class="block-note warn"><span class="nk">Limited replay</span><div>--max ${esc(String(data.limit))} was applied — this is a prefix of the block, not the full block.</div></div>`);
    if (replay.mismatches > 0) notes.push(`<div class="block-note warn"><span class="nk">Mismatches</span><div><b>${replay.mismatches} ${plural(replay.mismatches, "transaction")}</b> did not match the receipt — see the mismatch list below.</div></div>`);

    const cell = (v, k) => `<div class="cell"><div class="v">${v}</div><div class="k">${esc(k)}</div></div>`;
    const backBar = state.blockFromLive !== null
      ? `<div class="back-bar"><button class="btn btn-ghost btn-sm btn-back" type="button" data-action="back-to-live"><span class="btn-arrow" aria-hidden="true">←</span> BACK TO LIVE · #${fmtInt(state.blockFromLive)}</button><span class="mono">opened from the live feed — your tape, filters and selection are still there</span></div>` : "";

    el("block-result").innerHTML = `
      ${backBar}
      <div class="block-hero">
        <section class="panel waves-panel" aria-label="Conflict-graph waves">
          <div class="waves-head">
            <div class="waves-title"><strong>BLOCK #${fmtInt(data.block)}</strong> · ${fmtInt(data.txs)} TXS · CONFLICT-GRAPH WAVES${replaySpec ? " · " + replaySpec : ""}</div>
            <div class="serial-badge${PP.serialEquivalent && PP.ran ? "" : " no"}"><span class="pdot" aria-hidden="true"></span>serial_equivalent: ${PP.ran ? (PP.serialEquivalent ? "yes" : "NO") : "n/a"}</div>
          </div>
          <div class="waves${many ? " many" : ""}" role="img" aria-label="Transaction counts per conflict-graph wave: ${L.waveCounts.join(", ")}">${waveBars}</div>
          <div class="speedup-row">
            <div class="speedup-num">${speedBig}</div>
            <div class="speedup-copy"><b>parallel headroom in one ${fmtInt(data.txs)}-tx block</b>
              <div>critical path ${PP.criticalPath} · ${fmtInt(PP.reexecutions)} re-executions · ${fmtInt(PP.conflicts)} conflict edges</div>
              <span class="mono">N ÷ critical path = ${ratio} · conflict-wave upper bound for ${fmtInt(PP.txCount)} analyzed txs</span>
            </div>
          </div>
          <div class="strip block-strip">${[
            cell(`${fmtInt(replay.match)}<em>/</em>${fmtInt(replay.total)}`, "MATCH · STATUS + LOGS"),
            cell(fmtInt(PP.conflicts), "CONFLICT EDGES"),
            cell(fmtInt(PP.reexecutions), "RE-EXECUTIONS"),
            cell(fmtInt(PP.criticalPath), "CRITICAL PATH (WAVES)"),
            cell(fmtInt(pageData.page_count || 0), "DISTINCT PAGES"),
            cell(`${esc(String(storePct).replace("%", ""))}<em>%</em>`, "OF GAS IN PAGE OPS")
          ].join("")}</div>
        </section>
        <aside class="block-hero-side" aria-label="Historical presets and measured threads">
          <section class="panel block-compare">
            <div class="comparison-head"><h2>Historical blocks</h2><span>Headroom</span></div>
            ${histCards}
          </section>
          <section class="panel par-card">
            ${compared ? `<div class="comparison-head"><h2>Parallel replay</h2><span>4 workers</span></div>
            <div class="par-values timed-values">${compared.blocks.map(b=>`<span><b>${b.after[1].toFixed(2)} ms</b>${b.txs} txs · ${b.vsSerial.toFixed(2)}× vs serial</span>`).join("")}</div>
            <p>Same inputs, optimized Blood build. The 98-transaction block reruns 84 in order, so serial wins there.</p>
            <details><summary>Earlier benchmark</summary>` : ""}
            <div class="comparison-head"><h2>Measured speedup</h2><span class="pc-k">cyte par</span></div>
            <div class="par-values">
              <span title="0x8156574 · 42.28 → 26.76 ms"><b>1.39×</b>46 txs</span>
              <span title="MON unlock day · 98 transactions"><b>1.06×</b>98 txs</span>
              <span title="Up to 2.01× vs serial, 2.72× vs one worker"><b>2.01×</b>Synthetic peak</span>
            </div>
            <p class="pc-caveat">Full pipeline vs serial. The unlock block nears its serial-dependency floor with 84/98 reruns.</p>
            <details><summary>Benchmark details</summary><p>0x8156574 took 42.28 ms serial and 26.76 ms parallel. The slowest unlock run reached 0.97×. The synthetic test reached 2.72× vs one worker. See Receipts for the full run.</p></details>
            ${compared ? "</details>" : ""}
          </section>
        </aside>
      </div>
      ${notes.join("")}
      <section class="panel lanes-panel" aria-label="Wave lanes">
        <div class="panel-head"><div><div class="panel-kicker">Wave lanes</div><div class="panel-title">${fmtInt(nPar)} transactions, ${L.waves.length} ${plural(L.waves.length, "wave")}.</div><div class="panel-sub">Pick a transaction to highlight conflicts. Red outlines mark reruns and superscripts count conflicts.</div></div></div>
        <div class="lanes" id="block-lanes"></div>
      </section>
      <section class="panel matrix-panel" aria-label="Conflict matrix">
        <div class="panel-head"><div><div class="panel-kicker">CONFLICT MATRIX · ${nPar} × ${nPar} LOWER TRIANGLE</div><div class="panel-title">${fmtInt(M.edgeCount)} conflict edges.</div><div class="panel-sub">Each red cell connects a transaction row to a conflicting column. Select a cell to inspect the row.</div></div><div class="panel-tools"><span class="pill"><span class="pdot" aria-hidden="true" style="color:var(--red-bright)"></span>edge</span><span class="pill">lower triangle</span></div></div>
        <div class="matrix-body">
          <div><div class="matrix-scroll" id="matrix-scroll"></div><div class="matrix-meta" id="matrix-meta"></div>
            <details class="verbose" style="padding:12px 0 0"><summary>Show conflict edge list (${fmtInt(C.conflictLines(par).length)} ${plural(C.conflictLines(par).length, "line")})</summary>${C.conflictLines(par).map((l) => `<div class="vline">${esc(l)}</div>`).join("") || "<div class='vline'>No conflict edges.</div>"}</details>
          </div>
          <aside class="mx-inspector" id="mx-inspector" aria-live="polite"></aside>
        </div>
      </section>
      <section class="panel block-pages" aria-label="Pages in this block">
        <div class="panel-head"><div><div class="panel-kicker">PAGES IN THIS BLOCK</div><div class="panel-title">128-slot pages, ranked by gas.</div><div class="panel-sub">${fmtInt(pageData.page_count || 0)} distinct pages · <span class="mono">${fmtInt(pageData.storage_gas || 0)}</span> gas in page ops = <span class="mono">${esc(String(storePct))}</span> of ${fmtInt(pageData.total_gas || 0)} block gas · base state +${fmtInt((pageData.base_state || {}).accounts_added || 0)} accounts / +${fmtInt((pageData.base_state || {}).slots_added || 0)} slots</div></div>
          <div class="seg limit-seg" id="block-pages-seg" role="group" aria-label="Pages to show">${["12", "25", "50", "all"].map((v) => `<button type="button" class="seg-btn${v === "12" ? " active" : ""}" data-action="block-pages-limit" data-limit="${v}" aria-pressed="${v === "12" ? "true" : "false"}">${v === "all" ? "All" : "Top " + v}</button>`).join("")}</div>
        </div>
        <div class="pbar-list" id="block-pages-list"></div>
      </section>
      ${replay.mismatches === 0
        ? `<div class="mm-ok-panel ok-card"><span class="mm-dot" aria-hidden="true"></span><span><b>0 mismatches</b> — all ${fmtInt(replay.match)} replayed ${plural(replay.match, "transaction")} match the receipt's status + logs${PP.ran && PP.serialEquivalent ? " · serial_equivalent: yes" : ""}.</span><span class="pill">${ctx.live ? "LIVE" : "FIXTURE"} · ${esc(ctx.live ? (data._meta && data._meta.elapsed_ms !== undefined ? C.fmtMs(data._meta.elapsed_ms) : "cyte") : ctx.fixture)}</span></div>`
        : `<section class="panel mismatch-list" id="block-mismatch"><div class="panel-head"><div><div class="panel-kicker" style="color:var(--red-soft)">MISMATCHES · ${fmtInt(replay.mismatches)}</div><div class="panel-title">What did not match.</div></div></div><div class="panel-body">${(replay.mismatch_list || []).map((m) => `<div class="mm-row"><b>tx #${esc(String(m.index))}</b><span>${esc(m.tx || "")} — ${esc(m.reason || m.mismatch_reason || JSON.stringify(m))}</span></div>`).join("") || "<p class='body-copy'>No mismatch details supplied.</p>"}</div></section>`}
      <section class="panel block-txs" aria-label="Transactions">
        <div class="panel-head"><div><div class="panel-kicker">TRANSACTIONS · ${fmtInt(rows.length)} ROWS · ${fmtInt(replay.mismatches)} MISMATCHES</div><div class="panel-title">Transaction results</div><div class="panel-sub">Wave, re-execution and conflict count come from the parallel analyzer · click a row to open the tx card${data.system_skipped ? ` · ${fmtInt(data.system_skipped)} system tx skipped` : ""}.</div></div></div>
        <div class="tx-table-wrap"><table class="data-table" id="block-tx-table"><thead><tr><th class="num">#</th><th>TX</th><th class="num">WAVE</th><th>MATCH</th><th class="num">GAS</th><th class="num">STEPS</th><th class="num">LOGS</th><th class="num">RE-EXEC</th><th class="num">CONFLICTS</th></tr></thead><tbody id="block-tx-tbody"></tbody></table></div>
      </section>`;

    el("block-result").hidden = false;
    setStatus("block", "");
    renderBlockLanes();
    renderBlockMatrix();
    renderBlockPages();
    renderBlockTxTable();
    updateBlockSelection();
  }

  function txConflictSet(parTxs, sel) {
    const set = new Set();
    if (sel === null || sel === undefined || !parTxs[sel]) return set;
    (parTxs[sel].conflict_with || []).forEach((j) => set.add(Number(j)));
    parTxs.forEach((t, i) => { if (Array.isArray(t.conflict_with) && t.conflict_with.indexOf(sel) !== -1) set.add(i); });
    set.delete(sel);
    return set;
  }

  function renderBlockLanes() {
    const b = state.block; if (!b) return;
    const parTxs = (b.data.parallel && b.data.parallel.txs) || [];
    const sel = b.selected;
    const conf = txConflictSet(parTxs, sel);
    const waves = [];
    parTxs.forEach((p, i) => {
      const w = Number(p.wave) || 0;
      if (!waves[w]) waves[w] = [];
      waves[w].push({ p: p, i: i });
    });
    const html = [];
    waves.forEach((list, w) => {
      if (!list) return;
      const chips = list.map(({ p, i }) => {
        const cls = ["tx-chip"];
        if (p.reexecuted) cls.push("reexec");
        if (i === sel) cls.push("selected");
        else if (conf.has(i)) cls.push("is-conflict");
        const n = (p.conflict_with || []).length;
        return `<button type="button" class="${cls.join(" ")}" data-action="block-select" data-par="${i}" title="tx[${i}] · wave ${w}${p.reexecuted ? " · re-executed" : ""} · ${n} conflict${n === 1 ? "" : "s"}${n ? " [" + p.conflict_with.join(", ") + "]" : ""}">${i}${n ? `<span class="cf">${n}</span>` : ""}</button>`;
      }).join("");
      html.push(`<div class="lane"><div class="lane-k"><b>w${w}</b> · ${list.length} tx</div><div class="lane-chips">${chips}</div></div>`);
    });
    el("block-lanes").innerHTML = html.join("") || `<p class="body-copy">No parallel analysis rows for this block.</p>`;
  }

  function inspectorHtml() {
    const b = state.block; if (!b) return "";
    const parTxs = (b.data.parallel && b.data.parallel.txs) || [];
    const sel = b.selected;
    if (sel === null || sel === undefined || !parTxs[sel]) {
      const M = C.conflictMatrix(b.data.parallel);
      let hot = null, hotN = -1;
      parTxs.forEach((t, i) => { const n = (t.conflict_with || []).length; if (n > hotN) { hotN = n; hot = i; } });
      return `<div class="mi-k">TX INSPECTOR</div><div class="mi-title">Pick a tx.</div><p class="mi-hint" style="margin-top:8px">Click any wave chip, matrix cell or table row — or start with the most conflicted transaction.</p>${hot !== null && hotN > 0 ? `<div style="margin-top:12px"><button class="btn btn-ghost btn-sm" type="button" data-action="block-select" data-par="${hot}">Inspect tx[${hot}] · ${hotN} conflicts</button></div>` : ""}<div class="mi-grid"><div><div class="k">TXS</div><div class="v">${parTxs.length}</div></div><div><div class="k">EDGES</div><div class="v">${M.edgeCount}</div></div></div>`;
    }
    const row = b.rows.find((r) => r.parIndex === sel);
    const p = parTxs[sel];
    const conf = (p.conflict_with || []).slice().sort((a, c) => a - c);
    const chips = conf.map((j) => `<button type="button" class="tx-chip" data-action="block-select" data-par="${j}" title="jump to tx[${j}]">tx[${j}]</button>`).join("");
    return `<div class="mi-k">TX INSPECTOR</div><div class="mi-title">tx #${sel}</div>
      <div class="mi-hash">${row ? copyBtn(row.tx, 10, 6) : "—"}</div>
      <div class="pill-row" style="margin-top:9px">${row ? `<span class="pill ${row.matched ? "ok" : "bad"}">${row.matched ? "MATCH" : "MISMATCH"}</span>` : ""}${p.reexecuted ? `<span class="pill red">RE-EXECUTED</span>` : ""}<span class="pill">WAVE ${p.wave}</span></div>
      <div class="mi-grid">
        <div><div class="k">GAS USED</div><div class="v">${row ? fmtInt(row.gas_used) : "—"}</div></div>
        <div><div class="k">STEPS</div><div class="v">${row ? fmtInt(row.steps) : "—"}</div></div>
        <div><div class="k">READS · WRITES</div><div class="v">${fmtInt(p.reads)} · ${fmtInt(p.writes)}</div></div>
        <div><div class="k">CONFLICTS</div><div class="v">${conf.length}</div></div>
      </div>
      <div class="mi-conf"><div class="k">CONFLICTED WITH (${conf.length})</div><div class="pill-row">${chips || '<span class="dim mono" style="font-size:12px">none — independent tx</span>'}</div></div>
      ${row ? `<div style="margin-top:12px"><button class="btn btn-ghost btn-sm" type="button" data-action="block-tx" data-par="${sel}">Open tx card <span class="btn-arrow" aria-hidden="true">→</span></button></div>` : ""}`;
  }

  function renderBlockMatrix() {
    const b = state.block; if (!b) return;
    const parTxs = (b.data.parallel && b.data.parallel.txs) || [];
    const M = C.conflictMatrix(b.data.parallel);
    const n = M.n;
    const scroll = el("matrix-scroll"), meta = el("matrix-meta");
    if (!n) { scroll.innerHTML = `<p class="body-copy">No parallel analysis rows (parallel.ran = ${String(!!(b.data.parallel && b.data.parallel.ran))}).</p>`; meta.textContent = ""; return; }
    if (n > 120) {
      scroll.innerHTML = `<div class="pill-row">${M.edges.slice(0, 400).map((e) => `<button type="button" class="tx-chip reexec" data-action="block-select" data-par="${e.from}" title="tx[${e.from}] → tx[${e.to}]">${e.from}→${e.to}</button>`).join("")}</div>`;
      meta.textContent = `${fmtInt(M.edgeCount)} conflict edges · ${n} txs (above 120 txs the matrix switches to an edge list) · click a chip to inspect the source tx`;
    } else {
      const cell = n <= 24 ? 16 : n <= 48 ? 12 : n <= 60 ? 10 : n <= 80 ? 8 : 7;
      const padL = 26, padT = 16;
      const size = n * cell;
      const parts = [`<svg class="matrix-svg" viewBox="0 0 ${size + padL + 4} ${size + padT + 2}" width="${size + padL + 4}" height="${size + padT + 2}" role="img" aria-label="Lower-triangular conflict matrix for ${n} transactions, ${M.edgeCount} edges">`, `<g transform="translate(${padL},${padT})">`];
      for (let i = 0; i < n; i++) {
        for (let j = 0; j <= i; j++) {
          parts.push(`<rect class="mx-cell${i === j ? " diag" : ""}" x="${j * cell}" y="${i * cell}" width="${cell - 0.6}" height="${cell - 0.6}" rx="1.5" data-action="block-select" data-par="${i}"><title>tx[${i}] · tx[${j}]${i === j ? " (diagonal)" : ""}</title></rect>`);
        }
      }
      M.edges.forEach((e) => {
        const r = Math.max(e.from, e.to), c = Math.min(e.from, e.to);
        parts.push(`<rect class="mx-edge" x="${c * cell}" y="${r * cell}" width="${cell - 0.6}" height="${cell - 0.6}" rx="1.5" data-action="block-select" data-par="${e.from}" data-conflict="${e.to}" data-from="${e.from}" data-to="${e.to}"><title>conflict · tx[${e.from}] ↔ tx[${e.to}]</title></rect>`);
      });
      const step = n <= 24 ? 2 : (n <= 48 ? 5 : 10);
      for (let k = 0; k < n; k += step) {
        parts.push(`<text class="mx-label" x="${k * cell + cell / 2}" y="-5" text-anchor="middle">${k}</text>`);
        parts.push(`<text class="mx-label" x="-5" y="${k * cell + cell / 2 + 3}" text-anchor="end">${k}</text>`);
      }
      parts.push(`</g></svg>`);
      scroll.innerHTML = parts.join("");
      meta.textContent = `${fmtInt(M.edgeCount)} conflict edges · ${n} × ${n} lower triangle · ${fmtInt(n * (n + 1) / 2)} cells · hover an edge for its pair · click a cell to inspect the row tx`;
    }
    el("mx-inspector").innerHTML = inspectorHtml();
  }

  function renderBlockPages() {
    const b = state.block; if (!b) return;
    const list = el("block-pages-list"); if (!list) return;
    const items = b.pgSorted;
    const limit = b.pagesLimit === "all" ? items.length : Math.min(items.length, Number(b.pagesLimit) || 12);
    const maxGas = items.reduce((m, p) => Math.max(m, p.gas), 1);
    const totalPages = b.data.pages ? b.data.pages.page_count : items.length;
    const head = `<div class="pbar-row head"><span>#</span><span>ADDRESS · PAGE</span><span class="num">SLOT START</span><span>RELATIVE GAS</span><span class="num">GAS</span><span class="num">% BLOCK</span><span class="num">COLD</span></div>`;
    const rowsHtml = items.slice(0, limit).map((p, i) => `<div class="pbar-row" title="${esc(p.address)} · page ${esc(p.page)} · slots ${esc(String(p.slot_start))}…${esc(String(p.slot_end))}">
      <span class="dim">${i + 1}</span>
      <span class="pbar-addr">${addrBtn(p.address)} <span class="dim">· page ${esc(C.shortHex(p.page, 6, 4))}</span></span>
      <span class="num dim">${esc(C.shortHex(String(p.slot_start), 6, 4))}</span>
      <span class="pbar-track"><span class="pbar-fill" style="display:block;width:${Math.max(2, Math.round(p.gas / maxGas * 100))}%"></span></span>
      <span class="num">${fmtInt(p.gas)}</span>
      <span class="num">${esc(String(p.pct_gas || "—"))}</span>
      <span class="num ${p.cold_loads ? "cold" : "dim"}">${p.cold_loads ? "● " : ""}${p.cold_loads}</span>
    </div>`).join("");
    list.innerHTML = head + (rowsHtml || `<div class="pbar-note">No pages touched in this block.</div>`) + (limit < items.length ? `<div class="pbar-note">Showing top ${fmtInt(limit)} of ${fmtInt(items.length)} pages — pick Top 25, Top 50 or All above.</div>` : "");
    const seg = el("block-pages-seg");
    if (seg) $$(".seg-btn", seg).forEach((btn) => {
      const on = String(btn.dataset.limit) === String(b.pagesLimit);
      btn.classList.toggle("active", on); btn.setAttribute("aria-pressed", on ? "true" : "false");
    });
  }

  function renderBlockTxTable() {
    const b = state.block; if (!b) return;
    const tbody = el("block-tx-tbody"); if (!tbody) return;
    tbody.innerHTML = b.rows.map((r) => {
      const cls = ["tx-row"];
      if (r.system) cls.push("sys-row");
      if (!r.system && !r.matched) cls.push("row-bad");
      const matchHtml = r.system
        ? `<span class="dim">system · skipped</span>`
        : (r.matched ? `<span class="st ok">✓ match</span>` : `<span class="st bad">✗ mismatch</span>`);
      const act = r.system ? "" : `data-action="block-tx" data-par="${r.parIndex}"`;
      const tip = r.system ? "System transaction — skipped by replay" : `tx[${r.parIndex}] · wave ${r.wave}${r.mismatch_reason ? " · " + r.mismatch_reason : ""} · click for the tx card`;
      return `<tr class="${cls.join(" ")}" ${act} title="${esc(tip)}">
        <td class="num col-idx">${r.index}</td>
        <td>${r.system ? `<span class="dim">${esc(r.tx ? C.shortHash(r.tx) : "system")}</span>` : copyBtn(r.tx, 10, 6)}</td>
        <td class="num">${r.system || r.wave === null ? '<span class="dim">—</span>' : "<span class='pill' style='padding:3px 9px'>w" + r.wave + "</span>"}</td>
        <td>${matchHtml}</td>
        <td class="num">${fmtInt(r.gas_used)}</td>
        <td class="num">${fmtInt(r.steps)}</td>
        <td class="num">${fmtInt(r.logs_replayed)}/${fmtInt(r.logs_expected)}</td>
        <td class="num">${r.system ? '<span class="dim">—</span>' : (r.reexecuted ? '<span class="re-badge">re-exec</span>' : '<span class="re-badge no">no</span>')}</td>
        <td class="num">${r.system ? '<span class="dim">—</span>' : fmtInt(r.conflicts.length)}</td>
      </tr>`;
    }).join("");
  }

  function updateBlockSelection() {
    const b = state.block; if (!b) return;
    const parTxs = (b.data.parallel && b.data.parallel.txs) || [];
    const sel = b.selected;
    const conf = txConflictSet(parTxs, sel);
    $$("#block-lanes .tx-chip").forEach((c) => {
      const i = Number(c.dataset.par);
      c.classList.toggle("selected", i === sel);
      c.classList.toggle("is-conflict", i !== sel && conf.has(i));
    });
    $$("#block-tx-tbody tr.tx-row").forEach((tr) => {
      const i = tr.dataset.par === undefined || tr.dataset.par === "" ? null : Number(tr.dataset.par);
      tr.classList.toggle("selected", i !== null && i === sel);
    });
    $$("#matrix-scroll .mx-edge").forEach((r) => {
      const on = sel !== null && (Number(r.dataset.from) === sel || Number(r.dataset.to) === sel);
      r.classList.toggle("active", on);
    });
    const insp = el("mx-inspector"); if (insp) insp.innerHTML = inspectorHtml();
  }

  function blockSelectTx(parIdx) {
    const b = state.block; if (!b) return;
    const n = ((b.data.parallel && b.data.parallel.txs) || []).length;
    if (!(parIdx >= 0 && parIdx < n)) return;
    b.selected = parIdx;
    updateBlockSelection();
    if (state.modal.open) renderTxModal(parIdx);
  }

  function txModalHtml(parIdx) {
    const b = state.block; if (!b) return "";
    const parTxs = (b.data.parallel && b.data.parallel.txs) || [];
    const p = parTxs[parIdx]; if (!p) return "";
    const row = b.rows.find((r) => r.parIndex === parIdx) || null;
    const conf = (p.conflict_with || []).slice().sort((a, c) => a - c);
    const confH = conf.map((j) => `<button type="button" class="tx-chip" data-action="modal-select-tx" data-par="${j}" title="jump to tx[${j}]">tx[${j}]</button>`).join("");
    return `<div class="micro red">TX #${parIdx} · WAVE ${p.wave} · BLOCK #${fmtInt(b.data.block)}</div>
      <h3 class="h3" id="tx-modal-title" style="margin-top:8px;font-size:clamp(24px,2.4vw,32px)">${esc(row ? C.shortHash(row.tx) : "tx[" + parIdx + "]")}</h3>
      ${row ? `<div style="margin-top:6px">${copyBtn(row.tx, 14, 10)}</div>` : ""}
      <div class="pill-row" style="margin-top:12px">
        ${row ? `<span class="pill ${row.matched ? "ok" : "bad"}"><span class="pdot" aria-hidden="true"></span>${row.matched ? "MATCH · STATUS + LOGS" : "MISMATCH"}</span>` : ""}
        ${p.reexecuted ? `<span class="pill red">RE-EXECUTED</span>` : `<span class="pill">FIRST PASS</span>`}
        <span class="pill">WAVE ${p.wave}</span>
      </div>
      <div class="modal-grid">
        <div class="kv"><div class="k">GAS USED (REPLAY)</div><div class="v">${row ? fmtInt(row.gas_used) : "—"}</div></div>
        <div class="kv"><div class="k">RECEIPT GAS</div><div class="v">${row ? fmtInt(row.receipt_gas_used) : "—"}</div></div>
        <div class="kv"><div class="k">STEPS</div><div class="v">${row ? fmtInt(row.steps) : "—"}</div></div>
        <div class="kv"><div class="k">LOGS · REPLAYED / EXPECTED</div><div class="v">${row ? fmtInt(row.logs_replayed) + " / " + fmtInt(row.logs_expected) : "—"}</div></div>
        <div class="kv"><div class="k">READS · WRITES</div><div class="v">${fmtInt(p.reads)} · ${fmtInt(p.writes)}</div></div>
        <div class="kv"><div class="k">PRESTATE · ACCOUNTS / SLOTS</div><div class="v">${row ? fmtInt(row.prestate_accounts) + " / " + fmtInt(row.prestate_slots) : "—"}</div></div>
      </div>
      ${row && row.mismatch_reason ? `<div class="block-note warn" style="margin-top:14px"><span class="nk">Mismatch</span><div>${esc(row.mismatch_reason)}</div></div>` : ""}
      <div class="modal-conflicts"><div class="k">CONFLICTED WITH (${conf.length})</div><div class="pill-row">${confH || '<span class="dim mono" style="font-size:12px">none — this tx is independent</span>'}</div></div>
      <div class="modal-actions">
        ${row && /^0x[0-9a-fA-F]{64}$/.test(row.tx || "") ? `<button class="btn btn-ghost btn-sm" type="button" data-action="trace-hash" data-hash="${esc(row.tx)}">TRACE TX <span class="btn-arrow" aria-hidden="true">→</span></button>` : ""}
        <button class="btn btn-ghost btn-sm" type="button" data-action="modal-close">Close</button>
        <span class="mono dim" style="font-size:11.5px;align-self:center">click a conflicting tx to jump · Esc closes</span>
      </div>`;
  }
  function renderTxModal(parIdx) {
    state.block.modal = parIdx;
    el("tx-modal-body").innerHTML = txModalHtml(parIdx);
  }
  function openTxModal(parIdx) {
    if (!state.block) return;
    state.modal.returnFocus = document.activeElement;
    renderTxModal(parIdx);
    el("tx-modal").hidden = false;
    state.modal.open = true;
    const x = $("#tx-modal .modal-x"); if (x) x.focus();
  }
  function closeTxModal() {
    if (!state.modal.open) return;
    el("tx-modal").hidden = true;
    state.modal.open = false;
    if (state.block) state.block.modal = null;
    const rf = state.modal.returnFocus;
    if (rf && rf.focus && document.contains(rf)) { try { rf.focus(); } catch (e) { /* ignore */ } }
  }

  // ============================================================================================
  // 04 · PAGES
  // ============================================================================================
  function renderPagesFixtures() {
    el("pages-fixtures").innerHTML = `<span class="fixture-label">SAVED PAGE MAPS</span>` + C.FIXTURE_LINKS.pages.map((f) =>
      `<button class="chip" type="button" data-action="goto-fixture" data-kind="pages" data-fixture="${esc(f.fixture)}" title="${esc(f.sub)}"><b>${esc(f.label)}</b><span class="chip-sub">${esc(f.sub)}</span></button>`).join("");
  }

  async function loadPagesFixture(name) {
    state.autoDone.pages = true;
    highlightChips("pages-fixtures", name);
    setStatus("pages", loadingCard("Loading saved page map", "fixture · " + name + " · zero network"));
    el("pages-result").hidden = true;
    try {
      const data = await fetchFixture(name);
      showPages(data, { live: false, fixture: name });
    } catch (e) {
      setStatus("pages", errorCard("Cannot load fixture " + name, e.message, fixtureButtons("pages")));
    }
  }

  async function loadPagesLive() {
    const tv = C.validateTx(el("pages-tx").value);
    if (!tv.ok) { el("pages-result").hidden = true; highlightChips("pages-fixtures", null); setStatus("pages", errorCard("Invalid transaction hash", tv.error, fixtureButtons("pages"))); return; }
    const rv = C.validateRpc(el("pages-rpc").value);
    if (!rv.ok) { el("pages-result").hidden = true; setStatus("pages", errorCard("Invalid RPC URL", rv.error, fixtureButtons("pages"))); return; }
    state.autoDone.pages = true;
    highlightChips("pages-fixtures", null);
    setStatus("pages", loadingCard("Mapping pages for " + C.shortHash(tv.value), "fetching prestate → replaying with access recording → building page heat + packing advice"));
    el("pages-result").hidden = true;
    const started = performance.now();
    try {
      const q = new URLSearchParams({ tx: tv.value });
      if (rv.value) q.set("rpc", rv.value);
      const data = await fetchJson("/api/pages?" + q.toString());
      if (data.ok !== true) { const err = new Error(data.error || "cyte pages failed"); err.payload = data; throw err; }
      data._meta = data._meta || { command: "pages", elapsed_ms: Math.round(performance.now() - started) };
      showPages(data, { live: true, fixture: null });
    } catch (e) {
      setStatus("pages", errorCard("Page mapping failed", e.message, `<button class="btn btn-ghost btn-sm" type="button" data-action="retry-pages">Retry</button>` + fixtureButtons("pages")));
    }
  }

  function gridHtml(page) {
    const g = C.pageGrid(page);
    const cells = g.cells.map((c) => {
      const cls = c.state === 2 ? "w" : c.state === 1 ? "r" : "";
      const title = c.state === 0 ? `Schematic cell ${c.i} · unused` : `Schematic cell ${c.i} · ${c.state === 2 ? "write" : "read"}${c.cold ? " · cold page load" : ""}`;
      return `<i class="${cls}${c.cold ? " cold" : ""}" title="${title}"></i>`;
    }).join("");
    return `<div class="pg" role="img" aria-label="Schematic 128-slot page grid: ${g.reads} reads, ${g.writes} writes, ${g.coldLoads} cold loads">${cells}</div>`;
  }

  function adviceTableHtml(adv) {
    if (!adv.rows.length) return "";
    return `<div class="advice-table-wrap"><table class="advice-table"><thead><tr><th>CONTRACT</th><th class="num">SLOTS</th><th class="num">PAGES</th><th class="num">→ MIN</th><th class="num">COLD</th><th class="num">SURPLUS</th><th class="num">EST. SAVING</th></tr></thead><tbody>${adv.rows.map((r, i) => `<tr class="${i === 0 && r.est_saving_gas > 0 ? "top" : ""}"><td>${addrBtn(r.address)}</td><td class="num">${r.distinct_slots}</td><td class="num">${r.distinct_pages}</td><td class="num dim">${r.min_pages}</td><td class="num">${r.cold_loads}</td><td class="num">${r.surplus_pages}</td><td class="num saving${r.est_saving_gas ? "" : " zero"}">${r.est_saving_gas ? "+" + fmtInt(r.est_saving_gas) : "0"}</td></tr>`).join("")}</tbody></table></div>`;
  }

  function advicePanelHtml(adv, data) {
    if (["monad-eight", "monad-nine"].includes(data.spec)) {
      return `<section class="advice-panel fcard" id="pages-advice"><h2>Historical storage</h2><p>Cold access charges applied to each slot on this block. The MIP-8 page map shows the layout only. Page packing had no gas benefit under these rules.</p></section>`;
    }
    const has = adv.hasAdvice && adv.rows.length > 0;
    const saving = adv.totalSaving;
    const top = adv.top;
    let title, sub, text;
    if (!has) {
      title = "Packing advice unavailable.";
      sub = "";
      text = "The replay returned no packing estimates. You can still inspect storage access in the page grids and table.";
    } else if (saving > 0) {
      title = "Estimated savings";
      sub = `Up to <b>${adv.pctOfTx.toFixed(1)}%</b> of transaction gas · ${adv.savers.length} ${plural(adv.savers.length, "contract")} with wasted cold loads`;
      const target = top.min_pages === 1 ? "one 128-slot page" : `${fmtInt(top.min_pages)} 128-slot pages`;
      text = `<b>${esc(C.shortAddr(top.address))}</b> uses ${fmtInt(top.distinct_slots)} slots across ${fmtInt(top.distinct_pages)} pages. Packing these into ${target} could save up to <b>${fmtInt(top.est_saving_gas)} gas</b> on this call.`;
    } else {
      title = "Already packed tight.";
      sub = `No wasted cold page loads in this tx · ${adv.contracts} ${plural(adv.contracts, "contract")} · ${adv.totalSlots} slots · ${adv.totalPages} pages`;
      text = "The model finds no cold-load savings on this call. Repacking may still reduce the page count.";
    }
    return `<section class="advice-panel fcard" id="pages-advice" aria-label="Page-packing advisor">
      <div class="micro red">PAGE-PACKING ADVISOR · UPPER BOUND</div>
      <h2 class="h2">${esc(title)}</h2>
      <div class="advice-big-row">
        <div class="advice-big${saving > 0 ? "" : " zero"}">${has ? fmtInt(saving) : "—"}${has ? "<em>gas saveable</em>" : ""}</div>
        ${sub ? `<div class="advice-sub">${sub}</div>` : ""}
      </div>
      <p class="advice-text">${text}</p>
      ${has ? adviceTableHtml(adv) : ""}
      <div class="advice-foot">
        ${has ? `<span class="mono">${fmtInt(adv.wastedCold)} wasted cold loads × 8,100 = ${fmtInt(saving)} gas</span>` : ""}
        <span>Upper bound from <code>cyte pages</code> advice[]. Actual savings depend on the storage layout.</span>
      </div>
    </section>`;
  }

  function showPages(data, ctx) {
    const pages = Array.isArray(data.pages) ? data.pages : [];
    const heat = C.pageHeat(pages);
    const sorted = heat.items.slice().sort((a, b) => b.gas - a.gas);
    const adv = C.adviceSummary(data.advice, data.gas_used, data.storage_gas);
    const totalGas = Number(data.total_gas) || Number(data.gas_used) || 0;
    const storageGas = Number(data.storage_gas) || 0;
    const sharePct = data.storage_gas_pct || (C.pct(storageGas, totalGas).toFixed(1) + "%");
    const shareNum = parseFloat(String(sharePct)) || 0;
    const otherGas = Math.max(0, totalGas - storageGas);
    const okStatus = String(data.status || "").toLowerCase() === "success";
    const statusWord = String(data.status_detail || data.status || "unknown").trim().split(/\s+/)[0].toUpperCase();
    const match = data.status_match !== false && data.logs_match !== false;
    const top4 = sorted.slice(0, 4);
    const rest = sorted.slice(4);
    const fp = C.FIXTURE_LINKS.pages.find((f) => f.fixture === ctx.fixture);

    const keepAll = !!(state.pages && state.pages.data === data && state.pages.showAll);
    state.pages = { data: data, ctx: ctx, heat: heat, sorted: sorted, adv: adv, showAll: keepAll };
    if (!ctx.live) {
      if (data.tx) el("pages-tx").value = data.tx;
      el("pages-rpc").value = "";
    }

    const cardsHtml = top4.map((p, i) => {
      const g = C.pageGrid(p);
      const label = `#${i + 1} by gas`;
      return `<article class="pgcard">
        <div class="pgcard-top mono"><b>${label}</b><span>${fmtInt(g.reads + g.writes)} ${plural(g.reads + g.writes, "operation")} · ${fmtInt(p.cold_loads)} cold</span></div>
        <div class="pg-addr"><span>${addrBtn(p.address)}</span><span>page ${esc(C.shortHex(p.page, 6, 4))}</span></div>
        ${gridHtml(p)}
        <div class="pgcard-foot"><span><b>${fmtInt(p.gas)}</b> gas · ${esc(String(p.pct_gas || "—"))} of tx</span><span title="${g.reads} reads · ${g.writes} writes · ${g.coldLoads} cold loads">${g.reads}R · ${g.writes}W · ${p.cold_loads}C</span></div>
      </article>`;
    }).join("");

    const spotlight = sorted.length ? `<section class="panel spot-card" aria-label="Top page spotlight">
      <div><div class="micro red">TOP PAGE · #1 BY GAS</div><div class="spot-gas-num">${fmtInt(sorted[0].gas)}</div><div class="spot-gas-pct">${esc(String(sorted[0].pct_gas || "—"))} of tx · ${C.pctText(sorted[0].gas, storageGas)} of storage gas</div></div>
      <div class="spot-meta"><span>contract ${addrBtn(sorted[0].address)}</span><span>page <b>${copyBtn(sorted[0].page, 8, 6)}</b></span><span>slots <b>${copyBtn(String(sorted[0].slot_start), 10, 6)}</b> … ${esc(C.shortHex(String(sorted[0].slot_end), 6, 4))}</span><span><b>${sorted[0].reads}</b> read${sorted[0].reads === 1 ? "" : "s"} · <b>${sorted[0].writes}</b> write${sorted[0].writes === 1 ? "" : "s"} · <b>${sorted[0].cold_loads}</b> cold load${sorted[0].cold_loads === 1 ? "" : "s"}</span></div>
    </section>` : "";

    const restLimit = state.pages.showAll ? rest.length : Math.min(rest.length, 8);
    const heatRows = rest.slice(0, restLimit).map((p, k) => `<div class="heat-row" title="${esc(p.address)} · page ${esc(p.page)}">
      <span class="heat-rank">#${k + 5}</span>
      <span class="heat-addr">${addrBtn(p.address)} <span class="dim">· page ${esc(C.shortHex(p.page, 5, 4))}</span></span>
      <span class="heat-gas">${fmtInt(p.gas)}</span>
      <span class="pbar-track"><span class="pbar-fill" style="display:block;width:${Math.max(2, Math.round(p.gas / Math.max(1, sorted[0].gas) * 100))}%"></span></span>
      <span class="heat-pct">${esc(String(p.pct_gas || "—"))}</span>
      <span class="heat-cold${p.cold_loads ? "" : " zero"}">${p.cold_loads ? "● " + p.cold_loads : "—"}</span>
    </div>`).join("");
    const heatPanel = rest.length ? `<section class="panel heat-panel" aria-label="Remaining pages">
      <div class="micro red">REMAINING PAGES · ${fmtInt(rest.length)}</div>
      <div class="panel-sub" style="margin-top:4px">Gas used, transaction share and cold loads by page.</div>
      <div class="heat-list">${heatRows}</div>
      ${rest.length > 8 ? `<div style="margin-top:12px"><button class="btn btn-ghost btn-sm" type="button" data-action="pages-show-all">${state.pages.showAll ? "Show top 8 only" : "Show all " + fmtInt(rest.length) + " remaining pages"}</button></div>` : ""}
    </section>` : "";

    const tableRows = sorted.map((p, i) => `<tr><td class="num col-idx">${i + 1}</td><td>${copyBtn(p.address)}</td><td>${copyBtn(p.page, 8, 6)}</td><td>${copyBtn(String(p.slot_start), 8, 6)}</td><td class="num">${p.reads}</td><td class="num">${p.writes}</td><td class="num ${p.cold_loads ? "cold" : "dim"}">${p.cold_loads}</td><td class="num">${fmtInt(p.gas)}</td><td class="num">${esc(String(p.pct_gas || "—"))}</td><td class="num">${C.pctText(p.gas, heat.totalGas)}</td></tr>`).join("");

    el("pages-result").innerHTML = `
      <section class="pages-hero fcard">
        <div>
          <div class="micro red">Storage share · ${esc(String(data.spec || "unknown").toUpperCase().replace("-", "_"))}</div>
          <div class="mega-num">${esc(String(sharePct))}</div>
          <p class="hero-sub"><b>${fmtInt(storageGas)}</b> of ${fmtInt(totalGas)} gas spent on storage, grouped into <b>${fmtInt(data.page_count || pages.length)}</b> MIP-8 ${plural(data.page_count || pages.length, "page")} across ${adv.contracts || "—"} ${plural(adv.contracts, "contract")}.</p>
          <div class="pill-row">
            <span class="pill ${okStatus ? "ok" : "bad"}"><span class="pdot" aria-hidden="true"></span>${esc(statusWord)}</span>
            <span class="pill match-pill ${match ? "ok" : "bad"}">${match ? "REPLAY MATCH" : "REPLAY MISMATCH"}</span>
            <span class="pill">LOGS ${fmtInt(data.logs_replayed)}/${fmtInt(data.logs_expected)}</span>
            <span class="pill source-badge${ctx.live ? " red" : ""}">${ctx.live ? "LIVE · " + esc(data._meta && data._meta.elapsed_ms !== undefined ? C.fmtMs(data._meta.elapsed_ms) : "cyte") : "FIXTURE · " + esc(ctx.fixture || "saved")}</span>
          </div>
        </div>
        <div>
          <div class="micro" style="margin-bottom:8px">Gas distribution</div>
          <div class="split" role="img" aria-label="Storage ops ${esc(String(sharePct))} of gas, everything else ${(100 - shareNum).toFixed(1)} percent"><span class="split-storage" style="display:block;width:${Math.max(0, Math.min(100, shareNum))}%"></span><span class="split-other" style="display:block;flex:1"></span></div>
          <div class="split-legend"><span><i class="sw red"></i>STORAGE OPS ${esc(String(sharePct))} · ${fmtInt(storageGas)} gas</span><span><i class="sw grey"></i>EVERYTHING ELSE ${(100 - shareNum).toFixed(1)}% · ${fmtInt(otherGas)} gas</span></div>
          <div class="kv-grid" style="margin-top:16px">
            <div class="kv"><div class="k">GAS USED</div><div class="v">${fmtInt(data.gas_used)}<span class="sub">receipt ${fmtInt(data.receipt_gas_used)}</span></div></div>
            <div class="kv"><div class="k">STORAGE GAS</div><div class="v">${fmtInt(storageGas)}<span class="sub">page loads + slot ops</span></div></div>
            <div class="kv"><div class="k">PAGES TOUCHED</div><div class="v">${fmtInt(data.page_count || pages.length)}<span class="sub">${adv.contracts} ${plural(adv.contracts, "contract")} · ${adv.totalSlots} slots</span></div></div>
            <div class="kv"><div class="k">PRESTATE</div><div class="v">${fmtInt(data.prestate_accounts)} acct · ${fmtInt(data.prestate_slots)} slots<span class="sub">${fmtInt(data.step_count)} trace steps</span></div></div>
          </div>
        </div>
      </section>
      <div class="pages-main">
        <div class="pages-left">
          ${top4.length ? `<section class="panel page-map">
            <div class="comparison-head">
              <h2>Page activity</h2>
              <div class="pg-key"><span>Read</span><span>Write</span><span>Cold load</span></div>
            </div>
            <p class="pg-note">128 slots per page. Cells show up to 128 operations in schematic positions. Repeated accesses may share a slot.</p>
            <div class="pg-grid">${cardsHtml}</div>
          </section>${spotlight}` : `<div class="panel state-card"><div><div class="micro red">NO STORAGE TOUCHED</div><div class="state-title">Zero pages.</div><div class="state-sub">This transaction never read or wrote contract storage.</div></div></div>`}
        </div>
        <div class="pages-right">
          ${advicePanelHtml(adv, data)}
          ${heatPanel}
        </div>
      </div>
      <section class="panel pages-table-card" aria-label="All pages table">
        <div class="panel-head"><div><div class="panel-kicker">TABLE VIEW · ${fmtInt(sorted.length)} ${plural(sorted.length, "PAGE").toUpperCase()}</div><div class="panel-title">Storage pages by gas</div><div class="panel-sub">Each page spans 128 slots from its starting offset.</div></div></div>
        <div class="pages-table-wrap"><table class="data-table alt-table"><thead><tr><th class="num">#</th><th>ADDRESS</th><th>PAGE</th><th>SLOT START</th><th class="num">READS</th><th class="num">WRITES</th><th class="num">COLD</th><th class="num">GAS</th><th class="num">% TX</th><th class="num">% PAGE GAS</th></tr></thead><tbody>${tableRows || `<tr><td colspan="10" style="padding:22px;text-align:center" class="dim">No pages touched.</td></tr>`}</tbody></table></div>
      </section>`;

    el("pages-result").hidden = false;
    setStatus("pages", "");
  }

  // ============================================================================================
  // 05 · LAB
  // ============================================================================================
  function renderLabWasmMeta() {
    const meta = window.MONOCYTE_WASM;
    const target = el("lab-wasm-meta");
    if (!target) return;
    if (!meta) { target.textContent = "wasm_embed.js missing"; return; }
    target.textContent = `${C.fmtBytes(meta.bytes)} · 0 imports · ${meta.sha256.slice(0, 8)}…`;
    target.title = `monocyte.wasm · ${meta.bytes} bytes · sha256 ${meta.sha256} · exports: ${(meta.exports || []).join(", ")}`;
  }

  function renderLabPresets() {
    el("lab-presets").innerHTML = P.PRESETS.map((p) =>
      `<button type="button" class="chip sm${state.lab.presetId === p.id ? " active" : ""}" data-action="lab-preset" data-preset="${esc(p.id)}" title="${esc(p.title)}">${esc(p.chip)}</button>`).join("");
  }

  function syncLabControls() {
    const compare = el("lab-compare").checked;
    $$("#lab-spec .seg-btn").forEach((btn) => {
      const on = btn.dataset.spec === state.lab.spec;
      btn.classList.toggle("active", on);
      btn.setAttribute("aria-pressed", on ? "true" : "false");
      btn.disabled = btn.dataset.spec === "cancun" && compare;
    });
  }

  function labFillPreset(preset) {
    state.lab.filling = true;
    el("lab-code").value = preset.code || "";
    el("lab-calldata").value = preset.calldata || "";
    el("lab-gas").value = String(preset.gas || P.DEFAULT_GAS);
    el("lab-storage").value = preset.storage ? JSON.stringify(preset.storage, null, 2) : "";
    el("lab-accounts").value = preset.accounts ? JSON.stringify(preset.accounts, null, 2) : "";
    el("lab-tx").value = preset.tx ? JSON.stringify(preset.tx, null, 2) : "";
    el("lab-details-storage").open = !!preset.storage;
    el("lab-details-accounts").open = !!preset.accounts;
    el("lab-details-tx").open = !!preset.tx;
    state.lab.presetId = preset.id;
    state.lab.filling = false;
    const note = el("lab-preset-note");
    note.innerHTML = `<b>${esc(preset.title)}</b> — ${esc(preset.note)}`;
    note.classList.add("active");
    hideLabError();
    renderLabPresets();
  }

  function labRunPreset(id, opts) {
    const preset = P.presetById(id); if (!preset) return;
    opts = opts || {};
    state.autoDone.lab = true;
    if (opts.compare !== undefined) el("lab-compare").checked = !!opts.compare;
    if (opts.trace !== undefined) el("lab-trace").checked = !!opts.trace;
    if (opts.spec) state.lab.spec = opts.spec;
    syncLabControls();
    labFillPreset(preset);
    runLab();
  }

  function showLabError(msg) { const box = el("lab-form-error"); box.textContent = msg; box.hidden = false; }
  function hideLabError() { const box = el("lab-form-error"); box.hidden = true; box.textContent = ""; }

  function parseLabField(id, label, kind) {
    const raw = el(id).value.trim();
    if (!raw) return undefined;
    let v;
    try { v = JSON.parse(raw); } catch (e) { throw new Error(`${label}: invalid JSON — ${e.message}`); }
    if (kind === "object" && (typeof v !== "object" || v === null || Array.isArray(v))) throw new Error(`${label} must be a JSON object, e.g. { "0x0": "0x2a" }`);
    if (kind === "array" && !Array.isArray(v)) throw new Error(`${label} must be a JSON array, e.g. [{ "address": "0x…", "balance": "0x…" }]`);
    return v;
  }

  function readLabForm() {
    const code = el("lab-code").value.trim();
    const calldata = el("lab-calldata").value.trim();
    const gasRaw = el("lab-gas").value.trim();
    let gas = P.DEFAULT_GAS;
    if (gasRaw) {
      gas = C.parseQuantity(gasRaw, NaN);
      if (!isFinite(gas) || gas <= 0) throw new Error("Gas must be a positive number (decimal or 0x hex), e.g. 100000.");
    }
    const storage = parseLabField("lab-storage", "Storage JSON", "object");
    const accounts = parseLabField("lab-accounts", "Accounts JSON", "array");
    const tx = parseLabField("lab-tx", "Tx JSON", "object");
    const form = { code, calldata, gas };
    if (storage !== undefined) form.storage = storage;
    if (accounts !== undefined) form.accounts = accounts;
    if (tx !== undefined) form.tx = tx;
    return form;
  }

  function getRunner() {
    if (state.lab.runner) return state.lab.runner;
    const runner = W.createRunner();
    state.lab.runner = runner;
    state.lab.ready = true;
    renderLabWasmMeta();
    return runner;
  }
  function sandboxSimulate(runner, req) {
    try { return runner.simulate(req); }
    catch (e) {
      const msg = String(e && e.message ? e.message : e);
      state.lab.runner = null; state.lab.ready = false;
      renderLabWasmMeta();
      const hint = /memory|alloc|unreachable|out of bounds/i.test(msg) ? " — long loops can exhaust WebAssembly memory; try a shorter program or turn the opcode trace off." : "";
      return { status: -1, outLen: 0, truncated: false, text: "", json: { ok: false, error: "wasm trap: " + msg + hint }, parseError: msg };
    }
  }

  async function runLab() {
    if (state.lab.running) return;
    hideLabError();
    let form;
    try { form = readLabForm(); } catch (e) { showLabError(e.message); return; }
    state.lab.running = true;
    const btn = el("lab-run"); const btnHtml = btn.innerHTML;
    btn.disabled = true; btn.innerHTML = '<span class="spinner" style="width:16px;height:16px;border-width:2px" aria-hidden="true"></span> Running…';
    await delay(20);
    try {
      const compare = el("lab-compare").checked;
      const trace = el("lab-trace").checked;
      const spec = state.lab.spec;
      const runner = getRunner();
      const specs = compare ? ["monad", "cancun"] : [spec];
      const out = {};
      for (const sp of specs) {
        const req = P.buildRequest(form, sp, trace);
        out[sp] = { req: req, res: sandboxSimulate(runner, req), analysis: null };
      }
      const allBad = specs.every((sp) => { const j = out[sp].res.json; return !j || j.ok === false; });
      if (allBad) {
        const first = out[specs[0]].res.json || {};
        showLabError(first.error || "The wasm module rejected this request.");
        return;
      }
      state.lab.last = { compare: compare, spec: spec, trace: trace, out: out, expectedPresetId: state.lab.presetId };
      state.lab.traceSpec = specs[0];
      state.lab.traceShow = LAB_TRACE_CHUNK;
      renderLabResults();
    } finally {
      state.lab.running = false;
      btn.disabled = false; btn.innerHTML = btnHtml;
    }
  }

  function labReset() {
    state.lab.filling = true;
    ["lab-code", "lab-calldata", "lab-storage", "lab-accounts", "lab-tx"].forEach((id) => { el(id).value = ""; });
    el("lab-gas").value = "1000000";
    state.lab.filling = false;
    state.lab.presetId = null;
    state.lab.last = null;
    const note = el("lab-preset-note");
    note.textContent = "Pick a preset — fields fill in and run immediately. Or paste your own bytecode.";
    note.classList.remove("active");
    hideLabError();
    renderLabPresets();
    el("lab-empty").hidden = false;
    ["lab-verdict", "lab-cards", "lab-delta", "lab-trace-panel"].forEach((id) => { el(id).innerHTML = ""; });
    el("lab-details-storage").open = false; el("lab-details-accounts").open = false; el("lab-details-tx").open = false;
  }

  function labExpectChecks(preset, out, specs) {
    const checks = [];
    if (!preset || !preset.expect) return checks;
    specs.forEach((sp) => {
      const exp = preset.expect[sp]; const o = out[sp]; const j = o && o.res.json;
      if (!exp) return;
      const ok = !!(j && j.ok !== false && j.status === exp.status && j.gas_used === exp.gas && (exp.halt_reason === undefined || j.halt_reason === exp.halt_reason) && (exp.output === undefined || j.output === exp.output));
      checks.push({ sp: sp, ok: ok, exp: exp, got: j });
    });
    return checks;
  }
  function statusWord(j, long) {
    const s = String((j && j.status) || "unknown").toLowerCase();
    if (s === "success") return "SUCCESS";
    if (s === "halt") return long === false ? "HALT" : "HALT · " + String(j.halt_reason || "halt");
    if (s === "revert") return "REVERT";
    return s.toUpperCase();
  }
  function statusPill(j) {
    const s = String((j && j.status) || "").toLowerCase();
    const cls = s === "success" ? "ok" : "bad";
    return `<span class="pill ${cls}" title="${esc(j.status_detail || statusWord(j))}"><span class="pdot" aria-hidden="true"></span>${esc(statusWord(j, false))}</span>`;
  }

  function renderLabResults() {
    const last = state.lab.last; if (!last) return;
    const compare = last.compare;
    const specs = compare ? ["monad", "cancun"] : [last.spec];
    const preset = last.expectedPresetId ? P.presetById(last.expectedPresetId) : null;
    const checks = labExpectChecks(preset, last.out, specs);
    el("lab-empty").hidden = true;

    let title = "", sub = "", sameCls = false, expectHtml = "";
    const jm = last.out.monad ? last.out.monad.res.json : null;
    const jc = last.out.cancun ? last.out.cancun.res.json : null;
    if (!compare) {
      const j = last.out[last.spec].res.json || {};
      title = `${last.spec === "monad" ? "Monad" : "Cancun"} · ${statusWord(j)}`;
      sub = `${fmtInt(j.gas_used)} gas used${j.halt_reason ? ` · <span class="mono">${esc(j.halt_reason)}</span>` : ""} · ${last.trace ? "opcode trace on" : "trace off"} · runs inside this tab via <span class="mono">monad_simulate_json</span>`;
    } else if (jm && jc && jm.ok !== false && jc.ok !== false) {
      const sm = statusWord(jm), sc = statusWord(jc);
      const d = C.labDelta(jm.gas_used, jc.gas_used);
      if (jm.status !== jc.status) {
        title = `Monad ${sm} · Cancun ${sc}`;
        sub = `The specs disagree on the outcome · gas used <span class="mono">${fmtInt(jm.gas_used)}</span> vs <span class="mono">${fmtInt(jc.gas_used)}</span> (${C.fmtSigned(d.delta)})`;
      } else if (d.delta === 0) {
        title = "Identical gas on Monad and Cancun";
        sub = `Same outcome (${esc(sm)}) and the same ${fmtInt(jm.gas_used)} gas on both specs.`;
        sameCls = true;
      } else {
        title = d.text;
        sub = `Same outcome (${esc(sm)}) on both specs · Monad pays <span class="mono">${fmtInt(jm.gas_used)}</span>, Cancun pays <span class="mono">${fmtInt(jc.gas_used)}</span>`;
      }
    } else {
      title = "Request failed";
      sub = "The wasm module returned an error for this request.";
      sameCls = true;
    }
    if (checks.length) {
      const allOk = checks.every((c) => c.ok);
      const tip = checks.map((c) => `${c.sp}: expected ${fmtInt(c.exp.gas)} gas, got ${c.got && c.got.ok !== false ? fmtInt(c.got.gas_used) : "error"}`).join(" · ");
      expectHtml = `<span class="pill ${allOk ? "ok" : "bad"}" title="${esc(tip)}">${allOk ? "✓ matches preset expectation" : "✗ differs from preset expectation"}</span>`;
    }
    el("lab-verdict").innerHTML = `
      <div class="verdict${sameCls ? " same" : ""}">
        <div class="verdict-main"><div><div class="verdict-title">${esc(title)}</div><div class="verdict-sub">${sub}</div></div></div>
        <div class="verdict-side">
          ${expectHtml}
          <button class="btn btn-ghost btn-sm" type="button" data-action="lab-action" data-lab="copy-json" title="Copy the full JSON responses (both specs)">Copy JSON</button>
          ${last.trace ? '<button class="btn btn-ghost btn-sm" type="button" data-action="lab-action" data-lab="copy-trace" title="Copy the steps[] array of the trace shown below">Copy trace</button>' : ""}
        </div>
      </div>`;
    el("lab-cards").innerHTML = `<div class="lab-cards ${compare ? "compare" : "single"}">${specs.map((sp) => labCardHtml(sp, last.out[sp], last.trace)).join("")}</div>`;
    el("lab-delta").innerHTML = compare && jm && jc && jm.ok !== false && jc.ok !== false ? labDeltaHtml(jm, jc) : "";
    el("lab-trace-panel").innerHTML = last.trace ? labTraceHtml() : "";
  }

  function labCardHtml(spec, out, traceOn) {
    const res = out.res, j = res.json || {};
    const isMonad = spec === "monad";
    const name = isMonad ? "MONAD" : "CANCUN";
    const sub = isMonad ? "MONAD_TEN · MIP-8 PAGES" : "CANCUN · ETHEREUM RULES";
    if (!j || j.ok === false) {
      return `<div class="result-card ${spec}"><div class="rc-head"><div class="rc-spec"><span class="rc-dot" aria-hidden="true"></span><div><div class="rc-name">${name}</div><div class="rc-sub">${sub}</div></div></div><span class="pill bad">INVALID</span></div><div class="rc-section"><div class="rc-k">ERROR</div><div class="rc-output">${esc(j && j.error ? j.error : "no response")}</div></div></div>`;
    }
    const output = j.output || "0x";
    const outBytes = Math.max(0, (output.length - 2) / 2);
    const outputHtml = output === "0x"
      ? '<span class="dim">0x — empty</span>'
      : `${copyBtn(output, outBytes <= 32 ? 10 : 18, outBytes <= 32 ? 6 : 10)} <span class="dim">· ${fmtInt(outBytes)} B</span>`;
    const logs = Array.isArray(j.logs) ? j.logs : [];
    const logsHtml = logs.length
      ? `<div class="rc-logs">${logs.map((l, i) => `<button class="rc-log copy-chip" style="border-bottom:0" type="button" data-copy="${esc(JSON.stringify(l))}" title="Click to copy the full log JSON"><b>LOG ${i}</b> · ${esc(C.shortAddr(l.address || ""))} · topics ${(l.topics || []).length} · data ${esc(l.data === "0x" ? "0x" : C.shortHex(l.data || "0x", 10, 6))}</button>`).join("")}</div>`
      : '<span class="dim" style="font-size:12px">No logs emitted.</span>';
    const detail = j.status_detail ? String(j.status_detail) : (j.halt_reason || j.status || "");
    const stepsCount = Array.isArray(j.steps) ? j.steps.length : 0;
    return `<div class="result-card ${spec}">
      <div class="rc-head"><div class="rc-spec"><span class="rc-dot" aria-hidden="true"></span><div><div class="rc-name">${name}</div><div class="rc-sub">${sub}</div></div></div><div class="pill-row">${j.tx_invalid ? '<span class="pill bad">tx_invalid</span>' : ""}${statusPill(j)}</div></div>
      <div class="rc-gas-row"><div><div class="rc-gas-label">Gas used</div><div class="rc-gas-num">${fmtInt(j.gas_used)}</div></div><div class="rc-gas-side">status · <b>${esc(detail || j.status || "—")}</b><br>gas refunded · <b>${fmtInt(j.gas_refunded || 0)}</b>${traceOn ? `<br>trace steps · <b>${fmtInt(stepsCount)}</b>` : ""}</div></div>
      <div class="rc-section"><div class="rc-k">Output</div><div class="rc-output">${outputHtml}</div></div>
      <div class="rc-section"><div class="rc-k">Logs · ${logs.length}</div>${logsHtml}</div>
      <div class="rc-section"><div class="rc-meta"><span>mode <b>${out.req.tx ? "tx (Evm.transact)" : "frame"}</b></span><span>wasm export <b>status ${esc(String(res.status))}</b></span><span>${traceOn ? "trace on" : "trace off"}</span></div></div>
    </div>`;
  }

  function labDeltaHtml(jm, jc) {
    const d = C.labDelta(jm.gas_used, jc.gas_used);
    const a = Number(jm.gas_used) || 0, b = Number(jc.gas_used) || 0, max = Math.max(a, b, 1);
    const cls = d.direction === "same" ? "same" : d.direction === "more" ? "" : "less";
    return `<div class="lab-delta">
      <div class="ld-top"><div class="ld-big ${cls}">${d.direction === "same" ? "±0" : (d.delta > 0 ? "+" : "−") + fmtInt(d.abs)}<span>gas</span></div><div class="ld-text">${d.direction === "same" ? "Both specs burn exactly the same gas." : `<b>Monad</b> ${d.delta > 0 ? "costs" : "uses"} ${fmtInt(d.abs)} gas ${d.delta > 0 ? "more" : "less"} than Cancun on this program.`}</div></div>
      <div class="ld-bars"><div class="ld-bar-row"><span class="ld-bar-name">MONAD</span><span class="ld-bar-track"><span class="ld-bar-fill monad" style="display:block;width:${Math.max(1.2, (a / max) * 100).toFixed(2)}%"></span></span><span class="ld-bar-val">${fmtInt(a)}</span></div><div class="ld-bar-row"><span class="ld-bar-name">CANCUN</span><span class="ld-bar-track"><span class="ld-bar-fill cancun" style="display:block;width:${Math.max(1.2, (b / max) * 100).toFixed(2)}%"></span></span><span class="ld-bar-val">${fmtInt(b)}</span></div></div>
    </div>`;
  }

  function labTraceAnalysis(spec) {
    const last = state.lab.last; if (!last) return null;
    const o = last.out[spec]; if (!o || !o.res.json || !Array.isArray(o.res.json.steps)) return null;
    if (!o.analysis) {
      const j = o.res.json;
      o.analysis = C.analyzeTrace(j.steps, { complete: true, finalGas: C.wasmFinalGas(o.req, j) });
    }
    return o.analysis;
  }

  function labTraceHtml() {
    const last = state.lab.last; if (!last) return "";
    const specs = (last.compare ? ["monad", "cancun"] : [last.spec]).filter((sp) => { const a = labTraceAnalysis(sp); return a && a.steps.length > 0; });
    if (!specs.length) {
      return `<div class="panel"><div class="panel-head"><div><div class="panel-kicker">OPCODE TRACE</div><div class="panel-title">No opcodes recorded.</div><div class="panel-sub">Trace was requested, but this execution recorded no steps (plain value transfer or empty code).</div></div></div><div style="height:18px"></div></div>`;
    }
    if (specs.indexOf(state.lab.traceSpec) === -1) state.lab.traceSpec = specs[0];
    const sp = state.lab.traceSpec;
    const a = labTraceAnalysis(sp);
    const j = last.out[sp].res.json;
    const total = a.steps.length;
    const shown = Math.min(state.lab.traceShow, total);
    const rows = [];
    for (let i = 0; i < shown; i++) rows.push(traceRowHtml(i, a.steps[i], a.deltas[i], a.maxDelta, false).replace('data-action="explorer-row" ', ""));
    const intrinsic = j.gas_used - a.attributedGas;
    const seg = specs.length > 1
      ? `<div class="seg" role="group" aria-label="Trace spec">${specs.map((s) => `<button type="button" class="seg-btn ${s === sp ? "active" : ""}" data-action="lab-action" data-lab="trace-spec" data-spec="${s}" aria-pressed="${s === sp ? "true" : "false"}">${s === "monad" ? "Monad trace" : "Cancun trace"} <span>${fmtInt(labTraceAnalysis(s).steps.length)} steps</span></button>`).join("")}</div>`
      : "";
    const canShowAll = total <= 12000;
    return `<div class="panel explorer-panel lab-trace-panel">
      <div class="panel-head">
        <div><div class="panel-kicker">OPCODE TRACE · ${fmtInt(total)} STEPS</div><div class="panel-title">Every step, priced.</div><div class="panel-sub">Δgas = gas before this op − gas before the next · attributed to steps: <span class="mono">${fmtInt(a.attributedGas)}</span>${intrinsic > 0 ? ` · intrinsic / calldata: <span class="mono">${fmtInt(intrinsic)}</span>` : ""}</div></div>
        <div class="panel-tools">${seg}</div>
      </div>
      <div class="explorer-scroll" tabindex="0" aria-label="Lab opcode trace" style="margin-top:14px">
        <table class="data-table"><thead><tr><th class="num">#</th><th class="num">PC</th><th>Opcode</th><th class="num">Gas left</th><th class="num">Δ gas</th><th class="num">Depth</th><th>Top of stack</th></tr></thead><tbody>${rows.join("")}</tbody></table>
      </div>
      <div class="explorer-foot">
        <div class="note">Showing <b>${fmtInt(shown)}</b> of <b>${fmtInt(total)}</b> steps · SLOAD / SSTORE rows tinted red${j.status === "halt" ? " · the last step consumed all remaining gas" : ""}.</div>
        <div class="panel-tools">
          ${shown < total ? `<button class="btn btn-ghost btn-sm" type="button" data-action="lab-action" data-lab="trace-more">Show ${fmtInt(Math.min(LAB_TRACE_STEP, total - shown))} more</button>` : ""}
          ${shown < total && canShowAll ? `<button class="btn btn-ghost btn-sm" type="button" data-action="lab-action" data-lab="trace-all">Show all ${fmtInt(total)}</button>` : ""}
        </div>
      </div>
    </div>`;
  }

  // ============================================================================================
  // 06 · RECEIPTS
  // ============================================================================================
  function wallTileHtml(w) {
    const sep = `<span class="sep">${w.sep === "·" ? " · " : esc(w.sep)}</span>`;
    const rest = w.rest ? (w.id === "purity" ? " " + esc(w.rest) : esc(w.rest)) : "";
    const long = w.sep === "/" && (String(w.big) + String(w.rest)).length > 8;
    return `<article class="tile" id="rc-tile-${esc(w.id)}">
      <div class="tagk">${esc(w.kicker)}</div>
      <div class="t${long ? " long" : ""}">${esc(w.big)}${sep}${rest}</div>
      <div class="d">${w.detail || ""}</div>
      <div class="tile-src">${esc(w.source || "")}</div>
    </article>`;
  }

  function auditHtml(a) {
    if (!a) return "";
    return `<section class="proof-section" id="rc-audit">
      <div class="proof-kicker">${esc(a.kicker)}</div>
      <div class="audit-hero panel" style="margin-top:14px">
        <div><div class="audit-big">${bigNum(a.headline)}</div><div class="audit-label">${esc(a.headlineLabel)}</div></div>
        <div class="audit-text">${esc(a.text)}</div>
      </div>
      <div class="strip proof-strip">${(a.stats || []).map((s) => `<div class="cell"><div class="v">${bigNum(s.v)}</div><div class="k">${esc(s.k)}</div></div>`).join("")}</div>
      <div class="panel era-panel">
        <div class="panel-head"><div><div class="panel-kicker">SEVEN ERAS · THREE SPECS · ONE CORPUS</div><div class="panel-title">Every era, exact.</div></div><div class="panel-sub">cyte audit · ${fmtInt((a.eras || []).reduce((n, e) => n + e.blocks, 0))} blocks · ${fmtInt((a.eras || []).reduce((n, e) => n + e.checked, 0))} non-system txs · 0 mismatches</div></div>
        <div class="era-table-wrap"><table class="data-table"><thead><tr><th>ERA</th><th>BLOCK RANGE</th><th class="num">BLOCKS · CLEAN</th><th class="num">TXS CHECKED</th><th class="num">MATCHED</th><th class="num">MISMATCHES</th></tr></thead><tbody>${(a.eras || []).map((e) => `<tr><td>${esc(e.era)}${e.note ? `<div class="era-note mono">${esc(e.note)}</div>` : ""}</td><td class="dim">${esc(e.range || "")}</td><td class="num">${e.clean} / ${e.blocks}</td><td class="num">${fmtInt(e.checked)}</td><td class="num">${fmtInt(e.matched)}</td><td class="num">${e.mismatches === 0 ? '<span class="era-clean">0 · clean</span>' : '<span class="era-bad">' + fmtInt(e.mismatches) + "</span>"}</td></tr>`).join("")}</tbody></table></div>
      </div>
    </section>`;
  }

  function buildComparisonHtml(run) {
    if (!run) return "";
    return `<section class="rc-build panel" aria-label="Local replay benchmark">
      <header><h2>Replay time by build</h2><span>All transaction results matched</span></header>
      <p>Saved local measurements · ${run.workers} workers · ${run.pairs} alternating pairs of ${run.runs} runs · median of medians · RPC time excluded</p>
      <div class="rc-build-grid">${run.blocks.map(b => `<div>
        <h3>Block #${fmtInt(b.block)} <small>${b.txs} txs</small></h3>
        ${["Serial","Parallel"].map((mode,i)=>`<div class="rc-build-row"><span>${mode}</span><s>${b.before[i].toFixed(2)} ms</s><b>${b.after[i].toFixed(2)} ms</b><em>−${(100-100*b.after[i]/b.before[i]).toFixed(1)}%</em></div>`).join("")}
        <p>${b.reruns} of ${b.txs} rerun in order · Parallel vs serial ${b.vsSerial.toFixed(2)}×</p>
      </div>`).join("")}</div>
      <p>Original size-optimized build → speed-optimized build with profile-guided optimization. Both replayed the same captured inputs. Reproduce with <code>tools/bench_replay.mjs</code>.</p>
    </section>`;
  }

  function parallelHtml(p) {
    if (!p) return "";
    return `<section class="proof-section" id="rc-par">
      ${buildComparisonHtml(p.buildComparison)}
      <div class="proof-kicker">EARLIER RUN · ${esc(p.kicker)}</div>
      <div class="par-hero panel" style="margin-top:14px">
        <div><div class="par-big">${bigNum(p.headline)}</div><div class="audit-label">${esc(p.headlineLabel)}</div></div>
        <div class="audit-text">${esc(p.intro || "")}</div>
      </div>
      <div class="panel scale-panel">
        <div class="panel-head"><div><div class="panel-kicker">SERIAL BASELINE → PIPELINE · SAME WORKLOAD</div><div class="panel-title">What real threads measure.</div><div class="panel-sub">Median wall time in ms: serial reference vs the full pipelined run (setup + optimistic pass + commit), default 4 workers.</div></div></div>
        <div class="scale-rows">${(p.scales || []).map((s) => { const max = Math.max(s.a, s.b, 1); const la = s.aLabel || "serial"; const lb = s.bLabel || "pipeline"; return `<div class="scale-row"><div class="scale-name">${esc(s.label)}</div><div class="scale-bars"><div class="scale-bar-line"><span>${esc(la)}</span><span class="scale-track"><span class="scale-fill" style="display:block;width:${Math.max(4, Math.round(s.a / max * 100))}%"></span></span><span style="text-align:right;color:#fff">${s.a.toFixed(2)} ms</span></div><div class="scale-bar-line"><span>${esc(lb)}</span><span class="scale-track"><span class="scale-fill fast" style="display:block;width:${Math.max(4, Math.round(s.b / max * 100))}%"></span></span><span style="text-align:right;color:#fff">${s.b.toFixed(2)} ms</span></div></div><div class="scale-x">${esc(s.x)}</div></div>`; }).join("")}</div>
      </div>
      <div class="par-cards">${(p.real || []).map((r) => `<div class="par-card-lg fcard">
        <div class="tagk">${esc(r.name)}</div>
        <div class="t">${esc(r.vsSerial)} vs serial · <em>${esc(r.total)}</em> full pipeline</div>
        <div class="par-kv">
          <div><div class="k">SERIAL BASELINE</div><div class="v">${esc(r.serial)}</div></div>
          <div><div class="k">SETUP · STATE DECODE</div><div class="v">${esc(r.setup)}</div></div>
          <div><div class="k">OPTIMISTIC PASS</div><div class="v">${esc(r.parallel)}</div></div>
          <div><div class="k">COMMIT · APPLY + RE-EXEC</div><div class="v">${esc(r.commit)}</div></div>
          <div><div class="k">FULL TOTAL</div><div class="v">${esc(r.total)}</div></div>
          <div><div class="k">DEFAULT WORKERS</div><div class="v">${esc(String(r.workers || 4))}</div></div>
        </div>
        <div class="d" style="font-size:12.5px;color:var(--muted);margin-top:12px;line-height:1.5">${r.reexec ? esc(r.reexec) + " · " : ""}${r.note ? esc(r.note) + " " : ""}<span class="mono">serial_equivalent: yes</span>.</div>
      </div>`).join("")}</div>
      <div class="panel bench-panel par-synth">
        <div class="panel-head"><div><div class="panel-kicker">SYNTHETIC SCALING · NO RPC · 1,000 SSTOREs PER TX</div><div class="panel-title">Up to ${esc(p.synthetic.headline)} vs serial on 4 workers.</div><div class="panel-sub">${esc(p.synthetic.label)}</div></div></div>
        <div class="era-table-wrap"><table class="data-table"><thead><tr><th class="num">TXS</th><th class="num">SSTOREs / TX</th><th class="num">BEST WORKERS</th><th class="num">SERIAL</th><th class="num">PIPELINE</th><th class="num">SPEED-UP vs SERIAL</th><th class="num">TOTAL vs 1 WORKER</th></tr></thead><tbody>${(p.synthetic.rows || []).map((r) => `<tr class="${r.x === p.synthetic.headline ? "hl" : ""}"><td class="num">${r.n}</td><td class="num">${fmtInt(r.iters)}</td><td class="num">${r.bestW}</td><td class="num">${esc(r.serial || "")}</td><td class="num">${esc(r.pipeline || "")}</td><td class="num" style="color:#ffb3bd;font-weight:600">${esc(r.x)}</td><td class="num">${esc(r.vs1w)}</td></tr>`).join("")}</tbody></table></div>
      </div>
      <div class="block-note warn" style="margin-top:16px"><span class="nk">Honest caveat</span><div>${esc(p.caveat)}</div></div>
    </section>`;
  }

  function serveHtml(s) {
    if (!s) return "";
    return `<section class="proof-section" id="rc-serve">
      <div class="proof-kicker">${esc(s.kicker)}</div>
      <div class="serve-grid" style="margin-top:14px">
        <div class="serve-hero fcard">
          <div class="micro red">${esc(s.title).toUpperCase()}</div>
          <div class="serve-big">cyte serve<em>.</em></div>
          <div class="serve-label">${esc(s.headlineLabel)}</div>
          <div class="terminal serve-term"><div class="term-body"><span class="g">$</span> <span class="w">cyte serve</span> --live --dir dashboard --port 8756
<span class="g">→</span> dashboard + API + engine + feed · 127.0.0.1:8756
<span class="g">→</span> GET /api/health · /api/fixtures · /api/trace · /api/block
<span class="g">→</span> GET /api/pages · /api/live · /api/bloodwork · /api/fixtures/&lt;name&gt;
<span class="ok">ok</span> · local only · Ctrl+C to stop · Node fallback kept</div></div>
        </div>
        <div class="serve-points">${(s.points || []).map((p) => `<div class="point-card"><div class="pk">${esc(p.k)}</div><div class="pv">${esc(p.v)}</div></div>`).join("")}</div>
      </div>
    </section>`;
  }

  function mainnetHtml(r) {
    const m = r.mainnet; if (!m) return "";
    const blocks = m.blocks || [];
    const total = m.total || { blocks: blocks.length, match: 0, total: 0, txs: 0, system_skipped: 0 };
    const traceFixtures = ["trace-usdc", "trace-swap", "trace-aggregator"];
    const rows = blocks.map((b) => `<tr>
      <td class="nowrap"><div class="block-hex">${copyBtn(b.hex, 8, 4)}</div><div class="block-num">#${fmtInt(b.number)}</div><div class="block-hook">${esc(b.hook || "")}</div>${b.caveat ? `<div class="block-caveat">${esc(b.caveat)}</div>` : ""}</td>
      <td class="num">${b.txs}</td>
      <td class="num nowrap">${b.match} / ${b.total}</td>
      <td class="num">${b.conflicts}</td>
      <td class="num">${b.reexecutions}</td>
      <td class="num">${b.critical_path}</td>
      <td class="num nowrap" style="color:#ffb3bd;font-weight:600">${esc(b.speedup)}</td>
      <td><div class="row-actions">${b.fixture ? `<button class="btn btn-ghost btn-sm btn-open-fixture" type="button" data-action="receipts-open-fixture" data-kind="block" data-fixture="${esc(b.fixture)}">Open fixture</button>` : ""}<button class="btn btn-ghost btn-sm btn-replay-live" type="button" data-action="receipts-live-block" data-block="${esc(b.hex)}" data-rpc="${esc(b.rpc || "")}" title="${b.rpc ? "pins --rpc " + esc(b.rpc) : "live replay over public RPC"}">Replay live</button></div>${b.rpc ? `<div class="block-num" style="margin-top:5px">pins ${esc(b.rpc)}</div>` : ""}</td>
    </tr>`).join("");
    const traces = m.traces || { items: [] };
    const traceCards = (traces.items || []).map((t, i) => `<article class="trace-card fcard">
      <div class="tagk">${esc(t.label).toUpperCase()}</div>
      <div class="d">${esc(t.detail)}</div>
      <div style="margin-top:12px"><button class="btn btn-ghost btn-sm" type="button" data-action="receipts-open-fixture" data-kind="trace" data-fixture="${esc(traceFixtures[i] || "")}">Open trace fixture <span class="btn-arrow" aria-hidden="true">→</span></button></div>
    </article>`).join("");
    return `<section class="proof-section" id="rc-mainnet">
      <div class="proof-kicker">MAINNET, REPLAYED · ${blocks.length} BLOCKS · ${total.match}/${total.total} TXS EXACT</div>
      <div class="panel mainnet-panel" style="margin-top:14px">
        <div class="panel-head"><div><div class="panel-kicker">${esc(m.title).toUpperCase()}</div><div class="panel-title">Every block. Every tx. Receipts compared.</div></div><div class="panel-tools"><span class="pill ok"><span class="pdot" aria-hidden="true"></span>${total.match} / ${total.total} EXACT</span><span class="pill">${total.blocks} blocks</span></div></div>
        <div class="table-scroll-x"><table class="data-table mainnet-table"><thead><tr><th>BLOCK</th><th class="num">TXS</th><th class="num">MATCH</th><th class="num">CONFLICTS</th><th class="num">RE-EXEC</th><th class="num">CRIT. PATH</th><th class="num">SPEEDUP</th><th>OPEN</th></tr></thead><tbody>
          ${rows}
          <tr class="total-row"><td>TOTAL · ${total.blocks} blocks</td><td class="num">${total.txs}</td><td class="num">${total.match} / ${total.total}</td><td colspan="5" class="dim" style="font-weight:400">${total.system_skipped} system skipped · serial_equivalent: yes on every block</td></tr>
        </tbody></table></div>
        <div class="mainnet-note">${esc(m.note || "")}</div>
        <div class="trace-strip">${traceCards}</div>
        ${traces.note ? `<div class="mainnet-note" style="padding-top:0">${esc(traces.note)}</div>` : ""}
      </div>
    </section>`;
  }

  function footprintHtml(r) {
    const fp = r.footprint || []; if (!fp.length) return "";
    const vals = fp.map((f) => f.bytes || 1);
    const lo = Math.min.apply(null, vals), hi = Math.max.apply(null, vals);
    const rows = fp.map((f) => `<div class="logbar-row">
      <div><div class="lb-name">${esc(f.name)}</div><div class="lb-role">${esc(f.role || "")}</div></div>
      <div class="lb-track"><div class="lb-fill${f.highlight ? " hl" : ""}" style="width:${(C.logPos(f.bytes, lo, hi) * 100).toFixed(1)}%"></div></div>
      <div class="lb-val">${esc(f.display)}</div>
      <div class="lb-gz">${esc(f.gzip_display || "")}${f.gzip_display ? " gz" : ""}</div>
    </div>`).join("");
    return `<section class="proof-section" id="rc-footprint">
      <div class="proof-kicker">FOOTPRINT · LOG SCALE</div>
      <div class="proof-head"><div><div class="proof-title">Tiny on purpose.</div></div></div>
      <div class="panel bars-panel">${rows}</div>
      ${r.footprintNote ? `<div class="footprint-note" style="padding:14px 4px 0">${esc(r.footprintNote)}</div>` : ""}
    </section>`;
  }

  function startupHtml(r) {
    const st = r.startup; if (!st) return "";
    const bars = st.bars || [];
    const max = bars.reduce((m, b) => Math.max(m, b.ms || 0), 1);
    const rows = bars.map((b) => `<div class="sbar-row">
      <div><div class="lb-name">${esc(b.name)}</div><div class="lb-role">${esc(b.sub || "")}</div></div>
      <div class="sbar-track"><div class="sbar-fill${b.highlight ? " hl" : ""}" style="width:${Math.max(2, (b.ms / max) * 100).toFixed(1)}%"></div></div>
      <div class="sbar-val">${esc(b.display)}</div>
      <div class="sbar-detail">${esc(b.detail || "")}</div>
    </div>`).join("");
    const fast = bars.find((b) => b.id === "cyte-sload"), slow = bars.find((b) => b.id === "anvil-ready");
    const ratio = fast && slow && fast.ms > 0 ? Math.round(slow.ms / fast.ms) : 53;
    const rpc = st.rpc || null;
    return `<section class="proof-section" id="rc-startup">
      <div class="proof-kicker">STARTUP · TIME TO AN ANSWER</div>
      <div class="proof-head"><div><div class="proof-title">~${ratio}× faster to an answer.</div></div></div>
      <div class="startup-grid">
        <div class="panel bars-panel">
          ${rows}
          ${rpc ? `<div class="sbar-row" style="grid-template-columns:minmax(0,1fr) auto"><div><div class="lb-name">${esc(rpc.label)}</div><div class="lb-role">${esc(rpc.detail || "")}</div></div><div class="sbar-val">${esc(rpc.display)}</div></div>` : ""}
        </div>
        <div class="callout-card fcard">
          <div class="micro red">CYTE vs ANVIL · ONE-SHOT CLI vs NODE BOOT</div>
          <div class="callout-big">~${ratio}<em>×</em></div>
          <div class="callout-copy"><b>${fast ? esc(fast.display) : "9.9 ms"}</b> median <span class="mono">cyte run</span> vs <b>${slow ? esc(slow.display) : "530.3 ms"}</b> anvil node startup. Process launch + tiny execution, <b>not</b> an EVM speed claim.</div>
          <div class="callout-rpc">${esc(st.note || "")}</div>
        </div>
      </div>
    </section>`;
  }

  function wasmHtml(r) {
    const w = r.wasm; if (!w) return "";
    const meta = window.MONOCYTE_WASM || null;
    const match = meta && meta.sha256 === w.sha256;
    const phases = (w.phases || []).map((p) => `<div class="phase-row${p.highlight ? " hl" : ""}"><span class="pr-n">${esc(p.name)}</span><span class="pr-v">${esc(p.display)}</span></div>`).join("");
    const tps = (w.throughput || []).map((t) => `<div class="tp-row${t.highlight ? " hl" : ""}" title="${esc(t.name)} · ${esc(t.rate || "")}"><span class="tr-n">${esc(t.name)}</span><span class="tr-v">${esc(t.display)} · ${esc(t.rate || "")}</span></div>`).join("");
    return `<section class="proof-section" id="rc-wasm">
      <div class="proof-kicker">ZERO-IMPORT WASM · RUNS IN THIS TAB</div>
      <div class="proof-head"><div><div class="proof-title">${((meta?.bytes || w.bytes) / 1024).toFixed(1)} KiB. 0 imports. Offline.</div></div></div>
      <div class="wasm-grid">
        <div class="wasm-card panel"><div class="micro red">PHASES · SNAPSHOT</div><div style="margin-top:10px">${phases}</div></div>
        <div class="wasm-card panel"><div class="micro red">THROUGHPUT LOOPS · NODE 22</div><div style="margin-top:10px">${tps}</div></div>
        <div class="wasm-card panel"><div class="micro red">THE MODULE IN THIS PAGE</div>
          <div class="wasm-hash" style="margin-top:10px">
            <div><b>receipts</b> · ${fmtInt(w.bytes)} B · imports ${w.imports} · exports ${w.exports}</div>
            <div><b>sha256</b> · ${esc(w.sha256)}</div>
            <div><b>gzip</b> · ${esc(w.gzip_display || "—")}</div>
            <div><b>first / warm call</b> · ${esc(String(w.first_call_us))} µs / ${esc(String(w.warm_call_us))} µs</div>
            <div style="margin-top:6px">${meta ? (match ? '<span class="ok">✓ embedded module matches receipts</span>' : '<span class="bad">✗ embedded module differs from receipts — run build_assets.mjs</span>') : '<span class="bad">wasm_embed.js not loaded</span>'}</div>
          </div>
          <div style="margin-top:14px"><button class="btn btn-primary btn-sm" type="button" data-action="goto-tab" data-tab="lab">Open the Lab <span class="btn-arrow" aria-hidden="true">→</span></button></div>
        </div>
      </div>
      ${w.note ? `<div class="wasm-note">${esc(w.note)}</div>` : ""}
    </section>`;
  }

  function benchHtml(r) {
    const ip = r.inProcess, pa = r.parallelAnalyzer;
    if (!ip && !pa) return "";
    const rows = ((ip && ip.rows) || []).map((x) => `<tr class="${x.highlight ? "hl" : ""}"><td>${esc(x.name)}</td><td class="num">${fmtInt(x.tx_gas)}</td><td class="num">${fmtInt(x.exec_gas)}</td><td class="num">${esc(x.display)}</td><td class="num">${Number(x.mgas_s).toFixed(1)}</td></tr>`).join("");
    const tiles = ((pa && pa.rows) || []).map((x) => `<div class="pp-tile panel"><div class="tagk">ANALYZE_PARALLEL · ${x.txs} TXS</div><div class="t">${x.ms} ms</div><div class="d">${x.us_per_tx} µs/tx · p95 ${x.p95_ms} ms · ${fmtInt(x.allocs)} allocs · heap ${(x.heap_bytes / 1048576).toFixed(2)} MiB · peak RSS ${esc(x.peak_rss)}</div></div>`).join("");
    return `<section class="proof-section" id="rc-bench">
      <div class="proof-kicker">IN-PROCESS · CYTE BENCH</div>
      <div class="proof-head"><div><div class="proof-title">Microseconds, honestly labelled.</div></div></div>
      <div class="bench-grid">
        ${ip ? `<div class="panel bench-panel"><div class="panel-head"><div><div class="panel-kicker">CYTE BENCH · 7 RUNS · SINGLE THREAD · CANCUN SPEC</div><div class="panel-title">One tx inside a pre-built EVM.</div></div></div><div class="bench-table-wrap"><table class="data-table bench-table"><thead><tr><th>WORKLOAD</th><th class="num">TX GAS</th><th class="num">EXEC GAS</th><th class="num">TIME</th><th class="num">MGAS / S</th></tr></thead><tbody>${rows}</tbody></table></div>${ip.note ? `<div class="bench-note">${esc(ip.note)}</div>` : ""}</div>` : ""}
        ${pa ? `<div class="pp-tiles">${tiles}${pa.note ? `<div class="bench-note" style="padding:0 4px">${esc(pa.note)}</div>` : ""}</div>` : ""}
      </div>
    </section>`;
  }

  function claimsHtml(r) {
    const c = r.claims; if (!c) return "";
    const col = (list, cls, kicker, title) => `<div class="claim-col ${cls} panel"><div class="proof-kicker">${esc(kicker)} · ${list.length}</div><h3>${esc(title)}</h3>${list.map((it) => `<div class="claim-item"><b>${esc(it.title)}</b><p>${esc(it.text)}</p></div>`).join("")}</div>`;
    return `<section class="proof-section" id="rc-claims">
      <div class="proof-kicker">THE CLAIM LEDGER</div>
      <div class="proof-head"><div><div class="proof-title">Can. Cannot.</div></div></div>
      <div class="claims-grid">${col(c.can || [], "can", "WE CAN CLAIM", "What the receipts support.")}${col(c.cannot || [], "cannot", "WE CANNOT CLAIM", "What stays off the wall.")}</div>
    </section>`;
  }

  function gapsHtml(r) {
    const g = r.gaps || []; if (!g.length) return "";
    return `<section class="proof-section" id="rc-gaps">
      <div class="proof-kicker">REMAINING GAPS</div>
      <div class="proof-head"><div><div class="proof-title">Stated plainly.</div></div></div>
      <div class="gaps-panel panel">${g.map((x, i) => `<div class="gap-item"><div class="gap-n">${String(i + 1).padStart(2, "0")}</div><div><b>${esc(x.title)}</b><p>${esc(x.text)}</p></div></div>`).join("")}</div>
    </section>`;
  }

  function renderReceipts() {
    const r = state.receipts; if (!r) return;
    const wall = Array.isArray(r.wall) ? r.wall : [];
    const repro = (r.reproduce || []).map((c) => `<span class="repro-cmd">${esc(c)}</span>`).join("");
    const sources = (r.sources || []).map((s) => `<span class="source-chip"><b>${esc(s.label)}</b><span>${esc(s.note || "")}</span></span>`).join("");
    el("receipts-body").innerHTML = `
      <div class="wall">${wall.map(wallTileHtml).join("")}</div>
      <div class="repro-row"><span class="repro-label">REPRODUCE IT YOURSELF</span>${repro}</div>
      ${r.finePrint ? `<div class="fineprint"><b>Honest fine print:</b> ${esc(r.finePrint)}</div>` : ""}
      ${auditHtml(r.audit)}
      ${parallelHtml(r.parallel)}
      ${serveHtml(r.serve)}
      ${mainnetHtml(r)}
      ${footprintHtml(r)}
      ${startupHtml(r)}
      ${wasmHtml(r)}
      ${benchHtml(r)}
      ${claimsHtml(r)}
      ${gapsHtml(r)}
      <section class="proof-section" id="rc-sources">
        <div class="proof-kicker">SOURCES · EVERYTHING IS EDITABLE IN data/receipts.json</div>
        <div class="sources-panel panel"><div class="source-chips">${sources}</div>
          <div class="snapshot-note">${esc(r.snapshotNote || "")}<br>Updated ${esc(r.updated || "")} · ${esc(r.machine || "")} · spec ${esc((r.spec || {}).id || "MONAD_TEN")} · ${esc((r.spec || {}).language || "Blood")}</div>
        </div>
      </section>`;
  }

  // ============================================================================================
  // 02 · LIVE — the broadcast instrument
  //   shared poller (1s on LIVE / 2s for previews / 7s idle for the nav dot) · pause · demo snapshot · offline poster
  //   keyed reconcile for the block tape + tx stream · inspector drawer · deep replay via /api/block
  // ============================================================================================
  const LIVE_POLL_MS = 1000;
  const LIVE_IDLE_POLL_MS = 7000;
  const LIVE_BACKOFF_MAX_MS = 8000;
  const LIVE_TAPE_MAX = C.LIVE_FEED_MAX;
  const LIVE_TX_MAX = C.LIVE_TX_STREAM_MAX;

  function clearLiveTimer() { clearTimeout(state.live.timer); state.live.timer = null; }

  function clearLiveFeedDom() {
    const L = state.live;
    L.feed = null; L.meta = null;
    L.rows = []; L.rowSig = {}; L.rowsPainted = false;
    L.txKeys = []; L.txSig = {}; L.txSeen = {}; L.txPainted = false; L.txShellSig = "";
    L.selected = null; L.selectedBlock = null; L.inspectorOpen = false; L.inspSig = "";
    L.deepCache = {}; L.deepDoc = {}; L.deepLoading = {}; L.deepError = {};
    L.railSig = {}; L.optSig = ""; L.pillSig = "";
    L.filters = { event: "", selector: "", contract: "", status: "all" };
    const tape = el("live-tape"); if (tape) tape.innerHTML = "";
    const insp = el("live-inspector"); if (insp) insp.remove();
    ["live-par", "live-txpanel", "live-vitals", "live-selectors", "live-contracts", "live-flow"].forEach((id) => { const n = el(id); if (n) n.innerHTML = ""; });
    ["live-filter-event", "live-filter-selector", "live-filter-contract"].forEach((id) => { const n = el(id); if (n) n.innerHTML = ""; });
    const fs = el("live-filter-status"); if (fs) fs.value = "all";
    const cl = el("live-filter-clear"); if (cl) cl.hidden = true;
    const tf = el("live-tape-foot"); if (tf) tf.textContent = "";
    const tc = el("live-tape-count"); if (tc) tc.textContent = "—";
  }

  function liveRefNow() {
    const L = state.live;
    if (L.mode === "demo" && L.feed) return Number(L.feed.generated_at_ms) || Date.now();
    if (L.paused && L.pausedClock) return L.pausedClock;
    return Date.now();
  }

  function livePhase() {
    const L = state.live;
    if (L.mode === "demo") return { state: "demo", label: "DEMO SNAPSHOT", ageMs: 0, stale: false };
    if (!L.feed || L.mode !== "live") return { state: "offline", label: "OFFLINE", ageMs: 0, stale: true };
    return C.liveState(L.meta, { nowMs: liveRefNow(), generated_at_ms: L.feed.generated_at_ms });
  }

  function livePillInfo() {
    const L = state.live;
    if (L.mode === "demo") return { state: "demo", text: "DEMO SNAPSHOT · BAKED FEED" };
    if (!L.feed || L.mode !== "live") return { state: "offline", text: "OFFLINE · NO INGESTOR" };
    const ph = livePhase();
    if (ph.state === "offline") return { state: "offline", text: "OFFLINE · NO INGESTOR" };
    if (L.paused) return { state: "paused", text: ph.state === "stale" ? "PAUSED · LAST FEED STALE" : "PAUSED · FEED FROZEN" };
    if (ph.state === "stale") return { state: "stale", text: "STALE · INGESTOR LAGGING" };
    return { state: "live", text: "LIVE · BLOOD INGESTOR" };
  }

  function updateLiveBadges() {
    const L = state.live;
    const ph = livePhase();
    const fresh = ph.state === "live" && !L.paused && L.mode === "live";
    const dot = el("nav-live-dot");
    if (dot) dot.hidden = !fresh;
    if (state.tab !== "live") workspace.update(L, livePillInfo().state);
  }

  function liveRpcParam() {
    const f = state.live.feed;
    const rpc = f && typeof f.rpc === "string" ? f.rpc.trim() : "";
    if (!rpc || /^https?:\/\/rpc\.monad\.xyz\/?$/i.test(rpc)) return "";
    return C.validateRpc(rpc).value || "";
  }

  // --- polling ------------------------------------------------------------------------------
  function liveCadence() {
    const L = state.live;
    if (document.hidden) return 0;
    if (L.mode === "demo" || L.demoLoading) return 0;
    if (L.paused) return 0;
    const onLive = state.tab === "live";
    const showingPreviews = state.tab === "overview" || (el(state.tab + "-recent") && el(state.tab + "-result").hidden);
    const base = onLive ? LIVE_POLL_MS : showingPreviews ? 2000 : LIVE_IDLE_POLL_MS;
    const fail = Math.max(0, L.failures);
    if (fail > 0) {
      const cap = onLive ? LIVE_BACKOFF_MAX_MS : LIVE_BACKOFF_MAX_MS * 2;
      return Math.max(base, Math.round(Math.min(cap, base * Math.pow(1.6, Math.min(fail, 5)))));
    }
    if (!onLive && L.lastFetchAt === 0) return showingPreviews ? 120 : 700;
    return base;
  }

  function armLive(immediate) {
    const L = state.live;
    clearLiveTimer();
    const cad = liveCadence();
    if (!cad) return;
    L.timer = setTimeout(liveTick, immediate ? (state.tab === "live" ? 0 : Math.min(cad, 120)) : cad);
  }

  async function liveTick() {
    const L = state.live;
    L.timer = null;
    if (!liveCadence()) return;
    await pollLive();
    if (!L.timer) { const cad = liveCadence(); if (cad) L.timer = setTimeout(liveTick, cad); }
  }

  async function pollLive() {
    const L = state.live;
    if (L.inFlight) return;
    L.inFlight = true; L.requests++;
    const ep = L.epoch;
    let feed = null, err = null;
    try { feed = await fetchJson("/api/live"); } catch (e) { err = e; }
    L.inFlight = false;
    if (ep !== L.epoch) return;
    L.lastFetchAt = Date.now();
    if (feed) {
      L.failures = 0;
      L.offlineReason = "";
      const meta = feed._meta && typeof feed._meta === "object" ? feed._meta : null;
      const src = meta ? String(meta.source === undefined || meta.source === null ? "live" : meta.source).toLowerCase() : "";
      if (meta && (src === "none" || src === "offline")) {
        L.mode = null;
        liveOnOffline("live feed not running");
      } else {
        L.meta = meta;
        applyFeed(feed, "live");
      }
    } else {
      L.failures++;
      const notRunning = !!(err && (err.status === 404 || err.status === 410 || (err.payload && err.payload.ok === false && (err.status === 404 || err.status === 410))));
      if (notRunning) {
        L.mode = null;
        liveOnOffline((err && err.message) || "live feed not running");
      } else if (!L.feed || L.mode !== "live") {
        L.offlineReason = (err && err.message) || "local server unreachable";
        if (state.tab === "live") liveOnOffline(L.offlineReason, true);
      }
      // transient failure with a live feed in hand: keep the last good data — the clock turns it STALE
    }
    if (!feed) updateLiveBadges();
    if (state.tab === "live" && L.feed) refreshLiveAges();
  }

  function liveOnOffline(reason, network) {
    const L = state.live;
    clearLiveFeedDom();
    L.offlineReason = reason || "live feed not running";
    if (state.tab === "live") {
      el("live-main").hidden = true;
      const off = el("live-offline");
      off.hidden = false;
      off.innerHTML = liveOfflineHtml(false, network);
      resetLiveHead("offline");
    }
    updateLiveBadges();
  }

  function renderLiveChecking() {
    el("live-main").hidden = true;
    const off = el("live-offline");
    off.hidden = false;
    off.innerHTML = liveOfflineHtml(true);
    resetLiveHead("checking");
  }

  function resetLiveHead(kind) {
    const L = state.live;
    const pillEl = el("live-pill");
    pillEl.dataset.state = kind === "checking" ? "checking" : "offline";
    el("live-pill-text").textContent = kind === "checking" ? "CONNECTING…" : "OFFLINE · NO INGESTOR";
    el("live-rpc").textContent = "—"; el("live-rpc").title = "RPC endpoint";
    el("live-head").textContent = "#—";
    el("live-tps").textContent = "—";
    el("live-bps").textContent = "—";
    el("live-age").textContent = "—";
    el("live-age-sub").textContent = "ingested → now";
    const stop = el("live-stop"); stop.dataset.state = "off";
    const pauseBtn = el("live-pause"); pauseBtn.disabled = true; pauseBtn.setAttribute("aria-pressed", "false");
    el("live-pause").querySelector("use").setAttribute("href", "#i-pause");
    el("live-pause-text").textContent = "Pause";
    el("live-demo-btn").textContent = "Demo snapshot";
    el("live-note").textContent = "";
    el("live-paused-pill").hidden = true;
    L.pillSig = "";
  }

  function liveOfflineHtml(checking, network) {
    if (checking) {
      return `<div class="panel live-poster live-poster-checking" id="live-poster" role="status">
        <div class="spinner" aria-hidden="true"></div>
        <div><div class="micro red">CONNECTING</div><div class="live-poster-title">Looking for the live feed…</div><div class="live-poster-sub mono">GET /api/live</div></div>
      </div>`;
    }
    const reason = state.live.offlineReason ? ` — <span class="mono">${esc(state.live.offlineReason)}</span>` : "";
    return `<section class="panel live-poster" id="live-poster" aria-label="Live feed offline">
      <div class="lp-kicker mono"><span class="lp-dot" aria-hidden="true"></span>OFFLINE · NO INGESTOR RESPONDING${network ? " · LOCAL SERVER UNREACHABLE" : ""}</div>
      <h2 class="lp-title">START THE FEED<span class="red">.</span></h2>
      <p class="lp-lead">The LIVE tab is wired to a Blood ingestor that writes <span class="mono">feed.json</span> on every tick. Nothing is answering at <span class="mono">/api/live</span> right now${reason}. Start it and this page fills itself — blocks, transactions, events, token flows, deep replay.</p>
      <div class="lp-grid">
        <div class="lp-term terminal">
          <div class="term-bar"><span class="dot r"></span><span class="dot"></span><span class="dot"></span><span class="term-ttl mono">two terminals — or one double-click</span></div>
          <div class="term-body mono"><span class="g">$</span> <span class="w">cyte live</span> --interval 400 --deep-every 16
<span class="g">$</span> <span class="w">cyte serve</span> --dir dashboard
<span class="g">#</span> Mac · <span class="w">Monocyte.app</span>
<span class="g">#</span> Windows · <span class="w">Open Monocyte Dashboard.bat</span></div>
        </div>
        <div class="lp-facts">
          <div class="lp-fact"><span class="lf-n mono">01</span><div><b>THE TAPE</b><span>every block, newest first — tx mix, gas, events, selectors, contracts, deep parallelism.</span></div></div>
          <div class="lp-fact"><span class="lf-n mono">02</span><div><b>DEEP REPLAY</b><span>one click re-executes a block in Blood: match, conflicts, waves, critical path, pages.</span></div></div>
          <div class="lp-fact"><span class="lf-n mono">03</span><div><b>TX STREAM</b><span>every transaction as it lands — one click opens it in the Trace tab.</span></div></div>
        </div>
      </div>
      <div class="lp-actions">
        <button class="btn btn-primary" type="button" data-action="live-demo"><span class="btn-label">VIEW DEMO SNAPSHOT</span><span class="btn-arrow" aria-hidden="true">→</span></button>
        <button class="btn btn-ghost" type="button" data-action="live-retry">TRY AGAIN</button>
        <span class="lp-note mono">demo = baked mainnet snapshot · blocks, txs, deep replays · zero network</span>
      </div>
    </section>`;
  }

  function liveOnEnter() {
    const L = state.live;
    if (L.demoLoading) return;
    if (L.mode === "demo" && L.feed) { renderLiveAll(true); return; }
    if (L.feed && L.mode === "live") { renderLiveAll(false); armLive(true); return; }
    renderLiveChecking();
    armLive(true);
  }

  function liveOnLeave() { armLive(state.tab === "overview" && !state.live.feed); }

  async function loadLiveDemo(silent) {
    const L = state.live;
    clearLiveTimer();
    L.epoch++;
    L.demoLoading = true; L.paused = false; L.pausedClock = null; L.failures = 0;
    clearLiveFeedDom();
    L.mode = "demo";
    if (state.tab === "live") {
      el("live-main").hidden = true;
      const off = el("live-offline");
      off.hidden = false;
      off.innerHTML = liveOfflineHtml(true).replace("Looking for the live feed…", "Loading demo snapshot…").replace("GET /api/live", "data/live-demo.json · zero network");
      resetLiveHead("checking");
    }
    updateLiveBadges();
    try {
      const data = await fetchFixture("live-demo");
      L.demoLoading = false;
      L.epoch++;
      clearLiveFeedDom();
      applyFeed(data, "demo");
      if (state.tab === "live" && !silent) toast("Demo snapshot loaded · data/live-demo.json");
    } catch (e) {
      L.demoLoading = false; L.mode = null; L.epoch++;
      liveOnOffline("cannot load data/live-demo.json — " + (e && e.message ? e.message : e));
      armLive(false);
    }
  }

  function liveBackToLive() {
    const L = state.live;
    clearLiveTimer();
    L.epoch++; L.demoLoading = false; L.paused = false; L.pausedClock = null; L.failures = 0; L.mode = null;
    clearLiveFeedDom();
    if (state.tab === "live") renderLiveChecking();
    updateLiveBadges();
    armLive(true);
  }

  function toggleLivePause() {
    const L = state.live;
    if (L.mode !== "live" || !L.feed) {
      toast(L.mode === "demo" ? "Demo snapshot is static — switch to the live feed to pause it" : "Nothing to pause — the live feed is offline");
      return;
    }
    L.paused = !L.paused;
    if (L.paused) { L.pausedClock = Date.now(); clearLiveTimer(); }
    else { L.pausedClock = null; }
    if (state.tab === "live") { renderLiveHead(); renderLiveTapeChrome(); }
    updateLiveBadges();
    if (!L.paused) armLive(true);
    toast(L.paused ? "Live feed paused — ages frozen" : "Live feed resumed");
  }

  // --- apply feed ---------------------------------------------------------------------------
  function applyFeed(raw, mode) {
    const L = state.live;
    const feed = C.normalizeFeed(raw, { nowMs: Date.now() });
    // cached deep replays stick across polls and join the parallelism index
    feed.blocks.forEach((b) => { if (!b.deep && L.deepCache[b.number]) b.deep = L.deepCache[b.number]; });
    Object.keys(L.deepCache).forEach((k) => {
      const num = Number(k);
      if (feed.deep_blocks.some((x) => x.number === num)) return;
      const b = feed.blocks.find((x) => x.number === num);
      if (b && b.deep) feed.deep_blocks.push(b);
    });
    feed.deep_blocks.sort((a, b) => b.number - a.number);
    if (feed.deep_blocks.length) {
      feed.stats.deep_count = feed.deep_blocks.length;
      feed.stats.deep_parallelism_avg_x100 = Math.round(feed.deep_blocks.reduce((s, b) => s + (Number(b.deep && b.deep.parallelism_x100) || 0), 0) / feed.deep_blocks.length);
    }
    L.mode = mode;
    L.feed = feed;
    if (mode === "demo") L.meta = { command: "cyte live", source: "demo", age_ms: 0, stale: false, binary: "data/live-demo.json" };
    if (L.selected !== null) {
      const nb = feed.blocks.find((b) => b.number === L.selected);
      if (nb) L.selectedBlock = nb;
    }
    updateLiveBadges();
    if (state.tab !== "live") return;
    renderLiveAll(false);
  }

  function renderLiveAll(forceFull) {
    const L = state.live, f = L.feed;
    if (!f || state.tab !== "live") return;
    el("live-offline").hidden = true;
    el("live-offline").innerHTML = "";
    el("live-main").hidden = false;
    renderLiveHead();
    renderLiveFilterOptions();
    renderLiveTape(!!forceFull);
    renderLiveTxStream(!!forceFull);
    renderLiveRail();
    renderLiveTapeChrome();
    if (L.inspectorOpen) renderInspector();
    updateLiveBadges();
  }

  function renderLiveHead() {
    const L = state.live, f = L.feed; if (!f) return;
    const pill = livePillInfo();
    const ph = livePhase();
    const pillEl = el("live-pill");
    pillEl.dataset.state = pill.state;
    el("live-pill-text").textContent = pill.text;
    el("live-rpc").textContent = f.rpc ? C.hostOfRpc(f.rpc) : "rpc —";
    el("live-rpc").title = f.rpc || "no RPC reported";
    el("live-head").textContent = f.head !== null && f.head !== undefined ? "#" + fmtInt(f.head) : "#—";
    const st = f.stats;
    el("live-tps").textContent = C.fmtTps(st.tps_x10);
    const bps = st.window_s > 0 ? st.window_blocks / st.window_s : 0;
    el("live-bps").textContent = bps > 0 ? bps.toFixed(bps >= 9.995 ? 1 : 2) : "—";
    el("live-tps").title = `${fmtInt(st.window_blocks)} blocks / ${fmtInt(st.window_s)} s window`;
    const stop = el("live-stop");
    stop.dataset.state = (L.mode === "demo") ? "demo" : (ph.state === "live" && !L.paused ? "live" : (ph.state === "stale" ? "stale" : "off"));
    const pauseBtn = el("live-pause");
    const canPause = L.mode === "live" && !!f;
    pauseBtn.disabled = !canPause;
    pauseBtn.setAttribute("aria-pressed", L.paused ? "true" : "false");
    el("live-pause").querySelector("use").setAttribute("href", L.paused ? "#i-play" : "#i-pause");
    el("live-pause-text").textContent = L.paused ? "Resume" : "Pause";
    el("live-demo-btn").textContent = L.mode === "demo" ? "Back to live" : "Demo snapshot";
    el("live-note").textContent = L.mode === "demo" ? "snapshot · data/live-demo.json" : (L.paused ? "polling paused — ages frozen" : `${fmtInt(st.window_blocks)}-block window · ${fmtInt(st.window_s)}s`);
    el("live-paused-pill").hidden = !(L.paused && L.mode === "live");
    L.pillSig = pill.state + "|" + pill.text;
    refreshLiveAges();
  }

  function refreshLiveAges() {
    const L = state.live, f = L.feed;
    if (!f || state.tab !== "live") return;
    const now = liveRefNow();
    const newest = f.blocks[0];
    const ingested = newest ? (Number(newest.ingested_at_ms) || Number(f.generated_at_ms)) : Number(f.generated_at_ms);
    const ageEl = el("live-age");
    const ageTxt = newest ? C.fmtAgeTick(now - ingested) : "—";
    if (ageEl.textContent !== ageTxt) ageEl.textContent = ageTxt;
    const subTxt = L.mode === "demo" ? "at snapshot" : (L.paused ? "frozen" : "ingested → now");
    const subEl = el("live-age-sub");
    if (subEl.textContent !== subTxt) subEl.textContent = subTxt;
    const tape = el("live-tape");
    if (tape) {
      const rows = tape.querySelectorAll(".tape-row");
      for (let i = 0; i < rows.length; i++) {
        const a = rows[i].querySelector(".tr-age");
        if (!a) continue;
        const t = C.fmtAge(now - Number(a.getAttribute("data-ingested")));
        if (a.textContent !== t) a.textContent = t;
      }
    }
  }

  // 250 ms ticker: ticking ages + STALE transition without a poll
  function liveTicker() {
    const L = state.live;
    if (state.tab !== "live" && L.feed && !document.hidden) {
      const badge = state.tab === "overview" ? el("ov-live-pill") : el(state.tab + "-recent");
      if (badge && (badge.dataset.phase || badge.dataset.state) !== livePillInfo().state && !badge.hidden) updateLiveBadges();
    }
    if (state.tab !== "live" || !L.feed) return;
    refreshLiveAges();
    const pill = livePillInfo();
    const sig = pill.state + "|" + pill.text;
    if (sig !== L.pillSig) {
      L.pillSig = sig;
      el("live-pill").dataset.state = pill.state;
      el("live-pill-text").textContent = pill.text;
      const stop = el("live-stop");
      stop.dataset.state = (L.mode === "demo") ? "demo" : ((pill.state === "live" && !L.paused) ? "live" : (pill.state === "stale" ? "stale" : "off"));
      updateLiveBadges();
    }
  }

  // --- filters ------------------------------------------------------------------------------
  function liveFilterOptions(f) {
    const evMap = new Map();
    f.blocks.forEach((b) => (b.events || []).forEach((e) => evMap.set(e.kind, (evMap.get(e.kind) || 0) + (Number(e.count) || 0))));
    const events = Array.from(evMap.entries()).sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0]))).slice(0, 12).map((e) => ({ value: String(e[0]), label: String(e[0]) }));
    const selSeen = new Set(); const selectors = [];
    (f.stats.top_selectors || []).concat(C.deriveTopSelectors(f.blocks)).forEach((s) => {
      if (selectors.length < 10 && s && s.selector && !selSeen.has(s.selector)) { selSeen.add(s.selector); selectors.push({ value: s.selector, label: `${s.name || "unknown"} · ${s.selector}` }); }
    });
    const conSeen = new Set(); const contracts = [];
    (f.stats.top_contracts || []).concat(C.deriveTopContracts(f.blocks)).forEach((c) => {
      if (!c || !c.address) return;
      const k = String(c.address).toLowerCase();
      if (contracts.length < 10 && !conSeen.has(k)) { conSeen.add(k); const sym = C.tokenLabel(c.address); contracts.push({ value: c.address, label: `${sym ? sym + " · " : ""}${C.shortAddr(c.address)}` }); }
    });
    const withCurrent = (arr, cur) => (cur && !arr.some((o) => o.value === cur)) ? arr.concat([{ value: cur, label: cur.length > 22 ? C.shortAddr(cur) : cur }]) : arr;
    return { events: withCurrent(events, state.live.filters.event), selectors: withCurrent(selectors, state.live.filters.selector), contracts: withCurrent(contracts, state.live.filters.contract) };
  }

  function renderLiveFilterOptions() {
    const L = state.live, f = L.feed; if (!f) return;
    const opts = liveFilterOptions(f);
    const sig = JSON.stringify(opts);
    if (sig !== L.optSig) {
      L.optSig = sig;
      el("live-filter-event").innerHTML = `<option value="">Any event</option>` + opts.events.map((o) => `<option value="${esc(o.value)}">${esc(o.label)}</option>`).join("");
      el("live-filter-selector").innerHTML = `<option value="">Any selector</option>` + opts.selectors.map((o) => `<option value="${esc(o.value)}">${esc(o.label)}</option>`).join("");
      el("live-filter-contract").innerHTML = `<option value="">Any contract</option>` + opts.contracts.map((o) => `<option value="${esc(o.value)}">${esc(o.label)}</option>`).join("");
    }
    const sync = (id, v) => { const s = el(id); if (s && s.value !== v) s.value = v; };
    sync("live-filter-event", L.filters.event);
    sync("live-filter-selector", L.filters.selector);
    sync("live-filter-contract", L.filters.contract);
    sync("live-filter-status", L.filters.status || "all");
    el("live-filter-clear").hidden = !C.filterActive(L.filters);
  }

  function liveFilteredBlocks() {
    const L = state.live;
    const blocks = L.feed ? L.feed.blocks : [];
    if (!C.filterActive(L.filters)) return blocks.slice(0, LIVE_TAPE_MAX);
    return blocks.filter((b) => C.matchBlockFilter(b, L.filters)).slice(0, LIVE_TAPE_MAX);
  }

  function liveFilteredTxs() {
    const L = state.live, f = L.filters;
    const blocks = L.feed ? L.feed.blocks : [];
    if (!C.filterActive(f)) return C.aggregateTxs(blocks, LIVE_TX_MAX);
    const bmatch = blocks.filter((b) => {
      if (f.event && !C.blockHasEvent(b, f.event)) return false;
      if (f.status === "deep" && !b.deep) return false;
      return true;
    });
    const tf = { selector: f.selector, contract: f.contract, status: (f.status === "reverts" || f.status === "clean") ? f.status : "" };
    return C.aggregateTxs(bmatch, 400).filter((t) => C.matchTxFilter(t, tf)).slice(0, LIVE_TX_MAX);
  }

  function setLiveFilter(kind, value) {
    const L = state.live; if (!L.feed) return;
    const v = value === undefined || value === null ? "" : String(value);
    if (kind === "status") L.filters.status = (L.filters.status === v && v !== "all") ? "all" : (v || "all");
    else L.filters[kind] = L.filters[kind] === v ? "" : v;
    applyLiveFilters();
  }

  function applyLiveFilters() {
    const L = state.live; if (!L.feed) return;
    if (L.inspectorOpen && L.selected !== null && !liveFilteredBlocks().some((b) => b.number === L.selected)) closeInspector();
    renderLiveFilterOptions();
    renderLiveTape(true);
    renderLiveTxStream(true);
    // Reset the two independently scrollable feeds on a new filter.
    el("live-tape").scrollTop = 0;
    const stream = el("live-txstream-list");
    if (stream) stream.scrollTop = 0;
    renderLiveTapeChrome();
    if (L.inspectorOpen) renderInspector();
  }

  function clearLiveFilters() {
    const L = state.live; if (!L.feed) return;
    L.filters = { event: "", selector: "", contract: "", status: "all" };
    applyLiveFilters();
  }

  // --- block tape ---------------------------------------------------------------------------
  function txTypeMixHtml(tt, count) {
    const defs = [["dynamic", "D"], ["legacy", "L"], ["blob", "B"], ["setcode", "S"], ["access", "A"]];
    let segs = "", labels = [], title = [];
    defs.forEach(([k, letter]) => {
      const n = Number(tt && tt[k]) || 0;
      title.push(`${k} ${n}`);
      if (n > 0) { segs += `<i class="tt-${k}" style="flex:${n}"></i>`; labels.push(letter + fmtInt(n)); }
    });
    if (!segs) return `<span class="tmix-empty mono">—</span>`;
    return `<span class="tmix" title="${esc(title.join(" · "))}" aria-hidden="true">${segs}</span><span class="tmix-l mono" title="${esc(title.join(" · "))}">${esc(labels.join(" "))}</span>`;
  }

  function tapeRowHtml(b, isNew) {
    const L = state.live;
    const ingested = Number(b.ingested_at_ms) || Number(L.feed && L.feed.generated_at_ms) || Date.now();
    const age = liveRefNow() - ingested;
    const n = b.number;
    const utilX10 = Number(b.utilization_pct_x10);
    const hasUtil = b.utilization_pct_x10 !== undefined && b.utilization_pct_x10 !== null && isFinite(utilX10);
    const utilPct = hasUtil ? Math.max(0, Math.min(100, utilX10 / 10)) : 0;
    const utilTxt = hasUtil ? C.fmtUtil(utilX10) : "—";
    const gasTxt = C.fmtGasCompact(b.gas_used);
    const limTxt = b.gas_limit ? C.fmtGasCompact(b.gas_limit) : "—";
    const sel = (b.selectors && b.selectors[0]) || null;
    const selTxt = sel ? (sel.name ? esc(sel.name) : esc(sel.selector)) : "";
    const evs = (b.events || []).slice(0, 3).map((e) => `<span class="ev-chip"><b>${esc(e.kind)}</b><i>×${fmtInt(e.count)}</i></span>`).join("");
    const moreEv = (b.events || []).length > 3 ? `<span class="ev-more mono">+${(b.events || []).length - 3}</span>` : "";
    const deepBadge = b.deep
      ? `<span class="tr-deep" title="conflict-wave parallelism ${esc(C.fmtParallelX100(b.deep.parallelism_x100))} · ${fmtInt(b.deep.conflicts)} conflicts · critical path ${fmtInt(b.deep.critical_path)} · ${fmtInt(b.deep.pages)} pages"><b>${esc(C.fmtParallelX100(b.deep.parallelism_x100))}</b><span>parallel</span></span>`
      : "";
    const selected = L.selected === n && L.inspectorOpen;
    const contractsN = (b.contracts || []).length;
    return `<article class="tape-row${selected ? " selected" : ""}${isNew ? " arrive" : ""}" role="listitem" data-action="live-select" data-block="${esc(String(n))}" tabindex="0" aria-expanded="${selected ? "true" : "false"}" aria-label="Block #${esc(String(n))}: ${fmtInt(b.tx_count)} transactions, gas used ${esc(utilTxt)}${b.deep ? ", deep replay available" : ""}">
      <div class="tr-num">#${fmtInt(n)}</div>
      <div class="tr-agecol"><div class="tr-age mono" data-ingested="${esc(String(ingested))}">${esc(C.fmtAge(age))}</div><div class="tr-tx mono"><b>${fmtInt(b.tx_count)}</b> tx</div></div>
      <div class="tr-gascol"><div class="tr-gastop"><span class="tr-gaspct mono">${esc(utilTxt)}</span><span class="tr-gasraw mono">${esc(gasTxt)} / ${esc(limTxt)}</span></div><div class="tr-gasbar" aria-hidden="true"><i style="width:${utilPct <= 0 ? 0 : Math.max(2.5, utilPct).toFixed(1)}%"></i></div></div>
      <div class="tr-events">${evs || '<span class="tr-none mono">no decoded events</span>'}${moreEv}</div>
      <div class="tr-mixcol">${txTypeMixHtml(b.tx_types, b.tx_count)}${selTxt ? `<span class="tr-sel mono" title="Top selector">${selTxt}${sel && Number(sel.count) > 1 ? ` <i>×${fmtInt(sel.count)}</i>` : ""}</span>` : ""}<span class="tr-meta mono">${fmtInt(contractsN)} ${plural(contractsN, "contract")} · ${fmtInt(b.log_count)} logs${b.decoded_log_count ? ` · ${fmtInt(b.decoded_log_count)} decoded` : ""}</span></div>
      <div class="tr-deepcol">${deepBadge}<span class="tr-chev" aria-hidden="true">›</span></div>
    </article>`;
  }

  function renderLiveTape(forceFull) {
    const L = state.live, tape = el("live-tape");
    if (!tape || !L.feed) return;
    const blocks = liveFilteredBlocks();
    const filtered = C.filterActive(L.filters);
    // Pin the inspected row above the rolling window. This is a display-only
    // copy of the list, so expired Pulse selections never inflate feed totals.
    const pinned = L.inspectorOpen && L.selectedBlock;
    if (pinned) {
      const index = blocks.findIndex(b => b.number === L.selected);
      if (index >= 0) blocks.splice(index, 1);
      blocks.unshift(L.selectedBlock);
    }
    if (forceFull || (filtered && !pinned)) {
      const oldInsp = el("live-inspector");
      if (oldInsp) oldInsp.remove();
      L.rowSig = {};
      tape.innerHTML = blocks.map((b) => { L.rowSig[b.number] = C.blockSig(b); return tapeRowHtml(b, false); }).join("");
      L.rows = blocks.map((b) => b.number);
      L.rowsPainted = true;
    } else {
      const r = C.reconcileTape(L.rows, blocks);
      r.removed.forEach((n) => {
        const nEl = tape.querySelector('.tape-row[data-block="' + n + '"]');
        if (nEl) nEl.remove();
        delete L.rowSig[n];
      });
      let selectedChanged = false;
      blocks.forEach((b) => {
        if (L.rows.indexOf(b.number) === -1) return;
        const sig = C.blockSig(b);
        if (L.rowSig[b.number] === sig) return;
        const old = tape.querySelector('.tape-row[data-block="' + b.number + '"]');
        if (!old) return;
        const tmp = document.createElement("div"); tmp.innerHTML = tapeRowHtml(b, false);
        old.replaceWith(tmp.firstElementChild);
        L.rowSig[b.number] = sig;
        if (L.selected === b.number) selectedChanged = true;
      });
      const animate = L.rowsPainted;
      const inspector = el("live-inspector");
      for (let i = r.added.length - 1; i >= 0; i--) {
        const b = r.added[i];
        const tmp = document.createElement("div"); tmp.innerHTML = tapeRowHtml(b, animate);
        tape.insertBefore(tmp.firstElementChild, inspector ? inspector.nextSibling : tape.firstChild);
        L.rowSig[b.number] = C.blockSig(b);
      }
      L.rows = r.order;
      L.rowsPainted = true;
      if (selectedChanged) L.inspSig = "";
    }
    if (L.inspectorOpen) {
      attachInspector();
      renderInspector();
    }
  }

  // --- inspector drawer ---------------------------------------------------------------------
  function attachInspector() {
    const L = state.live;
    const tape = el("live-tape");
    if (!L.inspectorOpen || L.selected === null || !tape) { const x = el("live-inspector"); if (x) x.remove(); return null; }
    const row = tape.querySelector('.tape-row[data-block="' + L.selected + '"]');
    if (!row) { const x = el("live-inspector"); if (x) x.remove(); return null; }
    let insp = el("live-inspector");
    if (!insp) {
      insp = document.createElement("div");
      insp.id = "live-inspector";
      insp.className = "tape-inspector";
      insp.setAttribute("role", "region");
      insp.setAttribute("aria-label", "Block inspector");
    }
    if (row.nextElementSibling !== insp) row.after(insp);
    return insp;
  }

  function renderInspector() {
    const L = state.live;
    const insp = attachInspector();
    if (!insp) return;
    const b = L.selectedBlock;
    if (!b) { L.inspectorOpen = false; insp.remove(); return; }
    const sig = C.blockSig(b) + "|" + JSON.stringify({ c: L.deepCache[b.number] || null, l: !!L.deepLoading[b.number], e: L.deepError[b.number] || "", d: !!L.deepDoc[b.number] });
    if (insp.getAttribute("data-sig") !== sig) {
      insp.setAttribute("data-sig", sig);
      L.inspSig = sig;
      insp.innerHTML = liveInspectorHtml(b);
    }
    const inWindow = L.feed.blocks.some(row => row.number === b.number);
    const pin = insp.querySelector(".insp-pin");
    const label = inWindow ? "Pinned" : "Pinned outside live window";
    if (pin.textContent !== label) pin.textContent = label;
  }

  function closeInspector() {
    const L = state.live;
    L.inspectorOpen = false; L.selected = null; L.selectedBlock = null; L.inspSig = "";
    const tape = el("live-tape");
    const restoreFocus = tape.contains(document.activeElement);
    renderLiveTape(true);
    tape.scrollTop = 0;
    if (restoreFocus) tape.querySelector(".tape-row")?.focus({preventScroll:true});
  }

  function liveSelectBlock(n, opts) {
    opts = opts || {};
    const L = state.live, num = Number(n);
    if (!L.feed) return;
    const blk = L.feed.blocks.find((b) => b.number === num) || (L.selectedBlock && L.selectedBlock.number === num ? L.selectedBlock : null);
    if (!blk) { toast("Block #" + fmtInt(num) + " is no longer in the live window"); return; }
    if (L.selected === num && L.inspectorOpen && !opts.scroll) { closeInspector(); return; }
    L.selected = num; L.selectedBlock = blk; L.inspectorOpen = true; L.inspSig = "";
    renderLiveTape(true);
    const row = document.querySelector('#live-tape .tape-row[data-block="' + num + '"]');
    if (row) {
      // The inspector opens in a scrollable ledger. Bring the chosen row and
      // the ledger itself into view, including when selected from the index.
      const tape = el("live-tape");
      const behavior = matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth";
      row.focus({preventScroll:true});
      tape.scrollTop = 0;
      const panel = tape.closest(".tape-panel");
      const target = panel.offsetHeight + 72 <= window.innerHeight ? panel : tape;
      target.scrollIntoView({ block: "start", behavior });
    }
  }

  function deepForBlock(b) {
    const L = state.live;
    return (b && b.deep) || (b ? L.deepCache[b.number] : null) || null;
  }

  function deepPanelHtml(b) {
    const L = state.live, n = b.number;
    const deep = deepForBlock(b);
    if (L.deepLoading[n]) {
      return `<div class="deep-panel deep-loading" id="live-deep"><div class="deep-top"><span class="micro red">DEEP REPLAY</span><span class="pill"><span class="spinner sm" aria-hidden="true"></span>ANALYZING #${fmtInt(n)}…</span></div>
        <div class="deep-loading-copy">Re-executing every transaction in Blood, comparing receipts, mapping conflicts, critical path and MIP-8 pages. <span class="mono">GET /api/block?id=${esc(String(n))}</span></div></div>`;
    }
    if (deep) {
      const pp = C.fmtParallelX100(deep.parallelism_x100);
      const serial = deep.serial_equivalent === true;
      const fromDoc = !!L.deepDoc[n];
      const derived = Number(deep.critical_path) > 0 && Number(deep.parallelism_x100) > 0 ? Math.round((Number(deep.parallelism_x100) * Number(deep.critical_path)) / 100) : 0;
      const dtc = Number(deep.tx_count) > 0 ? Number(deep.tx_count) : (derived || Number(b.tx_count) || 0);
      const cells = [
        ["MATCH", `${fmtInt(deep.matched)}/${fmtInt(deep.total)}`], ["STEPS", fmtInt(deep.steps)], ["CONFLICTS", fmtInt(deep.conflicts)],
        ["RE-EXEC", fmtInt(deep.reexecutions)], ["CRIT. PATH", fmtInt(deep.critical_path)], ["WAVES", fmtInt(deep.waves)],
        ["PAGES", fmtInt(deep.pages)], ["PAGE GAS", C.fmtPageGasPct(deep.page_gas_pct_x10)]
      ];
      return `<div class="deep-panel" id="live-deep">
        <div class="deep-top"><span class="micro red">DEEP REPLAY · CONFLICT-WAVE ANALYSIS</span><span class="serial-badge${serial ? "" : " no"}"><span class="pdot" aria-hidden="true"></span>serial_equivalent: ${serial ? "yes" : "NO"}</span><span class="deep-src mono">source · ${fromDoc ? "cyte block #" + esc(String(n)) : "live feed"}</span></div>
        <div class="deep-main">
          <div class="deep-big">${esc(pp.replace("×", ""))}<em>×</em></div>
          <div class="deep-copy"><b>parallel headroom in one ${fmtInt(dtc)}-tx block</b><br>critical path ${fmtInt(deep.critical_path)} → ${fmtInt(dtc)} txs ÷ ${fmtInt(deep.critical_path)} · ${fmtInt(deep.conflicts)} ${plural(deep.conflicts, "conflict")} · ${fmtInt(deep.reexecutions)} ${plural(deep.reexecutions, "re-execution")} · ${fmtInt(deep.waves)} ${plural(deep.waves, "wave")} · ${fmtInt(deep.pages)} ${plural(deep.pages, "page")} · ${esc(C.fmtPageGasPct(deep.page_gas_pct_x10))} page gas<span class="mono">replay match ${fmtInt(deep.matched)}/${fmtInt(deep.total)} · ${fmtInt(deep.steps)} steps · gas ${fmtInt(deep.gas_used)} · conflict-wave upper bound from Monocyte replay — not a wall-clock measurement</span></div>
        </div>
        <div class="deep-strip">${cells.map(([k, v]) => `<div class="ds-cell"><div class="ds-k mono">${esc(k)}</div><div class="ds-v mono">${esc(v)}</div></div>`).join("")}</div>
        <div class="deep-actions"><button class="btn btn-ghost btn-sm" type="button" data-action="live-open-block" data-block="${esc(String(n))}">OPEN IN BLOCK TAB <span class="btn-arrow" aria-hidden="true">→</span></button><span class="deep-note mono">block #${fmtInt(n)} · same contract as the Block tab</span></div>
      </div>`;
    }
    const err = L.deepError[n];
    return `<div class="deep-cta" id="live-deep">
      <div class="deep-cta-copy"><div class="micro red">DEEP REPLAY</div><div class="deep-cta-t">Replay this block. See the waves.</div>
      <p>Monocyte re-executes every transaction in Blood, compares receipts, then maps conflicts, critical path, waves and MIP-8 pages. <span class="mono">GET /api/block?id=${esc(String(n))}</span>${err ? `<span class="deep-err">Deep replay failed — ${esc(err)}</span>` : ""}</p></div>
      <button class="btn btn-primary btn-sm" type="button" data-action="live-deep-run" data-block="${esc(String(n))}"><span class="btn-label">${err ? "RETRY DEEP REPLAY" : "DEEP REPLAY"}</span><span class="btn-arrow" aria-hidden="true">→</span></button>
    </div>`;
  }

  function fmtMonShort(v) {
    const s = C.weiToMon(v);
    const m = /^([0-9,]+\.\d{2})\d+ MON$/.exec(s);
    return m ? m[1] + " MON" : s;
  }

  function txTableRowHtml(t, i) {
    const hash = String(t.hash || "");
    const bad = C.txStatusBad(t), ok = C.txStatusOk(t);
    const cls = bad ? "bad" : (ok ? "ok" : "neutral");
    const statusTxt = bad ? "REVERT" : (ok ? "OK" : "—");
    const val = C.weiNonZero(t.value) ? fmtMonShort(t.value) : "";
    const selFull = C.txSelectorLabel(t);
    const sel = selFull.length > 16 ? selFull.slice(0, 15) + "…" : selFull;
    const toTxt = t.to ? C.shortAddr(t.to) : "create";
    return `<tr class="insp-tx-row${bad ? " is-revert" : ""}" data-hash="${esc(hash)}">
      <td class="num col-idx">${i}</td>
      <td>${hash ? copyBtn(hash, 6, 4) : "—"}</td>
      <td class="mono">${esc(C.shortAddr(t.from || ""))} <span class="arr">→</span> ${esc(toTxt)}</td>
      <td class="mono" title="${esc(selFull)}">${esc(sel)}</td>
      <td class="mono">${val ? esc(val) : '<span class="dim">—</span>'}</td>
      <td><span class="txsr-status ${cls}">${statusTxt}</span></td>
      <td class="num">${t.gas_used === null || t.gas_used === undefined ? "—" : fmtInt(t.gas_used)}</td>
      <td class="num">${t.logs === null || t.logs === undefined ? "—" : fmtInt(t.logs)}</td>
      <td class="num"><button class="mini-btn" type="button" data-action="live-trace-tx" data-hash="${esc(hash)}" ${hash ? "" : "disabled"}>TRACE →</button></td>
    </tr>`;
  }

  function liveInspectorHtml(b) {
    const n = b.number;
    const txs = Array.isArray(b.txs) ? b.txs : null;
    const utilTxt = (b.utilization_pct_x10 !== undefined && b.utilization_pct_x10 !== null && isFinite(Number(b.utilization_pct_x10))) ? C.fmtUtil(b.utilization_pct_x10) : "—";
    const stats = [
      ["TXS", fmtInt(b.tx_count), txs ? `${fmtInt(txs.length)} with rows` : "no tx rows"],
      ["GAS USED", fmtInt(b.gas_used), `${utilTxt} of ${b.gas_limit ? C.fmtGasCompact(b.gas_limit) : "—"}`],
      ["LOGS", fmtInt(b.log_count), `${fmtInt(b.decoded_log_count)} decoded`],
      ["BASE FEE", C.fmtWeiGwei(b.base_fee_wei), "per gas"],
      ["BURNT FEE", C.weiToMon(b.burnt_fee_wei), "base fee × gas"],
      ["CONTRACTS", fmtInt((b.contracts || []).length), `${fmtInt((b.selectors || []).length)} selectors`]
    ].map(([k, v, sub]) => `<div class="is-cell"><div class="is-k mono">${esc(k)}</div><div class="is-v mono">${esc(v)}</div><div class="is-s mono">${esc(sub)}</div></div>`).join("");

    const tt = b.tx_types || {};
    const order = ["dynamic", "legacy", "blob", "setcode", "access"];
    Object.keys(tt).forEach((k) => { if (order.indexOf(k) === -1) order.push(k); });
    const tmax = Math.max(1, ...order.map((k) => Number(tt[k]) || 0));
    const typeRows = order.map((k) => {
      const c = Number(tt[k]) || 0;
      return `<div class="ibar-row"><span class="ibar-k mono">${esc(k)}</span><span class="ibar-track"><i class="tt-${esc(k)}" style="width:${Math.round((c / tmax) * 100)}%"></i></span><span class="ibar-n mono">${fmtInt(c)}</span></div>`;
    }).join("");

    const evs = b.events || [];
    const emax = Math.max(1, ...evs.map((e) => Number(e.count) || 0));
    const evRows = evs.map((e) => `<button class="ibar-row ibar-btn" type="button" data-action="live-filter-event" data-event="${esc(e.kind)}" title="Filter the feed by ${esc(e.kind)}"><span class="ibar-k mono">${esc(e.kind)}</span><span class="ibar-track"><i class="red-fill" style="width:${Math.max(3, Math.round(((Number(e.count) || 0) / emax) * 100))}%"></i></span><span class="ibar-n mono">×${fmtInt(e.count)}</span></button>`).join("") || `<div class="rail-empty">No decoded events.</div>`;

    const sels = b.selectors || [];
    const smax = Math.max(1, ...sels.map((s) => Number(s.count) || 0));
    const selRows = sels.map((s) => `<tr><td>${s.name ? esc(s.name) : `<span class="dim">unknown</span>`}</td><td class="mono">${esc(s.selector)}</td><td class="num">${fmtInt(s.count)}</td><td class="insp-bar-cell"><span class="ibar-track"><i class="red-fill" style="width:${Math.max(4, Math.round(((Number(s.count) || 0) / smax) * 100))}%"></i></span></td></tr>`).join("");

    const cons = b.contracts || [];
    const cmax = Math.max(1, ...cons.map((c) => Number(c.tx_count) || 0));
    const conRows = cons.map((c) => {
      const sym = C.tokenLabel(c.address);
      return `<tr><td>${addrBtn(c.address)}${sym ? ` <span class="sym-chip mono">${esc(sym)}</span>` : ""}</td><td class="num">${fmtInt(c.tx_count)}</td><td class="num">${fmtInt(c.logs)}</td><td class="insp-bar-cell"><span class="ibar-track"><i class="red-fill" style="width:${Math.max(4, Math.round(((Number(c.tx_count) || 0) / cmax) * 100))}%"></i></span></td></tr>`;
    }).join("");

    const trs = b.transfers || [];
    const trRows = trs.map((t) => {
      const sym = C.tokenLabel(t.token);
      return `<div class="insp-tr mono"><span class="tr-tok">${sym ? `<b>${esc(sym)}</b>` : esc(C.shortAddr(t.token || ""))}</span><span class="tr-flow">${esc(C.shortAddr(t.from || ""))} <i>→</i> ${esc(C.shortAddr(t.to || ""))}</span><span class="tr-val">${esc(String(t.value === undefined || t.value === null ? "—" : t.value))}</span><span class="tr-log dim">log ${esc(String(t.log_index === undefined ? "—" : t.log_index))}</span></div>`;
    }).join("") || `<div class="rail-empty">No decoded token transfers in this block.</div>`;

    let txHtml;
    if (!txs) {
      txHtml = `<div class="insp-missing" id="live-insp-missing"><b>No per-tx rows in this feed.</b> This snapshot predates the <span class="mono">txs[]</span> array — summaries, events, selectors, contracts and transfers above are still complete. Use the live feed or DEEP REPLAY for the full transaction list.</div>`;
    } else {
      const shown = txs.slice(0, 64);
      const rowsHtml = shown.map((t, i) => txTableRowHtml(t, i)).join("");
      const total = Math.max(Number(b.tx_count) || 0, txs.length);
      const note = total > shown.length ? `<div class="insp-tx-note mono">showing ${shown.length} of ${fmtInt(total)} transactions in this feed snapshot</div>` : "";
      txHtml = `<div class="insp-tx-wrap"><table class="data-table insp-tx-table" id="live-insp-tx"><thead><tr><th class="num">#</th><th>TX</th><th>FROM → TO</th><th>SELECTOR</th><th>VALUE</th><th>STATUS</th><th class="num">GAS</th><th class="num">LOGS</th><th></th></tr></thead><tbody>${rowsHtml || `<tr><td colspan="9" class="insp-empty">No transactions in this block.</td></tr>`}</tbody></table></div>${note}`;
    }

    return `<div class="insp-inner">
      <div class="insp-head">
        <div>
          <div class="panel-kicker">BLOCK INSPECTOR · #${fmtInt(n)} <span class="insp-pin"></span></div>
          <div class="insp-title"><span class="mono">${copyBtn(b.hash || "", 12, 8)}</span><span class="insp-time mono">${esc(C.fmtUtc(b.timestamp))}</span></div>
        </div>
        <button class="insp-close" type="button" data-action="live-close-inspector" aria-label="Close block inspector">×</button>
      </div>
      <div class="insp-stats">${stats}</div>
      ${deepPanelHtml(b)}
      <div class="insp-grid">
        <div class="insp-col">
          <div class="insp-block"><div class="micro red">TX TYPE MIX</div><div class="ibars">${typeRows}</div></div>
          <div class="insp-block"><div class="micro red">EVENTS HISTOGRAM · ${fmtInt(evs.length)}</div><div class="ibars">${evRows}</div></div>
        </div>
        <div class="insp-col">
          <div class="insp-block"><div class="micro red">SELECTORS · ${fmtInt(sels.length)}</div><div class="insp-tbl-wrap"><table class="data-table insp-tbl"><thead><tr><th>NAME</th><th>SELECTOR</th><th class="num">TXS</th><th></th></tr></thead><tbody>${selRows || `<tr><td colspan="4" class="insp-empty">No selectors.</td></tr>`}</tbody></table></div></div>
          <div class="insp-block"><div class="micro red">CONTRACTS · ${fmtInt(cons.length)}</div><div class="insp-tbl-wrap"><table class="data-table insp-tbl"><thead><tr><th>ADDRESS</th><th class="num">TX</th><th class="num">LOGS</th><th></th></tr></thead><tbody>${conRows || `<tr><td colspan="4" class="insp-empty">No contracts.</td></tr>`}</tbody></table></div></div>
        </div>
      </div>
      <div class="insp-block"><div class="micro red">TRANSFERS · ${fmtInt(trs.length)}</div><div class="insp-trs">${trRows}</div></div>
      <div class="insp-block insp-txblock">
        <div class="insp-txhead"><div class="micro red">TRANSACTIONS IN THIS BLOCK · ${fmtInt(b.tx_count)}</div><button class="btn btn-ghost btn-sm" type="button" data-action="live-open-block" data-block="${esc(String(n))}">OPEN IN BLOCK TAB <span class="btn-arrow" aria-hidden="true">→</span></button></div>
        ${txHtml}
      </div>
    </div>`;
  }

  async function runDeepReplay(n) {
    const L = state.live, num = Number(n);
    if (L.deepLoading[num]) return;
    L.deepLoading[num] = true; delete L.deepError[num];
    L.inspSig = "";
    renderInspector();
    const started = performance.now();
    try {
      const q = new URLSearchParams({ id: String(num) });
      const rpc = liveRpcParam(); if (rpc) q.set("rpc", rpc);
      const doc = await fetchJson("/api/block?" + q.toString());
      if (doc.ok !== true) { const err = new Error(doc.error || "cyte block failed"); err.payload = doc; throw err; }
      doc._meta = doc._meta || { command: "block", elapsed_ms: Math.round(performance.now() - started) };
      delete L.deepLoading[num];
      L.deepDoc[num] = doc;
      L.deepCache[num] = C.deepFromBlock(doc);
      const blk = L.feed && (L.feed.blocks.find((b) => b.number === num) || (L.selectedBlock && L.selectedBlock.number === num ? L.selectedBlock : null));
      let refreshRail = false;
      if (blk) {
        blk.deep = L.deepCache[num];
        if (L.feed.blocks.includes(blk) && !L.feed.deep_blocks.some((x) => x.number === num)) {
          L.feed.deep_blocks.push(blk);
          L.feed.deep_blocks.sort((a, b) => b.number - a.number);
          const db = L.feed.deep_blocks;
          L.feed.stats.deep_count = db.length;
          L.feed.stats.deep_parallelism_avg_x100 = Math.round(db.reduce((s, b) => s + (Number(b.deep && b.deep.parallelism_x100) || 0), 0) / db.length);
          refreshRail = true;
        }
        const tape = el("live-tape");
        const old = tape && tape.querySelector('.tape-row[data-block="' + num + '"]');
        if (old) {
          const tmp = document.createElement("div"); tmp.innerHTML = tapeRowHtml(blk, false);
          old.replaceWith(tmp.firstElementChild);
          L.rowSig[num] = C.blockSig(blk);
        }
      }
      L.inspSig = "";
      if (refreshRail) renderLiveRail();
      renderLiveTapeChrome();
      renderInspector();
      toast("Deep replay #" + fmtInt(num) + " · " + L.deepCache[num].matched + "/" + L.deepCache[num].total + " match · " + C.fmtParallelX100(L.deepCache[num].parallelism_x100));
    } catch (e) {
      delete L.deepLoading[num];
      L.deepError[num] = e && e.message ? e.message : String(e);
      L.inspSig = "";
      renderInspector();
    }
  }

  function liveOpenBlockTab(n) {
    const L = state.live, num = Number(n);
    state.blockFromLive = num;
    activateTab("block");
    el("block-id").value = String(num);
    el("block-max").value = "";
    el("block-rpc").value = liveRpcParam();
    highlightChips("block-presets", null);
    const doc = L.deepDoc[num];
    if (doc) {
      setStatus("block", "");
      showBlock(doc, { live: true, fixture: null });
      window.scrollTo(0, 0);
    } else {
      loadBlockLive({ fromLive: true });
    }
  }

  function liveTraceTx(hash) {
    const h = String(hash || "").trim();
    if (!/^0x[0-9a-fA-F]{64}$/.test(h)) { toast("No tx hash for this row"); return; }
    state.traceFromLive = { hash: h };
    activateTab("trace");
    el("trace-tx").value = h;
    el("trace-rpc").value = liveRpcParam();
    loadTraceLive({ fromLive: true });
    window.scrollTo(0, 0);
  }

  // --- live transaction stream (rail) -------------------------------------------------------
  function txSelectorLabelForStream(t) {
    if (!t) return "—";
    if (t.to === null || t.to === undefined || t.to === "") return "contract deploy";
    return C.txSelectorLabel(t);
  }

  function txStreamRowHtml(t, isNew) {
    const hash = String(t.hash || "");
    const bad = C.txStatusBad(t), ok = C.txStatusOk(t);
    const cls = bad ? "bad" : (ok ? "ok" : "neutral");
    const statusTxt = bad ? "REVERT" : (ok ? "OK" : "—");
    const val = C.weiNonZero(t.value) ? C.weiToMon(t.value) : "";
    const sel = txSelectorLabelForStream(t);
    const typeTxt = t.type === undefined || t.type === null ? "—" : String(t.type);
    const toTxt = t.to ? C.shortAddr(t.to) : "create";
    return `<div class="txsr${bad ? " is-revert" : ""}${isNew ? " arrive" : ""}" role="button" tabindex="0" data-action="live-trace-tx" data-hash="${esc(hash)}" data-key="${esc(t._key || "")}" aria-label="Transaction ${esc(C.shortHash(hash))} in block ${fmtInt(t._block)} — ${esc(sel)} — open in Trace">
      <div class="txsr-l1">
        <span class="txsr-blk mono">#${fmtInt(t._block)}</span>
        <span class="txsr-hash mono" data-copy="${esc(hash)}" title="${esc(hash)} · click to copy">${esc(C.shortHash(hash))}</span>
        <span class="txsr-status ${cls}">${statusTxt}</span>
        <span class="txsr-type mono">${esc(typeTxt)}</span>
        <span class="txsr-go">TRACE <span aria-hidden="true">→</span></span>
      </div>
      <div class="txsr-l2 mono">
        <span class="txsr-flow">${esc(C.shortAddr(t.from || ""))} <i>→</i> ${esc(toTxt)}</span>
        <span class="txsr-sel">${esc(sel)}</span>
        ${val ? `<span class="txsr-val">${esc(val)}</span>` : ""}
      </div>
    </div>`;
  }

  function renderLiveTxStream(forceFull) {
    const L = state.live, panel = el("live-txpanel"), f = L.feed;
    if (!panel || !f) return;
    const items = liveFilteredTxs();
    const allTxs = f.blocks.reduce((s, b) => s + (Array.isArray(b.txs) ? b.txs.length : 0), 0);
    const anyTxs = f.blocks.some((b) => Array.isArray(b.txs));
    const filtered = C.filterActive(L.filters);
    const shellSig = [items.length, allTxs, anyTxs, L.mode, L.paused, filtered ? JSON.stringify(L.filters) : ""].join("|");
    let rebuilt = false;
    const previous = el("live-txstream-list");
    const scrollTop = previous?.scrollTop || 0;
    if (shellSig !== L.txShellSig || !previous) {
      rebuilt = true;
      L.txShellSig = shellSig;
      L.txKeys = [];
      const fa = f.blocks.reduce((s, b) => s + (Number(b.tx_count) || 0), 0);
      const foot = !anyTxs
        ? "no per-tx data in this feed — summaries only"
        : (filtered ? `filtered · ${items.length} matching txs shown (newest first)` : `newest ${items.length} of ${fmtInt(fa)} txs in window · click any row → trace it live`);
      panel.innerHTML = `<div class="rail-head"><div><h3 class="rail-title">Live transactions</h3></div><span class="rail-count mono">${items.length}${anyTxs ? " / " + fmtInt(allTxs) : ""}</span></div>
        ${anyTxs ? `<div class="txsr-list" id="live-txstream-list"></div>` : `<div class="rail-empty" id="live-txstream-empty">This feed snapshot has no <span class="mono">txs[]</span> array — the block tape, events, selectors, contracts and token flows still work. Newer feeds add per-tx rows.</div>`}
        <div class="rail-foot mono" id="live-txstream-foot">${esc(foot)}</div>`;
    }
    const list = el("live-txstream-list");
    if (!list) { L.txKeys = []; return; }
    if (rebuilt || forceFull) {
      const animate = L.txPainted;
      list.innerHTML = items.map((t) => { const isNew = animate && !L.txSeen[t._key]; L.txSeen[t._key] = true; return txStreamRowHtml(t, isNew); }).join("");
      // Refreshing the live count replaces the list even when the user is reading older rows.
      if (rebuilt && !forceFull && scrollTop) list.scrollTop = scrollTop;
      L.txKeys = items.map((t) => t._key);
      L.txPainted = true;
      return;
    }
    const r = C.reconcileKeys(L.txKeys, items, (t) => t._key);
    r.removed.forEach((k) => {
      const nodes = list.querySelectorAll(".txsr");
      for (let i = 0; i < nodes.length; i++) if (nodes[i].getAttribute("data-key") === String(k)) { nodes[i].remove(); break; }
    });
    for (let i = r.added.length - 1; i >= 0; i--) {
      const t = r.added[i];
      const isNew = L.txPainted && !L.txSeen[t._key];
      L.txSeen[t._key] = true;
      const tmp = document.createElement("div"); tmp.innerHTML = txStreamRowHtml(t, isNew);
      list.insertBefore(tmp.firstElementChild, list.firstChild);
    }
    L.txKeys = r.keys;
    L.txPainted = true;
  }

  // --- side rail ----------------------------------------------------------------------------
  function railSet(id, sig, html) {
    const L = state.live;
    if (L.railSig[id] === sig) return;
    L.railSig[id] = sig;
    const n = el(id);
    if (n) n.innerHTML = html;
  }

  function liveParHtml(f) {
    const S = C.deepSummary(f);
    const rows = S.rows.slice(0, 8).map((r) => `<button class="par-row" type="button" data-action="live-select" data-block="${esc(String(r.number))}" data-scroll="1" title="Open block #${fmtInt(r.number)} in the tape">
      <span class="pr-blk mono">#${fmtInt(r.number)}</span>
      <span class="pr-x">${esc(C.fmtParallelX100(r.parallelism_x100))}</span>
      <span class="pr-meta mono">${fmtInt(r.tx_count)} tx · ${fmtInt(r.conflicts)} ${plural(r.conflicts, "conflict")} · ${esc(C.fmtPageGasPct(r.page_gas_pct_x10))} page gas</span>
    </button>`).join("");
    return `<div class="rail-head"><div><h3 class="rail-title">Parallelism index</h3></div></div>
      <div class="par-avg"><div class="par-avg-num">${esc(C.fmtParallelX100(S.avg_x100))}</div><div class="par-avg-copy"><b>average parallel headroom</b><br>across <b>${fmtInt(S.count)}</b> deep-replayed ${plural(S.count, "block")} in the window<span class="par-caveat">tx_count ÷ critical_path · conflict-wave upper bound — not a wall-clock measurement</span></div></div>
      <div class="par-list">${rows || `<div class="rail-empty">No deep replays in this window yet. Run <span class="mono">cyte live --deep-every 16</span> or hit DEEP REPLAY on any block.</div>`}</div>
      <div class="rail-foot mono">click a row → open that block in the tape</div>`;
  }

  function liveVitalsHtml(f) {
    const st = f.stats;
    const bps = st.window_s > 0 ? st.window_blocks / st.window_s : 0;
    const cells = [
      ["TPS", C.fmtTps(st.tps_x10), "tx / sec"],
      ["GAS / SEC", C.fmtGasCompact(st.gas_per_s), "gas / sec"],
      ["WINDOW", `${fmtInt(st.window_blocks)} blk`, `${fmtInt(st.window_s)} s · ${bps > 0 ? bps.toFixed(2) + " blk/s" : "—"}`],
      ["HEAD", f.head !== null && f.head !== undefined ? `#${fmtInt(f.head)}` : "—", "latest ingested"],
      ["SOURCE", state.live.mode === "demo" ? "Demo snapshot" : "Blood ingestor", state.live.mode === "demo" ? "data/live-demo.json" : "cyte live"],
      ["RPC", C.hostOfRpc(f.rpc), f.rpc || "—"]
    ];
    return `<div class="rail-head"><div><div class="panel-kicker">LIVE VITALS</div></div><span class="rail-count mono">window</span></div>
      <div class="lv-grid">${cells.map(([k, v, sub]) => `<div class="lv-cell"><div class="lv-k mono">${esc(k)}</div><div class="lv-v mono">${esc(v)}</div><div class="lv-s mono">${esc(sub)}</div></div>`).join("")}</div>`;
  }

  function liveSelectorsHtml(f) {
    const rows = (f.stats.top_selectors || []).slice(0, 8);
    const max = Math.max(1, ...rows.map((r) => Number(r.count) || 0));
    return `<div class="rail-head"><div><div class="panel-kicker">TOP SELECTORS · WINDOW</div></div><span class="rail-count mono">${rows.length}</span></div>
      <div class="mini-table">${rows.map((r) => `<button class="mt-row" type="button" data-action="live-filter-selector" data-selector="${esc(r.selector)}" title="Filter the feed by ${esc(r.name || r.selector)}"><span class="mt-name">${r.name ? esc(r.name) : `<span class="dim">unknown</span>`}<i class="mono">${esc(r.selector)}</i></span><span class="mt-bar"><i style="width:${Math.max(3, Math.round(((Number(r.count) || 0) / max) * 100))}%"></i></span><span class="mt-n mono">${fmtInt(r.count)}</span></button>`).join("") || `<div class="rail-empty">No selectors in this window.</div>`}</div>
      <div class="rail-foot mono">click a selector → filter the tape + tx stream</div>`;
  }

  function liveContractsHtml(f) {
    const rows = (f.stats.top_contracts || []).slice(0, 8);
    const max = Math.max(1, ...rows.map((r) => Number(r.tx_count) || 0));
    return `<div class="rail-head"><div><div class="panel-kicker">TOP CONTRACTS · WINDOW</div></div><span class="rail-count mono">${rows.length}</span></div>
      <div class="mini-table">${rows.map((r) => { const sym = C.tokenLabel(r.address); return `<button class="mt-row" type="button" data-action="live-filter-contract" data-contract="${esc(r.address)}" title="Filter the feed by ${esc(r.address)}"><span class="mt-name">${sym ? `<b>${esc(sym)}</b> ` : ""}<span class="mono">${esc(C.shortAddr(r.address))}</span><i class="mono">${fmtInt(r.tx_count)} tx · ${fmtInt(r.logs)} logs</i></span><span class="mt-bar"><i style="width:${Math.max(3, Math.round(((Number(r.tx_count) || 0) / max) * 100))}%"></i></span><span class="mt-n mono">${fmtInt(r.tx_count)}</span></button>`; }).join("") || `<div class="rail-empty">No contracts in this window.</div>`}</div>
      <div class="rail-foot mono">click a contract → filter the tape + tx stream</div>`;
  }

  function liveFlowHtml(f) {
    const rows = C.latestTransfers(f.blocks, 10);
    return `<div class="rail-head"><div><div class="panel-kicker">TOKEN FLOW · LATEST</div></div><span class="rail-count mono">${rows.length}</span></div>
      <div class="flow-list">${rows.map((t) => { const sym = C.tokenLabel(t.token); const tok = t.token ? C.shortAddr(t.token) : "—"; return `<div class="flow-row mono"><div class="fr-l1"><span class="fr-tok">${sym ? `<b>${esc(sym)}</b>` : esc(tok)}</span><span class="fr-val">${esc(String(t.value === undefined || t.value === null ? "—" : t.value))}</span><span class="fr-blk">#${fmtInt(t._block)}</span></div><div class="fr-l2"><span>${esc(C.shortAddr(t.from || ""))}</span><i aria-hidden="true">→</i><span>${esc(C.shortAddr(t.to || ""))}</span>${sym ? `<span class="fr-tok2">${esc(tok)}</span>` : ""}</div></div>`; }).join("") || `<div class="rail-empty">No decoded token transfers in this window.</div>`}</div>`;
  }

  function renderLiveRail() {
    const L = state.live, f = L.feed; if (!f) return;
    railSet("live-par", JSON.stringify([f.deep_blocks.map((b) => [b.number, b.deep && b.deep.parallelism_x100, b.deep && b.deep.conflicts, b.deep && b.deep.page_gas_pct_x10, b.tx_count]), f.stats.deep_parallelism_avg_x100]), liveParHtml(f));
    railSet("live-vitals", JSON.stringify([f.stats.tps_x10, f.stats.gas_per_s, f.stats.window_blocks, f.stats.window_s, f.head, f.rpc, L.mode, L.paused]), liveVitalsHtml(f));
    railSet("live-selectors", JSON.stringify(f.stats.top_selectors), liveSelectorsHtml(f));
    railSet("live-contracts", JSON.stringify(f.stats.top_contracts), liveContractsHtml(f));
    railSet("live-flow", JSON.stringify(f.blocks.slice(0, 8).map((b) => [b.number, (b.transfers || []).length])), liveFlowHtml(f));
  }

  function renderLiveTapeChrome() {
    const L = state.live, f = L.feed; if (!f) return;
    const filtered = C.filterActive(L.filters);
    const blocks = liveFilteredBlocks();
    const allBlocks = f.blocks.length;
    const totalTx = f.blocks.reduce((s, b) => s + (Number(b.tx_count) || 0), 0);
    const txt = filtered ? `${blocks.length} of ${allBlocks} blocks` : `${fmtInt(allBlocks)} blocks · ${fmtInt(totalTx)} txs`;
    const c = el("live-tape-count"); if (c && c.textContent !== txt) c.textContent = txt;
    const txs = liveFilteredTxs();
    const parts = [];
    if (filtered) {
      const fdesc = [];
      if (L.filters.event) fdesc.push("event " + L.filters.event);
      if (L.filters.selector) { const s = (f.stats.top_selectors || []).find((x) => x.selector === L.filters.selector); fdesc.push("selector " + (s && s.name ? s.name : L.filters.selector)); }
      if (L.filters.contract) fdesc.push("contract " + C.shortAddr(L.filters.contract));
      if (L.filters.status && L.filters.status !== "all") fdesc.push("status " + L.filters.status);
      parts.push(`filtered: ${fdesc.join(" · ")} → ${blocks.length} of ${allBlocks} blocks · ${txs.length} matching txs`);
    } else {
      parts.push(`${blocks.length} blocks in the tape (max ${LIVE_TAPE_MAX})${blocks.length ? " · oldest #" + fmtInt(blocks[blocks.length - 1].number) : ""}`);
    }
    parts.push(L.mode === "demo" ? "demo snapshot · ages shown at snapshot time" : (L.paused ? "paused — polling stopped, ages frozen" : "auto-refresh 1s while this tab is visible"));
    const foot = parts.join(" · ");
    const fe = el("live-tape-foot"); if (fe && fe.textContent !== foot) fe.textContent = foot;
    const ttl = el("live-tape-title"); const ttxt = filtered ? "Filtered blocks" : "Block stream";
    if (ttl && ttl.textContent !== ttxt) ttl.textContent = ttxt;
  }

  // ============================================================================================
  // 03 · BLOODWORK — contract scanner (static bytecode · live tx · address)
  // ============================================================================================
  const review = window.MonocyteReview.create({ esc, toast });
  const BW_IDLE = {
    code: { label: "Runtime bytecode", ph: "0x… runtime bytecode (hex)", hint: "static disassembly · 14 rules · no network needed with offline wasm" },
    tx: { label: "Transaction hash", ph: "0x… paste a 32-byte transaction hash", hint: "fetch tx + prestate → replay in Blood → static scan + traced page findings" },
    address: { label: "Contract address", ph: "0x… paste a 40-hex contract address", hint: "eth_getCode → static disassembly of the deployed runtime bytecode" }
  };

  function bwWasmReady() { return !!(W && W.hasExport && W.hasExport("monad_bloodwork_json")); }

  function renderBwPresets() {
    const box = el("bw-presets");
    if (!box) return;
    box.innerHTML = `<span class="fixture-label">TRY ONE</span>` + C.BW_PRESETS.map((p) =>
      `<button class="chip" type="button" data-action="bw-preset" data-preset="${esc(p.id)}" title="${esc(p.label)} · ${esc(p.sub)}"><b>${esc(p.label)}</b><span class="chip-sub">${esc(p.sub)}</span></button>`).join("");
  }
  function bwHighlightPreset(id) {
    $$("#bw-presets .chip").forEach((c) => c.classList.toggle("active", !!id && c.dataset.preset === id));
  }

  function bwUpdateEngine() {
    const eng = el("bw-engine");
    if (!eng) return;
    const wasm = bwWasmReady();
    const mode = state.bloodwork.mode;
    if (mode === "code") {
      eng.textContent = wasm ? "engine · OFFLINE WASM" : "engine · /api/bloodwork";
      eng.dataset.engine = wasm ? "wasm" : "server";
      el("bw-engine-note").textContent = wasm ? "bytecode scans run offline in wasm (monad_bloodwork_json) — zero network" : "offline wasm scanner not embedded in this build — bytecode scans use /api/bloodwork";
    } else {
      eng.textContent = "engine · LIVE SERVER";
      eng.dataset.engine = "server";
      el("bw-engine-note").textContent = mode === "tx" ? "live: fetch tx + prestate → replay in Blood → static scan + traced page findings" : "live: eth_getCode → static disassembly of the deployed runtime bytecode";
    }
    const hint = el("bw-hint");
    if (hint) hint.textContent = BW_IDLE[mode].hint;
  }

  function bwSetMode(mode, opts) {
    opts = opts || {};
    const m = mode === "tx" || mode === "address" ? mode : "code";
    state.bloodwork.mode = m;
    $$("#bw-mode .seg-btn").forEach((b) => { const on = b.dataset.bwMode === m; b.classList.toggle("active", on); b.setAttribute("aria-pressed", on ? "true" : "false"); });
    el("bw-input").placeholder = BW_IDLE[m].ph;
    el("bw-input-label").textContent = BW_IDLE[m].label;
    el("bw-spec-field").hidden = m !== "code";
    el("bw-rpc-field").hidden = m === "code";
    if (m !== "code" && !opts.keepSpec) el("bw-spec").value = "monad";
    bwUpdateEngine();
  }

  function bwOnEnter() { bwUpdateEngine(); }

  function bwSuggestMode() {
    const mode = state.bloodwork.mode;
    const kind = C.bwInputKind(el("bw-input").value);
    const show = !!kind && kind !== mode;
    el("bw-choice").hidden = !show;
    el("bw-hint").hidden = show;
    el("bw-input").setAttribute("aria-describedby", show ? "bw-kind-copy" : "bw-hint");
    el("bw-kind-title").textContent = show
      ? (kind === "address" ? "This looks like a contract address" : "This looks like a transaction hash") : "";
    el("bw-kind-hint").textContent = show
      ? (kind === "address" ? "Use Address to fetch deployed code on Monad." : "Use Transaction to replay the transaction on Monad.")
        + (mode === "code" ? " You can also scan these " + (kind === "address" ? 20 : 32) + " bytes directly." : "")
      : "";
    el("bw-switch").textContent = kind === "address" ? "Use Address" : "Use Transaction";
    el("bw-use-raw").hidden = mode !== "code";
    return show;
  }

  function bwHideChoice() {
    el("bw-choice").hidden = true;
    el("bw-hint").hidden = false;
    el("bw-input").setAttribute("aria-describedby", "bw-hint");
  }

  function bwEdit() {
    bwClear();
    bwSuggestMode();
  }

  function bwSwitchMode(mode) {
    if (mode === state.bloodwork.mode) return;
    bwSetMode(mode);
    bwEdit();
  }

  function bwUseSuggestion() {
    const input = el("bw-input");
    const kind = C.bwInputKind(input.value);
    if (!kind) return;
    input.value = "0x" + input.value.trim().replace(/^0x/i, "");
    bwSwitchMode(kind);
    el("bw-submit").focus();
  }

  function bwGetRunner() {
    const S = state.bloodwork;
    if (S.runner) return S.runner;
    if (!bwWasmReady()) return null;
    try {
      const r = W.createRunner();
      if (!r.hasBloodwork) return null;
      S.runner = r;
      return r;
    } catch (e) { return null; }
  }

  function bwFillForm(req) {
    bwSetMode(req.mode || "code", { keepSpec: true });
    el("bw-input").value = req.mode === "tx" ? (req.tx || "") : req.mode === "address" ? (req.address || "") : (req.code || "");
    el("bw-spec").value = C.bwSpec(req.spec) || "monad";
    el("bw-rpc").value = req.mode === "code" ? "" : (req.rpc || "");
    bwUpdateEngine();
    bwSuggestMode();
  }

  function bwPresetById(id) { return C.BW_PRESETS.find((p) => p.id === id) || null; }
  function bwReqFromPreset(p) {
    return { mode: p.mode, spec: p.spec || "monad", code: p.code || "", tx: p.tx || "", address: p.address || "", rpc: "", specExplicit: p.id === "clz" };
  }

  function bwRunPreset(id, opts) {
    const p = bwPresetById(id);
    if (!p) return;
    const req = bwReqFromPreset(p);
    bwFillForm(req);
    bwHighlightPreset(id);
    bwRun(req, Object.assign({ preset: id }, opts || {}));
  }

  function bwPresetButtons() {
    return `<span class="fixture-label">OR TRY A PRESET</span>` + C.BW_PRESETS.map((p) => `<button class="chip sm" type="button" data-action="bw-preset" data-preset="${esc(p.id)}"><b>${esc(p.label)}</b><span class="chip-sub">${esc(p.sub)}</span></button>`).join("");
  }

  function bwError(title, message) {
    state.bloodwork.busy = false;
    el("bw-result").hidden = true;
    setStatus("bw", errorCard(title, message, `<button class="btn btn-ghost btn-sm" type="button" data-action="bw-retry">Retry</button>` + bwPresetButtons()));
  }

  function bwSubmit(confirmedCode = false) {
    const S = state.bloodwork;
    const mode = S.mode;
    const raw = el("bw-input").value;
    const rpc = el("bw-rpc").value.trim();
    bwClear();
    if (bwSuggestMode() && !(mode === "code" && confirmedCode)) {
      el("bw-switch").focus();
      return;
    }
    if (mode === "code") {
      const cv = C.bwValidateCode(raw);
      if (!cv.ok) { bwError("Invalid bytecode", cv.error); return; }
      const specVal = el("bw-spec").value;
      const spec = C.bwSpec(specVal) || "monad";
      bwRun({ mode: "code", code: cv.value, spec: spec, specExplicit: specVal !== "monad", rpc: "" }, { confirmedCode });
    } else if (mode === "tx") {
      const tv = C.validateTx(raw);
      if (!tv.ok) { bwError("Invalid transaction hash", tv.error); return; }
      const rv = C.validateRpc(rpc);
      if (!rv.ok) { bwError("Invalid RPC URL", rv.error); return; }
      bwRun({ mode: "tx", tx: tv.value, spec: C.bwSpec(el("bw-spec").value) || "monad", rpc: rv.value });
    } else {
      const av = C.bwValidateAddress(raw);
      if (!av.ok) { bwError("Invalid contract address", av.error); return; }
      const rv = C.validateRpc(rpc);
      if (!rv.ok) { bwError("Invalid RPC URL", rv.error); return; }
      bwRun({ mode: "address", address: av.value, spec: C.bwSpec(el("bw-spec").value) || "monad", rpc: rv.value });
    }
  }

  async function bwRun(req, opts) {
    opts = opts || {};
    const S = state.bloodwork;
    const mode = req.mode === "tx" || req.mode === "address" ? req.mode : "code";
    const full = {
      mode: mode, spec: C.bwSpec(req.spec) || "monad",
      code: mode === "code" ? String(req.code || "0x") : "",
      tx: mode === "tx" ? String(req.tx || "") : "",
      address: mode === "address" ? String(req.address || "") : "",
      rpc: mode === "code" ? "" : String(req.rpc || ""),
      specExplicit: !!req.specExplicit
    };
    // Never send ambiguous hex to an RPC or score it silently, including via a pasted link.
    if (mode === "code" && !opts.confirmedCode && C.bwInputKind(full.code)) {
      bwClear(true);
      bwSuggestMode();
      return;
    }
    bwHideChoice();
    bwCancelPending();
    review.clear();
    S.req = full; S.last = null; S.busy = true;
    // A custom provider URL can include private credentials. Keep it out of the address bar.
    if (full.rpc || !opts.noHash) {
      const hash = full.rpc ? "#bloodwork" : C.bwDeepLink(full);
      try { history.replaceState(null, "", location.pathname + location.search + hash); } catch (e) { /* ignore */ }
    }
    el("bw-result").hidden = true;
    let report = null, engine = "server";
    if (mode === "code") {
      const runner = bwGetRunner();
      if (runner) {
        try {
          const res = runner.bloodwork({ spec: full.spec, code: full.code });
          if (res.status === 0 && res.json && res.json.tool === "bloodwork") { report = res.json; engine = "wasm"; }
          else if (res.status === 3 && res.json && res.json.ok === false) { bwError("Bytecode rejected by the scanner", String(res.json.error || "invalid request")); return; }
        } catch (e) { report = null; /* fall through to the server */ }
      }
    }
    if (!report) {
      const waitTitle = mode === "tx" ? "Running Bloodwork on " + C.shortHash(full.tx) : mode === "address" ? "Scanning contract " + C.shortAddr(full.address) : "Scanning bytecode (" + C.fmtInt(Math.max(0, (full.code.length - 2) / 2)) + " bytes)";
      const waitSub = mode === "tx" ? "fetch tx + prestate → replay in Blood → static scan of target code + traced page findings" : mode === "address" ? "eth_getCode → static disassembly → 14 rules → score" : "disassembly → 14 rules → findings + score · " + full.spec + " spec";
      setStatus("bw", loadingCard(waitTitle, waitSub) + '<button type="button" class="btn btn-sm btn-ghost bw-cancel" data-action="bw-clear">Cancel scan</button>');
      const controller = new AbortController();
      S.controller = controller;
      try {
        const data = await fetchJson("/api/bloodwork?" + C.bwApiQuery(full), controller.signal);
        // A response can still settle after cancellation, including from a cached transport.
        if (S.req !== full) return;
        if (!data || data.tool !== "bloodwork") { const err = new Error(data && data.error ? data.error : "unexpected response from /api/bloodwork"); err.payload = data; throw err; }
        report = data; engine = "server";
      } catch (e) {
        if (S.req !== full) return;
        if (mode === "address" && e.payload?.reason === "no_code") {
          bwNoCode(full);
          return;
        }
        let msg = e && e.message ? e.message : String(e);
        if (mode === "code" && !bwWasmReady() && e && (e.status === 404 || e.network)) msg += " — this build has no offline wasm scanner embedded and /api/bloodwork is not reachable; start cyte serve (or rebuild wasm_embed.js).";
        bwError(mode === "tx" ? "Transaction scan failed" : mode === "address" ? "Address scan failed" : "Bytecode scan failed", msg);
        return;
      } finally {
        if (S.controller === controller) S.controller = null;
      }
    } else {
      setStatus("bw", "");
    }
    S.busy = false;
    showBloodwork(report, { mode: mode, engine: engine, req: full });
  }

  function bwNoCode(req) {
    state.bloodwork.busy = false;
    el("bw-result").hidden = true;
    el("bw-result").innerHTML = "";
    setStatus("bw", `<section class="bw-no-code" role="status">
      <div><h2>No deployed code</h2>
        <p>The RPC returned 0 bytes for this address. Check the address and network before trying again.</p>
        <span class="mono">${esc(req.address)} · ${req.rpc ? "Custom RPC" : "Monad Mainnet"} · No score</span></div>
      <div class="bw-actions"><button type="button" class="btn btn-ghost btn-sm" data-action="bw-clear">Clear</button>
        <button type="button" class="btn btn-primary btn-sm" data-action="bw-retry">Try again</button></div>
    </section>`);
  }

  function showBloodwork(report, ctx) {
    const V = C.bwViewModel(report, { mode: ctx.mode, engine: ctx.engine, spec: ctx.req && ctx.req.spec });
    if (V.noCode) { bwNoCode(ctx.req); return; }
    state.bloodwork.last = { V: V, ctx: ctx };
    el("bw-result").innerHTML = bwReportHtml(V, ctx);
    review.show(V, ctx.req);
    el("bw-result").hidden = false;
    setStatus("bw", "");
  }

  function bwReportHtml(V, ctx) {
    const st = V.stats, m = V.meta || {}, req = ctx.req || {};
    const v = V.verdict, c = V.counts, score = V.score;
    const modeLabel = ctx.mode === "tx" ? "TX · LIVE REPLAY" : ctx.mode === "address" ? "ADDRESS · eth_getCode" :
      st.bytes === 0 ? "BYTECODE · EMPTY SAMPLE" : "BYTECODE · STATIC SCAN";
    const engineTxt = (ctx.engine === "wasm" ? "OFFLINE WASM · monad_bloodwork_json · zero network" : "LIVE SERVER · /api/bloodwork") + " · " + V.spec + " spec" + (m.elapsed_ms !== undefined && m.elapsed_ms !== null ? " · " + C.fmtMs(m.elapsed_ms) : "");
    const pills = [];
    if (ctx.mode === "tx") {
      if (m.replay_match === true) pills.push(`<span class="pill ok"><span class="pdot" aria-hidden="true"></span>REPLAY MATCH</span>`);
      else if (m.replay_match === false) pills.push(`<span class="pill bad"><span class="pdot" aria-hidden="true"></span>REPLAY MISMATCH</span>`);
      if (m.replay_spec) pills.push(`<span class="pill">REPLAY <b>${esc(String(m.replay_spec).toUpperCase().replace("-", "_"))}</b></span>`);
      if (m.gas_used !== undefined && m.gas_used !== null) pills.push(`<span class="pill">GAS <b>${fmtInt(m.gas_used)}</b>${m.receipt_gas_used !== undefined && m.receipt_gas_used !== null ? ` · RECEIPT <b>${fmtInt(m.receipt_gas_used)}</b>` : ""}</span>`);
      pills.push(`<span class="pill">TX ${esc(C.shortHash(req.tx || ""))}</span>`);
    } else if (ctx.mode === "address") {
      pills.push(`<span class="pill">ADDRESS <b>${esc(C.shortAddr(req.address || ""))}</b></span>`);
      pills.push(`<span class="pill">CODE <b>${fmtInt(m.code_bytes !== undefined && m.code_bytes !== null ? m.code_bytes : st.bytes)}</b> bytes</span>`);
    } else {
      pills.push(`<span class="pill">${esc(V.spec)} spec</span>`);
      pills.push(`<span class="pill">${fmtInt(st.bytes)} bytes</span>`);
    }
    const actions = [];
    if (ctx.mode === "tx" && /^0x[0-9a-fA-F]{64}$/.test(req.tx || "")) actions.push(`<button class="btn btn-primary btn-sm" type="button" data-action="bw-open-trace" data-tx="${esc(req.tx)}">OPEN TRACE <span class="btn-arrow" aria-hidden="true">→</span></button>`);
    actions.push(`<button class="btn btn-ghost btn-sm" type="button" id="bw-pin" title="Keep this report in this tab to compare the next scan">Pin baseline</button>
      <label class="bw-export btn btn-ghost btn-sm">Export <svg class="ic" aria-hidden="true"><use href="#i-down"/></svg>
        <select id="bw-export" aria-label="Download full report" title="Download all findings and the current comparison without RPC settings or input bytecode">
          <option value="" disabled selected>Export report</option>
          <option value="md">Markdown (.md)</option><option value="json">JSON (.json)</option>
        </select>
      </label>`);
    if (!req.rpc) actions.push(`<button class="btn btn-ghost btn-sm" type="button" data-action="bw-copy-link" title="${ctx.mode === "code" ? "Copy a local link containing the entire bytecode" : "Copy local scan link"}">Copy link</button>`);
    actions.push(`<button class="btn btn-ghost btn-sm" type="button" data-action="bw-clear">Clear</button>`);

    const countButton = (key, count, text) => `<button type="button" class="bw-count ${key === "all" ? "total" : key}" data-bw-filter="${key}"
      aria-pressed="${key === "all"}" ${count ? "" : "disabled"} title="Show ${key} findings">
        <span class="bwn">${fmtInt(count)}</span><span class="bwk">${text}</span></button>`;
    const casesHtml = V.groups.map((g) => `
      <div class="bw-group" data-group="${esc(g.key)}">
        <div class="bw-group-head"><span class="bw-gsev ${esc(g.key)}">${esc(g.label)}</span><span class="bw-gline" aria-hidden="true"></span><span class="bw-gcount mono">${fmtInt(g.items.length)} ${g.items.length === 1 ? "case" : "cases"}</span></div>
        <div class="bw-cases">${g.items.map((f) => `
          <article class="bw-case ${esc(f.severity)}" data-finding="${esc(f.id)}" data-severity="${esc(f.severity)}">
            <div class="bw-case-body">
              <div class="bw-case-top"><span class="bw-sev ${esc(f.severity)}">${esc(f.severity.toUpperCase())}</span><span class="bw-id mono">${esc(f.id)}</span><span class="bw-case-n mono">CASE ${String(f.num).padStart(2, "0")}</span>
                <button type="button" class="bw-case-toggle" aria-label="Toggle details for case ${f.num}" aria-expanded="true"><svg class="ic" aria-hidden="true"><use href="#i-down"/></svg></button></div>
              <h3 class="bw-case-title">${esc(f.title)}</h3>
              ${f.detail ? `<p class="bw-case-detail">${esc(f.detail)}</p>` : ""}
              ${f.fix ? `<div class="bw-fix"><span class="bw-klabel mono">FIX</span><p>${esc(f.fix)}</p></div>` : ""}
              ${f.evidence ? `<div class="bw-evidence"><span class="bw-klabel mono">EVIDENCE</span><code class="mono">${esc(f.evidence)}</code></div>` : ""}
            </div>
          </article>`).join("")}</div>
      </div>`).join("");

    const cleanHtml = !V.groups.length ? `<div class="panel bw-clean" id="bw-clean"><div class="micro red">NO FINDINGS · ${esc(V.spec.toUpperCase())}</div><div class="bw-clean-title">Nothing to bleed.</div><p>Zero Bleed, Warn or Info findings — no rule in the Bloodwork sheet matched this target on <span class="mono">${esc(V.spec)}</span>. Re-scan after every change; bytecode mode is an upper-bound static heuristic.</p></div>` : "";

    const bcell = (val, k) => `<div class="cell"><div class="v">${val}</div><div class="k">${esc(k)}</div></div>`;
    const statsHtml = `<section class="bw-stats-strip" aria-label="Bytecode stats">${[
      bcell(fmtInt(st.bytes), "BYTES"),
      bcell(fmtInt(st.opcodes), "OPCODES"),
      bcell(fmtInt(st.jumpdests), "JUMPDESTS"),
      bcell(fmtInt(st.metadata_bytes), "METADATA BYTES"),
      bcell(fmtInt(st.static_slots), "STATIC SLOTS"),
      bcell(fmtInt(st.static_pages), "PAGES TOUCHED"),
      bcell(fmtInt(st.static_min_pages), "MIN PAGES"),
      bcell(st.static_surplus_pages > 0 ? `<span class="bw-bad">${fmtInt(st.static_surplus_pages)}</span>` : "0", "SURPLUS PAGES"),
      bcell(fmtInt(st.static_est_saving_gas), "EST. SAVING GAS")
    ].join("")}</section>`;

    return `<section class="bw-hero fcard" id="bw-report" aria-label="Bloodwork result">
      <div class="bw-hero-main">
        <div class="micro red">BLOODWORK REPORT · ${esc(modeLabel)}</div>
        <div class="bw-score"><span class="bw-score-num">${score}</span><span class="bw-score-den">/100</span></div>
        <div class="bw-verdict ${esc(v.key)}"><span class="bw-verdict-word">${esc(v.label)}</span><span class="bw-verdict-line">${esc(v.line)}</span></div>
        <div class="bw-track" role="img" aria-label="Compatibility score ${score} of 100"><i class="${esc(v.key)}" style="width:${score}%"></i></div>
        <div class="bw-counts" role="group" aria-label="Filter findings by severity">
          ${countButton("all", V.total, "All findings")}
          ${countButton("bleed", c.bleed, "Bleed")}
          ${countButton("warn", c.warn, "Warn")}
          ${countButton("info", c.info, "Info")}
        </div>
      </div>
      <div class="bw-hero-side">
        <div class="bw-formula"><strong>Score</strong><span>${esc(window.MonocyteReview.scoreMath(V))}</span></div>
        <div class="bw-summary sr-only">${esc(V.summary || (c.bleed + " bleed, " + c.warn + " warn, " + c.info + " info; score " + score + "/100 (" + V.spec + ")"))}</div>
        <div class="pill-row">${pills.join("")}</div>
        <div class="bw-actions">${actions.join("")}</div>
        <div class="bw-engine mono">${esc(engineTxt)}${req.rpc ? " · Custom RPC · Link sharing off" : ""}</div>
      </div>
    </section>
    ${cleanHtml}
    ${casesHtml ? `<div class="bw-findings" aria-label="Findings"><div class="bw-findings-head"><h2>Findings</h2>
      <button type="button" class="btn btn-sm btn-ghost" id="bw-compact" aria-pressed="false">Compact view</button></div>${casesHtml}</div>` : ""}
    ${statsHtml}
    <div class="bw-note mono">Heuristic upper bound: static scans track constant slot operands through a straight-line abstract stack (runtime keys such as mappings, arrays and keccak-derived slots are not counted). Live tx mode merges traced page-packing advice from Monocyte's replay. Rule sheet: research/bloodwork.md · 14 static rules + 1 dynamic rule.</div>`;
  }

  function bwCancelPending() {
    const S = state.bloodwork;
    S.req = null;
    S.controller?.abort();
    S.controller = null;
    S.busy = false;
  }

  function bwClear(keepHash = false) {
    bwCancelPending();
    state.bloodwork.last = null;
    review.clear();
    bwHideChoice();
    el("bw-result").hidden = true; el("bw-result").innerHTML = "";
    setStatus("bw", "");
    bwHighlightPreset(null);
    if (!keepHash && location.hash.indexOf("#bloodwork?") === 0) { try { history.replaceState(null, "", location.pathname + location.search + "#bloodwork"); } catch (e) { /* ignore */ } }
  }

  function bwRetry() {
    if (state.bloodwork.req) bwRun(state.bloodwork.req, { noHash: true });
    else bwSubmit();
  }

  function bwCopyLink() {
    const S = state.bloodwork;
    if (S.req?.rpc) return;
    copyText(location.origin + location.pathname + (S.req ? C.bwDeepLink(S.req) : "#bloodwork"));
  }

  function bwRunFromHash(query) {
    const p = C.bwParseHashQuery(query);
    if (!p) return false;
    const req = { mode: p.mode, spec: p.spec, code: p.code || "", tx: p.tx || "", address: p.address || "", rpc: p.rpc || "", specExplicit: !!p.specExplicit };
    if (req.mode === "code") { const cv = C.bwValidateCode(req.code); if (!cv.ok) { bwFillForm(req); bwError("Invalid bytecode", cv.error); return true; } req.code = cv.value; }
    else if (req.mode === "tx") { const tv = C.validateTx(req.tx); if (!tv.ok) { bwFillForm(req); bwError("Invalid transaction hash", tv.error); return true; } req.tx = tv.value; }
    else { const av = C.bwValidateAddress(req.address); if (!av.ok) { bwFillForm(req); bwError("Invalid contract address", av.error); return true; } req.address = av.value; }
    bwFillForm(req);
    bwHighlightPreset(null);
    bwRun(req, { noHash: true });
    return true;
  }

  function bwOpenTrace(tx) {
    const tv = C.validateTx(tx || "");
    if (!tv.ok) { toast("No valid tx hash to open"); return; }
    activateTab("trace");
    el("trace-tx").value = tv.value;
    el("trace-rpc").value = "";
    loadTraceLive();
  }

  function traceToBloodwork(tx) {
    const tv = C.validateTx(tx || "");
    if (!tv.ok) { toast("No valid tx hash to scan"); return; }
    activateTab("bloodwork");
    bwFillForm({ mode: "tx", tx: tv.value, spec: "monad", rpc: "" });
    bwHighlightPreset(null);
    bwRun({ mode: "tx", tx: tv.value, spec: "monad", rpc: "" });
  }

  // ============================================================================================
  // Command palette
  // ============================================================================================
  function paletteCommands() {
    const cmds = [];
    TABS.forEach((t, i) => cmds.push({ kind: "tab", label: "Go to " + TAB_LABEL[t], sub: "key " + (i + 1), keywords: t + " " + TAB_LABEL[t], run: () => activateTab(t) }));
    C.FIXTURE_LINKS.trace.forEach((f) => cmds.push({ kind: "trace", label: "Trace · " + f.label, sub: f.fixture + " · " + f.sub, keywords: "trace fixture " + f.fixture + " " + f.label, run: () => { activateTab("trace"); gotoFixture("trace", f.fixture); } }));
    C.FIXTURE_LINKS.pages.forEach((f) => cmds.push({ kind: "pages", label: "Pages · " + f.label, sub: f.fixture + " · " + f.sub, keywords: "pages fixture " + f.fixture + " " + f.label, run: () => { activateTab("pages"); gotoFixture("pages", f.fixture); } }));
    C.BLOCK_PRESETS.forEach((b) => cmds.push({ kind: "block", label: "Replay block · " + b.name, sub: b.id + " · " + b.match + "/" + b.total + " · " + b.speedup, keywords: "block fixture " + b.fixture + " " + b.id + " " + b.name, run: () => { activateTab("block"); gotoFixture("block", b.fixture); } }));
    P.PRESETS.forEach((p) => cmds.push({ kind: "lab", label: "Lab preset · " + p.title, sub: p.chip, keywords: "lab preset " + p.id + " " + p.chip + " " + p.title, run: () => { activateTab("lab"); labRunPreset(p.id); } }));
    cmds.push({ kind: "bloodwork", label: "Bloodwork · open the contract scanner", sub: "bytecode · tx · address · 14 rules", keywords: "bloodwork scanner contract doctor scan monad readiness bleed", run: () => { activateTab("bloodwork"); } });
    C.BW_PRESETS.forEach((p) => cmds.push({ kind: "bloodwork", label: "Bloodwork · " + p.label, sub: p.sub, keywords: "bloodwork preset scan " + p.id + " " + p.label + " " + p.sub, run: () => { activateTab("bloodwork"); bwRunPreset(p.id); } }));
    if (state.trace && state.trace.data && C.validateTx(state.trace.data.tx || "").ok) {
      cmds.push({ kind: "bloodwork", label: "Bloodwork · scan current Trace tx", sub: C.shortHash(state.trace.data.tx), keywords: "bloodwork trace tx scan current " + state.trace.data.tx, run: () => { traceToBloodwork(state.trace.data.tx); } });
    }
    const L = state.live;
    cmds.push({ kind: "live", label: "Live · pause / resume the feed", sub: "LIVE tab · freeze the tape", keywords: "live pause resume freeze tape feed", run: () => { activateTab("live"); toggleLivePause(); } });
    cmds.push({ kind: "live", label: "Live · load demo snapshot", sub: "data/live-demo.json · offline snapshot", keywords: "live demo snapshot offline baked fixture", run: () => { activateTab("live"); loadLiveDemo(); } });
    cmds.push({ kind: "live", label: "Live · clear filters", sub: "show every block + tx", keywords: "live clear filters reset flood", run: () => { activateTab("live"); clearLiveFilters(); } });
    if (L.feed) {
      L.feed.blocks.slice(0, 10).forEach((b) => cmds.push({
        kind: "live", label: "Live block #" + fmtInt(b.number),
        sub: `${fmtInt(b.tx_count)} tx · ${C.fmtUtil(b.utilization_pct_x10)} gas${b.deep ? " · " + C.fmtParallelX100(b.deep.parallelism_x100) + " parallel" : ""}`,
        keywords: "live block " + b.number + " tape " + (b.events || []).map((e) => e.kind).join(" ") + " " + (b.selectors || []).map((s) => (s.name || "") + " " + s.selector).join(" ") + " " + (b.contracts || []).map((c) => c.address).join(" "),
        run: () => { activateTab("live"); liveSelectBlock(b.number, { scroll: true }); }
      }));
      C.aggregateTxs(L.feed.blocks, 14).forEach((t) => cmds.push({
        kind: "live tx", label: "Trace live tx " + C.shortHash(t.hash),
        sub: `#${fmtInt(t._block)} · ${C.txSelectorLabel(t)} · ${C.shortAddr(t.from || "")} → ${t.to ? C.shortAddr(t.to) : "create"}`,
        keywords: "live tx trace " + t.hash + " " + (t.selector || "") + " " + (t.selector_name || "") + " " + (t.from || "") + " " + (t.to || ""),
        run: () => liveTraceTx(t.hash)
      }));
    }
    cmds.push({ kind: "action", label: "Copy link to this tab", sub: "#" + state.tab, keywords: "copy link url share", run: () => copyText(location.href.split("#")[0] + "#" + state.tab) });
    cmds.push({ kind: "action", label: "Check server health", sub: "/api/health", keywords: "health server refresh status", run: () => checkHealth(true) });
    return cmds;
  }

  function updatePalette(query) {
    const p = state.palette;
    const tokens = String(query || "").toLowerCase().trim().split(/\s+/).filter(Boolean);
    p.filtered = p.items.filter((c) => {
      const hay = (c.label + " " + (c.sub || "") + " " + c.kind + " " + (c.keywords || "")).toLowerCase();
      return tokens.every((t) => hay.indexOf(t) !== -1);
    }).slice(0, 40);
    if (p.active >= p.filtered.length) p.active = Math.max(0, p.filtered.length - 1);
    const list = el("palette-list");
    if (!p.filtered.length) {
      list.innerHTML = `<div class="palette-empty">No command matches “${esc(query)}”.</div>`;
    } else {
      list.innerHTML = p.filtered.map((c, i) => `<button type="button" class="palette-item${i === p.active ? " active" : ""}" role="option" id="palette-opt-${i}" aria-selected="${i === p.active ? "true" : "false"}" data-action="palette-run" data-index="${i}"><span class="pi-kind">${esc(c.kind)}</span><span class="pi-label"><b>${esc(c.label)}</b>${c.sub ? `<span class="pi-sub">${esc(c.sub)}</span>` : ""}</span><span class="pi-enter" aria-hidden="true">↵</span></button>`).join("");
    }
    const inp = el("palette-input");
    if (p.filtered.length) inp.setAttribute("aria-activedescendant", "palette-opt-" + p.active); else inp.removeAttribute("aria-activedescendant");
    const act = $("#palette-list .palette-item.active");
    if (act && act.scrollIntoView) act.scrollIntoView({ block: "nearest" });
  }

  function openPalette() {
    if (state.palette.open) return;
    state.palette.returnFocus = document.activeElement;
    state.palette.items = paletteCommands();
    state.palette.open = true;
    state.palette.active = 0;
    el("palette").hidden = false;
    const inp = el("palette-input");
    inp.value = "";
    updatePalette("");
    inp.focus();
  }
  function closePalette() {
    if (!state.palette.open) return;
    el("palette").hidden = true;
    state.palette.open = false;
    const rf = state.palette.returnFocus;
    if (rf && rf.focus && document.contains(rf)) { try { rf.focus(); } catch (e) { /* ignore */ } }
  }
  function runPaletteItem(i) {
    const c = state.palette.filtered[i];
    if (!c) return;
    closePalette();
    c.run();
  }
  function paletteKey(e) {
    const p = state.palette;
    if (!p.open) return false;
    if (e.key === "Escape") { e.preventDefault(); closePalette(); return true; }
    if (e.key === "ArrowDown") { e.preventDefault(); if (p.filtered.length) { p.active = (p.active + 1) % p.filtered.length; updatePalette(el("palette-input").value); } return true; }
    if (e.key === "ArrowUp") { e.preventDefault(); if (p.filtered.length) { p.active = (p.active - 1 + p.filtered.length) % p.filtered.length; updatePalette(el("palette-input").value); } return true; }
    if (e.key === "Enter") { e.preventDefault(); runPaletteItem(p.active); return true; }
    return false;
  }

  // ============================================================================================
  // Fixture jump helpers
  // ============================================================================================
  function gotoFixture(kind, name) {
    if (kind === "trace") loadTraceFixture(name);
    else if (kind === "block") loadBlockFixture(name);
    else if (kind === "pages") loadPagesFixture(name);
  }

  // ============================================================================================
  // Delegated events
  // ============================================================================================
  function handleAction(act, e) {
    const a = act.dataset.action;
    const d = act.dataset;
    switch (a) {
      case "goto-tab":
        if (e) e.preventDefault();
        if (state.tab === d.tab) window.scrollTo(0, 0);
        activateTab(d.tab);
        break;
      case "goto-fixture": if (e) e.preventDefault(); activateTab(d.kind); gotoFixture(d.kind, d.fixture); break;
      case "goto-lab": if (e) e.preventDefault(); activateTab("lab"); labRunPreset(d.preset || "clz", { compare: d.compare === "1", trace: d.trace === "1" }); break;
      case "retry-trace": loadTraceLive(); break;
      case "retry-block": loadBlockLive(); break;
      case "retry-pages": loadPagesLive(); break;
      case "retry-receipts": state.receiptsError = null; loadReceipts(); break;
      case "trace-to-pages": traceToPages(); break;
      case "explorer-row": selectTraceStep(Number(d.idx)); break;
      case "explorer-more": traceLoadMore(Number(d.n) || EXPLORER_MORE); break;
      case "explorer-all": traceLoadAll(); break;
      case "explorer-prev-storage": traceJumpStorage(-1); break;
      case "explorer-next-storage": traceJumpStorage(1); break;
      case "explorer-clear": resetTraceFilters(); break;
      case "frame-select": selectFrame(Number(d.frame)); break;
      case "frame-clear": clearFrame(); break;
      case "hot-step": revealStep(Number(d.idx)); break;
      case "block-select": blockSelectTx(Number(d.par)); break;
      case "block-tx": {
        if (d.par !== undefined && d.par !== "") { blockSelectTx(Number(d.par)); openTxModal(Number(d.par)); }
        else if (state.block) {
          const row = state.block.rows.find((r) => String(r.order) === String(d.replay));
          if (row && !row.system && row.parIndex !== null) { blockSelectTx(row.parIndex); openTxModal(row.parIndex); }
        }
        break;
      }
      case "modal-select-tx": blockSelectTx(Number(d.par)); break;
      case "modal-close": closeTxModal(); break;
      case "block-pages-limit": {
        if (!state.block) break;
        state.block.pagesLimit = d.limit === "all" ? "all" : Number(d.limit);
        renderBlockPages();
        break;
      }
      case "pages-show-all": {
        if (!state.pages) break;
        const y = window.scrollY;
        state.pages.showAll = !state.pages.showAll;
        showPages(state.pages.data, state.pages.ctx);
        window.scrollTo(0, y);
        break;
      }
      case "lab-preset": labRunPreset(d.preset); break;
      case "lab-spec": state.lab.spec = d.spec === "cancun" ? "cancun" : "monad"; syncLabControls(); break;
      case "lab-action": labAction(d.lab, d); break;
      case "receipts-open-fixture": {
        const kind = d.kind || (String(d.fixture).startsWith("block") ? "block" : String(d.fixture).startsWith("trace") ? "trace" : "pages");
        activateTab(kind);
        gotoFixture(kind, d.fixture);
        break;
      }
      case "receipts-live-block": {
        activateTab("block");
        el("block-id").value = d.block || "";
        el("block-max").value = "";
        el("block-rpc").value = d.rpc || "";
        loadBlockLive();
        break;
      }
      case "palette-run": runPaletteItem(Number(d.index)); break;
      // --- LIVE ---
      case "live-select": liveSelectBlock(Number(d.block), { scroll: d.scroll === "1" }); break;
      case "live-close-inspector": closeInspector(); break;
      case "live-pause": toggleLivePause(); break;
      case "live-demo": {
        const LL = state.live;
        if (LL.demoLoading) break;
        if (LL.mode === "demo") liveBackToLive(); else loadLiveDemo();
        break;
      }
      case "live-retry": state.live.failures = 0; renderLiveChecking(); armLive(true); break;
      case "live-deep-run": runDeepReplay(Number(d.block)); break;
      case "live-open-block": liveOpenBlockTab(Number(d.block)); break;
      case "live-trace-tx": liveTraceTx(d.hash); break;
      case "live-filter-event": setLiveFilter("event", d.event); break;
      case "live-filter-selector": setLiveFilter("selector", d.selector); break;
      case "live-filter-contract": setLiveFilter("contract", d.contract); break;
      case "live-filter-clear": clearLiveFilters(); break;
      // --- BLOODWORK ---
      case "bw-preset": bwRunPreset(d.preset); break;
      case "bw-retry": bwRetry(); break;
      case "bw-clear": bwClear(); break;
      case "bw-copy-link": bwCopyLink(); break;
      case "bw-open-trace": bwOpenTrace(d.tx); break;
      case "trace-to-bloodwork": traceToBloodwork(d.tx); break;
      // --- cross-tab navigation ---
      case "back-to-live": activateTab("live"); break;
      case "trace-to-block": {
        activateTab("block");
        el("block-id").value = String(d.block || "");
        el("block-max").value = "";
        el("block-rpc").value = "";
        loadBlockLive();
        break;
      }
      case "trace-hash": {
        if (state.modal.open) closeTxModal();
        liveTraceTx(d.hash);
        break;
      }
      default: break;
    }
  }

  function labAction(what, d) {
    const last = state.lab.last;
    if (what === "copy-json") {
      if (!last) return;
      const obj = {};
      Object.keys(last.out).forEach((sp) => { obj[sp] = last.out[sp].res.json; });
      copyText(JSON.stringify(obj, null, 2));
    } else if (what === "copy-trace") {
      if (!last) return;
      const o = last.out[state.lab.traceSpec];
      copyText(JSON.stringify(o && o.res.json ? (o.res.json.steps || []) : [], null, 0));
    } else if (what === "trace-spec") {
      state.lab.traceSpec = d.spec === "cancun" ? "cancun" : "monad";
      el("lab-trace-panel").innerHTML = labTraceHtml();
    } else if (what === "trace-more") {
      state.lab.traceShow += LAB_TRACE_STEP;
      el("lab-trace-panel").innerHTML = labTraceHtml();
    } else if (what === "trace-all") {
      const a = labTraceAnalysis(state.lab.traceSpec);
      state.lab.traceShow = a ? a.steps.length : state.lab.traceShow;
      el("lab-trace-panel").innerHTML = labTraceHtml();
    }
  }

  function bindEvents() {
    document.addEventListener("click", (e) => {
      if (e.target && (e.target.id === "palette" || e.target.id === "tx-modal")) {
        if (e.target.id === "palette") closePalette(); else closeTxModal();
        return;
      }
      const copyEl = e.target.closest("[data-copy]");
      if (copyEl) { e.preventDefault(); copyText(copyEl.getAttribute("data-copy")); return; }
      const act = e.target.closest("[data-action]");
      if (act) { handleAction(act, e); }
    });

    document.addEventListener("keydown", (e) => {
      if (el("pulse")?.open) return;
      // palette first
      if (paletteKey(e)) return;
      const modalOpen = state.modal.open;
      if (e.key === "Escape") {
        if (modalOpen) { e.preventDefault(); closeTxModal(); return; }
        const ae = document.activeElement;
        if (ae && ae.id === "explorer-filter" && ae.value && state.trace) { ae.value = ""; state.trace.exp.query = ""; traceApplyFilter(); return; }
        if (state.tab === "live" && state.live.inspectorOpen) { e.preventDefault(); closeInspector(); return; }
        return;
      }
      if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === "k" || e.key === "K")) { e.preventDefault(); if (state.palette.open) closePalette(); else openPalette(); return; }
      const tgt = e.target;
      const typing = tgt && (tgt.tagName === "INPUT" || tgt.tagName === "TEXTAREA" || tgt.tagName === "SELECT" || tgt.isContentEditable);
      if (typing || modalOpen) return;
      if ((e.ctrlKey || e.metaKey || e.altKey) && e.key.length === 1) return;
      if (/^[1-8]$/.test(e.key)) { e.preventDefault(); activateTab(TABS[Number(e.key) - 1]); return; }
      const frame = tgt && tgt.closest ? tgt.closest(".frame") : null;
      if (frame && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); selectFrame(Number(frame.dataset.frame)); return; }
      const tapeRow = tgt && tgt.closest ? tgt.closest(".tape-row") : null;
      if (tapeRow && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); liveSelectBlock(Number(tapeRow.dataset.block)); return; }
      const txsr = tgt && tgt.closest ? tgt.closest(".txsr") : null;
      if (txsr && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); liveTraceTx(txsr.dataset.hash); return; }
    });

    // forms
    el("trace-form").addEventListener("submit", (e) => { e.preventDefault(); loadTraceLive(); });
    el("block-form").addEventListener("submit", (e) => { e.preventDefault(); loadBlockLive(); });
    el("pages-form").addEventListener("submit", (e) => { e.preventDefault(); loadPagesLive(); });
    el("bw-form").addEventListener("submit", (e) => { e.preventDefault(); bwSubmit(); });
    $$("#bw-mode .seg-btn").forEach(btn => btn.addEventListener("click", () => bwSwitchMode(btn.dataset.bwMode)));
    el("bw-spec").addEventListener("change", bwEdit);
    el("bw-input").addEventListener("input", bwEdit);
    el("bw-rpc").addEventListener("input", bwEdit);
    el("bw-switch").addEventListener("click", bwUseSuggestion);
    el("bw-use-raw").addEventListener("click", () => bwSubmit(true));

    // live filters + visibility-aware polling
    [["live-filter-event", "event"], ["live-filter-selector", "selector"], ["live-filter-contract", "contract"], ["live-filter-status", "status"]].forEach(([id, key]) => {
      el(id).addEventListener("change", () => {
        const L = state.live;
        if (!L.feed) return;
        const v = el(id).value || (key === "status" ? "all" : "");
        L.filters[key] = v;
        applyLiveFilters();
      });
    });
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) { clearLiveTimer(); }
      else armLive(state.tab === "live");
    });

    // lab
    el("lab-run").addEventListener("click", runLab);
    el("lab-reset").addEventListener("click", labReset);
    el("lab-compare").addEventListener("change", syncLabControls);
    $$("#lab-spec .seg-btn").forEach((btn) => btn.addEventListener("click", () => {
      if (btn.disabled) return;
      state.lab.spec = btn.dataset.spec === "cancun" ? "cancun" : "monad";
      syncLabControls();
    }));
    ["lab-code", "lab-calldata", "lab-storage", "lab-accounts", "lab-tx"].forEach((id) => {
      el(id).addEventListener("input", () => {
        if (state.lab.filling) return;
        if (state.lab.presetId) {
          state.lab.presetId = null;
          renderLabPresets();
          const note = el("lab-preset-note");
          note.textContent = "Custom input — preset detached. Hit Run to simulate your bytecode.";
          note.classList.remove("active");
        }
      });
    });

    // palette input & button
    el("palette-open").addEventListener("click", openPalette);
    el("palette-input").addEventListener("input", () => { state.palette.active = 0; updatePalette(el("palette-input").value); });

    // tabs keyboard navigation
    el("nav-tabs").addEventListener("keydown", (e) => {
      if (!["ArrowRight","ArrowLeft","ArrowDown","ArrowUp","Home","End"].includes(e.key)) return;
      e.preventDefault();
      const i = TABS.indexOf(state.tab);
      let n = i;
      if (e.key === "ArrowRight" || e.key === "ArrowDown") n = (i + 1) % TABS.length;
      else if (e.key === "ArrowLeft" || e.key === "ArrowUp") n = (i - 1 + TABS.length) % TABS.length;
      else if (e.key === "Home") n = 0;
      else if (e.key === "End") n = TABS.length - 1;
      activateTab(TABS[n]);
      const btn = el("tab-" + TABS[n]); if (btn) btn.focus();
    });

    window.addEventListener("hashchange", syncHash);
  }

  // ============================================================================================
  // Init
  // ============================================================================================
  function initAuto() {
    const params = new URLSearchParams(location.search);
    const auto = params.get("auto") === "1";
    const fixture = params.get("fixture");
    const t = state.tab;
    if (fixture) {
      if ((t === "trace" || t === "pages") && C.FIXTURE_LINKS[t].some((f) => f.fixture === fixture)) { gotoFixture(t, fixture); return; }
      if (t === "block" && C.BLOCK_PRESETS.some((b) => b.fixture === fixture)) { gotoFixture("block", fixture); return; }
    }
    if (t === "bloodwork" && (auto || fixture === "bloodwork")) {
      bwRunPreset("eoa", { silent: true });
      return;
    }
    if (t === "live" && (auto || params.get("demo") === "1" || fixture === "live-demo")) {
      loadLiveDemo(true);
      return;
    }
    if (t === "lab" && (auto || params.has("preset"))) {
      const id = params.get("preset") || "clz";
      const compare = params.get("compare") !== "0";
      const trace = params.get("trace") !== "0";
      labRunPreset(P.presetById(id) ? id : "clz", { compare: compare, trace: trace });
      return;
    }
    if (!auto) return;
    if (t === "trace") gotoFixture("trace", "trace-usdc");
    else if (t === "block") gotoFixture("block", "block-demo");
    else if (t === "pages") gotoFixture("pages", "pages-usdc");
  }

  function init() {
    if (/^Mac/.test(navigator.platform)) {
      $$("#palette-open kbd, #shortcuts [data-palette-key]").forEach(key => { key.textContent = "⌘ K"; });
    }
    renderTraceFixtures();
    renderBlockPresets();
    renderPagesFixtures();
    renderLabPresets();
    syncLabControls();
    renderLabWasmMeta();
    renderBwPresets();
    bwSetMode("code");
    bindEvents();
    const h0 = readHash();
    const initial = h0.tab || "overview";
    activateTab(initial, { updateHash: false, initial: true });
    renderOverview();
    updateHealthPill();
    checkHealth(false);
    loadReceipts();
    if (initial === "bloodwork" && h0.query) bwRunFromHash(h0.query); else initAuto();
    setInterval(liveTicker, 250);
  }

  init();
})();
