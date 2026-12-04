// Run page: pick a question set and models, start. Progress and results live on the results page.
import type { ModelConfig } from "../src/types.ts";
import { $, $$, api, busy, esc, kindBadge } from "./ui.ts";

type SetInfo = { name: string; items: number; error?: string };
type PubConn = { id: string; label: string; preset: string; hasKey: boolean };

export async function render(main: HTMLElement) {
  const [sets, settings, presets] = await Promise.all([
    api<SetInfo[]>("datasets"),
    api<{ connections: PubConn[]; models: ModelConfig[] }>("settings"),
    api<{ id: string; keyHint?: string }[]>("presets"),
  ]);
  const conn = (id: string) => settings.connections.find(c => c.id === id);
  const blocked = (m: ModelConfig) => {
    const c = conn(m.connection);
    if (!c) return "its provider was deleted";
    return presets.find(p => p.id === c.preset)?.keyHint && !c.hasKey ? `add a key for ${c.label}` : "";
  };
  const models = settings.models.filter(m => m.enabled !== false);
  const remembered = JSON.parse(localStorage.getItem("run.models") ?? "null") as string[] | null;
  const usable = (s: SetInfo) => !s.error && s.items > 0;
  const chosen = sets.find(s => s.name === localStorage.getItem("run.dataset") && usable(s)) ?? sets.find(usable);
  const onlyDemo = settings.models.every(m => conn(m.connection)?.preset === "demo");
  const name = (f: string) => f.replace(/\.jsonl?$/, "");

  main.innerHTML = `
  <div class="page-head"><div><h1>New run</h1><p>Every model you pick answers every question in the set. Then you see who was right, who was fast and who was cheap.</p></div></div>
  ${onlyDemo ? `<p class="notice">Only the two <b>demo</b> models are set up. They run offline and their answers are fake. <a href="#/models">Add a real provider</a> to compare Jev, Laya, DeepSeek and others.</p>` : ""}
  <div class="grid-2" style="align-items:start;gap:var(--s6)">
    <section class="card" aria-labelledby="h-ds">
      <div class="card-head"><h2 id="h-ds">Questions</h2><span class="spacer"></span><a class="btn sm ghost" href="#/questions${chosen ? `/${esc(chosen.name)}` : ""}">Edit questions</a></div>
      ${sets.length ? `<fieldset class="pick-list" style="border:0;padding:0;margin:0"><legend class="sr">Question set</legend>
        ${sets.map(s => `<label class="pick ${usable(s) ? "" : "disabled"}">
          <input type="radio" name="ds" value="${esc(s.name)}" ${s === chosen ? "checked" : ""} ${usable(s) ? "" : "disabled"}>
          <span class="grow"><b>${esc(name(s.name))}</b>${s.error ? `<small>Broken file: ${esc(s.error)}</small>` : s.items ? "" : "<small>Empty. Add questions first.</small>"}</span>
          <span class="count">${s.items}</span></label>`).join("")}</fieldset>`
      : `<div class="empty"><p>No question sets yet.</p><a class="btn" href="#/questions">Write some questions</a></div>`}
    </section>
    <section class="card" aria-labelledby="h-m">
      <div class="card-head"><h2 id="h-m">Models</h2><span class="spacer"></span><a class="btn sm ghost" href="#/models">Manage models</a></div>
      ${models.length ? `<fieldset class="pick-list" style="border:0;padding:0;margin:0"><legend class="sr">Models</legend>
        ${models.map(m => {
          const why = blocked(m);
          const on = !why && (remembered ? remembered.includes(m.id) : true);
          return `<label class="pick ${why ? "disabled" : ""}">
            <input type="checkbox" name="m" value="${esc(m.id)}" ${on ? "checked" : ""} ${why ? "disabled" : ""}>
            <span class="grow"><b>${esc(m.name)}</b><small>${why ? `Can't run: ${esc(why)}` : `${esc(conn(m.connection)?.label ?? "")} · ${esc(m.model)}`}</small></span>
            ${kindBadge(m.kind)}</label>`;
        }).join("")}</fieldset>`
      : `<div class="empty"><p>No models switched on.</p><a class="btn" href="#/models">Add a model</a></div>`}
    </section>
  </div>
  <div class="run-bar">
    <p id="summary" aria-live="polite"></p>
    <button class="btn go" id="start" type="button">Start run</button>
  </div>`;

  const selected = () => ({
    ds: $<HTMLInputElement>('input[name="ds"]:checked')?.value,
    models: $$<HTMLInputElement>('input[name="m"]:checked').map(i => i.value),
  });
  const update = () => {
    const { ds, models: ms } = selected();
    const n = sets.find(d => d.name === ds)?.items ?? 0;
    $("#summary").innerHTML = !ds ? "Pick a question set." : !ms.length ? "Pick at least one model."
      : `<b>${(n * ms.length).toLocaleString("en-US")}</b> requests · ${n} questions × ${ms.length} model${ms.length === 1 ? "" : "s"}`;
    $<HTMLButtonElement>("#start").disabled = !ds || !ms.length;
  };
  for (const i of $$<HTMLInputElement>('input[name="ds"]')) i.addEventListener("change", () => { localStorage.setItem("run.dataset", i.value); update(); });
  for (const i of $$<HTMLInputElement>('input[name="m"]')) i.addEventListener("change", () => { localStorage.setItem("run.models", JSON.stringify(selected().models)); update(); });
  update();

  $("#start").addEventListener("click", e => busy(e.currentTarget as HTMLButtonElement, async () => {
    const { ds, models: ms } = selected();
    const meta = await api<{ id: string }>("runs", { body: { dataset: ds, models: ms } });
    location.hash = `#/runs/${meta.id}`;
  }));
}
