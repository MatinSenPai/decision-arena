// How to ask one model one question, for every kind of provider.
// Almost every LLM host speaks the OpenAI chat format, so most presets are just a base URL.
import type { Api, Connection, Item, ModelConfig, Preset } from "./types.ts";

export const PRESETS: Preset[] = [
  { id: "demo", label: "Demo (offline, fake answers)", baseUrl: "demo://", kinds: ["decision", "chat"], chatApi: "demo", keyHint: "" },
  { id: "paasta", label: "Paasta Cloud", baseUrl: "https://console.paasta.cloud/api/ai/v1/", kinds: ["decision", "chat"], chatApi: "openai", decisionPath: "decisions", keyHint: "console.paasta.cloud", docs: "https://paasta.cloud/docs/ai-api" },
  { id: "laya", label: "Laya (local laya-serve)", baseUrl: "http://127.0.0.1:8000/", kinds: ["decision"], chatApi: "openai", decisionPath: "v1/systemone", keyHint: "", docs: "https://github.com/NandhaKishorM/laya" },
  { id: "openai", label: "OpenAI", baseUrl: "https://api.openai.com/v1/", kinds: ["chat"], chatApi: "openai", keyHint: "platform.openai.com/api-keys" },
  { id: "anthropic", label: "Anthropic", baseUrl: "https://api.anthropic.com/v1/", kinds: ["chat"], chatApi: "anthropic", keyHint: "console.anthropic.com" },
  { id: "gemini", label: "Google Gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai/", kinds: ["chat"], chatApi: "openai", keyHint: "aistudio.google.com/apikey" },
  { id: "deepseek", label: "DeepSeek", baseUrl: "https://api.deepseek.com/v1/", kinds: ["chat"], chatApi: "openai", keyHint: "platform.deepseek.com" },
  { id: "openrouter", label: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1/", kinds: ["chat"], chatApi: "openai", keyHint: "openrouter.ai/keys" },
  { id: "groq", label: "Groq", baseUrl: "https://api.groq.com/openai/v1/", kinds: ["chat"], chatApi: "openai", keyHint: "console.groq.com/keys" },
  { id: "together", label: "Together AI", baseUrl: "https://api.together.xyz/v1/", kinds: ["chat"], chatApi: "openai", keyHint: "api.together.ai" },
  { id: "mistral", label: "Mistral", baseUrl: "https://api.mistral.ai/v1/", kinds: ["chat"], chatApi: "openai", keyHint: "console.mistral.ai" },
  { id: "xai", label: "xAI", baseUrl: "https://api.x.ai/v1/", kinds: ["chat"], chatApi: "openai", keyHint: "console.x.ai" },
  { id: "ollama", label: "Ollama (local)", baseUrl: "http://127.0.0.1:11434/v1/", kinds: ["chat"], chatApi: "openai", keyHint: "" },
  { id: "lmstudio", label: "LM Studio (local)", baseUrl: "http://127.0.0.1:1234/v1/", kinds: ["chat"], chatApi: "openai", keyHint: "" },
  { id: "custom", label: "Custom endpoint", baseUrl: "", kinds: ["decision", "chat"], chatApi: "openai", decisionPath: "decisions", keyHint: "your provider" },
];

export const preset = (id: string): Preset => PRESETS.find(p => p.id === id) ?? PRESETS[PRESETS.length - 1];

export const LLM_SYSTEM = "You are a classifier. Read the text and answer the question by picking exactly one option key. " +
  'Reply with JSON only, no explanation: {"answer": "<option key>"}';

export class ModelError extends Error {
  status?: number;
  constructor(msg: string, status?: number) { super(msg); this.status = status; }
}

const RETRYABLE = new Set([429, 500, 502, 503, 504]);
const sleep = (ms: number, signal?: AbortSignal) => new Promise<void>((res, rej) => {
  const t = setTimeout(res, ms);
  signal?.addEventListener("abort", () => { clearTimeout(t); rej(signal.reason); }, { once: true });
});

export function join(base: string, path: string): string {
  return base.replace(/\/+$/, "") + "/" + path.replace(/^\/+/, "");
}

export function authHeaders(c: Connection, api: Api): Record<string, string> {
  const h: Record<string, string> = { "Content-Type": "application/json", "User-Agent": "decision-arena", ...(c.headers ?? {}) };
  if (c.apiKey) {
    if (api === "anthropic") { h["x-api-key"] = c.apiKey; h["anthropic-version"] = "2023-06-01"; }
    else h["Authorization"] = "Bearer " + c.apiKey;
  }
  return h;
}

/** POST JSON, retrying rate limits and gateway errors. ms is the time of the successful try only. */
export async function post(url: string, body: unknown, headers: Record<string, string>, timeoutSec: number, signal?: AbortSignal, retries = 5) {
  for (let attempt = 0; ; attempt++) {
    const t0 = performance.now();
    let r: Response;
    try {
      const sig = AbortSignal.any([AbortSignal.timeout(timeoutSec * 1000), ...(signal ? [signal] : [])]);
      r = await fetch(url, { method: "POST", headers, body: JSON.stringify(body), signal: sig });
    } catch (e) {
      if (signal?.aborted) throw signal.reason;
      if (attempt < retries) { await sleep(2 ** attempt * 1000, signal); continue; }
      throw new ModelError(`network: ${(e as Error).cause ?? (e as Error).message}`);
    }
    const text = await r.text();
    const ms = performance.now() - t0;
    if (RETRYABLE.has(r.status) && attempt < retries) {
      const ra = Number(r.headers.get("retry-after") ?? NaN); // seconds form only; dates fall back to backoff
      await sleep(Math.min(60, Number.isFinite(ra) ? ra : 2 ** attempt * 2) * 1000, signal);
      continue;
    }
    if (!r.ok) throw new ModelError(`HTTP ${r.status}: ${text.slice(0, 300)}`, r.status);
    try { return { data: JSON.parse(text) as any, ms }; }
    catch { throw new ModelError(`not JSON: ${text.slice(0, 200)}`); }
  }
}

/** LLMs wrap JSON in prose or code fences; fall back to the first option key they mention. */
export function parseLLMAnswer(content: string | null | undefined, keys: string[]): string | null {
  if (!content) return null;
  const m = content.match(/\{[\s\S]*\}/);
  if (m) {
    try {
      const a = String(JSON.parse(m[0]).answer);
      if (keys.includes(a)) return a;
    } catch { /* fall through to the key scan */ }
  }
  const esc = (k: string) => k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return keys.find(k => new RegExp(`(^|[^\\w])${esc(k)}($|[^\\w])`).test(content)) ?? null;
}

function userPrompt(item: Item): string {
  const opts = Object.entries(item.options).map(([k, v]) => `- ${k}: ${v}`).join("\n");
  return `Text:\n${item.text}\n\nQuestion: ${item.question}\nOptions:\n${opts}`;
}

// Offline stand-in that answers by word overlap, so the whole app works with no key. Its scores mean nothing.
export function demoGuess(text: string, options: Record<string, string>): string {
  const words = new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
  const score = (k: string) => (`${k} ${options[k]}`.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter(w => words.has(w)).length;
  return Object.keys(options).reduce((a, b) => (score(b) > score(a) ? b : a));
}

export interface Answer { answer: string | null; ms: number; inTok: number | null; outTok: number | null; cost: number | null; costUnit: string | null }

export async function ask(m: ModelConfig, c: Connection, item: Item, signal?: AbortSignal): Promise<Answer> {
  const p = preset(c.preset);
  const keys = Object.keys(item.options);
  const api: Api = m.kind === "decision" ? (p.chatApi === "demo" ? "demo" : "decisions") : p.chatApi;
  const timeout = m.timeoutSec ?? 120;
  let answer: string | null, ms: number, inTok: number | null = null, outTok: number | null = null, data: any = {};

  if (api === "demo") {
    const t0 = performance.now();
    await sleep(m.kind === "decision" ? 40 + Math.random() * 60 : 350 + Math.random() * 600, signal);
    answer = demoGuess(item.text, item.options);
    ms = performance.now() - t0;
    inTok = 150; outTok = m.kind === "decision" ? 1 : 12;
  } else if (api === "decisions") {
    const q = { type: item.type, instructions: item.question, criteria: item.options };
    const body = { model: m.model, state: item.text, questions: { q }, ...m.extra };
    ({ data, ms } = await post(join(c.baseUrl, m.path ?? p.decisionPath ?? "decisions"), body, authHeaders(c, api), timeout, signal));
    const a = data.answers?.q ?? {};
    answer = item.type === "choice" ? (a.choice ?? null) : typeof a.noul === "number" ? String(a.noul >= 0.5) : null;
    inTok = data.usage?.input_tokens ?? null; outTok = data.usage?.output_tokens ?? null;
  } else if (api === "anthropic") {
    const body = { model: m.model, max_tokens: 64, temperature: 0, system: LLM_SYSTEM, messages: [{ role: "user", content: userPrompt(item) }], ...m.extra };
    ({ data, ms } = await post(join(c.baseUrl, m.path ?? "messages"), body, authHeaders(c, api), timeout, signal));
    const text = (data.content ?? []).filter((b: any) => b.type === "text").map((b: any) => b.text).join("");
    answer = parseLLMAnswer(text, keys);
    inTok = data.usage?.input_tokens ?? null; outTok = data.usage?.output_tokens ?? null;
  } else {
    const body = { model: m.model, temperature: 0, messages: [{ role: "system", content: LLM_SYSTEM }, { role: "user", content: userPrompt(item) }], ...m.extra };
    ({ data, ms } = await post(join(c.baseUrl, m.path ?? "chat/completions"), body, authHeaders(c, api), timeout, signal));
    answer = parseLLMAnswer(data.choices?.[0]?.message?.content, keys);
    inTok = data.usage?.prompt_tokens ?? data.usage?.input_tokens ?? null;
    outTok = data.usage?.completion_tokens ?? data.usage?.output_tokens ?? null;
  }

  // what the provider says it charged beats our own estimate
  const charged = data.paasta?.charged_toman;
  let cost: number | null = null, costUnit: string | null = null;
  if (typeof charged === "number") { cost = charged; costUnit = "toman"; }
  else if (m.price && inTok != null) {
    cost = (inTok * m.price.input + (outTok ?? 0) * m.price.output) / 1e6;
    costUnit = m.price.currency || "USD";
  }
  return { answer, ms: Math.round(ms), inTok, outTok, cost, costUnit };
}

/** Free-form chat completion, for drafting questions. */
export async function complete(m: ModelConfig, c: Connection, system: string, user: string): Promise<string> {
  const p = preset(c.preset);
  if (p.chatApi === "demo") {
    const ex = [["My card was charged twice this month.", "billing"], ["The app crashes when I open settings.", "technical"], ["Refund me and also fix the login bug!", "human"], ["Do you have a student discount?", "billing"], ["Great service, thanks!", "other"]];
    const n = Number(user.match(/Write (\d+)/)?.[1] ?? 5);
    return JSON.stringify(Array.from({ length: n }, (_, i) => ({ text: `${ex[i % ex.length][0]}${i >= ex.length ? ` (${i + 1})` : ""}`, question: "Which support queue should handle this message?",
      options: { billing: "Payment, invoice or refund", technical: "Something is broken", human: "Several problems, needs a person", other: "None of these" }, answer: ex[i % ex.length][1] })));
  }
  const timeout = Math.max(m.timeoutSec ?? 120, 180);
  if (p.chatApi === "anthropic") {
    const { data } = await post(join(c.baseUrl, m.path ?? "messages"), { model: m.model, max_tokens: 8000, system, messages: [{ role: "user", content: user }], ...m.extra }, authHeaders(c, "anthropic"), timeout);
    return (data.content ?? []).filter((b: any) => b.type === "text").map((b: any) => b.text).join("");
  }
  const { data } = await post(join(c.baseUrl, m.path ?? "chat/completions"), { model: m.model, messages: [{ role: "system", content: system }, { role: "user", content: user }], ...m.extra }, authHeaders(c, "openai"), timeout);
  return data.choices?.[0]?.message?.content ?? "";
}

/** Model ids the provider offers, for the picker. Missing endpoints just return []. */
export async function listModels(c: Connection, kind: "decision" | "chat"): Promise<string[]> {
  const p = preset(c.preset);
  if (p.chatApi === "demo") return kind === "decision" ? ["demo-decision"] : ["demo-llm"];
  const path = kind === "decision" ? (p.id === "paasta" ? "decisions/models" : "models") : "models";
  const r = await fetch(join(c.baseUrl, path), { headers: authHeaders(c, p.chatApi), signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new ModelError(`HTTP ${r.status}: ${(await r.text()).slice(0, 200)}`, r.status);
  const j: any = await r.json();
  const list: any[] = j.data ?? j.models ?? [];
  return list.map(x => (typeof x === "string" ? x : x.id ?? x.name)).filter(Boolean).sort();
}
