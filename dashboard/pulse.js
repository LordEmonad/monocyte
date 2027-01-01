"use strict";
// The globe is an address-space map. All endpoints and paths come from the
// existing bounded feed. Only the reference grid is decorative.
window.MonocytePulse = function createPulse({ read, snapshot, inspect }) {
  const { esc, fmtInt, fmtTps, shortHex, txStatusBad, txSelectorLabel, tokenLabel } = window.MonocyteCharts;
  const el = id => document.getElementById(id);
  const dialog = el("pulse"), canvas = el("np-canvas"), ctx = canvas.getContext("2d");
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  const colors = {calls:"#ac91ff", transfers:"#4ee8c1", reverted:"#ffb45b", deployments:"#64bcff"};
  const names = {calls:"Calls", transfers:"Transfers", reverted:"Failed", deployments:"Deployments"};
  const compact = new Intl.NumberFormat("en-US", { notation:"compact", maximumFractionDigits:2 });
  const icon = name => '<svg class="ic" aria-hidden="true"><use href="#i-' + name + '"/></svg>';
  const list = el("np-list"), strip = el("np-strip"), detail = el("np-detail"), hold = el("np-hold");
  el("np-wordmark").append(document.querySelector(".wordmark svg").cloneNode(true), "Monocyte");
  dialog.querySelector(".np-network").append(document.querySelector(".chain svg").cloneNode(true), "Monad Mainnet");

  let feed, fallback, phase, reading, filter = "all", selected, paused, hover, pinnedByClick;
  let all = [], shown = [], frame, polling, lastTime, enteredFullscreen;
  let width, height, radius, yaw = -.55, pitch = .25, time = 0, drag;
  const limit = 180, tau = 2 * Math.PI;
  const validAddress = value => /^0x[0-9a-f]{40}$/i.test(value);
  const valueTransfer = tx => (!tx.selector || tx.selector === "0x") && Number(tx.value) > 0;
  function kind(tx) {
    if (txStatusBad(tx)) return "reverted";
    if (!tx.to) return "deployments";
    return valueTransfer(tx) || /^(transfer|safeTransfer)/i.test(tx.selector_name || "") ? "transfers" : "calls";
  }
  function method(tx) {
    return !tx.to ? "Deployment" : tokenLabel(tx.to) || (tx.selector && tx.selector !== "0x" ? txSelectorLabel(tx) : valueTransfer(tx) ? "MON transfer" : "Call");
  }

  // A stable layout independent of block order. Latitude has uniform surface density.
  function fraction(key, seed) {
    let n = seed;
    for (let i = 0; i < key.length; i++) n = Math.imul(n ^ key.charCodeAt(i), 16777619);
    return (n >>> 0) / 4294967296;
  }
  function endpoint(key) {
    const a = tau * fraction(key, 2333), y = 2 * fraction(key, 7111) - 1, r = Math.sqrt(1-y*y);
    return [r*Math.sin(a), y, r*Math.cos(a)];
  }
  function makeArc(tx, block) {
    const a = endpoint(tx.from.toLowerCase()), b = endpoint(tx.to.toLowerCase());
    const seed = fraction(tx.hash, 717);
    const dot = Math.min(1, Math.max(-1, a[0]*b[0]+a[1]*b[1]+a[2]*b[2]));
    const angle = Math.acos(dot), sin = Math.sin(angle), points = [];
    // Draw the short great-circle route raised above the surface. Self calls
    // and antipodal endpoints use a small loop or a perpendicular tangent.
    const side = Math.hypot(a[0],a[2]) || 1;
    const tangent = sin > .0001 ? b.map((v,i) => (v-a[i]*dot)/sin) : [a[2]/side,0,-a[0]/side];
    for (let i = 0; i <= 32; i++) {
      const t = i/32, u = angle > .0001 ? angle*t : .15*Math.sin(tau*t);
      const h = 1 + (.055 + (.1 + seed*.19)*Math.min(1,angle/2))*Math.sin(Math.PI*t);
      points.push(a.map((v,k) => h*(Math.cos(u)*v + Math.sin(u)*tangent[k])));
    }
    return { tx, block, seed, kind:kind(tx), points, screen:new Float32Array(points.length*3) };
  }
  function collect() {
    const next = [], previous = new Map(all.map(a=>[a.tx.hash,a]));
    for (const block of feed.blocks) {
      for (const tx of block.txs || []) {
        if (!validAddress(tx.from) || !tx.hash || (tx.to && !validAddress(tx.to)) || Number(tx.gas_used) === 0) continue;
        const old = previous.get(tx.hash);
        next.push(old && old.block.number === block.number && old.tx.status === tx.status ? old :
          tx.to ? makeArc(tx,block) : { tx, block, kind:kind(tx) });
        if (next.length === limit) return next;
      }
    }
    return next;
  }
  function updateState() {
    const labels = { demo:"Demo snapshot", live:"Live", stale:"Stale feed", paused:"Feed paused", offline:"Offline" };
    const badge = el("np-state");
    badge.textContent = paused ? (phase === "demo" ? "Demo paused" : "Paused") : reading ? "On hold" : labels[phase] || "Connecting";
    badge.dataset.phase = paused || reading ? "paused" : phase;
    badge.title = reading ? "Updates resume when you leave the transaction list or block chart" : "";
    hold.setAttribute("aria-pressed", String(!!paused));
    hold.title = hold.ariaLabel = (paused ? "Resume" : "Pause") + " visualization";
    hold.innerHTML = icon(paused ? "play" : "pause") + "<span>" + (paused ? "Resume" : "Pause") + "</span>";
  }
  function renderFeed() {
    const {blocks, stats} = feed;
    all = collect();
    el("np-head").textContent = blocks.length ? "#" + fmtInt(blocks[0].number) : "—";
    el("np-rate").textContent = stats.window_s ? fmtTps(stats.tps_x10) : "—";
    el("np-gas").textContent = stats.window_s ? compact.format(stats.gas_per_s) : "—";
    el("np-period").textContent = stats.window_s ?  "Observed over " + fmtInt(stats.window_blocks) + " blocks" : "Collecting rates…";
    el("np-window").textContent = "TXs per block · " + blocks.length + " blocks";
    const peak = Math.max(1,...blocks.map(b=>b.tx_count));
    const focused = strip.contains(document.activeElement) && document.activeElement.dataset.block;
    strip.innerHTML = blocks.slice().reverse().map(b =>
      '<button type="button" data-block="'+b.number+'" aria-label="Inspect block '+b.number+', '+b.tx_count+' transactions" style="--level:'+Math.max(3,100*b.tx_count/peak)+'%"><i></i></button>').join("");
    if (focused) (strip.querySelector('[data-block="'+focused+'"]') || strip.firstElementChild)?.focus({preventScroll:true});
    renderKinds();
    renderRows();
  }
  function renderKinds() {
    const root = el("np-kinds");
    if (!root.children.length) {
      root.innerHTML = ["all", ...Object.keys(names)].map(k =>
        '<button type="button" data-kind="'+k+'" style="--tone:'+(colors[k]||"#fff")+'"><i></i>'+(names[k]||"All sampled")+'<b></b></button>').join("");
    }
    for (const btn of root.children) {
      const k = btn.dataset.kind, n = k === "all" ? all.length : all.filter(a=>a.kind===k).length;
      btn.setAttribute("aria-pressed", String(k === filter));
      btn.querySelector("b").textContent = n;
    }
  }
  function renderRows() {
    hover = null;
    shown = all.filter(a=>filter === "all" || a.kind === filter);
    el("np-count").textContent = shown.length;
    el("np-empty").hidden = shown.some(a=>a.points);
    el("np-empty").textContent = shown.length ? "Deployments have no destination address" : all.length ? "No matching transactions" : "Waiting for transactions…";
    el("np-legend").textContent = shown.filter(a=>a.points).length + " paths · Sender to destination · ";
    const newest = document.createElement("span");
    newest.textContent = "Latest block";
    el("np-legend").append(newest);
    const counts = new Map();
    for (const a of shown) {
      const pair = a.tx.from + "/" + a.tx.to;
      counts.set(pair, 1 + (counts.get(pair) || 0));
    }
    for (const a of shown) a.weight = 1 / Math.pow(counts.get(a.tx.from + "/" + a.tx.to), .67);
    const focus = list.contains(document.activeElement) ? document.activeElement.dataset.row : null;
    el("np-tip").textContent = "Select to inspect · Up to " + limit + " sampled";
    list.scrollTop = 0;
    list.innerHTML = shown.map(({tx,block,kind},i) =>
      '<button type="button" data-row="'+i+'" style="--tone:'+colors[kind]+'" title="Inspect '+esc(tx.hash)+'"><i></i><span><b>'+esc(method(tx))+'</b><small>'+esc(shortHex(tx.from,6,4))+' → '+esc(tx.to ? shortHex(tx.to,6,4) : "create")+'</small></span><em>'+fmtInt(tx.gas_used)+'<small>gas</small></em></button>'
    ).join("") || '<p>No transactions in this sample</p>';
    if (focus != null) list.querySelector('[data-row="'+focus+'"]')?.focus({preventScroll:true});
    paint();
  }
  function refresh() {
    if (paused || !dialog.open || document.hidden) return;
    // Avoid replacing the button under a pointer or a keyboard user.
    const held = !!feed && (list.matches(":hover, :focus-within") || strip.matches(":hover, :focus-within"));
    if (held !== reading) { reading = held; updateState(); }
    if (held) return;
    const current = read();
    const next = current.feed?.blocks.length ? current.feed : fallback;
    const status = next && next === fallback ? "demo" : current.phase;
    if (phase !== status) { phase = status; updateState(); }
    if (!next || next === feed) return;
    feed = next;
    renderFeed();
  }
  function pause(value) {
    paused = value;
    if (!value) {
      selected = null;
      detail.hidden = true;
      pinnedByClick = false;
      refresh();
    }
    updateState();
    paint();
  }
  function pin(arc) {
    if (!arc) return;
    selected = arc;
    pinnedByClick = pinnedByClick || !paused;
    pause(true);
    const {tx,block} = arc;
    detail.innerHTML = '<header><b>Transaction</b><button type="button" id="np-back" aria-label="Back to transaction flow">'+icon("close")+'</button></header>'+
      '<b class="np-method">'+esc(method(tx))+'</b><code>'+esc(tx.hash)+'</code>'+
      '<dl><dt>From</dt><dd>'+esc(shortHex(tx.from,9,6))+'</dd><dt>To</dt><dd>'+esc(tx.to ? shortHex(tx.to,9,6) : "Deployment")+'</dd>'+
      '<dt>Status</dt><dd>'+esc(tx.status||"Pending")+'</dd><dt>Gas used</dt><dd>'+fmtInt(tx.gas_used)+'</dd></dl>'+
      '<button type="button" id="np-inspect">Inspect block #'+fmtInt(block.number)+icon("diagonal")+'</button>';
    detail.hidden = false;
    el("np-back").onclick = () => {
      selected = null;
      detail.hidden = true;
      if (pinnedByClick) pause(false);
      hold.focus({preventScroll:true});
      paint();
    };
    el("np-inspect").onclick = () => go(block);
    el("np-back").focus({preventScroll:true});
    if (matchMedia("(max-width:760px)").matches) detail.scrollIntoView({block:"nearest"});
  }
  function go(block) {
    if (!block) return;
    dialog.close();
    inspect(block,phase === "demo");
  }
  function atBlock(e) {
    const n = Number(e.target.closest("button")?.dataset.block);
    return feed?.blocks.find(b=>b.number === n);
  }
  strip.onclick = e=>go(atBlock(e));
  strip.onpointerover = strip.onfocusin = e=>{
    const b = atBlock(e);
    if (b) el("np-hover").textContent = "#" + fmtInt(b.number) + " · " + fmtInt(b.tx_count) + " txs";
  };
  strip.onpointerleave = strip.onfocusout = ()=>el("np-hover").textContent = "Select a block to inspect";
  el("np-kinds").onclick = e=>{
    const key = e.target.closest("button")?.dataset.kind;
    if (!key) return;
    filter = key;
    selected = null;
    detail.hidden = true;
    if (pinnedByClick) pause(false);
    renderKinds();
    renderRows();
  };
  list.onpointerover = list.onfocusin = e=>{ hover = shown[e.target.closest("button")?.dataset.row]; paint(); };
  list.onpointerleave = list.onfocusout = ()=>{ hover = null; paint(); };
  list.onclick = e=>pin(shown[e.target.closest("button")?.dataset.row]);
  hold.onclick = ()=>pause(!paused);

  // Orthographic projection. The three components for each sampled point
  // stay in a reusable buffer. The z coordinate controls occlusion.
  const dots = [];
  for (let row = -33; row <= 33; row++) {
    const lat = row*Math.PI/68, n = Math.round(150*Math.cos(lat));
    for (let i = 0; i < n; i++) {
      const a = tau*(i+(row&1)*.5)/n;
      dots.push([Math.sin(a)*Math.cos(lat),Math.sin(lat),Math.cos(a)*Math.cos(lat)]);
    }
  }
  const glow = new Map();
  function light(x,y,r,color) {
    if (!glow.has(color)) {
      const bitmap = document.createElement("canvas");
      bitmap.width = bitmap.height = 80;
      const g = bitmap.getContext("2d"), grad = g.createRadialGradient(40,40,0,40,40,40);
      grad.addColorStop(0, "#ffffff");
      grad.addColorStop(.09, color);
      grad.addColorStop(.27, color+"6b");
      grad.addColorStop(.55, color+"22");
      grad.addColorStop(1, color+"00");
      g.fillStyle = grad;
      g.fillRect(0,0,80,80);
      glow.set(color,bitmap);
    }
    ctx.drawImage(glow.get(color),x-r,y-r,r*2,r*2);
  }
  function resize() {
    const ratio = Math.min(window.devicePixelRatio || 1,2);
    width = canvas.clientWidth;
    height = canvas.clientHeight;
    radius = Math.min(height*.354, width*.351);
    canvas.width = Math.round(width*ratio);
    canvas.height = Math.round(height*ratio);
    ctx.setTransform(ratio,0,0,ratio,0,0);
    paint();
  }
  function paint() {
    if (!dialog.open || !radius || !ctx) return;
    const r = radius, sy = Math.sin(yaw), cy = Math.cos(yaw), sp = Math.sin(pitch), cp = Math.cos(pitch);
    ctx.clearRect(0,0,width,height);
    ctx.save();
    ctx.translate(width/2,height*.483);
    // Faint scale ticks, reference rings, soft atmosphere and a dark core.
    ctx.strokeStyle = "#bab3ff1b";
    ctx.lineWidth = .85;
    ctx.beginPath();
    ctx.arc(0,0,r*1.256,0,tau);
    ctx.stroke();
    ctx.beginPath();
    for (let i = 0; i < 160; i++) {
      const a = tau*i/160, x = Math.sin(a), y = Math.cos(a);
      const rr = r*1.256;
      ctx.moveTo(x*rr,y*rr);
      const len = i%10 ? 2.5 : 8;
      ctx.lineTo(x*(rr+len),y*(rr+len));
    }
    ctx.strokeStyle = "#ccc2ff39";
    ctx.stroke();
    const bg = ctx.createRadialGradient(0,0,0,0,0,r*1.34);
    for (const [t,c] of [[0,"#0d0d1d"],[.55,"#131329"],[.687,"#201d42"],[.742,"#3b336d"],[.747,"#9370ff66"],[.78,"#714eff36"],[.88,"#6946ff0a"],[1,"#6849ff00"]]) bg.addColorStop(t,c);
    ctx.fillStyle = bg;
    ctx.fillRect(-r*1.35,-r*1.35,r*2.7,r*2.7);
    ctx.beginPath();
    ctx.arc(0,0,r,0,tau);
    ctx.strokeStyle = "#bdadff91";
    ctx.stroke();
    ctx.fillStyle = "#afa6ff";
    const size = Math.max(.78,r/180);
    for (const [x,y,z] of dots) {
      const zz = cy*z-sy*x, nz = sp*y + cp*zz;
      if (nz < 0) continue;
      ctx.globalAlpha = .15 + .57*(1-nz);
      ctx.fillRect(r*(cy*x+sy*z),r*(cp*y-sp*zz),size,size);
    }
    ctx.globalAlpha = 1;
    const active = selected || hover;
    const moving = !motion.matches;
    const paths = [], lit = new Set();
    // Group adjacent segments front/back. Keep back arcs visible but subdued.
    ctx.globalCompositeOperation = "lighter";
    for (let j = shown.length-1; j>=0; j--) {
      const arc = shown[j];
      if (!arc.points) continue;
      const p = arc.screen;
      for (let k = 0; k < arc.points.length; k++) {
        const [x,y,z] = arc.points[k], zz = cy*z-sy*x;
        p[k*3] = (cy*x+sy*z)*r;
        p[k*3+1] = (cp*y-sp*zz)*r;
        p[k*3+2] = sp*y+cp*zz;
      }
      const hot = arc === active, dim = active && !hot;
      const color = hot ? "#e0fcff" : arc.block.number === feed.blocks[0].number ? "#ff4465" : colors[arc.kind];
      const alpha = hot ? 1 : (dim ? .08 : .91) * arc.weight;
      paths.push({p, color, alpha, hot, seed:arc.seed});
      ctx.lineWidth = hot ? 2.4 : j<10 ? 1.35 : .92;
      ctx.strokeStyle = color;
      let back = false;
      ctx.beginPath();
      ctx.moveTo(p[0],p[1]);
      for (let k=3;k<p.length;k+=3) {
        const behind = p[k+2] < 0 && p[k]**2+p[k+1]**2 < r*r;
        if (behind !== back) {
          ctx.globalAlpha = alpha * (back && !hot ? .11 : .5);
          ctx.stroke();
          ctx.beginPath();
          ctx.moveTo(p[k-3],p[k-2]);
          back = behind;
        }
        ctx.lineTo(p[k],p[k+1]);
      }
      ctx.globalAlpha = alpha * (back && !hot ? .11 : .5);
      ctx.stroke();
    }
    // Traveling markers encode direction, never frequency or network latency.
    for (const {p,color,alpha,hot,seed} of paths) {
      for (const k of [0, p.length-3]) {
        if (!hot && p[k+2] < -.04) continue;
        const id = Math.round(p[k])*4096 + Math.round(p[k+1]);
        if (!hot && lit.has(id)) continue;
        lit.add(id);
        ctx.globalAlpha = hot ? 1 : active ? .16 : .8;
        light(p[k],p[k+1],hot ? 18 : 10,color);
      }
      const u = ((seed+(moving ? time*(.28+seed*.19) : 0))%1)*32;
      const k = Math.floor(u)*3, f = u%1;
      const x = p[k]+f*(p[k+3]-p[k]), y = p[k+1]+f*(p[k+4]-p[k+1]);
      if (!hot && p[k+2]<0 && x*x+y*y < r*r) continue;
      ctx.globalAlpha = Math.pow(alpha,.8);
      ctx.lineWidth = hot ? 2.8 : 1.6;
      ctx.beginPath();
      ctx.moveTo(p[Math.max(0,k-3)],p[Math.max(0,k-3)+1]);
      ctx.lineTo(p[k],p[k+1]);
      ctx.lineTo(x,y);
      ctx.strokeStyle = color;
      ctx.stroke();
      light(x,y,hot ? 24 : 12,color);
    }
    ctx.restore();
  }
  function animate(now) {
    if (!dialog.open) return;
    if (!paused && !motion.matches && !document.hidden && now-lastTime >= 30) {
      const dt = Math.min(.1, (now-lastTime)/1000);
      time += dt;
      if (!drag) yaw += dt*.09;
      lastTime = now;
      paint();
    }
    frame = requestAnimationFrame(animate);
  }
  function rotate(dx,dy) {
    yaw += dx;
    pitch = Math.max(-1.5, Math.min(1.5,pitch-dy));
    paint();
  }
  canvas.onkeydown = e=>{
    const step = {ArrowLeft:[-.17,0], ArrowRight:[.17,0], ArrowUp:[0,-.17], ArrowDown:[0,.17]}[e.key];
    if (step) { e.preventDefault(); rotate(...step); }
  };
  canvas.onpointerdown = e=>{
    if (e.button !== 0) return;
    drag = {x:e.clientX,y:e.clientY,dist:0};
    canvas.setPointerCapture(e.pointerId);
  };
  canvas.onpointermove = e=>{
    if (!drag) return;
    const dx = e.clientX-drag.x, dy = e.clientY-drag.y;
    drag = {x:e.clientX,y:e.clientY,dist:drag.dist+Math.hypot(dx,dy)};
    rotate(dx/radius,dy/radius);
  };
  canvas.onpointerup = e=>{
    if (drag && drag.dist < 5) {
      const rect = canvas.getBoundingClientRect();
      const x = e.clientX-rect.left-width/2, y = e.clientY-rect.top-height*.483;
      let nearest, best = 13**2;
      for (const a of shown) {
        if (!a.screen) continue;
        for (let i=0;i<a.screen.length;i+=3) {
          const d = (a.screen[i]-x)**2+(a.screen[i+1]-y)**2;
          if (d<best) { best = d; nearest = a; }
        }
      }
      if (nearest) pin(nearest);
    }
    drag = null;
  };
  canvas.onlostpointercapture = ()=>{ drag = null; };
  const observer = new ResizeObserver(resize);
  const screenButton = el("np-screen");
  screenButton.hidden = !document.fullscreenEnabled;
  screenButton.onclick = async ()=>{
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
        enteredFullscreen = true;
      } else await document.exitFullscreen();
    } catch { screenButton.hidden = true; }
  };
  function screenLabel() {
    screenButton.ariaLabel = screenButton.title = document.fullscreenElement ? "Exit fullscreen" : "Enter fullscreen";
  }
  document.addEventListener("fullscreenchange",screenLabel);
  el("np-close").onclick = ()=>dialog.close();
  dialog.onclose = ()=>{
    cancelAnimationFrame(frame);
    clearInterval(polling);
    observer.disconnect();
    if (enteredFullscreen && document.fullscreenElement) document.exitFullscreen().catch(()=>{});
    feed = phase = selected = hover = drag = null;
    shown = all = [];
  };
  function open() {
    dialog.showModal();
    dialog.scrollTop = 0;
    filter = "all";
    pinnedByClick = paused = reading = enteredFullscreen = false;
    detail.hidden = true;
    observer.observe(canvas);
    lastTime = performance.now();
    screenLabel();
    if (!read().feed?.blocks.length && !fallback) {
      snapshot().then(f=>{ fallback = f; refresh(); }).catch(()=>{ el("np-empty").textContent = "No feed available"; });
    }
    for (const n of ['np-head','np-rate','np-gas','np-period','np-window']) el(n).textContent = '—';
    strip.replaceChildren();
    renderKinds();
    renderRows();
    updateState();
    refresh();
    frame = requestAnimationFrame(animate);
    polling = setInterval(refresh,350);
  }
  el("pulse-open").onclick = el("ov-pulse").onclick = open;
};
