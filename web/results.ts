// Results: run history, and one run's leaderboard, charts and every answer. Updates live while a run is going.
import type { Item, ModelSummary, Result, RunDetail, RunMeta } from "../src/types.ts";
import { summarize } from "../src/bench.ts";
import { $, $$, api, busy, esc, fmtCost, fmtDate, fmtMs, fmtPct, icon, kindBadge, toast } from "./ui.ts";

const statusBadge = (s: RunMeta["status"]) =>
  s === "running" ? `<span class="badge run">Running</span>` : s === "done" ? `<span class="badge ok">${icon("check")}Done</span>`
    : s === "stopped" ? `<span class="badge warn">Stopped</span>` : `<span class="badge bad">${icon("alert")}Failed</span>`;

// ── history
export async function renderList(main: HTMLElement) {
  const runs = await api<RunMeta[]>("runs");
  main.innerHTML = `
  <div class="page-head"><div><h1>Results</h1><p>Every run is saved in <code>data/runs/</code>, so you can come back to it later.</p></div>
    <a class="btn primary" href="#/run">${icon("play")}New run</a></div>
  <section class="card">${runs.length ? `<div class="table-wrap"><table>
    <thead><tr><th>When</th><th>Dataset</th><th>Models</th><th>Status</th><th class="r"><span class="sr">Open</span></th></tr></thead>
    <tbody>${runs.map(r => `<tr>
      <td class="num">${esc(fmtDate(r.started))}</td>
      <td class="mono">${esc(r.dataset)} <span class="muted">· ${r.total}</span></td>
      <td>${r.models.map(m => esc(m.name)).join(", ")}</td>
      <td>${statusBadge(r.status)}</td>
      <td class="r"><a class="btn sm" href="#/runs/${esc(r.id)}">Open${icon("chevron")}</a></td></tr>`).join("")}</tbody></table></div>`
    : `<div class="empty">${icon("target")}<p>No runs yet.</p><a class="btn primary" href="#/run">${icon("play")}Start your first run</a></div>`}</section>`;
}

// ── one run
let d: RunDetail;
let sortKey: keyof ModelSummary = "accuracy";
let sortDir: 1 | -1 = -1;
let metric: "accuracy" | "p50" | "p95" | "costPerCorrect" = "accuracy";
let filter: "all" | "disagree" | "wrong" | "errors" = "all";
let query = "";

export async function render(main: HTMLElement, id: string) {
  d = await api<RunDetail>(`runs/${id}`);
  filter = "all"; query = "";
  main.innerHTML = `<div id="head"></div><div class="stack"><div id="live" class="stack"></div>
    <section class="card" aria-labelledby="h-ans">
      <div class="card-head"><h2 id="h-ans">Every answer</h2><span class="spacer"></span>
        <div class="filters">
          <div class="seg" role="radiogroup" aria-label="Show">
            ${([["all", "All"], ["disagree", "Models disagree"], ["wrong", "Any wrong"], ["errors", "Errors"]] as const).map(([v, l]) =>
              `<label><input type="radio" name="flt" value="${v}" ${v === filter ? "checked" : ""}><span>${l}</span></label>`).join("")}
          </div>
          <label class="search"><span class="sr">Search questions</span>${icon("search")}<input type="search" id="q" placeholder="Search text or answer" autocomplete="off"></label>
        </div></div>
      <div id="matrix"></div>
    </section></div>`;
  drawHead(); drawLive(); drawMatrix();
  for (const r of $$<HTMLInputElement>('input[name="flt"]')) r.addEventListener("change", () => { filter = r.value as typeof filter; drawMatrix(); });
  $<HTMLInputElement>("#q").addEventListener("input", e => { query = (e.target as HTMLInputElement).value.trim().toLowerCase(); drawMatrix(); });

  if (d.meta.status !== "running") return;
  // live: redraw at most ~4 times a second, the answers table less often
  const es = new EventSource(`/api/runs/${encodeURIComponent(id)}/events`);
  let queued = false, lastMatrix = 0;
  const flush = () => {
    queued = false;
    d.summary = summarize(d.meta, d.results);
    drawLive();
    if (performance.now() - lastMatrix > 1500 || d.meta.status !== "running") { drawMatrix(); lastMatrix = performance.now(); }
  };
  es.onmessage = ev => {
    const e = JSON.parse(ev.data);
    if (e.type === "result") d.results.push(e.result as Result);
    if (e.type === "status") {
      d.meta = e.meta; es.close(); drawHead();
      toast(d.meta.status === "done" ? "Run finished" : d.meta.status === "stopped" ? "Run stopped" : `Run failed: ${d.meta.error ?? ""}`, d.meta.status === "failed" ? "err" : "ok");
    }
    if (!queued) { queued = true; setTimeout(flush, 250); }
  };
  es.onerror = () => { if (d.meta.status === "running") setTimeout(() => es.readyState === EventSource.CLOSED && render(main, id), 2000); };
  return () => es.close();
}

function drawHead() {
  const m = d.meta;
  $("#head").innerHTML = `<div class="page-head">
    <div><div class="row" style="margin-bottom:6px"><a href="#/runs" class="muted" style="font-size:13px;text-decoration:none">Results</a><span class="muted" aria-hidden="true">/</span>${statusBadge(m.status)}</div>
      <h1><span class="mono">${esc(m.dataset)}</span></h1>
      <p>${m.total} questions · ${m.models.length} models · ${esc(fmtDate(m.started))}${m.error ? ` · ${esc(m.error)}` : ""}</p></div>
    <div class="row">
      ${m.status === "running" ? `<button class="btn danger" id="stop" type="button">${icon("stop")}Stop</button>` : `<a class="btn" href="#/run">${icon("refresh")}Run again</a>`}
      <button class="btn" id="md" type="button">${icon("copy")}Copy as Markdown</button>
      <button class="btn ghost icon-only" id="dl" type="button" aria-label="Download results as JSON" title="Download results as JSON">${icon("download")}</button>
    </div></div>`;
  $("#stop")?.addEventListener("click", e => busy(e.currentTarget as HTMLButtonElement, () => api(`runs/${d.meta.id}/stop`, { body: {} })));
  $("#md").addEventListener("click", () => navigator.clipboard.writeText(markdown()).then(() => toast("Leaderboard copied as Markdown"), () => toast("Couldn't access the clipboard", "err")));
  $("#dl").addEventListener("click", () => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([JSON.stringify(d, null, 2)], { type: "application/json" }));
    a.download = `decision-arena-${d.meta.id}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });
}

function drawLive() {
  const s = d.summary;
  const running = d.meta.status === "running";
  const anyDone = s.some(x => x.done > 0);
  $("#live").innerHTML = `
    ${running || s.some(x => x.done < x.items) ? progress() : ""}
    ${anyDone ? verdicts() : ""}
    ${anyDone ? `<div class="chart-grid">
      <section class="card" aria-labelledby="h-sc"><div class="card-head"><h2 id="h-sc">Accuracy vs speed</h2><span class="spacer"></span>${legend()}</div>
        <div class="card-body">${scatter()}</div></section>
      <section class="card" aria-labelledby="h-cmp"><div class="card-head"><h2 id="h-cmp">Compare</h2>
        <div class="seg metric-tabs" role="radiogroup" aria-label="Metric">
          ${([["accuracy", "Accuracy"], ["p50", "Median"], ["p95", "p95"], ["costPerCorrect", "Cost"]] as const).map(([v, l]) =>
            `<label><input type="radio" name="metric" value="${v}" ${v === metric ? "checked" : ""}><span>${l}</span></label>`).join("")}
        </div></div><div class="card-body">${hbars()}</div></section>
    </div>
    <section class="card" aria-labelledby="h-lb"><div class="card-head"><h2 id="h-lb">Leaderboard</h2><p>Errors count as wrong answers. Latency is measured from this computer, network included.</p></div>${leaderboard()}</section>`
    : `<section class="card"><div class="empty">${icon("clock")}<p>Waiting for the first answers…</p></div></section>`}`;
  for (const r of $$<HTMLInputElement>('input[name="metric"]')) r.addEventListener("change", () => { metric = r.value as typeof metric; drawLive(); $<HTMLInputElement>(`input[name="metric"][value="${metric}"]`).focus(); });
  for (const b of $$<HTMLButtonElement>("button.sorter")) b.addEventListener("click", () => {
    const k = b.dataset.key as keyof ModelSummary;
    sortDir = sortKey === k ? (sortDir === 1 ? -1 : 1) : (k === "accuracy" || k === "correct" ? -1 : 1);
    sortKey = k; drawLive(); $<HTMLButtonElement>(`button.sorter[data-key="${k}"]`).focus();
  });
}

function progress() {
  return `<section class="card" aria-labelledby="h-pr"><div class="card-head"><h2 id="h-pr">Progress</h2></div>
    <div class="card-body progress" role="list">${d.summary.map(x => {
      const pct = (n: number) => `${(n / Math.max(1, x.items)) * 100}%`;
      const wrong = x.done - x.correct - x.errors;
      return `<div class="lane" role="listitem">
        <div class="model-cell"><b>${esc(x.name)}</b><small>${esc(x.provider)}</small></div>
        <div class="bar" role="progressbar" aria-label="${esc(x.name)}" aria-valuemin="0" aria-valuemax="${x.items}" aria-valuenow="${x.done}">
          <i class="c" style="width:${pct(x.correct)}"></i><i class="w" style="width:${pct(wrong)}"></i><i class="e" style="width:${pct(x.errors)}"></i></div>
        <div class="stats">${x.done}/${x.items} · ${x.correct} ✓${x.errors ? ` · ${x.errors} err` : ""}</div></div>`;
    }).join("")}</div></section>`;
}

/** The single cost unit all models share, or null when cost can't be compared. */
function sharedUnit(): string | null {
  const units = new Set(d.summary.filter(x => x.done).map(x => x.costUnit));
  return units.size === 1 ? [...units][0] : null;
}

function verdicts() {
  const s = d.summary.filter(x => x.done > 0);
  const best = <K extends keyof ModelSummary>(k: K, lower: boolean) => {
    const v = s.filter(x => x[k] != null).sort((a, b) => ((a[k] as number) - (b[k] as number)) * (lower ? 1 : -1));
    return [v[0], v[1]] as const;
  };
  const card = (ic: string, label: string, w: ModelSummary | undefined, val: string, delta: string) => `<section class="card verdict">
    <div class="label">${icon(ic)}${label}</div>
    ${w ? `<div class="who">${esc(w.name)} ${kindBadge(w.kind)}</div><div class="val">${val}</div><div class="delta">${delta}</div>`
        : `<div class="who muted">Not available</div><div class="delta">${delta}</div>`}</section>`;
  const [a1, a2] = best("accuracy", false);
  const [f1, f2] = best("p50", true);
  const unit = sharedUnit();
  const [c1, c2] = unit ? best("costPerCorrect", true) : [undefined, undefined];
  const times = (lo: number, hi: number) => (lo > 0 ? `${(hi / lo).toFixed(hi / lo >= 10 ? 0 : 1)}×` : "∞×");
  return `<div class="verdicts">
    ${card("target", "Most accurate", a1, fmtPct(a1?.accuracy), !a2 ? "Only one model" : a1.accuracy === a2.accuracy ? `Tied with ${esc(a2.name)}` : `<b>+${((a1.accuracy - a2.accuracy) * 100).toFixed(1)} pts</b> over ${esc(a2.name)}`)}
    ${card("clock", "Fastest (median)", f1, fmtMs(f1?.p50), f2 && f1.p50 && f2.p50 ? `<b>${times(f1.p50, f2.p50)} faster</b> than ${esc(f2.name)}` : "Only one model")}
    ${card("coins", "Cheapest per correct answer", c1, fmtCost(c1?.costPerCorrect, c1?.costUnit), c1 && c2 && c2.costPerCorrect ? `<b>${times(c1.costPerCorrect!, c2.costPerCorrect)} cheaper</b> than ${esc(c2.name)}`
      : unit === null ? "Models report cost in different currencies, or not at all. Set prices on the Models page." : "Only one model")}
  </div>`;
}

const legend = () => `<div class="legend"><span><span class="mark" style="background:var(--decision);clip-path:polygon(50% 0,100% 50%,50% 100%,0 50%)"></span>Decision model</span>
  <span><span class="mark" style="background:var(--llm);border-radius:50%"></span>LLM</span></div>`;

function scatter() {
  const pts = d.summary.filter(x => x.p50 != null);
  if (!pts.length) return `<div class="empty"><p>No successful answers yet.</p></div>`;
  const W = 620, H = 340, L = 52, R = 24, T = 20, B = 46;
  const lo = Math.min(...pts.map(p => p.p50!)), hi = Math.max(...pts.map(p => p.p50!));
  const x0 = Math.log10(Math.max(1, lo / 1.8)), x1 = Math.log10(hi * 1.8);
  const x = (ms: number) => L + ((Math.log10(ms) - x0) / (x1 - x0 || 1)) * (W - L - R);
  const y = (acc: number) => T + (1 - acc) * (H - T - B);
  const ticks = [1, 2, 5].flatMap(m => [1, 10, 100, 1000, 10000, 100000].map(p => m * p)).sort((a, b) => a - b).filter(t => Math.log10(t) >= x0 && Math.log10(t) <= x1);
  const tickLabel = (t: number) => (t >= 1000 ? `${t / 1000}s` : `${t}ms`);
  // nudge labels apart so close points stay readable
  const placed = pts.map(p => ({ p, cx: x(p.p50!), cy: y(p.accuracy), ly: y(p.accuracy) + 4 })).sort((a, b) => a.cy - b.cy);
  for (let i = 1; i < placed.length; i++) if (Math.abs(placed[i].ly - placed[i - 1].ly) < 16 && Math.abs(placed[i].cx - placed[i - 1].cx) < 160) placed[i].ly = placed[i - 1].ly + 16;
  const summary = pts.map(p => `${p.name}: ${fmtPct(p.accuracy)}, ${fmtMs(p.p50)}`).join("; ");
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Accuracy against median latency. ${esc(summary)}">
    <rect class="zone" x="${L}" y="${T}" width="${(W - L - R) / 2}" height="${(H - T - B) / 2}" rx="4"/>
    <text class="zone-label" x="${L + 10}" y="${T + 18}">FASTER + MORE ACCURATE</text>
    <g class="grid">${[0, .25, .5, .75, 1].map(v => `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/>`).join("")}
      ${ticks.map(t => `<line x1="${x(t)}" x2="${x(t)}" y1="${T}" y2="${H - B}" stroke-dasharray="2 4"/>`).join("")}</g>
    <g class="axis">${[0, .25, .5, .75, 1].map(v => `<text x="${L - 8}" y="${y(v) + 4}" text-anchor="end">${v * 100}%</text>`).join("")}
      ${ticks.map(t => `<text x="${x(t)}" y="${H - B + 18}" text-anchor="middle">${tickLabel(t)}</text>`).join("")}</g>
    <text class="axis-label" x="${(L + W - R) / 2}" y="${H - 6}" text-anchor="middle">Median latency (log scale) →</text>
    <text class="axis-label" transform="translate(14 ${(T + H - B) / 2}) rotate(-90)" text-anchor="middle">Accuracy →</text>
    ${placed.map(({ p, cx, cy, ly }) => {
      const right = cx > W - 170;
      const shape = p.kind === "decision"
        ? `<path class="pt kind-decision" d="M${cx} ${cy - 9}L${cx + 9} ${cy}L${cx} ${cy + 9}L${cx - 9} ${cy}Z"/>`
        : `<circle class="pt kind-chat" cx="${cx}" cy="${cy}" r="7.5"/>`;
      return `<g><title>${esc(p.name)}: ${fmtPct(p.accuracy)} accurate, ${fmtMs(p.p50)} median</title>${shape}
        <text class="pt-label" x="${right ? cx - 14 : cx + 14}" y="${ly}" text-anchor="${right ? "end" : "start"}">${esc(p.name)}</text></g>`;
    }).join("")}
  </svg>`;
}

function hbars() {
  const unit = sharedUnit();
  if (metric === "costPerCorrect" && !unit) return `<div class="empty"><p>Cost can't be compared: models report it in different currencies, or not at all.</p></div>`;
  const lower = metric !== "accuracy";
  const fmt = (v: number | null, x: ModelSummary) => (metric === "accuracy" ? fmtPct(v) : metric === "costPerCorrect" ? fmtCost(v, x.costUnit) : fmtMs(v));
  const rows = d.summary.filter(x => x.done > 0).sort((a, b) => ((a[metric] ?? Infinity) - (b[metric] ?? Infinity)) * (lower ? 1 : -1));
  const max = Math.max(...rows.map(r => r[metric] ?? 0), metric === "accuracy" ? 1 : 0);
  return `<div class="hbars">${rows.map(r => `<div class="hbar">
      <span class="name" title="${esc(r.name)}">${esc(r.name)}</span>
      <span class="track"><i class="fill kind-${r.kind}" style="width:${max ? Math.max(1.5, ((r[metric] ?? 0) / max) * 100) : 0}%"></i></span>
      <b class="${r[metric] != null && r[metric] === rows[0][metric] ? "best" : ""}">${fmt(r[metric], r)}</b></div>`).join("")}
    <small class="muted">${lower ? "Lower is better." : "Higher is better."} ${metric === "costPerCorrect" ? "Total cost divided by correct answers." : ""}</small></div>`;
}

function leaderboard() {
  const s = [...d.summary].sort((a, b) => {
    const av = a[sortKey], bv = b[sortKey];
    if (av == null) return 1;
    if (bv == null) return -1;
    return (typeof av === "string" ? av.localeCompare(String(bv)) : (av as number) - (bv as number)) * sortDir;
  });
  const bestOf = (k: keyof ModelSummary, lower: boolean) => {
    const v = d.summary.map(x => x[k] as number | null).filter((x): x is number => x != null);
    return v.length > 1 ? (lower ? Math.min(...v) : Math.max(...v)) : null;
  };
  const best = { accuracy: bestOf("accuracy", false), p50: bestOf("p50", true), p95: bestOf("p95", true), costPerCorrect: sharedUnit() ? bestOf("costPerCorrect", true) : null };
  const cell = (k: keyof typeof best, v: number | null, text: string) =>
    v != null && v === best[k] ? `<span class="best">${text}<span class="best-tag">${icon("check", "best")}</span></span>` : text;
  const th = (k: keyof ModelSummary, label: string, right = true) => `<th class="${right ? "r" : ""}" ${sortKey === k ? `aria-sort="${sortDir === 1 ? "ascending" : "descending"}"` : ""}>
    <button class="sorter" type="button" data-key="${k}">${label}${icon(sortKey === k ? (sortDir === 1 ? "arrowUp" : "arrowDown") : "sort")}</button></th>`;
  const maxAcc = Math.max(...d.summary.map(x => x.accuracy), 0.0001);
  return `<div class="table-wrap"><table>
    <thead><tr><th><span class="sr">Rank</span>#</th>${th("name", "Model", false)}<th>Type</th>${th("accuracy", "Accuracy", false)}${th("p50", "Median")}${th("p95", "p95")}${th("cost", "Total cost")}${th("costPerCorrect", "Per correct")}${th("errors", "Errors")}</tr></thead>
    <tbody>${s.map((x, i) => `<tr>
      <td class="rank">${i + 1}</td>
      <td><div class="model-cell"><b>${esc(x.name)}</b><small>${esc(x.provider)} · ${esc(x.model)}</small></div></td>
      <td>${kindBadge(x.kind)}</td>
      <td><div class="meter"><span class="track"><span class="fill kind-${x.kind}" style="display:block;width:${(x.accuracy / maxAcc) * 100}%"></span></span>
        <span class="num" style="min-width:64px">${cell("accuracy", x.accuracy, fmtPct(x.accuracy))}</span></div>
        <small class="muted num">${x.correct}/${x.done}${x.done < x.items ? ` of ${x.items}` : ""}</small></td>
      <td class="r num">${cell("p50", x.p50, fmtMs(x.p50))}</td>
      <td class="r num">${cell("p95", x.p95, fmtMs(x.p95))}</td>
      <td class="r num">${fmtCost(x.cost, x.costUnit)}</td>
      <td class="r num">${cell("costPerCorrect", x.costPerCorrect, fmtCost(x.costPerCorrect, x.costUnit))}</td>
      <td class="r num">${x.errors ? `<span class="badge bad">${x.errors}</span>` : '<span class="muted">0</span>'}</td></tr>`).join("")}</tbody></table></div>`;
}

function drawMatrix() {
  const models = d.meta.models;
  const by = new Map(d.results.map(r => [`${r.model}\u0000${r.item}`, r]));
  const get = (m: string, i: string) => by.get(`${m}\u0000${i}`);
  const rows = d.items.filter((it: Item) => {
    const rs = models.map(m => get(m.id, it.id)).filter((r): r is Result => !!r);
    if (filter === "disagree" && new Set(rs.map(r => r.answer)).size < 2) return false;
    if (filter === "wrong" && !rs.some(r => !r.correct)) return false;
    if (filter === "errors" && !rs.some(r => r.error)) return false;
    if (query && !`${it.text} ${it.answer} ${rs.map(r => r.answer).join(" ")}`.toLowerCase().includes(query)) return false;
    return true;
  });
  const cell = (r: Result | undefined) => {
    if (!r) return `<td><span class="ans err">…</span></td>`;
    if (r.error) return `<td><span class="ans err" title="${esc(r.error)}">${icon("alert")}error</span></td>`;
    return `<td><span class="ans ${r.correct ? "ok" : "no"}">${icon(r.correct ? "check" : "x", r.correct ? "correct" : "wrong")}${esc(r.answer ?? "no answer")}<small>${fmtMs(r.ms)}</small></span></td>`;
  };
  $("#matrix").innerHTML = rows.length ? `<div class="table-wrap"><table class="matrix">
    <thead><tr><th>Question</th><th>Expected</th>${models.map(m => `<th>${esc(m.name)}</th>`).join("")}</tr></thead>
    <tbody>${rows.map(it => `<tr><td class="txt"><p dir="auto">${esc(it.text)}</p><small>${esc(it.id)}</small></td>
      <td><code>${esc(it.answer)}</code></td>${models.map(m => cell(get(m.id, it.id))).join("")}</tr>`).join("")}</tbody></table></div>`
    : `<div class="empty">${icon("search")}<p>No questions match this filter.</p></div>`;
}

function markdown() {
  const rows = d.summary.map((x, i) => `| ${i + 1} | ${x.name} | ${x.kind === "decision" ? "Decision" : "LLM"} | ${fmtPct(x.accuracy)} | ${fmtMs(x.p50)} | ${fmtMs(x.p95)} | ${fmtCost(x.cost, x.costUnit)} | ${fmtCost(x.costPerCorrect, x.costUnit)} | ${x.errors} |`);
  return [`### Decision Arena: ${d.meta.dataset}`, "", `${d.meta.total} questions · ${new Date(d.meta.started).toISOString().slice(0, 10)}`, "",
    "| # | Model | Type | Accuracy | Median | p95 | Total cost | Per correct | Errors |", "|---|---|---|---|---|---|---|---|---|", ...rows, ""].join("\n");
}
