// Datasets in, results and leaderboard out. No I/O here, so it is easy to test.
import type { Item, ModelConfig, ModelSummary, Result, RunMeta } from "./types.ts";

/** Accepts JSONL (one item per line) or a JSON array. Throws with the line/index of the first bad item. */
export function parseDataset(text: string, name: string): Item[] {
  const t = text.trim();
  let raw: unknown[];
  if (t.startsWith("[")) {
    raw = JSON.parse(t);
  } else {
    raw = t.split(/\r?\n/).filter(l => l.trim()).map((l, i) => {
      try { return JSON.parse(l); } catch (e) { throw new Error(`line ${i + 1}: ${(e as Error).message}`); }
    });
  }
  const ids = new Set<string>();
  return raw.map((x, i) => {
    const it = validateItem(x, `${name}-${String(i + 1).padStart(3, "0")}`);
    if (!it.ok) throw new Error(`item ${i + 1}: ${it.reason}`);
    if (ids.has(it.item.id)) throw new Error(`item ${i + 1}: duplicate id ${it.item.id}`);
    ids.add(it.item.id);
    return it.item;
  });
}

/** Pulls question objects out of model output or a messy paste: a JSON array (even one cut off mid-way), JSONL, or loose objects. */
export function extractObjects(text: string): unknown[] {
  const t = text.replace(/```(?:json)?/g, "").trim();
  try {
    const v = JSON.parse(t);
    if (Array.isArray(v)) return v;
    if (v && typeof v === "object") return Array.isArray((v as any).items) ? (v as any).items : [v];
  } catch { /* fall through to the scan */ }
  const out: unknown[] = [];
  let depth = 0, inStr = false, esc = false, start = -1;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (inStr) { if (esc) esc = false; else if (c === "\\") esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true;
    else if (c === "{") { if (depth++ === 0) start = i; }
    else if (c === "}" && depth > 0 && --depth === 0 && start >= 0) {
      try { out.push(JSON.parse(t.slice(start, i + 1))); } catch { /* skip a broken object */ }
      start = -1;
    }
  }
  return out;
}

export function validateItem(x: any, fallbackId: string): { ok: true; item: Item } | { ok: false; reason: string } {
  if (!x || typeof x !== "object") return { ok: false, reason: "not an object" };
  if (typeof x.text !== "string" || !x.text.trim()) return { ok: false, reason: "text is empty" };
  const type = x.type ?? "choice";
  if (type !== "choice" && type !== "noul") return { ok: false, reason: 'type must be "choice" or "noul"' };
  const o = x.options;
  if (!o || typeof o !== "object" || Array.isArray(o)) return { ok: false, reason: "options must be {key: description}" };
  const keys = Object.keys(o);
  if (keys.length < 2 || keys.length > 100) return { ok: false, reason: "options needs 2 to 100 keys" };
  if (keys.some(k => typeof o[k] !== "string" || !o[k].trim())) return { ok: false, reason: "every option needs a description" };
  if (type === "noul" && (keys.length !== 2 || !("true" in o) || !("false" in o))) return { ok: false, reason: "noul options must be exactly true and false" };
  if (!keys.includes(x.answer)) return { ok: false, reason: `answer ${JSON.stringify(x.answer)} is not one of the options` };
  return { ok: true, item: { id: String(x.id ?? fallbackId), text: x.text.trim(), question: String(x.question ?? "").trim() || "Which option fits the text best?", type, options: o, answer: x.answer } };
}

export function percentile(xs: number[], p: number): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const pos = (p / 100) * (s.length - 1), lo = Math.floor(pos), hi = Math.ceil(pos);
  return s[lo] + (s[hi] - s[lo]) * (pos - lo);
}

export function summarize(meta: RunMeta, results: Result[]): ModelSummary[] {
  return meta.models.map(m => {
    const rs = results.filter(r => r.model === m.id);
    const ok = rs.filter(r => !r.error);
    const ms = ok.map(r => r.ms!).filter(x => x != null);
    const correct = rs.filter(r => r.correct).length;
    const costed = ok.filter(r => r.cost != null);
    const units = new Set(costed.map(r => r.costUnit));
    // mixed units cannot be summed honestly, so show none
    const cost = costed.length && units.size === 1 ? costed.reduce((s, r) => s + r.cost!, 0) : null;
    return {
      ...m, items: meta.total, done: rs.length, correct, errors: rs.length - ok.length,
      accuracy: rs.length ? correct / rs.length : 0,
      p50: percentile(ms, 50), p95: percentile(ms, 95),
      cost, costUnit: cost == null ? null : [...units][0] ?? null,
      costPerCorrect: cost != null && correct ? cost / correct : null,
    };
  }).sort((a, b) => b.accuracy - a.accuracy || (a.p50 ?? Infinity) - (b.p50 ?? Infinity));
}

/** Runs every model on every item. Each model has its own pool, so a slow or rate-limited one never holds up the others. */
export async function runAll(
  models: ModelConfig[], items: Item[],
  askOne: (m: ModelConfig, item: Item, signal: AbortSignal) => Promise<Omit<Result, "model" | "item" | "expected" | "correct" | "error">>,
  onResult: (r: Result) => void, signal: AbortSignal,
): Promise<void> {
  await Promise.all(models.map(async m => {
    let next = 0;
    const worker = async () => {
      while (next < items.length && !signal.aborted) {
        const item = items[next++];
        let r: Result;
        try {
          const a = await askOne(m, item, signal);
          r = { ...a, model: m.id, item: item.id, expected: item.answer, correct: a.answer === item.answer, error: null };
        } catch (e) {
          if (signal.aborted) return;
          r = { model: m.id, item: item.id, expected: item.answer, correct: false, answer: null, ms: null, inTok: null, outTok: null, cost: null, costUnit: null, error: (e as Error).message };
        }
        onResult(r);
      }
    };
    await Promise.all(Array.from({ length: Math.max(1, Math.min(m.concurrency ?? 4, items.length)) }, worker));
  }));
}
