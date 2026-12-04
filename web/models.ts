// Models page: provider accounts (with keys) and the models to benchmark on them.
import type { ModelConfig, Preset } from "../src/types.ts";
import { $, $$, api, busy, esc, fmtMs, icon, kindBadge, toast, uniqueId } from "./ui.ts";

type PubConn = { id: string; preset: string; label: string; baseUrl: string; hasKey: boolean; headers?: Record<string, string> };
type PubSettings = { connections: PubConn[]; models: ModelConfig[] };

let presets: Preset[] = [];
let s: PubSettings;
let editing: { type: "conn" | "model"; id: string | null } | null = null;
let main: HTMLElement;

const presetOf = (c: PubConn) => presets.find(p => p.id === c.preset) ?? presets[presets.length - 1];
const needsKey = (c: PubConn) => !!presetOf(c).keyHint && !c.hasKey;

export async function render(el: HTMLElement) {
  main = el;
  [presets, s] = await Promise.all([api<Preset[]>("presets"), api<PubSettings>("settings")]);
  editing = null;
  draw();
}

async function save(next: PubSettings, keys: Record<string, string | undefined> = {}) {
  const body = { connections: next.connections.map(c => ({ ...c, apiKey: keys[c.id] })), models: next.models };
  s = await api<PubSettings>("settings", { method: "PUT", body });
}

function draw() {
  main.innerHTML = `
  <div class="page-head">
    <div><h1>Models</h1><p>Add a provider once with its API key, then add as many models from it as you like. Keys stay on this computer in <code>data/settings.json</code> and are never shown again.</p></div>
  </div>
  <div class="stack">
    <section class="card" aria-labelledby="h-conn">
      <div class="card-head"><h2 id="h-conn">Providers</h2><p>${s.connections.length} connected</p><span class="spacer"></span>
        <button class="btn sm" id="add-conn" type="button">${icon("plus")}Add provider</button></div>
      <div class="card-body">${s.connections.length ? `<div class="conn-list">${s.connections.map(connCard).join("")}</div>` : `<div class="empty">${icon("key")}<p>No providers yet.</p></div>`}</div>
      ${editing?.type === "conn" ? connEditor(s.connections.find(c => c.id === editing!.id)) : ""}
    </section>
    <section class="card" aria-labelledby="h-models">
      <div class="card-head"><h2 id="h-models">Models</h2><p>${s.models.filter(m => m.enabled !== false).length} of ${s.models.length} enabled</p><span class="spacer"></span>
        <button class="btn sm" id="add-model" type="button" ${s.connections.length ? "" : "disabled"}>${icon("plus")}Add model</button></div>
      ${editing?.type === "model" ? modelEditor(s.models.find(m => m.id === editing!.id)) : ""}
      ${s.models.length ? modelTable() : `<div class="empty">${icon("bolt")}<p>No models yet. Add a provider first, then a model.</p></div>`}
    </section>
  </div>`;
  wire();
}

function connCard(c: PubConn) {
  const p = presetOf(c);
  const key = !p.keyHint ? `<span class="badge">No key needed</span>` : c.hasKey ? `<span class="badge ok">${icon("check")}Key saved</span>` : `<span class="badge bad">${icon("alert")}Key missing</span>`;
  const used = s.models.filter(m => m.connection === c.id).length;
  return `<div class="conn">
    <div class="row"><b>${esc(c.label)}</b><span class="spacer"></span>${key}</div>
    <div class="url">${esc(p.id === "demo" ? "Runs offline, answers are fake" : c.baseUrl)}</div>
    <div class="row"><small class="muted">${esc(p.label)} · ${used} model${used === 1 ? "" : "s"}</small><span class="spacer"></span>
      <button class="btn sm ghost" data-edit-conn="${esc(c.id)}" type="button">${icon("edit")}Edit</button></div>
  </div>`;
}

function presetOptions(selected: string) {
  const groups: [string, (p: Preset) => boolean][] = [
    ["Decision models", p => p.kinds.includes("decision") && p.id !== "custom" && p.id !== "demo"],
    ["LLM providers", p => !p.kinds.includes("decision") && !/^http:\/\/127/.test(p.baseUrl)],
    ["Local", p => !p.kinds.includes("decision") && /^http:\/\/127/.test(p.baseUrl)],
    ["Other", p => p.id === "custom" || p.id === "demo"],
  ];
  return groups.map(([label, f]) => `<optgroup label="${label}">${presets.filter(f).map(p => `<option value="${p.id}" ${p.id === selected ? "selected" : ""}>${esc(p.label)}</option>`).join("")}</optgroup>`).join("");
}

function connEditor(c?: PubConn) {
  const p = c ? presetOf(c) : presets.find(x => x.id === "paasta")!;
  return `<form class="editor" id="conn-form" novalidate>
    <h3>${c ? `Edit ${esc(c.label)}` : "Add a provider"}</h3>
    <div class="grid-2">
      <label class="field"><span>Provider</span><select name="preset" ${c ? "disabled" : ""}>${presetOptions(p.id)}</select>
        <small id="preset-help">${presetHelp(p)}</small></label>
      <label class="field"><span>Name</span><input name="label" required value="${esc(c?.label ?? p.label)}" autocomplete="off"></label>
    </div>
    <label class="field"><span>Base URL</span><input name="baseUrl" class="mono" required value="${esc(c?.baseUrl ?? p.baseUrl)}" placeholder="https://api.example.com/v1/" autocomplete="off" spellcheck="false">
      <small>Requests go to this URL plus <code>chat/completions</code>, <code>messages</code> or the decision path.</small></label>
    <label class="field" id="key-field" ${p.keyHint ? "" : "hidden"}><span>API key</span>
      <input name="apiKey" type="password" autocomplete="off" spellcheck="false" placeholder="${c?.hasKey ? "Saved. Leave blank to keep it" : "Paste your key"}">
      <small>${c?.hasKey ? `<label class="row"><input type="checkbox" name="removeKey"> Remove the saved key</label>` : "Stored only on this computer."}</small></label>
    <details class="adv"><summary>${icon("chevron")}Advanced</summary><div>
      <label class="field"><span>Extra headers (JSON)</span><textarea name="headers" rows="3" spellcheck="false" placeholder='{"api-key": "...", "HTTP-Referer": "..."}'>${c?.headers ? esc(JSON.stringify(c.headers, null, 2)) : ""}</textarea>
        <small>For gateways like Azure that use their own auth header.</small></label>
    </div></details>
    <div class="row">
      <button class="btn primary" type="submit">${icon("check")}${c ? "Save" : "Add provider"}</button>
      <button class="btn ghost" type="button" data-cancel>Cancel</button><span class="spacer"></span>
      ${c ? `<button class="btn danger" type="button" id="del-conn">${icon("trash")}Delete</button>` : ""}
    </div>
  </form>`;
}

function presetHelp(p: Preset) {
  const kinds = p.kinds.map(k => (k === "decision" ? "decision models" : "LLMs")).join(" and ");
  const key = p.keyHint ? `Key from ${esc(p.keyHint)}.` : "No key needed.";
  return `Offers ${kinds}. ${key}${p.docs ? ` <a href="${esc(p.docs)}" target="_blank" rel="noopener noreferrer">Docs</a>` : ""}`;
}

function modelTable() {
  const conn = (id: string) => s.connections.find(c => c.id === id);
  return `<div class="table-wrap"><table>
    <thead><tr><th><span class="sr">Enabled</span></th><th>Model</th><th>Type</th><th>Provider</th><th class="r">Price / 1M (in · out)</th><th class="r"><span class="sr">Actions</span></th></tr></thead>
    <tbody>${s.models.map(m => {
      const c = conn(m.connection);
      return `<tr>
        <td><input type="checkbox" data-toggle="${esc(m.id)}" ${m.enabled !== false ? "checked" : ""} aria-label="Enable ${esc(m.name)}"></td>
        <td><div class="model-cell"><b>${esc(m.name)}</b><small>${esc(m.model)}</small></div></td>
        <td>${kindBadge(m.kind)}</td>
        <td>${c ? esc(c.label) + (needsKey(c) ? ` <span class="badge bad">${icon("alert")}No key</span>` : "") : '<span class="badge bad">Missing</span>'}</td>
        <td class="r num">${m.price ? `${m.price.input} · ${m.price.output} <span class="muted">${esc(m.price.currency)}</span>` : '<span class="muted">from provider</span>'}</td>
        <td class="r"><div class="row" style="justify-content:flex-end">
          <span class="test-out" data-out="${esc(m.id)}" aria-live="polite"></span>
          <button class="btn sm" data-test="${esc(m.id)}" type="button">${icon("bolt")}Test</button>
          <button class="btn sm ghost icon-only" data-edit-model="${esc(m.id)}" type="button" aria-label="Edit ${esc(m.name)}">${icon("edit")}</button>
          <button class="btn sm ghost icon-only danger" data-del-model="${esc(m.id)}" type="button" aria-label="Delete ${esc(m.name)}">${icon("trash")}</button>
        </div></td></tr>`;
    }).join("")}</tbody></table></div>`;
}

function modelEditor(m?: ModelConfig) {
  const connId = m?.connection ?? s.connections.find(c => presetOf(c).id !== "demo")?.id ?? s.connections[0].id;
  const c = s.connections.find(x => x.id === connId)!;
  const kinds = presetOf(c).kinds;
  const kind = m?.kind ?? kinds[0];
  return `<form class="editor" id="model-form" novalidate style="border-radius:0;border-bottom:1px solid var(--border)">
    <h3>${m ? `Edit ${esc(m.name)}` : "Add a model"}</h3>
    <div class="grid-2">
      <label class="field"><span>Provider</span><select name="connection">${s.connections.map(x => `<option value="${esc(x.id)}" ${x.id === connId ? "selected" : ""}>${esc(x.label)}</option>`).join("")}</select></label>
      <div class="field"><span id="kind-l">Type</span><div class="seg" role="radiogroup" aria-labelledby="kind-l">
        ${(["decision", "chat"] as const).map(k => `<label><input type="radio" name="kind" value="${k}" ${k === kind ? "checked" : ""} ${kinds.includes(k) ? "" : "disabled"}><span>${k === "decision" ? "Decision model" : "LLM (chat)"}</span></label>`).join("")}
      </div><small>Decision models pick an option directly. LLMs are asked to reply with the option key.</small></div>
    </div>
    <div class="grid-2">
      <label class="field"><span>Model id</span><div class="input-btn">
        <input name="model" class="mono" required list="model-ids" value="${esc(m?.model ?? "")}" placeholder="e.g. typesafe/jev-1.14" autocomplete="off" spellcheck="false">
        <button class="btn" type="button" id="load-ids">${icon("refresh")}Load list</button></div>
        <datalist id="model-ids"></datalist><small id="ids-help">Type it, or load the provider's list.</small></label>
      <label class="field"><span>Display name</span><input name="name" value="${esc(m?.name ?? "")}" placeholder="Shown in results" autocomplete="off"></label>
    </div>
    <div class="grid-3">
      <label class="field"><span>Input price / 1M tokens</span><input name="pin" type="number" min="0" step="any" inputmode="decimal" value="${m?.price?.input ?? ""}" placeholder="optional"></label>
      <label class="field"><span>Output price / 1M tokens</span><input name="pout" type="number" min="0" step="any" inputmode="decimal" value="${m?.price?.output ?? ""}" placeholder="optional"></label>
      <label class="field"><span>Currency</span><input name="cur" value="${esc(m?.price?.currency ?? "USD")}" autocomplete="off"></label>
    </div>
    <small class="muted">Leave prices empty if the provider reports what it charged (Paasta does). Otherwise cost shows as —.</small>
    <details class="adv"><summary>${icon("chevron")}Advanced</summary><div>
      <div class="grid-3">
        <label class="field"><span>Parallel requests</span><input name="concurrency" type="number" min="1" max="64" value="${m?.concurrency ?? 4}"></label>
        <label class="field"><span>Timeout (seconds)</span><input name="timeout" type="number" min="5" max="900" value="${m?.timeoutSec ?? 120}"></label>
        <label class="field"><span>Endpoint path</span><input name="path" class="mono" value="${esc(m?.path ?? "")}" placeholder="default" spellcheck="false"></label>
      </div>
      <label class="field"><span>Extra request fields (JSON)</span><textarea name="extra" rows="3" spellcheck="false" placeholder='{"reasoning": {"enabled": false}}'>${m?.extra ? esc(JSON.stringify(m.extra, null, 2)) : ""}</textarea>
        <small>Merged into every request body, e.g. to turn reasoning off.</small></label>
    </div></details>
    <div class="row">
      <button class="btn primary" type="submit">${icon("check")}${m ? "Save" : "Add model"}</button>
      <button class="btn" type="button" id="test-form">${icon("bolt")}Test</button>
      <button class="btn ghost" type="button" data-cancel>Cancel</button>
      <span class="test-out" id="form-out" aria-live="polite"></span>
    </div>
  </form>`;
}

function parseJson(v: string, field: string): any {
  if (!v.trim()) return undefined;
  try {
    const o = JSON.parse(v);
    if (!o || typeof o !== "object" || Array.isArray(o)) throw new Error();
    return o;
  } catch { throw new Error(`${field} must be a JSON object`); }
}

function readModel(f: HTMLFormElement, id: string | null): ModelConfig {
  const v = (n: string) => (f.elements.namedItem(n) as HTMLInputElement).value.trim();
  const model = v("model");
  if (!model) { (f.elements.namedItem("model") as HTMLInputElement).setAttribute("aria-invalid", "true"); throw new Error("Enter a model id"); }
  const pin = v("pin"), pout = v("pout");
  const old = s.models.find(m => m.id === id);
  return {
    id: id ?? uniqueId(v("name") || model, new Set(s.models.map(m => m.id))),
    name: v("name") || model.split("/").pop()!,
    connection: v("connection"),
    kind: (f.querySelector<HTMLInputElement>('input[name="kind"]:checked')?.value ?? "chat") as ModelConfig["kind"],
    model,
    ...(pin || pout ? { price: { input: Number(pin) || 0, output: Number(pout) || 0, currency: v("cur") || "USD" } } : {}),
    concurrency: Math.max(1, Math.min(64, Number(v("concurrency")) || 4)),
    timeoutSec: Math.max(5, Math.min(900, Number(v("timeout")) || 120)),
    ...(v("path") ? { path: v("path") } : {}),
    ...(parseJson(v("extra"), "Extra request fields") ? { extra: parseJson(v("extra"), "Extra request fields") } : {}),
    enabled: old?.enabled ?? true,
  };
}

function showTest(out: HTMLElement, r: any) {
  out.className = `test-out ${r.ok ? "ok" : "bad"}`;
  out.innerHTML = r.ok
    ? `${icon("check")}Works · answered <code>${esc(r.answer)}</code> in ${fmtMs(r.ms)}`
    : `${icon("alert")}${esc(r.note ?? r.error ?? "Failed")}`;
  out.title = r.error ?? "";
}

function wire() {
  $("#add-conn")?.addEventListener("click", () => { editing = { type: "conn", id: null }; draw(); $<HTMLSelectElement>('#conn-form [name="preset"]').focus(); });
  $("#add-model")?.addEventListener("click", () => { editing = { type: "model", id: null }; draw(); $<HTMLInputElement>('#model-form [name="model"]').focus(); });
  for (const b of $$("[data-edit-conn]")) b.addEventListener("click", () => { editing = { type: "conn", id: b.dataset.editConn! }; draw(); $<HTMLInputElement>('#conn-form [name="label"]').focus(); });
  for (const b of $$("[data-edit-model]")) b.addEventListener("click", () => { editing = { type: "model", id: b.dataset.editModel! }; draw(); $<HTMLInputElement>('#model-form [name="model"]').focus(); });
  for (const b of $$("[data-cancel]")) b.addEventListener("click", () => { editing = null; draw(); });

  for (const cb of $$<HTMLInputElement>("[data-toggle]")) cb.addEventListener("change", () => busy(null, async () => {
    await save({ ...s, models: s.models.map(m => (m.id === cb.dataset.toggle ? { ...m, enabled: cb.checked } : m)) });
    draw();
  }));
  for (const b of $$<HTMLButtonElement>("[data-del-model]")) b.addEventListener("click", () => {
    const m = s.models.find(x => x.id === b.dataset.delModel)!;
    if (!confirm(`Delete ${m.name}? Past results keep its answers.`)) return;
    busy(b, async () => { await save({ ...s, models: s.models.filter(x => x.id !== m.id) }); toast(`Deleted ${m.name}`); draw(); });
  });
  for (const b of $$<HTMLButtonElement>("[data-test]")) b.addEventListener("click", () => busy(b, async () => {
    const out = $(`[data-out="${CSS.escape(b.dataset.test!)}"]`);
    out.className = "test-out"; out.textContent = "Testing…";
    showTest(out, await api("test", { body: { model: s.models.find(m => m.id === b.dataset.test) } }));
  }));

  const cf = $<HTMLFormElement>("#conn-form");
  if (cf) {
    const sel = cf.elements.namedItem("preset") as HTMLSelectElement;
    sel.addEventListener("change", () => {
      const p = presets.find(x => x.id === sel.value)!;
      (cf.elements.namedItem("label") as HTMLInputElement).value = p.label;
      (cf.elements.namedItem("baseUrl") as HTMLInputElement).value = p.baseUrl;
      $("#preset-help").innerHTML = presetHelp(p);
      $("#key-field").hidden = !p.keyHint;
    });
    cf.addEventListener("submit", e => {
      e.preventDefault();
      busy(cf.querySelector("button[type=submit]"), async () => {
        const v = (n: string) => ((cf.elements.namedItem(n) as HTMLInputElement | null)?.value ?? "").trim();
        const old = s.connections.find(c => c.id === editing!.id);
        const presetId = old?.preset ?? sel.value;
        const id = old?.id ?? uniqueId(v("label") || presetId, new Set(s.connections.map(c => c.id)));
        const conn: PubConn = { id, preset: presetId, label: v("label"), baseUrl: v("baseUrl"), hasKey: !!old?.hasKey, ...(parseJson(v("headers"), "Extra headers") ? { headers: parseJson(v("headers"), "Extra headers") } : {}) };
        const remove = (cf.elements.namedItem("removeKey") as HTMLInputElement | null)?.checked;
        const key = remove ? "" : v("apiKey") || undefined;
        await save({ ...s, connections: old ? s.connections.map(c => (c.id === id ? conn : c)) : [...s.connections, conn] }, { [id]: key });
        toast(old ? `Saved ${conn.label}` : `Added ${conn.label}. Now add a model from it.`);
        editing = old ? null : { type: "model", id: null };
        draw();
        if (!old) (cf.ownerDocument.querySelector('#model-form [name="connection"]') as HTMLSelectElement | null)?.dispatchEvent(new Event("change"));
      });
    });
    $("#del-conn")?.addEventListener("click", e => {
      const c = s.connections.find(x => x.id === editing!.id)!;
      const used = s.models.filter(m => m.connection === c.id);
      if (!confirm(`Delete ${c.label}${used.length ? ` and its ${used.length} model(s)` : ""}? Its saved key is removed too.`)) return;
      busy(e.currentTarget as HTMLButtonElement, async () => {
        await save({ connections: s.connections.filter(x => x.id !== c.id), models: s.models.filter(m => m.connection !== c.id) });
        toast(`Deleted ${c.label}`); editing = null; draw();
      });
    });
  }

  const mf = $<HTMLFormElement>("#model-form");
  if (mf) {
    const connSel = mf.elements.namedItem("connection") as HTMLSelectElement;
    const syncKinds = () => {
      const kinds = presetOf(s.connections.find(c => c.id === connSel.value)!).kinds;
      const radios = $$<HTMLInputElement>('input[name="kind"]', mf);
      for (const r of radios) r.disabled = !kinds.includes(r.value as "decision" | "chat");
      if (!radios.some(r => r.checked && !r.disabled)) radios.find(r => !r.disabled)!.checked = true;
      $("#model-ids").innerHTML = "";
    };
    connSel.addEventListener("change", syncKinds);
    syncKinds();
    $("#load-ids").addEventListener("click", e => busy(e.currentTarget as HTMLButtonElement, async () => {
      const kind = mf.querySelector<HTMLInputElement>('input[name="kind"]:checked')!.value;
      const help = $("#ids-help");
      try {
        const ids = await api<string[]>(`connections/${encodeURIComponent(connSel.value)}/models?kind=${kind}`);
        $("#model-ids").innerHTML = ids.map(i => `<option value="${esc(i)}">`).join("");
        help.className = ""; help.textContent = ids.length ? `${ids.length} models loaded. Start typing to filter.` : "The provider returned an empty list.";
        if (ids.length) (mf.elements.namedItem("model") as HTMLInputElement).focus();
      } catch (err) {
        help.className = "err"; help.textContent = `Couldn't load the list: ${(err as Error).message}`;
      }
    }));
    $("#test-form").addEventListener("click", e => busy(e.currentTarget as HTMLButtonElement, async () => {
      const out = $("#form-out");
      out.className = "test-out"; out.textContent = "Testing…";
      showTest(out, await api("test", { body: { model: readModel(mf, editing!.id) } }));
    }));
    mf.addEventListener("submit", e => {
      e.preventDefault();
      busy(mf.querySelector("button[type=submit]"), async () => {
        const m = readModel(mf, editing!.id);
        const exists = s.models.some(x => x.id === m.id);
        await save({ ...s, models: exists ? s.models.map(x => (x.id === m.id ? m : x)) : [...s.models, m] });
        toast(exists ? `Saved ${m.name}` : `Added ${m.name}`);
        editing = null; draw();
      });
    });
  }
}
