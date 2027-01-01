// Local comparison and export of completed Bloodwork reports. No storage or network access.
(function (root) {
  "use strict";
  const weights = { bleed: 15, warn: 5, info: 1 };
  const limits = "Bloodwork checks compatibility using heuristics. The score cannot establish contract security. Review findings and obtain an independent audit.";
  const auditUrl = "https://github.com/monad-developers/ultrafuzz";

  function deductions(counts) {
    return Object.entries(weights).filter(([key]) => counts[key] > 0)
      .map(([key, cost]) => `${counts[key] * cost} (${counts[key]} ${key})`);
  }

  // Whitelist report fields. Never serialize source inputs, RPC configuration or server file paths.
  function snapshot(view, req, number) {
    const meta = view.meta || {};
    const target = view.mode === "address" ? req.address : view.mode === "tx" ? req.tx : null;
    return {
      format: "monocyte-bloodwork-v1", scan: number, capturedAt: new Date().toISOString(),
      mode: view.mode, spec: view.spec, engine: view.engine, target,
      network: view.mode === "code" ? null : req.rpc ? "Custom RPC" : "Monad Mainnet",
      score: view.score, weights, verdict: view.verdict.label, counts: view.counts, stats: view.stats,
      replay: view.mode === "tx" ? {
        match: meta.replay_match ?? null, gasUsed: meta.gas_used ?? null, receiptGas: meta.receipt_gas_used ?? null
      } : null,
      findings: view.findings.map(({ id, severity, title, detail, evidence, fix }) => ({ id, severity, title, detail, evidence, fix })),
      scope: limits, reviewResource: auditUrl
    };
  }

  function compare(base, current) {
    // Evaluate all instances of a rule together, including evidence changes and duplicate findings.
    function rules(scan) {
      const index = new Map();
      for (const f of scan.findings) {
        if (!index.has(f.id)) index.set(f.id, []);
        index.get(f.id).push(JSON.stringify([f.severity, f.evidence, f.detail]));
      }
      for (const [id, items] of index) index.set(id, items.sort().join("\n"));
      return index;
    }
    const a = rules(base), b = rules(current);
    const changedContext = ["spec", "mode", "network"].filter(k => base[k] !== current[k]);
    return {
      baseline: { scan: base.scan, capturedAt: base.capturedAt, target: base.target, mode: base.mode, spec: base.spec,
        network: base.network, bytes: base.stats.bytes, score: base.score, verdict: base.verdict, counts: base.counts },
      changedContext, points: current.score - base.score, bytes: current.stats.bytes - base.stats.bytes,
      added: [...b.keys()].filter(id => !a.has(id)),
      absent: [...a.keys()].filter(id => !b.has(id)),
      changed: [...b.keys()].filter(id => a.has(id) && a.get(id) !== b.get(id)),
      unchanged: [...b.keys()].filter(id => a.get(id) === b.get(id))
    };
  }

  function scoreMath(report) {
    const costs = deductions(report.counts);
    if (!costs.length) return "100 points · No deductions";
    const points = Object.keys(weights).reduce((n, k) => n - report.counts[k] * weights[k], 100);
    if (Math.max(0, points) !== report.score) return "Scoring details unavailable for this report";
    return "100 − " + costs.join(" − ") + (points < 0 ? " · Minimum 0" : " = " + report.score);
  }

  function markdown(r) {
    const lines = ["# Monocyte · Bloodwork", "", `**${r.score}/100 · ${r.verdict}**`, "", scoreMath(r), "",
      `- Scan ${r.scan} · ${r.capturedAt}`, `- ${r.mode} · ${r.spec} · ${r.engine}`,
      `- ${r.stats.bytes} bytes · ${r.stats.opcodes} opcodes · ${r.stats.static_pages} static storage pages`];
    if (r.target) lines.push(`- ${r.network} · \`${r.target}\``);
    if (r.replay) lines.push(`- Receipt match · ${r.replay.match ?? "unavailable"}`,
      `- Replay gas · ${r.replay.gasUsed ?? "unavailable"} · Receipt gas · ${r.replay.receiptGas ?? "unavailable"}`);
    lines.push("", r.scope, "", `[Ultrafuzz · automated review](${auditUrl})`);
    if (r.comparison) {
      const d = r.comparison, b = d.baseline;
      lines.push("", `## Compared with scan ${b.scan}`, "", `${b.mode} · ${b.spec} · ${b.capturedAt}`,
        `${b.verdict} → ${r.verdict} · ${b.score} → ${r.score} points · ${b.bytes} → ${r.stats.bytes} bytes`);
      if (b.target) lines.push(`Baseline · \`${b.target}\``);
      if (d.changedContext.length) lines.push(`Different ${d.changedContext.join(", ")}. Compare with care.`);
      for (const kind of ["added", "absent", "changed", "unchanged"]) {
        lines.push(`- ${kind} · ${d[kind].join(", ") || "none"}`);
      }
    }
    lines.push("", `## Findings (${r.findings.length})`);
    for (const f of r.findings) {
      lines.push("", `### ${f.severity.toUpperCase()} · ${f.title}`, "", `\`${f.id}\``, "", f.detail);
      if (f.evidence) lines.push("", "**Evidence**", "", ...f.evidence.split("\n").map(line => "    " + line));
      if (f.fix) lines.push("", "**Suggested change**", "", f.fix);
    }
    return lines.join("\n") + "\n";
  }

  function create({ esc, toast }) {
    const el = id => document.getElementById(id);
    const panel = el("bw-result");
    const comparison = el("bw-comparison");
    let baseline = null, current = null, sequence = 0;
    const delta = n => n > 0 ? "+" + n : String(n);
    const label = r => `Scan ${r.scan} · ${r.spec} · ` + (r.target ? r.target.slice(0,8) + "…" + r.target.slice(-5) : r.stats.bytes + " bytes");
    function updateBaseline() {
      const pin = el("bw-pin");
      if (pin) {
        pin.textContent = !baseline ? "Pin baseline" : baseline === current ? "Pinned" : "Replace baseline";
        pin.disabled = baseline === current;
      }
      comparison.hidden = !baseline;
      if (!baseline) { comparison.replaceChildren(); return; }
      const d = current && current !== baseline ? compare(baseline, current) : null;
      const stats = d ? `<span class="bw-deltas">${baseline.verdict === current.verdict ? "" : `<strong>${esc(baseline.verdict)} → ${esc(current.verdict)}</strong>`}<b>${baseline.score} → ${current.score}</b>
        <span>${delta(d.points)} pt${Math.abs(d.points) === 1 ? "" : "s"}</span><span>${delta(d.bytes)} byte${Math.abs(d.bytes) === 1 ? "" : "s"}</span></span>` : "";
      const diffs = d ? ["added","absent","changed","unchanged"].map(key =>
        `<div><b>${d[key].length} ${key}</b><span>${d[key].map(esc).join(" · ") || "—"}</span></div>`).join("") : "";
      comparison.innerHTML = `<div class="bw-baseline">
        <div><strong>Baseline</strong> <span>${esc(label(baseline))}</span></div>
        ${stats || `<span class="bw-pin-help">${baseline.score}/100 · Run another scan to compare in this tab.</span>`}
        <button class="btn btn-sm btn-ghost" type="button" id="bw-unpin">Unpin</button>
      </div>` + (d ? `<details class="bw-changes"><summary>Rule changes · ${d.added.length} new · ${d.absent.length} absent · ${d.changed.length} changed</summary>
        <div class="bw-diff-grid">${diffs}</div><p>Absent means the rule did not match this scan. Confirm any fix separately.</p></details>
        ${d.changedContext.length ? `<p class="bw-compare-note">Different ${esc(d.changedContext.join(", "))} values can affect the comparison.</p>` : ""}` : "");
    }
    comparison.addEventListener("click", event => {
      if (!event.target.closest("#bw-unpin")) return;
      baseline = null;
      updateBaseline();
      (el("bw-pin") || el("bw-input")).focus();
    });

    function download(format) {
      if (!current || !["md","json"].includes(format)) return;
      const report = { ...current };
      if (baseline && baseline !== current) report.comparison = compare(baseline,current);
      const json = format === "json";
      const text = json ? JSON.stringify(report, null, 2) + "\n" : markdown(report);
      const file = new Blob([text], { type: (json ? "application/json" : "text/markdown") + ";charset=utf-8" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(file);
      a.download = `bloodwork-${report.mode}-${report.capturedAt.replace(/[:.]/g, "-")}.${format}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 30000);
    }
    panel.addEventListener("change", event => {
      if (event.target.id !== "bw-export") return;
      download(event.target.value);
      event.target.selectedIndex = 0;
    });
    panel.addEventListener("click", event => {
      if (!current) return;
      const btn = event.target.closest("button");
      if (!btn) return;
      if (btn.id === "bw-pin") {
        baseline = current;
        updateBaseline();
        toast("Baseline pinned in this tab");
      }
      if (btn.dataset.bwFilter) {
        const key = btn.dataset.bwFilter;
        for (const item of panel.querySelectorAll("[data-bw-filter]")) item.setAttribute("aria-pressed", String(item === btn));
        for (const group of panel.querySelectorAll(".bw-group")) group.hidden = key !== "all" && group.dataset.group !== key;
      }
      if (btn.id === "bw-compact") {
        const compact = btn.getAttribute("aria-pressed") !== "true";
        btn.setAttribute("aria-pressed",String(compact));
        btn.textContent = compact ? "Show details" : "Compact view";
        for (const toggle of panel.querySelectorAll(".bw-case-toggle")) expand(toggle, !compact);
      }
      if (btn.classList.contains("bw-case-toggle")) expand(btn, btn.getAttribute("aria-expanded") === "false");
    });
    function expand(toggle, open) {
      toggle.setAttribute("aria-expanded",String(open));
      for (const node of toggle.closest(".bw-case").querySelectorAll(".bw-case-detail,.bw-evidence,.bw-fix")) node.hidden = !open;
    }

    return {
      show(view, req) {
        current = snapshot(view,req,++sequence);
        updateBaseline();
      },
      clear() {
        current = null;
        updateBaseline();
      }
    };
  }

  const api = { snapshot, compare, scoreMath, markdown, create };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.MonocyteReview = api;
})(globalThis);
