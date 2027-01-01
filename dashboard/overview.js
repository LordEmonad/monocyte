"use strict";
window.MonocyteOverview = function createOverview({ fetchFixture, inspectBlock, recheck }) {
  // Overview uses Live's normalized feed. The fallback capture stays independent
  // so it can't turn off polling or change an active Live session.
  const { esc, fmtInt, fmtTps, shortHex, normalizeFeed, txStatusOk, txStatusBad } = window.MonocyteCharts;
  const el = id => document.getElementById(id);
  const icon = id => `<svg class="ic" aria-hidden="true"><use href="#i-${id}"/></svg>`;
  const body = document.body;
  const narrow = matchMedia("(max-width: 760px)");
  const compact = matchMedia("(max-width: 1110px)");
  const toggle = el("nav-toggle");
  const guide = el("guide");
  let rail = compact.matches;

  function navigation(open) {
    const drawer = narrow.matches && !!open;
    body.classList.toggle("rail", !narrow.matches && rail);
    body.classList.toggle("drawer", drawer);
    el("nav-shade").hidden = !drawer;
    el("sidebar").inert = narrow.matches && !drawer;
    for (const node of document.querySelectorAll(".topbar, main, .footer")) node.inert = drawer;
    toggle.setAttribute("aria-expanded", String(narrow.matches ? drawer : !rail));
    if (drawer) el("nav-close").focus();
  }
  toggle.onclick = () => {
    if (!narrow.matches) rail = !rail;
    navigation(true);
  };
  function dismiss() { navigation(); toggle.focus(); }
  el("nav-shade").onclick = el("nav-close").onclick = dismiss;
  compact.onchange = () => { rail = compact.matches; navigation(); };
  narrow.onchange = () => navigation();
  navigation();
  function showGuide(engine) {
    if (body.classList.contains("drawer")) dismiss();
    el("guide-title").textContent = engine ? "Local engine" : "Keyboard shortcuts";
    el("shortcuts").hidden = engine;
    el("engine-details").hidden = !engine;
    guide.showModal();
    guide.scrollTop = 0;
  }
  el("health-pill").onclick = () => showGuide(true);
  el("help-open").onclick = () => showGuide(false);
  el("guide-close").onclick = () => guide.close();
  el("health-refresh").onclick = recheck;
  guide.onclick = e => {
    const r = guide.getBoundingClientRect();
    if (e.target === guide && (e.clientX<r.left || e.clientX>r.right || e.clientY<r.top || e.clientY>r.bottom)) guide.close();
  };
  document.addEventListener("keydown", e => {
    if (document.querySelector("dialog[open]:not(#guide), .overlay:not([hidden])")) return;
    if (e.key === "Escape" && body.classList.contains("drawer")) {
      dismiss();
      e.stopImmediatePropagation();
    } else if (guide.open) e.stopImmediatePropagation();
    else if (body.classList.contains("drawer") && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") dismiss();
  }, true);

  // Keep long results navigable without consuming an extra row above every tool.
  const targets = {
    live: { "Block stream":".tape-panel", "Parallelism":"#live-par", "Transactions":"#live-txpanel", "Top selectors":"#live-selectors", "Top contracts":"#live-contracts", "Vitals":"#live-vitals", "Token flow":"#live-flow" },
    block: { "Parallelism":".waves-panel", "Wave lanes":".lanes-panel", "Conflict matrix":".matrix-panel", "Storage pages":".block-pages", "Transactions":".block-txs" },
    trace: { "Summary":".trace-hero", "Calls & logs":".trace-top", "Opcode explorer":"#trace-explorer", "Gas breakdown":".trace-bottom" },
    bloodwork: { "Score":"#bw-report", "Findings":".bw-findings", "Statistics":".bw-stats-strip" },
    pages: { "Gas usage":".pages-hero", "Storage map":".pages-main", "Page table":".pages-table-card" },
    lab: { "Editor":".lab-editor", "Results":".lab-stage", "Trace":".lab-trace-panel" },
    receipts: { "Audit":"#rc-audit", "Parallelism":"#rc-par", "Server":"#rc-serve", "Mainnet":"#rc-mainnet", "Footprint":"#rc-footprint", "Startup":"#rc-startup", "WebAssembly":"#rc-wasm", "Benchmarks":"#rc-bench", "Claims":"#rc-claims", "Gaps":"#rc-gaps", "Sources":"#rc-sources" }
  };
  const jump = el("jump");
  let active = "overview";
  function updateTargets() {
    const panel = el("panel-"+active);
    const choices = Object.entries(targets[active] || {}).filter(([,selector]) => {
      const node = panel.querySelector(selector);
      return node && !node.closest("[hidden]");
    });
    jump.parentElement.hidden = !choices.length;
    jump.innerHTML = '<option disabled selected value="">Jump to</option><option value="top">Back to top</option>' +
      choices.map(([label,selector])=>`<option value="${selector}">${label}</option>`).join("");
  }
  jump.onchange = () => {
    if (jump.value === "top") window.scrollTo(0,0);
    else {
      const section = el("panel-"+active).querySelector(jump.value);
      if (section) {
        const y = window.scrollY + section.getBoundingClientRect().top - document.querySelector(".topbar").offsetHeight - 12;
        window.scrollTo(0,y);
        section.tabIndex = -1;
        section.focus({preventScroll:true});
      }
    }
    jump.selectedIndex = 0;
  };
  const observer = new MutationObserver(updateTargets);
  for (const id of ["trace-result","block-result","pages-result","bw-result","receipts-body","lab-trace-panel","live-main"]) {
    observer.observe(el(id), { childList:true, attributes:true, attributeFilter:["hidden"] });
  }

  const times = new Intl.DateTimeFormat("en-GB", {timeZone:"UTC", hour:"2-digit", minute:"2-digit", second:"2-digit"});
  const clock = ms => isFinite(ms) && ms > 0 && ms < 8.64e15 ? times.format(ms) : "—";
  const compactNumber = n => n >= 1e6 ? +(n / 1e6).toFixed(2) + "M" : n >= 1e3 ? +(n / 1e3).toFixed(1) + "K" : fmtInt(n);
  const empty = text => `<div class="ov-empty">${text}</div>`;
  let feed = null, fallback = null, loading = false, unavailable = false, source = "checking";
  let lastLive, lastPhase;
  const statusText = {checking:"Connecting", live:"Live", paused:"Paused", stale:"Stale feed", demo:"Demo snapshot", offline:"Offline"};
  const labels = { tx_count:"Transactions", gas_used:"Gas used", log_count:"Logs" };
  let series = "tx_count", points = [], cursor = null, maximum = 1;
  const plot = el("plot"), range = el("range-pick");
  const graph = el("plot-graph");

  // Rounded joins preserve the value and position of every observation.
  function line(values, max, width, height) {
    const step = width / Math.max(1, values.length - 1);
    const y = v => height * (1 - v / max);
    if (values.length === 1) return `M0 ${y(values[0])}H${width}`;
    return values.map((v, i) => i
      ? `C${(i-.57)*step} ${y(values[i-1])} ${(i-.43)*step} ${y(v)} ${i*step} ${y(v)}`
      : `M0 ${y(v)}`).join(" ");
  }

  function spark(values, bars) {
    if (!values.length) return "";
    const max = Math.max(1, ...values);
    const step = 96 / values.length;
    const path = line(values, max, 96, 36);
    const drawing = bars ? values.map((v,i) => `<rect x="${i*step}" y="${36-36*v/max}" width="${step*.65}" height="${36*v/max}" rx="1.3" fill="currentColor" opacity="${.5 + .5*v/max}"/>`).join("")
      : `<defs><linearGradient id="spark-fill" x2="0" y2="1"><stop stop-color="currentColor" stop-opacity=".28"/><stop offset="1" stop-color="currentColor" stop-opacity="0"/></linearGradient></defs>
        <path d="${path}V40H0Z" fill="url(#spark-fill)"/><path d="${path}" stroke="currentColor" stroke-width="1.8" fill="none"/><circle cx="96" cy="${36*(1-values.at(-1)/max)}" r="2.4" fill="currentColor"/>`;
    return `<svg class="mini-plot" aria-hidden="true" viewBox="0 0 96 40" preserveAspectRatio="none">${drawing}</svg>`;
  }

  function stack(count) {
    return `<svg class="height-mark" aria-hidden="true" viewBox="0 0 100 84">
      <defs><linearGradient id="tile-top" x2=".85" y2=".7"><stop stop-color="#ff8591"/><stop offset="1" stop-color="#ff304d"/></linearGradient>
      <linearGradient id="tile-base"><stop stop-color="#fc385c"/><stop offset="1" stop-color="#790c29"/></linearGradient></defs>
      ${Array.from({length:Math.min(4,count)}, (_,i) => `<g opacity="${1-i*.22}" transform="translate(0 ${i*11})">
        <path d="M13 22 50 3 87 22V29L50 48 13 29Z" fill="url(#tile-base)" stroke="#ff4760"/>
        <path d="M13 22 50 3 87 22 50 41Z" fill="url(#tile-top)" stroke="#ff8895" stroke-linejoin="round"/>
        <path d="M50 41V48" stroke="#ff6f7b"/></g>`).reverse().join("")}</svg>`;
  }

  function gauge(ratio) {
    if (ratio === null) return "";
    return `<svg class="gauge" aria-hidden="true" viewBox="0 0 88 58" fill="none">
      <path d="M7 49a38 38 0 1 1 74 0" pathLength="100" stroke="var(--line-strong)" stroke-width="7" stroke-linecap="round"/>
      <path d="M7 49a38 38 0 1 1 74 0" pathLength="100" stroke="currentColor" stroke-width="7" stroke-linecap="round" stroke-dasharray="${ratio*100} 101"/>
      <path d="M36 36l6 6 11-12" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  }
  function metrics() {
    const blocks = feed?.blocks || [], stats = feed?.stats;
    const recent = blocks.slice(0, stats?.window_blocks || 20).reverse();
    const records = blocks.flatMap(b => b.txs || []).filter(tx => txStatusOk(tx) || txStatusBad(tx));
    const ok = records.filter(txStatusOk).length;
    const rate = records.length ? ok / records.length : null;
    const kpi = (ic, name, value, sub, art, title) => `<div class="panel metric" title="${esc(title)}">
      <div class="metric-label">${icon(ic)}${name}</div><strong>${value}</strong>
      <div class="metric-note">${sub}</div>${art}</div>`;
    const hasWindow = stats && stats.window_s > 0;
    const period = hasWindow ? `Last ${stats.window_blocks} blocks` : "No rate available";
    el("network-metrics").innerHTML =
      kpi("block","Block height", feed?.head != null ? fmtInt(feed.head) : "—", hasWindow ? `${+(stats.window_blocks/stats.window_s).toFixed(2)} blocks/sec` : "Latest block", stack(blocks.length), "Latest block seen by this feed. Rates use local arrival times and can spike during catch-up.") +
      kpi("live","Transactions / sec", hasWindow ? fmtTps(stats.tps_x10) : "—", period, spark(recent.map(b=>b.tx_count),false), "Transactions per second observed by the feed · sparkline shows transactions per block") +
      kpi("gas","Gas / sec", hasWindow ? compactNumber(stats.gas_per_s) : "—", period, spark(recent.map(b=>b.gas_used),true), "Gas per second observed by the feed · bars show gas used per block") +
      kpi("success","Success rate", rate === null ? "—" : (rate === 1 ? "100" : (rate*100).toFixed(2))+"%", `${fmtInt(ok)} of ${fmtInt(records.length)} txns`, gauge(rate), "Transactions with reported status in this feed, up to 64 per block");
  }

  function activity() {
    points = (feed?.blocks || []).slice(0,Number(range.value)).reverse();
    const n = points.length;
    const total = el("ov-activity-total");
    plot.closest(".activity").dataset.metric = series;
    if (!n) {
      total.textContent = "";
      plot.setAttribute("aria-valuemax", "1");
      plot.setAttribute("aria-valuenow", "1");
      plot.setAttribute("aria-valuetext", "No blocks available");
      graph.innerHTML = empty(source === "checking" ? "Connecting to feed…" : "No blocks available");
      plot.tabIndex = -1;
      pointAt(null);
      return;
    }
    plot.tabIndex = 0;
    plot.setAttribute("aria-valuemax", n);
    const values = points.map(b => b[series]);
    const sum = values.reduce((a,b) => a+b, 0);
    const unitName = { tx_count:"txns", gas_used:"gas", log_count:"logs" }[series];
    total.textContent = (series === "gas_used" ? compactNumber(sum) : fmtInt(sum)) + " " + unitName;
    total.title = `${fmtInt(sum)} ${unitName} over ${n} blocks`;
    const step = Math.max(1, Math.max(...values)/4);
    const unit = 10 ** Math.floor(Math.log10(step));
    maximum = 4 * Math.ceil(step/unit*2) * unit/2;
    if (series !== "gas_used") maximum = Math.ceil(maximum/4)*4;
    const path = line(values, maximum, 800, 200);
    const yAxis = Array.from({length:5}, (_,i) =>
      `<div class="plot-grid" style="top:${i*25}%"><span>${compactNumber(maximum*(4-i)/4)}</span></div>`).join("");
    const fullTicks = Math.min(n, graph.clientWidth < 230 ? 2 : graph.clientWidth < 420 ? 3 : graph.clientWidth < 660 ? 4 : 5);
    const xAxis = Array.from({length:fullTicks},(_,i) => {
      const at = Math.round((n-1)*i/Math.max(1,fullTicks-1));
      return `<span style="left:${n === 1 ? 100 : at/(n-1)*100}%">#${points[at].number}</span>`;
    }).join("");
    graph.innerHTML = `${yAxis}
      <svg class="activity-plot" viewBox="0 0 800 200" preserveAspectRatio="none" aria-hidden="true">
        <defs><linearGradient id="activity-fill" x2="0" y2="1">
          <stop stop-color="currentColor" stop-opacity=".39"/><stop offset="1" stop-color="currentColor" stop-opacity=".02"/>
        </linearGradient></defs>
        <path fill="url(#activity-fill)" d="${path}L800 200H0Z"/>
        <path stroke="currentColor" fill="none" d="${path}" stroke-linejoin="round" stroke-width="2.4" vector-effect="non-scaling-stroke"/>
      </svg>
      <i class="endpoint" style="bottom:${values[n-1]/maximum*100}%"></i>
      <div class="x-axis">${xAxis}</div>`;
    pointAt(cursor == null ? null : Math.min(cursor,n-1));
  }
  function pointAt(index) {
    cursor = index;
    const tip = el("plot-tip"), guide = el("plot-cursor");
    const at = index ?? points.length - 1;
    const b = points[at];
    tip.hidden = guide.hidden = index == null || !b;
    for (const row of el("ov-blocks").children) {
      row.classList.toggle("at-point", !tip.hidden && Number(row.dataset.number) === b.number);
    }
    if (!b) return;
    const value = `${labels[series]} · ${fmtInt(b[series])}`;
    plot.setAttribute("aria-valuenow", at + 1);
    plot.setAttribute("aria-valuetext", `Block ${b.number}, ${value}`);
    if (tip.hidden) return;
    const pct = points.length === 1 ? 100 : 100*at/(points.length-1);
    guide.style.left = tip.style.left = pct+"%";
    guide.style.setProperty("--dot", 100*b[series]/maximum+"%");
    tip.classList.toggle("flip", pct>50);
    tip.innerHTML = `<b>#${fmtInt(b.number)} ${icon("diagonal")}</b>` +
      Object.entries(labels).map(([key, name]) =>
        `<span class="${key === series ? "current" : ""}">${name}<strong>${fmtInt(b[key])}</strong></span>`).join("");
  }
  function pointIndex(e) {
    const r = plot.getBoundingClientRect();
    const pct = Math.min(1, Math.max(0,(e.clientX-r.left)/r.width));
    return Math.round(pct*(points.length-1));
  }
  function inspectPoint(index) {
    const b = points[index];
    if (b) inspectBlock(b.number, feed === fallback);
  }
  plot.onpointermove = e => {
    if (!points.length) return;
    const index = pointIndex(e);
    if (index !== cursor) pointAt(index);
  };
  plot.onclick = e => inspectPoint(e.detail ? pointIndex(e) : cursor ?? points.length-1);
  plot.onpointerleave = plot.onblur = () => pointAt(null);
  plot.onkeydown = e => {
    if (document.querySelector("dialog[open], .overlay:not([hidden])")) return;
    if (e.key === "Escape") pointAt(null);
    if (e.key === "Enter") { e.preventDefault(); inspectPoint(cursor ?? points.length-1); return; }
    if (!points.length || !["ArrowLeft","ArrowRight","Home","End"].includes(e.key)) return;
    e.preventDefault();
    const end = points.length-1;
    const i = e.key === "Home" ? 0 : e.key === "End" ? end : (cursor ?? end) + (e.key === "ArrowLeft" ? -1 : 1);
    pointAt(Math.max(0,Math.min(i,end)));
  };
  const buttons = Array.from(document.querySelectorAll("[data-series]"));
  buttons.forEach(btn => btn.onclick = () => {
    series = btn.dataset.series;
    buttons.forEach(b => b.setAttribute("aria-pressed",String(b===btn)));
    activity();
  });
  range.onchange = activity;
  new ResizeObserver(activity).observe(plot);

  function events() {
    const blocks = (feed?.blocks || []).slice(0,40);
    const counts = new Map();
    for (const b of blocks) {
      for (const e of b.events) {
        const k = String(e.kind);
        counts.set(k, (counts.get(k)||0) + Math.max(0,Number(e.count)||0));
      }
    }
    const rows = [...counts].filter(([,n])=>n>0).sort((a,b)=>b[1]-a[1]);
    if (rows.length > 4) rows.push(["Other events",rows.splice(3).reduce((sum,[,n])=>sum+n,0)]);
    const total = rows.reduce((s,[,n])=>s+n,0);
    const colors = ["#ff5268","#9982fc","#55dab2","#ffb75c"];
    let start = 0;
    const arcs = rows.map(([,count],i) => {
      const len = count / total * 100;
      const arc = `<circle cx="65" cy="65" r="54" pathLength="100" stroke="${colors[i]}" stroke-dasharray="${len - (rows.length>1 ? Math.min(len*.1,.85):0)} 100" stroke-dashoffset="${-start}"><title>${esc(rows[i][0])} · ${fmtInt(count)}</title></circle>`;
      start += len;
      return arc;
    }).join("");
    const legend = rows.map(([kind,count],i) => `<div class="event-key"><i style="background:${colors[i]}"></i><span title="${esc(kind)}">${esc(kind)}</span><b>${fmtInt(count)}</b><small>${(count/total*100).toFixed(1)}%</small></div>`).join("");
    document.querySelector(".events-range").textContent = blocks.length ? `${blocks.length} blocks` : "";
    el("ov-events").innerHTML = total ? `<div class="ring"><svg viewBox="0 0 130 130" fill="none" stroke-width="13" aria-hidden="true">${arcs}</svg><strong>${fmtInt(total)}</strong><span>Decoded</span></div><div class="event-list">${legend}</div>` : empty("No decoded events");
  }

  // Keep a row still while the user points at it or navigates with the keyboard.
  const list = el("ov-blocks");
  let displayed, pending;
  function blocks() {
    if (list.matches(":focus-within, :hover") && displayed && displayed.source === source && feed?.blocks.some(b => b.number === displayed.oldest)) { pending = true; return; }
    pending = false;
    const rows = (feed?.blocks || []).slice(0,5);
    displayed = {source, oldest:rows.at(-1)?.number, snapshot:feed===fallback && !!feed};
    const peak = Math.max(...rows.map(b=>b.gas_used),1);
    list.innerHTML = rows.map(b=>`<button type="button" class="block-line" data-number="${b.number}" aria-label="Inspect block ${b.number}">
      <span>${icon("block")}${fmtInt(b.number)}</span><span>${clock(b.timestamp * 1000)}</span>
      <span>${fmtInt(b.tx_count)}</span><span title="${fmtInt(b.gas_used)} gas · bars relative to peak in this table"><span>${compactNumber(b.gas_used)}</span><i><b style="width:${100*b.gas_used/peak}%"></b></i></span>
      <span>${fmtInt(b.log_count)}</span>${icon("right")}</button>`).join("") || empty("Waiting for blocks");
  }
  list.onpointerleave = list.onfocusout = () => requestAnimationFrame(()=>{ if (pending) blocks(); });
  list.onclick = e => {
    const btn = e.target.closest("[data-number]");
    if (btn) inspectBlock(Number(btn.dataset.number),displayed.snapshot);
  };
  el("ov-all").onclick = () => inspectBlock(null,feed===fallback && !!feed);
  // Selecting a recent item only fills the local form. The user starts the replay.
  function recentInputs(live, phase) {
    const box = el(active+"-recent");
    if (!box || !el(active+"-result").hidden) return;
    if (live.feed && box.matches(":hover, :focus-within") && box.dataset.phase === phase) return;
    box.dataset.phase = phase;
    const data = live.feed?.blocks || [];
    const block = active === "block";
    const rows = block ? data.slice(0,5) : data.flatMap(b => (b.txs || []).filter(tx => /^0x[a-f0-9]{64}$/i.test(tx.hash)).map(tx => ({ ...tx, number:b.number }))).slice(0,5);
    box.hidden = !rows.length;
    if (!rows.length) return;
    const item = block ? "blocks" : "transactions";
    box.innerHTML = `<div class="ov-row"><h2>Recent ${item}</h2><span class="feed-badge" data-state="${phase}"><i class="pdot"></i>${statusText[phase]}</span></div>
      <div class="recent-line recent-labels"><span>${block ? "Block" : "Transaction"}</span><span>${block ? "Transactions" : "Method"}</span><span>Gas used</span><span>${block ? "Logs" : "Block"}</span><span></span></div>` +
      rows.map(r=>`<button type="button" class="recent-line" title="Fill input with ${block ? r.number : esc(r.hash)}">
        <span>${icon(block ? "block" : "swap")}${block ? fmtInt(r.number) : esc(shortHex(r.hash,12,8))}</span>
        <span>${block ? fmtInt(r.tx_count) : esc(r.selector_name || r.selector || r.type || "—")}</span>
        <span>${fmtInt(r.gas_used)}</span><span>${fmtInt(block ? r.log_count : r.number)}</span>
        <span>Use ${block ? "block" : "hash"} ${icon("diagonal")}</span></button>`).join("");
    Array.from(box.querySelectorAll("button")).forEach((btn,i)=>btn.onclick = () => {
      const field = el(block ? "block-id" : active+"-tx");
      field.value = block ? rows[i].number : rows[i].hash;
      field.focus();
      field.select();
    });
  }

  function update(live, phase) {
    lastLive = live;
    lastPhase = phase;
    if (active !== "overview") {
      recentInputs(live,phase);
      return;
    }
    const missing = !live.feed && !!live.offlineReason;
    if (missing && !fallback && !loading && !unavailable) {
      loading = true;
      fetchFixture("live-demo").then(raw => { fallback = normalizeFeed(raw); })
        .catch(()=>{ unavailable = true; })
        .finally(()=>{ loading = false; update(lastLive, lastPhase); });
    }
    const next = live.feed || (missing ? fallback : null);
    const mode = live.feed ? phase : next ? "demo" : missing && unavailable ? "offline" : "checking";
    if (next === feed && source === mode && displayed) return;
    source = mode;
    feed = next;
    const pill = el("ov-live-pill");
    pill.dataset.state = mode;
    pill.querySelector(".olp-text").textContent = statusText[mode];
    const time = el("ov-clock");
    const date = new Date(feed?.generated_at_ms);
    const valid = isFinite(date);
    time.textContent = valid ? (mode === "demo" || mode === "stale" ? date.toISOString().slice(0,10) + " · " : "") + clock(+date) + " UTC" : "";
    time.title = valid ? "Feed generated " + date.toISOString() : "";
    metrics(); blocks(); activity(); events();
  }
  return {
    update,
    navigate(tab) {
      active = tab;
      updateTargets();
      if (guide.open) guide.close();
      el("crumb-name").textContent = el("tab-"+tab).getAttribute("aria-label");
      if (body.classList.contains("drawer")) dismiss();
    }
  };
};
