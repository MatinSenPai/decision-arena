"""Turn raw results into a leaderboard: markdown for GitHub, a self-contained HTML page for people."""
import html
import json
from statistics import median


def pct(xs, p):
    xs = sorted(xs)
    if not xs:
        return None
    return xs[min(len(xs) - 1, round(p / 100 * (len(xs) - 1)))]


def summarize(rows):
    out = {}
    for name in dict.fromkeys(r["model"] for r in rows):
        rs = [r for r in rows if r["model"] == name]
        ok = [r for r in rs if not r["error"]]
        ms = [r["ms"] for r in ok]
        costs = [r["cost"] for r in ok if r["cost"] is not None]
        correct = sum(r["correct"] for r in rs)
        cost = sum(costs) if costs else None
        out[name] = {
            "kind": rs[0]["kind"], "items": len(rs), "correct": correct, "errors": len(rs) - len(ok),
            "accuracy": correct / len(rs) if rs else 0,  # errors count as wrong: a model that fails did not decide
            "p50_ms": median(ms) if ms else None, "p95_ms": pct(ms, 95),
            "cost": cost, "cost_per_correct": cost / correct if cost is not None and correct else None,
        }
    return dict(sorted(out.items(), key=lambda kv: (-kv[1]["accuracy"], kv[1]["p50_ms"] or 1e12)))


def fmt(v, kind):
    if v is None:
        return "—"
    return {"pct": f"{v * 100:.1f}%", "ms": f"{v:,.0f}", "cost": f"{v:,.4g}"}[kind]


def markdown(summary, meta):
    lines = [f"# Decision Arena: {meta['dataset']}", "", f"{meta['items']} items · {meta['date']} · cost unit: {meta['currency']}", "",
             "| # | Model | Type | Accuracy | p50 ms | p95 ms | Cost | Cost / correct | Errors |",
             "|---|---|---|---|---|---|---|---|---|"]
    for i, (name, s) in enumerate(summary.items(), 1):
        lines.append(f"| {i} | {name} | {s['kind']} | {fmt(s['accuracy'], 'pct')} | {fmt(s['p50_ms'], 'ms')} | {fmt(s['p95_ms'], 'ms')} "
                     f"| {fmt(s['cost'], 'cost')} | {fmt(s['cost_per_correct'], 'cost')} | {s['errors']} |")
    return "\n".join(lines) + "\n"


def bars(summary, key, kind, lower_better):
    vals = [s[key] for s in summary.values() if s[key] is not None]
    top = max(vals) if vals else 0
    best = (min if lower_better else max)(vals) if vals else None
    rows = []
    for name, s in summary.items():
        v = s[key]
        w = 0 if v is None or not top else max(1.5, v / top * 100)
        cls = "best" if v is not None and v == best else ""
        rows.append(f'<div class="bar {s["kind"]} {cls}"><span class="n">{html.escape(name)}</span>'
                    f'<span class="t"><i style="width:{w:.1f}%"></i></span><b>{fmt(v, kind)}</b></div>')
    return "".join(rows)


def page(summary, rows, items, meta):
    names = list(summary)
    by = {(r["model"], r["item"]): r for r in rows}
    head = "".join(f"<th>{html.escape(n)}</th>" for n in names)
    body = []
    for it in items:
        cells = []
        for n in names:
            r = by.get((n, it["id"]))
            if r is None:
                cells.append("<td>—</td>")
                continue
            cls = "ok" if r["correct"] else "err" if r["error"] else "no"
            title = html.escape(r["error"] or f"{r['ms']} ms")
            cells.append(f'<td class="{cls}" title="{title}">{html.escape(str(r["answer"] if not r["error"] else "error"))}</td>')
        body.append(f'<tr><td class="txt" dir="auto">{html.escape(it["text"][:160])}</td><td>{html.escape(it["answer"])}</td>{"".join(cells)}</tr>')
    data = json.dumps({"meta": meta, "summary": summary}, ensure_ascii=False).replace("</", "<\\/")
    return f"""<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Decision Arena: {html.escape(meta['dataset'])}</title>
<style>
:root{{--bg:#0e0f12;--fg:#e9e7e1;--mute:#8d8a83;--line:#26272c;--dec:#f2b134;--llm:#6aa8ff;--ok:#5fcf8a;--no:#ff6b5f}}
@media (prefers-color-scheme:light){{:root{{--bg:#f5f6f8;--fg:#1b1b1d;--mute:#5c5e66;--line:#dfe1e6;--dec:#b77800;--llm:#2a64c9;--ok:#17703d;--no:#c8372d}}}}
*{{box-sizing:border-box}}body{{margin:0;background:var(--bg);color:var(--fg);font:15px/1.5 ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif}}
main{{max-width:1080px;margin:0 auto;padding:48px 24px 80px}}
h1{{font-size:clamp(28px,4vw,44px);letter-spacing:-.02em;margin:0 0 6px}}.sub{{color:var(--mute);margin:0 0 36px}}
.legend span{{margin-right:18px;color:var(--mute)}}.legend i{{display:inline-block;width:10px;height:10px;border-radius:2px;margin-right:6px}}
.grid{{display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:28px;margin:28px 0 48px}}
h2{{font-size:13px;text-transform:uppercase;letter-spacing:.08em;color:var(--mute);margin:0 0 12px;font-weight:600}}
.bar{{display:grid;grid-template-columns:150px 1fr 78px;align-items:center;gap:10px;margin:7px 0;font-variant-numeric:tabular-nums}}
.bar .n{{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}}.bar b{{text-align:right;font-weight:600}}
.bar .t{{height:10px;background:var(--line);border-radius:3px;overflow:hidden}}.bar i{{display:block;height:100%;border-radius:3px}}
.decision i{{background:var(--dec)}}.chat i{{background:var(--llm)}}.best b{{color:var(--ok)}}
table{{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}}th,td{{padding:8px 10px;border-bottom:1px solid var(--line);text-align:left;vertical-align:top}}
th{{font-size:12px;color:var(--mute);font-weight:600}}.scroll{{overflow-x:auto}}
td.ok{{color:var(--ok)}}td.no{{color:var(--no)}}td.err{{color:var(--mute);font-style:italic}}td.txt{{max-width:360px}}
footer{{margin-top:40px;color:var(--mute);font-size:13px}}
</style></head><body><main>
<h1>Decision Arena</h1>
<p class="sub">{html.escape(meta['dataset'])} · {meta['items']} items · {html.escape(meta['date'])} · cost in {html.escape(meta['currency'])}</p>
<p class="legend"><span><i style="background:var(--dec)"></i>decision model</span><span><i style="background:var(--llm)"></i>LLM</span></p>
<div class="grid">
<section><h2>Accuracy (higher is better)</h2>{bars(summary, 'accuracy', 'pct', False)}</section>
<section><h2>Median latency, ms (lower is better)</h2>{bars(summary, 'p50_ms', 'ms', True)}</section>
<section><h2>p95 latency, ms</h2>{bars(summary, 'p95_ms', 'ms', True)}</section>
<section><h2>Cost per correct answer</h2>{bars(summary, 'cost_per_correct', 'cost', True)}</section>
</div>
<h2>Every answer</h2>
<div class="scroll"><table><thead><tr><th>Text</th><th>Expected</th>{head}</tr></thead><tbody>{''.join(body)}</tbody></table></div>
<footer>Generated by decision-arena. Latency is measured from this machine, so it includes the network.</footer>
<script type="application/json" id="data">{data}</script>
</main></body></html>
"""
