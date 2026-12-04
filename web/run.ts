// Run page: pick a dataset and models, start. Progress and results live on the results page.
import type { Item, ModelConfig } from "../src/types.ts";
import { $, $$, api, busy, esc, icon, kindBadge, toast } from "./ui.ts";

type DatasetInfo = { name: string; items: number; error?: string };
type PubConn = { id: string; label: string; preset: string; hasKey: boolean };

export async function render(main: HTMLElement) {
  const [datasets, settings, presets] = await Promise.all([
    api<DatasetInfo[]>("datasets"),
    api<{ connections: PubConn[]; models: ModelConfig[] }>("settings"),
    api<{ id: string; keyHint?: string }[]>("presets"),
  ]);
  const conn = (id: string) => settings.connections.find(c => c.id === id);
  const blocked = (m: ModelConfig) => {
    const c = conn(m.connection);
    if (!c) return "provider deleted";
    return presets.find(p => p.id === c.preset)?.keyHint && !c.hasKey ? `add a key for ${c.label}` : "";
  };
  const models = settings.models.filter(m => m.enabled !== false);
  const remembered = JSON.parse(localStorage.getItem("run.models") ?? "null") as string[] | null;
  const chosenDs = localStorage.getItem("run.dataset");
  const firstDs = datasets.find(d => d.name === chosenDs && !d.error) ?? datasets.find(d => !d.error);
  const onlyDemo = settings.models.every(m => conn(m.connection)?.preset === "demo");

  main.innerHTML = `
  <div class="page-head">
    <div><h1>New run</h1><p>Every selected model answers every question in the dataset. You'll see accuracy, speed and cost side by side.</p></div>
  </div>
  ${onlyDemo ? `<div class="callout" style="margin-bottom:var(--s5)">${icon("bolt")}<span>Only the offline demo models are set up, so you can try the app right away. Their answers are fake. <a href="#/models">Add a real provider</a> to compare Jev, Laya, DeepSeek and others.</span></div>` : ""}
  <div class="grid-2" style="align-items:start">
    <section class="card" aria-labelledby="h-ds">
      <div class="card-head"><h2 id="h-ds">1. Dataset</h2><span class="spacer"></span>
        <label class="btn sm" for="ds-file">${icon("upload")}Import</label>
        <input type="file" id="ds-file" accept=".jsonl,.json,application/json" class="sr"></div>
      <div class="card-body stack">
        <fieldset class="pick-list" style="border:0;padding:0;margin:0"><legend class="sr">Dataset</legend>
        ${datasets.map(d => `<label class="pick ${d.error ? "disabled" : ""}">
          <input type="radio" name="ds" value="${esc(d.name)}" ${d === firstDs ? "checked" : ""} ${d.error ? "disabled" : ""}>
          <span class="grow"><b class="mono">${esc(d.name)}</b><small>${d.error ? `Can't use: ${esc(d.error)}` : `${d.items} questions`}</small></span></label>`).join("")}
        </fieldset>
        <div id="preview" class="preview" aria-live="polite"></div>
        <details class="adv"><summary>${icon("chevron")}Dataset format</summary><div>
          <p class="muted" style="font-size:13.5px">JSONL, one question per line, or a JSON array. <code>type</code> is <code>choice</code> (default) or <code>noul</code> for yes/no with options <code>true</code> and <code>false</code>.</p>
          <pre class="mono" style="margin:0;white-space:pre-wrap;font-size:12.5px;color:var(--fg-2)">{"text": "I was charged twice", "question": "Which queue?",
 "options": {"billing": "Payment problem", "technical": "App is broken"},
 "answer": "billing"}</pre></div></details>
      </div>
    </section>
    <section class="card" aria-labelledby="h-m">
      <div class="card-head"><h2 id="h-m">2. Models</h2><span class="spacer"></span><a class="btn sm ghost" href="#/models">${icon("edit")}Manage</a></div>
      <div class="card-body">
        ${models.length ? `<fieldset class="pick-list" style="border:0;padding:0;margin:0"><legend class="sr">Models</legend>
          ${models.map(m => {
            const why = blocked(m);
            const on = !why && (remembered ? remembered.includes(m.id) : true);
            return `<label class="pick ${why ? "disabled" : ""}">
              <input type="checkbox" name="m" value="${esc(m.id)}" ${on ? "checked" : ""} ${why ? "disabled" : ""}>
              <span class="grow"><b>${esc(m.name)}</b><small>${why ? `Can't run: ${esc(why)}` : `${esc(conn(m.connection)?.label ?? "")} · ${esc(m.model)}`}</small></span>
              ${kindBadge(m.kind)}</label>`;
          }).join("")}</fieldset>`
        : `<div class="empty">${icon("bolt")}<p>No enabled models.</p><a class="btn" href="#/models">${icon("plus")}Add a model</a></div>`}
      </div>
    </section>
  </div>
  <div class="run-bar" style="margin-top:var(--s5)">
    <p id="summary" aria-live="polite"></p>
    <button class="btn primary" id="start" type="button">${icon("play")}Start run</button>
  </div>`;

  const selected = () => ({
    ds: $<HTMLInputElement>('input[name="ds"]:checked')?.value,
    models: $$<HTMLInputElement>('input[name="m"]:checked').map(i => i.value),
  });
  const update = () => {
    const { ds, models: ms } = selected();
    const n = datasets.find(d => d.name === ds)?.items ?? 0;
    $("#summary").innerHTML = !ds ? "Pick a dataset." : !ms.length ? "Pick at least one model."
      : `<b class="num">${(n * ms.length).toLocaleString("en-US")}</b> requests: ${n} questions × ${ms.length} model${ms.length === 1 ? "" : "s"}.`;
    $<HTMLButtonElement>("#start").disabled = !ds || !ms.length;
  };
  const preview = async () => {
    const ds = selected().ds;
    if (!ds) return void ($("#preview").innerHTML = "");
    const items = await api<Item[]>(`datasets/${encodeURIComponent(ds)}`);
    $("#preview").innerHTML = items.slice(0, 3).map(i => `<div><span dir="auto">${esc(i.text)}</span><code>${esc(i.answer)}</code></div>`).join("")
      + (items.length > 3 ? `<small class="muted">and ${items.length - 3} more</small>` : "");
  };
  for (const i of $$<HTMLInputElement>('input[name="ds"]')) i.addEventListener("change", () => { localStorage.setItem("run.dataset", i.value); update(); preview().catch(() => {}); });
  for (const i of $$<HTMLInputElement>('input[name="m"]')) i.addEventListener("change", () => { localStorage.setItem("run.models", JSON.stringify(selected().models)); update(); });
  update();
  preview().catch(() => {});

  $<HTMLInputElement>("#ds-file").addEventListener("change", async e => {
    const f = (e.target as HTMLInputElement).files?.[0];
    if (!f) return;
    await busy(null, async () => {
      const r = await api<{ file: string; items: number }>("datasets", { body: { name: f.name, text: await f.text() } });
      toast(`Imported ${f.name}: ${r.items} questions`);
      localStorage.setItem("run.dataset", r.file);
      await render(main);
    });
  });

  $("#start").addEventListener("click", e => busy(e.currentTarget as HTMLButtonElement, async () => {
    const { ds, models: ms } = selected();
    const meta = await api<{ id: string }>("runs", { body: { dataset: ds, models: ms } });
    location.hash = `#/runs/${meta.id}`;
  }));
}
