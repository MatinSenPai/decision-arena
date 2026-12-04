// Questions page: question sets, and three ways to fill them: write one, paste many, or have an LLM draft them.
import type { Item, ModelConfig, QType } from "../src/types.ts";
import { extractObjects, validateItem } from "../src/bench.ts";
import { $, $$, api, busy, esc, fmtMs, icon, kindBadge, slug, toast } from "./ui.ts";

type SetInfo = { name: string; items: number; error?: string };
type TryResult = { model: string; answer: string | null; ms?: number; correct: boolean; error: string | null };

let main: HTMLElement;
let sets: SetInfo[] = [];
let current = "";
let items: Item[] = [];
let models: ModelConfig[] = [];
let mode: "one" | "many" | "ai" = "one";
let manyMode: "shared" | "json" = "shared";
let editingId: string | null = null;
let draft: Item[] = []; // AI output waiting for review
let query = "";

const DEFAULT_OPTS = () => ({ billing: "Payment, invoice or refund", technical: "Something in the app is broken", other: "None of the above" });
const YESNO = { true: "Yes", false: "No" };

export async function render(el: HTMLElement, file?: string) {
  main = el;
  [sets, models] = await Promise.all([api<SetInfo[]>("datasets"), api<{ models: ModelConfig[] }>("settings").then(s => s.models.filter(m => m.enabled !== false))]);
  current = file && sets.some(s => s.name === file) ? file : sets[0]?.name ?? "";
  if (!file && current) { history.replaceState(null, "", `#/questions/${current}`); }
  items = current ? await api<Item[]>(`datasets/${encodeURIComponent(current)}`) : [];
  editingId = null; query = "";
  draw();
}

async function persist(next: Item[], msg?: string) {
  await api(`datasets/${encodeURIComponent(current)}`, { method: "PUT", body: { items: next } });
  items = next;
  const s = sets.find(x => x.name === current);
  if (s) s.items = items.length;
  if (msg) toast(msg);
}

function nextId(taken = new Set(items.map(i => i.id))) {
  const stem = slug(current.replace(/\.jsonl?$/, "")).slice(0, 24);
  let n = items.length + 1, id = `${stem}-${String(n).padStart(3, "0")}`;
  while (taken.has(id)) id = `${stem}-${String(++n).padStart(3, "0")}`;
  taken.add(id);
  return id;
}

// ── layout
function draw() {
  main.innerHTML = `
  <div class="page-head"><div><h1>Questions</h1><p>Each set is a list of texts with one correct answer. Write them one by one, paste a batch, or let an LLM draft them for you to review.</p></div></div>
  <div class="side-layout">
    <aside class="card side" aria-labelledby="h-sets">
      <div class="card-head"><h2 id="h-sets">Sets</h2><span class="spacer"></span>
        <label class="btn sm ghost icon-only" for="imp" title="Import a .jsonl or .json file" aria-label="Import a file"></label>
        <input type="file" id="imp" class="sr" accept=".jsonl,.json,application/json"></div>
      <nav class="set-list" aria-label="Question sets">
        ${sets.map(s => `<a href="#/questions/${esc(s.name)}" ${s.name === current ? 'aria-current="page"' : ""}>
          <span class="mono">${esc(s.name.replace(/\.jsonl?$/, ""))}</span><span class="count">${s.error ? icon("alert", "broken file") : s.items}</span></a>`).join("")}
      </nav>
      <form class="new-set" id="new-set"><label class="sr" for="ns">New set name</label>
        <input id="ns" placeholder="New set name" autocomplete="off" required><button class="btn sm" type="submit">Create</button></form>
    </aside>
    <div class="stack">${current ? editor() : `<section class="card"><div class="empty"><p>Create a set to start adding questions.</p></div></section>`}</div>
  </div>`;
  wire();
}

function editor() {
  const info = sets.find(s => s.name === current)!;
  return `
  <div class="row set-head">
    <h2 class="mono">${esc(current.replace(/\.jsonl?$/, ""))}</h2><span class="badge">${items.length} question${items.length === 1 ? "" : "s"}</span>
    <span class="spacer"></span>
    <a class="btn sm primary" href="#/run" id="run-set" ${items.length ? "" : 'aria-disabled="true"'}>Run this set</a>
    <button class="btn sm ghost icon-only" id="dl-set" type="button" aria-label="Download set" title="Download as JSONL">${icon("download")}</button>
    <button class="btn sm ghost icon-only danger" id="del-set" type="button" aria-label="Delete set" title="Delete set">${icon("trash")}</button>
  </div>
  ${info.error ? `<div class="callout warn">${icon("alert")}<span>This file has a problem: ${esc(info.error)}. Fix it in <code>datasets/${esc(current)}</code>.</span></div>` : ""}
  <section class="card" aria-labelledby="h-add">
    <div class="card-head"><h2 id="h-add">${editingId ? "Edit question" : "Add questions"}</h2><span class="spacer"></span>
      ${editingId ? "" : `<div class="seg" role="radiogroup" aria-label="How to add">
        ${([["one", "edit", "Write one"], ["many", "copy", "Paste many"], ["ai", "bolt", "Generate"]] as const).map(([v, ic, l]) =>
          `<label><input type="radio" name="mode" value="${v}" ${v === mode ? "checked" : ""}><span>${icon(ic)}${l}</span></label>`).join("")}</div>`}
    </div>
    <div class="card-body">${editingId || mode === "one" ? oneForm() : mode === "many" ? manyForm() : aiForm()}</div>
  </section>
  <section class="card" aria-labelledby="h-list">
    <div class="card-head"><h2 id="h-list">In this set</h2><span class="spacer"></span>
      ${items.length > 6 ? `<label class="search"><span class="sr">Search questions</span>${icon("search")}<input type="search" id="qs" value="${esc(query)}" placeholder="Search" autocomplete="off"></label>` : ""}</div>
    <div id="qlist">${list()}</div>
  </section>`;
}

// ── option rows, shared by the single and batch forms
function optionRows(type: QType, options: Record<string, string>, answer: string | null, withAnswer: boolean) {
  const rows = Object.entries(type === "noul" ? { ...YESNO, ...pick(options, ["true", "false"]) } : options);
  return `<div class="opts" data-type="${type}">
    <div class="opt-head ${withAnswer ? "" : "no-ans"}">${withAnswer ? "<span>Correct</span>" : ""}<span>Key</span><span>What it means</span><span></span></div>
    ${rows.map(([k, v]) => optRow(type, k, v, withAnswer && k === answer, withAnswer)).join("")}
    ${type === "noul" ? "" : `<button class="btn sm ghost" type="button" data-add-opt>Add option</button>`}
  </div>`;
}
const pick = (o: Record<string, string>, keys: string[]) => Object.fromEntries(keys.filter(k => k in o).map(k => [k, o[k]]));

function optRow(type: QType, k: string, v: string, checked: boolean, withAnswer: boolean) {
  const fixed = type === "noul";
  return `<div class="opt ${withAnswer ? "" : "no-ans"}">
    ${withAnswer ? `<input type="radio" name="ans" ${checked ? "checked" : ""} aria-label="Correct answer">` : ""}
    <input class="mono k" value="${esc(k)}" placeholder="key" aria-label="Option key" ${fixed ? "readonly" : ""} spellcheck="false" autocomplete="off">
    <input class="v" value="${esc(v)}" placeholder="Short description" aria-label="Option description" autocomplete="off">
    ${fixed ? "<span></span>" : `<button class="btn sm ghost icon-only" type="button" data-rm-opt aria-label="Remove option">${icon("x")}</button>`}
  </div>`;
}

function readOptions(root: HTMLElement): { options: Record<string, string>; answer: string | null; error?: string } {
  const options: Record<string, string> = {};
  let answer: string | null = null;
  for (const row of $$(".opt", root)) {
    const v = $<HTMLInputElement>(".v", row).value.trim();
    const k = $<HTMLInputElement>(".k", row).value.trim() || slug(v).replace(/-/g, "_");
    if (!v && !$<HTMLInputElement>(".k", row).value.trim()) continue;
    if (!v) return { options, answer, error: `Option "${k}" needs a description` };
    if (k in options) return { options, answer, error: `Two options have the key "${k}"` };
    options[k] = v;
    if ($<HTMLInputElement>('input[name="ans"]', row)?.checked) answer = k;
  }
  if (Object.keys(options).length < 2) return { options, answer, error: "Add at least two options" };
  return { options, answer };
}

function wireOptions(root: HTMLElement) {
  root.addEventListener("click", e => {
    const t = (e.target as HTMLElement).closest("button");
    if (!t) return;
    const box = t.closest(".opts") as HTMLElement | null;
    if (t.matches("[data-add-opt]") && box) {
      const withAns = !!$('input[name="ans"]', box);
      t.insertAdjacentHTML("beforebegin", optRow("choice", "", "", false, withAns));
      ($$<HTMLInputElement>(".opt .v", box).at(-1))?.focus();
    }
    if (t.matches("[data-rm-opt]")) t.closest(".opt")?.remove();
  });
}

const typeSeg = (type: QType, name: string) => `<div class="seg" role="radiogroup" aria-label="Question type">
  <label><input type="radio" name="${name}" value="choice" ${type === "choice" ? "checked" : ""}><span>Multiple choice</span></label>
  <label><input type="radio" name="${name}" value="noul" ${type === "noul" ? "checked" : ""}><span>Yes / no</span></label></div>`;

const questionList = () => [...new Set(items.map(i => i.question))].map(q => `<option value="${esc(q)}">`).join("");

// ── write one
function oneForm() {
  const it = items.find(i => i.id === editingId);
  const last = items.at(-1);
  const type = it?.type ?? last?.type ?? "choice";
  const options = it?.options ?? last?.options ?? DEFAULT_OPTS();
  return `<form id="one" class="stack" novalidate>
    <div class="row">${typeSeg(type, "otype")}<span class="spacer"></span>
      ${items.length && !it ? `<label class="row muted" style="font-size:13px">Copy options from
        <select id="reuse" style="width:auto;min-height:32px;padding:4px 8px"><option value="">…</option>${[...new Map(items.map(i => [JSON.stringify(i.options), i])).values()].slice(-12).map(i => `<option value="${esc(i.id)}">${esc(Object.keys(i.options).join(", ").slice(0, 40))}</option>`).join("")}</select></label>` : ""}
    </div>
    <label class="field"><span>Text to classify</span><textarea name="text" rows="3" dir="auto" required placeholder="e.g. دو بار از حسابم پول کم شده">${esc(it?.text ?? "")}</textarea></label>
    <label class="field"><span>Question</span><input name="question" list="qlist-dl" value="${esc(it?.question ?? last?.question ?? "Which support queue should handle this message?")}" autocomplete="off"><datalist id="qlist-dl">${questionList()}</datalist>
      <small>Asked the same way to every model. English works best for most models.</small></label>
    <div class="field"><span>Options <small class="muted">· pick the correct one</small></span><div id="one-opts">${optionRows(type, options, it?.answer ?? null, true)}</div></div>
    <p class="err-line" id="one-err" role="alert"></p>
    <div class="row">
      <button class="btn primary" type="submit">${it ? "Save question" : "Add question"}</button>
      <button class="btn" type="button" id="one-try" ${models.length ? "" : "disabled"}>Try on models</button>
      ${it ? `<button class="btn ghost" type="button" id="one-cancel">Cancel</button>` : `<small class="muted">Tip: <kbd>⌘</kbd>/<kbd>Ctrl</kbd> + <kbd>Enter</kbd> adds and keeps the form for the next one.</small>`}
    </div>
    <div id="one-tryout" aria-live="polite"></div>
  </form>`;
}

function readOne(f: HTMLFormElement): Item {
  const type = ($<HTMLInputElement>('input[name="otype"]:checked', f).value) as QType;
  const text = (f.elements.namedItem("text") as HTMLTextAreaElement).value.trim();
  const question = (f.elements.namedItem("question") as HTMLInputElement).value.trim();
  if (!text) throw new Error("Write the text to classify");
  const o = readOptions($("#one-opts"));
  if (o.error) throw new Error(o.error);
  if (!o.answer) throw new Error("Pick the correct option");
  return { id: editingId ?? nextId(), text, question: question || "Which option fits the text best?", type, options: o.options, answer: o.answer };
}

// ── paste many
function manyForm() {
  const last = items.at(-1);
  if (manyMode === "json") return `<div class="stack">
    ${manySeg()}
    <label class="field"><span>JSON or JSONL</span><textarea id="json-in" rows="9" spellcheck="false" placeholder='[{"text": "...", "question": "...", "options": {"a": "...", "b": "..."}, "answer": "a"}]'></textarea>
      <small>An array, one object per line, or the raw reply of a chatbot. Code fences and cut-off arrays are fine.</small></label>
    <div id="many-out" aria-live="polite"></div></div>`;
  const type = last?.type ?? "choice";
  return `<div class="stack">
    ${manySeg()}
    <div class="grid-2" style="align-items:start">
      <div class="stack" style="gap:var(--s4)">
        ${typeSeg(type, "mtype")}
        <label class="field"><span>Question for all of them</span><input id="m-q" list="qlist-dl2" value="${esc(last?.question ?? "Which support queue should handle this message?")}" autocomplete="off"><datalist id="qlist-dl2">${questionList()}</datalist></label>
        <div class="field"><span>Options for all of them</span><div id="m-opts">${optionRows(type, last?.options ?? DEFAULT_OPTS(), null, false)}</div></div>
      </div>
      <label class="field"><span>One per line: <code>text | answer key</code></span>
        <textarea id="lines" rows="12" dir="auto" spellcheck="false" placeholder="My card was charged twice | billing&#10;The app crashes on login | technical&#10;Love the new update! | other"></textarea>
        <small>A tab works instead of <code>|</code> too, so you can paste two columns from a spreadsheet.</small></label>
    </div>
    <div id="many-out" aria-live="polite"></div></div>`;
}
const manySeg = () => `<div class="seg" role="radiogroup" aria-label="Paste format">
  <label><input type="radio" name="mm" value="shared" ${manyMode === "shared" ? "checked" : ""}><span>Same question, many texts</span></label>
  <label><input type="radio" name="mm" value="json" ${manyMode === "json" ? "checked" : ""}><span>JSON</span></label></div>`;

function parseMany(): { ok: Item[]; problems: string[] } {
  const ok: Item[] = [], problems: string[] = [];
  const taken = new Set(items.map(i => i.id));
  if (manyMode === "json") {
    const raw = $<HTMLTextAreaElement>("#json-in").value;
    if (!raw.trim()) return { ok, problems };
    extractObjects(raw).forEach((o, i) => {
      const v = validateItem(o, "");
      if (!v.ok) return void problems.push(`#${i + 1}: ${v.reason}`);
      const id = v.item.id && !taken.has(v.item.id) ? v.item.id : nextId(taken);
      taken.add(id);
      ok.push({ ...v.item, id });
    });
    if (!ok.length && !problems.length) problems.push("No question objects found.");
    return { ok, problems };
  }
  const o = readOptions($("#m-opts"));
  const type = $<HTMLInputElement>('input[name="mtype"]:checked').value as QType;
  const question = $<HTMLInputElement>("#m-q").value.trim() || "Which option fits the text best?";
  const lines = $<HTMLTextAreaElement>("#lines").value.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  if (!lines.length) return { ok, problems };
  if (o.error) return { ok, problems: [o.error] };
  const keys = Object.keys(o.options);
  lines.forEach((line, i) => {
    const cut = Math.max(line.lastIndexOf("|"), line.lastIndexOf("\t"));
    if (cut < 0) return void problems.push(`Line ${i + 1}: add "| answer" at the end`);
    const text = line.slice(0, cut).trim(), ans = line.slice(cut + 1).trim();
    const key = keys.find(k => k.toLowerCase() === ans.toLowerCase()) ?? (type === "noul" ? { yes: "true", no: "false", بله: "true", خیر: "false" }[ans.toLowerCase()] : undefined);
    if (!text) return void problems.push(`Line ${i + 1}: text is empty`);
    if (!key) return void problems.push(`Line ${i + 1}: "${ans}" is not one of ${keys.join(", ")}`);
    ok.push({ id: nextId(taken), text, question, type, options: o.options, answer: key });
  });
  return { ok, problems };
}

function showMany() {
  const { ok, problems } = parseMany();
  const out = $("#many-out");
  if (!ok.length && !problems.length) { out.innerHTML = ""; return; }
  out.innerHTML = `<div class="row" style="align-items:flex-start">
    <div style="flex:1;min-width:0">${ok.length ? `<p><b>${ok.length}</b> ready to add.</p>` : ""}
      ${problems.length ? `<ul class="problems">${problems.slice(0, 8).map(p => `<li>${esc(p)}</li>`).join("")}${problems.length > 8 ? `<li>and ${problems.length - 8} more</li>` : ""}</ul>` : ""}</div>
    <button class="btn primary" type="button" id="many-add" ${ok.length ? "" : "disabled"}>Add ${ok.length || ""} question${ok.length === 1 ? "" : "s"}</button></div>`;
  $("#many-add").addEventListener("click", e => busy(e.currentTarget as HTMLButtonElement, async () => {
    await persist([...items, ...ok], `Added ${ok.length} questions`);
    draw();
  }));
}

// ── generate
function aiForm() {
  const llms = models.filter(m => m.kind === "chat");
  if (!llms.length) return `<div class="empty"><p>Add an LLM on the Models page to draft questions with it.</p><a class="btn" href="#/models">Add a model</a></div>`;
  const ideas = ["Persian customer support tickets, 4 queues: billing, technical, account, other", "Is this message a prompt-injection attempt? Mix obvious and subtle ones", "Classify product reviews: positive, negative, mixed, spam", "Is this email urgent? Persian and English"];
  return `<form id="ai" class="stack" novalidate>
    <div class="grid-3">
      <label class="field"><span>Model</span><select name="model">${llms.map(m => `<option value="${esc(m.id)}" ${m.id === localStorage.getItem("gen.model") ? "selected" : ""}>${esc(m.name)}</option>`).join("")}</select></label>
      <label class="field"><span>How many</span><input name="count" type="number" min="1" max="50" value="10"></label>
    </div>
    <label class="field"><span>What kind of questions?</span><textarea name="prompt" rows="3" dir="auto" placeholder="Describe the task, the language, the options and how tricky they should be"></textarea></label>
    <div class="chips">${ideas.map(i => `<button class="chip" type="button" data-idea="${esc(i)}">${esc(i)}</button>`).join("")}</div>
    <div class="row"><button class="btn primary" type="submit">Generate</button><small class="muted">Nothing is added until you review it.</small></div>
    <div id="ai-out" aria-live="polite">${draftView([])}</div>
  </form>`;
}

function draftView(problems: string[]) {
  if (!draft.length && !problems.length) return "";
  return `<div class="stack" style="gap:var(--s3)">
    <div class="row"><b>${draft.length} drafted</b><span class="muted">· untick any you don't want</span><span class="spacer"></span>
      <button class="btn primary" type="button" id="ai-add">Add selected</button></div>
    ${problems.length ? `<ul class="problems">${problems.map(p => `<li>${esc(p)}</li>`).join("")}</ul>` : ""}
    <div class="q-list">${draft.map((it, i) => `<label class="q-item pickable"><input type="checkbox" data-draft="${i}" checked aria-label="Keep question ${i + 1}">${qBody(it)}</label>`).join("")}</div></div>`;
}

// ── the list
function qBody(it: Item) {
  return `<div class="q-body"><p dir="auto" class="q-text">${esc(it.text)}</p>
    <p class="q-meta">${esc(it.question)}${it.type === "noul" ? ' · <span class="badge">yes / no</span>' : ""}</p>
    <div class="chips">${Object.entries(it.options).map(([k, v]) => `<span class="chip ${k === it.answer ? "correct" : ""}" title="${esc(v)}">${k === it.answer ? icon("check", "correct answer") : ""}<code>${esc(k)}</code></span>`).join("")}</div></div>`;
}

function list() {
  const shown = query ? items.filter(i => `${i.text} ${i.answer} ${i.question}`.toLowerCase().includes(query)) : items;
  if (!items.length) return `<div class="empty"><p>No questions yet. Add some above.</p></div>`;
  if (!shown.length) return `<div class="empty"><p>Nothing matches.</p></div>`;
  return `<ol class="q-list">${shown.map(it => `<li class="q-item ${it.id === editingId ? "editing" : ""}">
    <span class="q-num num">${items.indexOf(it) + 1}</span>${qBody(it)}
    <div class="q-actions">
      <button class="btn sm ghost" type="button" data-try="${esc(it.id)}" ${models.length ? "" : "disabled"}>Try</button>
      <button class="btn sm ghost icon-only" type="button" data-edit="${esc(it.id)}" aria-label="Edit question ${items.indexOf(it) + 1}">${icon("edit")}</button>
      <button class="btn sm ghost icon-only danger" type="button" data-del="${esc(it.id)}" aria-label="Delete question ${items.indexOf(it) + 1}">${icon("trash")}</button>
    </div>
    <div class="q-try" data-out="${esc(it.id)}" aria-live="polite"></div></li>`).join("")}</ol>`;
}

async function tryItem(it: Item, out: HTMLElement) {
  out.innerHTML = `<span class="muted">Asking ${models.length} model${models.length === 1 ? "" : "s"}…</span>`;
  const rs = await api<TryResult[]>("try", { body: { item: it, models: models.map(m => m.id) } });
  out.innerHTML = `<div class="try-grid">${rs.map(r => {
    const m = models.find(x => x.id === r.model)!;
    const ans = r.error ? `<span class="ans err" title="${esc(r.error)}">${icon("alert")}error</span>`
      : `<span class="ans ${r.correct ? "ok" : "no"}">${icon(r.correct ? "check" : "x", r.correct ? "correct" : "wrong")}${esc(r.answer ?? "no answer")}<small>${fmtMs(r.ms)}</small></span>`;
    return `<div class="try-cell">${kindBadge(m.kind)}<span class="name">${esc(m.name)}</span>${ans}</div>`;
  }).join("")}</div>`;
}

// ── events
function wire() {
  $("#new-set").addEventListener("submit", e => {
    e.preventDefault();
    busy($("#new-set button") as HTMLButtonElement, async () => {
      const r = await api<{ file: string }>("datasets", { body: { name: $<HTMLInputElement>("#ns").value.trim() || "questions", text: "" } });
      toast(`Created ${r.file}`);
      location.hash = `#/questions/${r.file}`;
    });
  });
  $<HTMLInputElement>("#imp").addEventListener("change", e => {
    const f = (e.target as HTMLInputElement).files?.[0];
    if (f) busy(null, async () => {
      const r = await api<{ file: string; items: number }>("datasets", { body: { name: f.name, text: await f.text() } });
      toast(`Imported ${r.items} questions into ${r.file}`);
      location.hash = `#/questions/${r.file}`;
    });
  });
  if (!current) return;

  $("#run-set").addEventListener("click", e => {
    if (!items.length) { e.preventDefault(); return; }
    localStorage.setItem("run.dataset", current);
  });
  $("#dl-set").addEventListener("click", () => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([items.map(i => JSON.stringify(i)).join("\n") + "\n"], { type: "application/x-ndjson" }));
    a.download = current; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });
  $("#del-set").addEventListener("click", e => {
    if (!confirm(`Delete ${current} and its ${items.length} questions? This can't be undone. Past results keep their copy.`)) return;
    busy(e.currentTarget as HTMLButtonElement, async () => {
      await api(`datasets/${encodeURIComponent(current)}`, { method: "DELETE" });
      toast(`Deleted ${current}`);
      location.hash = "#/questions";
      if (location.hash === "#/questions") await render(main);
    });
  });
  for (const r of $$<HTMLInputElement>('input[name="mode"]')) r.addEventListener("change", () => { mode = r.value as typeof mode; draw(); });

  $("#qs")?.addEventListener("input", e => { query = (e.target as HTMLInputElement).value.trim().toLowerCase(); $("#qlist").innerHTML = list(); });
  $("#qlist").addEventListener("click", e => {
    const b = (e.target as HTMLElement).closest("button");
    if (!b) return;
    const it = items.find(i => i.id === (b.dataset.try ?? b.dataset.edit ?? b.dataset.del));
    if (!it) return;
    if (b.dataset.try) busy(b, () => tryItem(it, $(`[data-out="${CSS.escape(it.id)}"]`)));
    if (b.dataset.edit) { editingId = it.id; draw(); $<HTMLTextAreaElement>('#one [name="text"]').focus(); $("#h-add").scrollIntoView({ block: "start", behavior: "smooth" }); }
    if (b.dataset.del) busy(b, async () => {
      const at = items.indexOf(it);
      await persist(items.filter(i => i !== it));
      draw();
      toast(`Deleted question ${at + 1}`);
    });
  });

  const one = $<HTMLFormElement>("#one");
  if (one) {
    wireOptions(one);
    const swapType = (t: QType) => {
      const prev = readOptions($("#one-opts")).options;
      $("#one-opts").innerHTML = optionRows(t, t === "noul" ? YESNO : Object.keys(prev).length >= 2 && !("true" in prev) ? prev : DEFAULT_OPTS(), null, true);
    };
    for (const r of $$<HTMLInputElement>('input[name="otype"]', one)) r.addEventListener("change", () => swapType(r.value as QType));
    $<HTMLSelectElement>("#reuse")?.addEventListener("change", e => {
      const src = items.find(i => i.id === (e.target as HTMLSelectElement).value);
      if (!src) return;
      $<HTMLInputElement>(`input[name="otype"][value="${src.type}"]`, one).checked = true;
      $("#one-opts").innerHTML = optionRows(src.type, src.options, null, true);
      (one.elements.namedItem("question") as HTMLInputElement).value = src.question;
    });
    const err = $("#one-err");
    const submit = (keepOpen: boolean) => busy($("button[type=submit]", one) as HTMLButtonElement, async () => {
      err.textContent = "";
      let it: Item;
      try { it = readOne(one); } catch (x) { err.textContent = (x as Error).message; return; }
      const wasEdit = !!editingId;
      await persist(wasEdit ? items.map(i => (i.id === it.id ? it : i)) : [...items, it], wasEdit ? "Saved" : "Question added");
      editingId = null;
      draw();
      if (keepOpen || !wasEdit) $<HTMLTextAreaElement>('#one [name="text"]').focus();
    });
    one.addEventListener("submit", e => { e.preventDefault(); submit(false); });
    one.addEventListener("keydown", e => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); submit(true); } });
    $("#one-cancel")?.addEventListener("click", () => { editingId = null; draw(); });
    $("#one-try").addEventListener("click", e => busy(e.currentTarget as HTMLButtonElement, async () => {
      err.textContent = "";
      try { await tryItem(readOne(one), $("#one-tryout")); } catch (x) { err.textContent = (x as Error).message; }
    }));
  }

  if (mode === "many" && !editingId) {
    const box = $("#h-add").closest(".card") as HTMLElement;
    wireOptions(box);
    for (const r of $$<HTMLInputElement>('input[name="mm"]')) r.addEventListener("change", () => { manyMode = r.value as typeof manyMode; draw(); });
    for (const r of $$<HTMLInputElement>('input[name="mtype"]')) r.addEventListener("change", () => {
      $("#m-opts").innerHTML = optionRows(r.value as QType, r.value === "noul" ? YESNO : DEFAULT_OPTS(), null, false);
      showMany();
    });
    box.addEventListener("input", showMany);
    box.addEventListener("click", e => { if ((e.target as HTMLElement).closest("[data-rm-opt],[data-add-opt]")) setTimeout(showMany); });
  }

  const ai = $<HTMLFormElement>("#ai");
  if (ai) {
    for (const c of $$<HTMLButtonElement>("[data-idea]", ai)) c.addEventListener("click", () => {
      const t = ai.elements.namedItem("prompt") as HTMLTextAreaElement;
      t.value = c.dataset.idea!; t.focus();
    });
    ai.addEventListener("submit", e => {
      e.preventDefault();
      busy($("button[type=submit]", ai) as HTMLButtonElement, async () => {
        const v = (n: string) => (ai.elements.namedItem(n) as HTMLInputElement).value;
        localStorage.setItem("gen.model", v("model"));
        $("#ai-out").innerHTML = `<div class="skeleton" style="height:80px"></div><p class="muted">Writing questions. Big batches can take a minute.</p>`;
        try {
          const r = await api<{ items: Item[]; problems: string[] }>("generate", { body: { model: v("model"), prompt: v("prompt"), count: Number(v("count")) } });
          const taken = new Set(items.map(i => i.id));
          draft = r.items.map(it => ({ ...it, id: nextId(taken) }));
          $("#ai-out").innerHTML = draftView(r.problems);
        } catch (x) { $("#ai-out").innerHTML = ""; throw x; }
      });
    });
    $("#ai-out").addEventListener("click", e => {
      const b = (e.target as HTMLElement).closest("#ai-add") as HTMLButtonElement | null;
      if (!b) return;
      const keep = $$<HTMLInputElement>("[data-draft]").filter(c => c.checked).map(c => draft[Number(c.dataset.draft)]);
      if (!keep.length) return toast("Nothing selected", "err");
      busy(b, async () => { await persist([...items, ...keep], `Added ${keep.length} questions`); draft = []; draw(); });
    });
  }
}
