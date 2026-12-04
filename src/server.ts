// Local web app: serves the UI and a small JSON API. Binds to 127.0.0.1 only; API keys never leave this process
// except in requests to the provider they belong to.
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFileSync, existsSync } from "node:fs";
import { join, extname } from "node:path";
import { stripTypeScriptTypes } from "node:module";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { PRESETS, ask, complete, listModels, preset } from "./providers.ts";
import { extractObjects, runAll, summarize, validateItem } from "./bench.ts";
import * as store from "./store.ts";
import type { Connection, ModelConfig, Result, RunMeta, Settings } from "./types.ts";

const PORT = Number(process.env.PORT ?? 5177);
const WEB = join(store.ROOT, "web");
const MIME: Record<string, string> = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".ts": "text/javascript; charset=utf-8", ".svg": "image/svg+xml" };

class HttpError extends Error {
  code: number;
  constructor(code: number, msg: string) { super(msg); this.code = code; }
}

// ── live runs
const active = new Map<string, { abort: AbortController; listeners: Set<ServerResponse> }>();

function emit(id: string, event: unknown) {
  const run = active.get(id);
  if (!run) return;
  const line = `data: ${JSON.stringify(event)}\n\n`;
  for (const res of run.listeners) res.write(line);
}

function startRun(dataset: string, modelIds: string[]): RunMeta {
  const settings = store.loadSettings();
  const models = modelIds.map(id => settings.models.find(m => m.id === id)).filter((m): m is ModelConfig => !!m);
  if (!models.length) throw new HttpError(400, "pick at least one model");
  const conns = new Map(settings.connections.map(c => [c.id, c]));
  for (const m of models) {
    const c = conns.get(m.connection);
    if (!c) throw new HttpError(400, `${m.name}: its provider was deleted`);
    if (preset(c.preset).keyHint && !c.apiKey) throw new HttpError(400, `${m.name}: add an API key for ${c.label} first`);
  }
  const items = store.loadDataset(dataset);
  if (!items.length) throw new HttpError(400, "this dataset has no questions yet");
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\..+/, "").replace("T", "-");
  const meta: RunMeta = {
    id: `${stamp}-${randomUUID().slice(0, 6)}`, dataset, started: new Date().toISOString(), finished: null, status: "running", total: items.length,
    models: models.map(m => ({ id: m.id, name: m.name, kind: m.kind, model: m.model, provider: conns.get(m.connection)!.label })),
  };
  store.createRun(meta, items);
  const abort = new AbortController();
  active.set(meta.id, { abort, listeners: new Set() });

  const onResult = (r: Result) => { store.appendResult(meta.id, r); emit(meta.id, { type: "result", result: r }); };
  runAll(models, items, (m, item, signal) => ask(m, conns.get(m.connection)!, item, signal), onResult, abort.signal)
    .then(() => { meta.status = abort.signal.aborted ? "stopped" : "done"; })
    .catch(e => { meta.status = "failed"; meta.error = String(e?.message ?? e); })
    .finally(() => {
      meta.finished = new Date().toISOString();
      store.saveMeta(meta);
      emit(meta.id, { type: "status", meta });
      for (const res of active.get(meta.id)?.listeners ?? []) res.end();
      active.delete(meta.id);
    });
  return meta;
}

// ── settings: keys are write-only from the browser's point of view
type PublicConnection = Omit<Connection, "apiKey"> & { hasKey: boolean };
const publicSettings = (s: Settings) => ({
  connections: s.connections.map(({ apiKey, ...c }): PublicConnection => ({ ...c, hasKey: !!apiKey })),
  models: s.models,
});

const ID = /^[\w.-]{1,64}$/;
function mergeSettings(body: any): Settings {
  const old = store.loadSettings();
  if (!Array.isArray(body?.connections) || !Array.isArray(body?.models)) throw new HttpError(400, "connections and models must be lists");
  const connections: Connection[] = body.connections.map((c: any) => {
    if (!ID.test(c.id)) throw new HttpError(400, `bad provider id ${c.id}`);
    const p = PRESETS.find(x => x.id === c.preset);
    if (!p) throw new HttpError(400, `unknown provider type ${c.preset}`);
    const baseUrl = String(c.baseUrl || p.baseUrl);
    if (p.id !== "demo" && !/^https?:\/\//.test(baseUrl)) throw new HttpError(400, `${c.label}: base URL must start with http:// or https://`);
    const prev = old.connections.find(o => o.id === c.id);
    // undefined keeps the stored key, "" removes it, anything else replaces it
    const apiKey = c.apiKey === undefined ? prev?.apiKey : String(c.apiKey).trim() || undefined;
    const headers = c.headers && typeof c.headers === "object" ? Object.fromEntries(Object.entries(c.headers).map(([k, v]) => [k, String(v)])) : undefined;
    return { id: c.id, preset: p.id, label: String(c.label || p.label).slice(0, 80), baseUrl, ...(apiKey ? { apiKey } : {}), ...(headers && Object.keys(headers).length ? { headers } : {}) };
  });
  const ids = new Set(connections.map(c => c.id));
  const models: ModelConfig[] = body.models.map((m: any) => {
    if (!ID.test(m.id)) throw new HttpError(400, `bad model id ${m.id}`);
    if (!ids.has(m.connection)) throw new HttpError(400, `${m.name}: pick a provider`);
    if (m.kind !== "decision" && m.kind !== "chat") throw new HttpError(400, `${m.name}: kind must be decision or chat`);
    if (!String(m.model || "").trim()) throw new HttpError(400, `${m.name || m.id}: model id is empty`);
    return m;
  });
  return { connections, models };
}

// ── http plumbing
function send(res: ServerResponse, code: number, body: unknown) {
  res.writeHead(code, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
}

async function readJson(req: IncomingMessage): Promise<any> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const c of req) {
    size += c.length;
    if (size > 5_000_000) throw new HttpError(413, "request too large");
    chunks.push(c);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"); }
  catch { throw new HttpError(400, "body is not JSON"); }
}

const tsCache = new Map<string, string>();
function serveStatic(res: ServerResponse, path: string) {
  const rel = path === "/" ? "index.html" : path.slice(1);
  if (rel.includes("..") || !/^[\w./-]+$/.test(rel)) throw new HttpError(404, "not found");
  // the UI shares these two files with the server; nothing else under src/ is served
  if (rel.startsWith("src/") && rel !== "src/types.ts" && rel !== "src/bench.ts") throw new HttpError(404, "not found");
  const file = rel.startsWith("src/") ? join(store.ROOT, rel) : join(WEB, rel);
  if (!existsSync(file) || !MIME[extname(file)]) throw new HttpError(404, "not found");
  let body: string | Buffer = readFileSync(file);
  if (file.endsWith(".ts")) {
    const key = file + body.length;
    if (!tsCache.has(key)) tsCache.set(key, stripTypeScriptTypes(body.toString("utf8")));
    body = tsCache.get(key)!;
  }
  res.writeHead(200, {
    "Content-Type": MIME[extname(file)], "Cache-Control": "no-cache",
    "Content-Security-Policy": "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'",
    "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer",
  });
  res.end(body);
}

const GEN_SYSTEM = `You write test questions for comparing decision models with LLMs on classification.
Return ONLY a JSON array, no prose. Each element:
{"text": "<the input to classify, in the language the user asks for>", "question": "<the question, in English>", "type": "choice", "options": {"<short_snake_case_key>": "<short English description>"}, "answer": "<the correct key>"}
For yes/no questions use "type": "noul" and options exactly {"true": "...", "false": "..."}.
Rules: 2 to 6 options; exactly one clearly correct answer that a careful human would agree with; vary length, tone and difficulty; include some tricky but fair cases.`;

const SAMPLE = { id: "test", text: "I was charged twice for my subscription.", question: "Which support queue should handle this message?", type: "choice" as const,
  options: { billing: "Payment, invoice, price or refund", technical: "Something in the app is broken" }, answer: "billing" };

async function route(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? "/", "http://x");
  const p = url.pathname, method = req.method ?? "GET";
  // DNS-rebinding guard: only answer requests addressed to this machine
  if (!/^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(req.headers.host ?? "")) throw new HttpError(403, "forbidden host");
  if (!p.startsWith("/api/")) {
    if (method !== "GET") throw new HttpError(405, "method not allowed");
    return serveStatic(res, p);
  }
  // other sites cannot set custom headers without a CORS preflight, which this server never grants
  if (method !== "GET" && req.headers["x-arena"] !== "1") throw new HttpError(403, "missing X-Arena header");

  let m: RegExpMatchArray | null;
  if (p === "/api/presets") return send(res, 200, PRESETS);
  if (p === "/api/settings" && method === "GET") return send(res, 200, publicSettings(store.loadSettings()));
  if (p === "/api/settings" && method === "PUT") {
    const s = mergeSettings(await readJson(req));
    store.saveSettings(s);
    return send(res, 200, publicSettings(s));
  }
  if ((m = p.match(/^\/api\/connections\/([\w.-]+)\/models$/))) {
    const c = store.loadSettings().connections.find(c => c.id === m![1]);
    if (!c) throw new HttpError(404, "no such provider");
    return send(res, 200, await listModels(c, url.searchParams.get("kind") === "decision" ? "decision" : "chat"));
  }
  if (p === "/api/test" && method === "POST") {
    const { model } = await readJson(req);
    const c = store.loadSettings().connections.find(c => c.id === model?.connection);
    if (!c) throw new HttpError(400, "pick a provider and save it first");
    try {
      const a = await ask({ ...model, timeoutSec: 60 }, c, SAMPLE);
      return send(res, 200, { ok: a.answer != null, ...a, note: a.answer == null ? "The model replied, but not with one of the option keys." : undefined });
    } catch (e) { return send(res, 200, { ok: false, error: (e as Error).message }); }
  }
  if (p === "/api/datasets" && method === "GET") return send(res, 200, store.listDatasets());
  if (p === "/api/datasets" && method === "POST") {
    const { name, text } = await readJson(req);
    try { return send(res, 200, store.saveDataset(String(name || "dataset"), String(text || ""))); }
    catch (e) { throw new HttpError(400, (e as Error).message); }
  }
  if ((m = p.match(/^\/api\/datasets\/([\w.-]+)$/))) {
    if (method === "GET") return send(res, 200, store.loadDataset(m[1]));
    if (method === "DELETE") { store.deleteDataset(m[1]); return send(res, 200, { ok: true }); }
    if (method === "PUT") {
      const { items } = await readJson(req);
      if (!Array.isArray(items)) throw new HttpError(400, "items must be a list");
      try { return send(res, 200, { items: store.writeItems(m[1], items) }); }
      catch (e) { throw new HttpError(400, (e as Error).message); }
    }
  }
  if (p === "/api/try" && method === "POST") {
    // one question on several models at once, for checking a question before a full run
    const { item, models } = await readJson(req);
    const v = validateItem(item, "try");
    if (!v.ok) throw new HttpError(400, v.reason);
    const s = store.loadSettings();
    const picked = s.models.filter(x => Array.isArray(models) && models.includes(x.id));
    return send(res, 200, await Promise.all(picked.map(async x => {
      const c = s.connections.find(c => c.id === x.connection);
      try {
        if (!c) throw new Error("provider deleted");
        const a = await ask({ ...x, timeoutSec: Math.min(x.timeoutSec ?? 60, 60) }, c, v.item);
        return { model: x.id, ...a, correct: a.answer === v.item.answer, error: null };
      } catch (e) { return { model: x.id, answer: null, correct: false, error: (e as Error).message }; }
    })));
  }
  if (p === "/api/generate" && method === "POST") {
    const { model, prompt, count } = await readJson(req);
    const s = store.loadSettings();
    const x = s.models.find(mm => mm.id === model);
    const c = x && s.connections.find(cc => cc.id === x.connection);
    if (!x || !c || x.kind !== "chat") throw new HttpError(400, "pick an LLM to write the questions");
    if (!String(prompt || "").trim()) throw new HttpError(400, "describe the questions you want");
    const n = Math.max(1, Math.min(50, Number(count) || 10));
    try {
      const text = await complete(x, c, GEN_SYSTEM, `Write ${n} test questions.\n\n${String(prompt).slice(0, 4000)}`);
      const raw = extractObjects(text);
      const items = [], problems: string[] = [];
      for (const [i, o] of raw.entries()) {
        const v = validateItem(o, `gen-${i + 1}`);
        if (v.ok) items.push(v.item); else problems.push(`#${i + 1}: ${v.reason}`);
      }
      if (!items.length) problems.unshift("The model did not return any usable questions.");
      return send(res, 200, { items, problems });
    } catch (e) { throw new HttpError(502, (e as Error).message); }
  }
  if (p === "/api/runs" && method === "GET") return send(res, 200, store.listRuns());
  if (p === "/api/runs" && method === "POST") {
    const { dataset, models } = await readJson(req);
    try { return send(res, 200, startRun(String(dataset), Array.isArray(models) ? models : [])); }
    catch (e) { throw e instanceof HttpError ? e : new HttpError(400, (e as Error).message); }
  }
  if ((m = p.match(/^\/api\/runs\/([\w.-]+)$/))) {
    const run = store.readRun(m[1]);
    return send(res, 200, { ...run, summary: summarize(run.meta, run.results) });
  }
  if ((m = p.match(/^\/api\/runs\/([\w.-]+)\/stop$/)) && method === "POST") {
    active.get(m[1])?.abort.abort(new Error("stopped"));
    return send(res, 200, { ok: true });
  }
  if ((m = p.match(/^\/api\/runs\/([\w.-]+)\/events$/))) {
    const run = active.get(m[1]);
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive" });
    if (!run) return res.end(`data: ${JSON.stringify({ type: "status", meta: store.readRun(m[1]).meta })}\n\n`);
    run.listeners.add(res);
    req.on("close", () => run.listeners.delete(res));
    return;
  }
  throw new HttpError(404, "not found");
}

export const server = createServer((req, res) => {
  route(req, res).catch(e => {
    if (res.headersSent) return res.end();
    const code = e instanceof HttpError ? e.code : e?.code === "ENOENT" ? 404 : 500;
    send(res, code, { error: code === 404 && !(e instanceof HttpError) ? "not found" : e.message });
  });
});

if (import.meta.main) {
  server.listen(PORT, "127.0.0.1", () => {
    const url = `http://127.0.0.1:${PORT}`;
    console.log(`\n  Decision Arena → ${url}\n  Ctrl+C to stop\n`);
    if (!process.env.NO_OPEN) {
      const cmd = process.platform === "darwin" ? "open" : process.platform === "win32" ? "explorer" : "xdg-open";
      spawn(cmd, [url], { stdio: "ignore", detached: true }).on("error", () => {}).unref();
    }
  });
  server.on("error", (e: NodeJS.ErrnoException) => {
    console.error(e.code === "EADDRINUSE" ? `Port ${PORT} is busy. Try: PORT=5178 npm start` : e.message);
    process.exit(1);
  });
}
