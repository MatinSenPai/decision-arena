import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, request, type Server } from "node:http";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.ARENA_DATA = mkdtempSync(join(tmpdir(), "arena-test-"));
process.env.ARENA_DATASETS = mkdtempSync(join(tmpdir(), "arena-sets-"));
const { ask, parseLLMAnswer, demoGuess } = await import("../src/providers.ts");
const { extractObjects, parseDataset, percentile, runAll, summarize } = await import("../src/bench.ts");
const { server } = await import("../src/server.ts");
import type { Connection, Item, ModelConfig, RunMeta } from "../src/types.ts";

// One fake upstream that speaks all three wire formats and records what it was sent.
let upstream: Server, base = "";
const seen: { path: string; headers: Record<string, unknown>; body: any }[] = [];
let failNext = 0;

before(async () => {
  upstream = createServer(async (req, res) => {
    let raw = "";
    for await (const c of req) raw += c;
    const body = JSON.parse(raw || "{}");
    seen.push({ path: req.url!, headers: req.headers, body });
    if (failNext > 0) { failNext--; res.writeHead(429, { "retry-after": "0" }); return res.end("slow down"); }
    res.writeHead(200, { "content-type": "application/json" });
    if (req.url!.endsWith("/decisions")) {
      const q = body.questions.q;
      return res.end(JSON.stringify({ answers: { q: q.type === "noul" ? { noul: 0.8 } : { choice: "billing" } }, usage: { input_tokens: 100, output_tokens: 1 }, paasta: { charged_toman: 8 } }));
    }
    if (req.url!.endsWith("/messages")) return res.end(JSON.stringify({ content: [{ type: "text", text: '{"answer": "technical"}' }], usage: { input_tokens: 200, output_tokens: 10 } }));
    return res.end(JSON.stringify({ choices: [{ message: { content: "```json\n{\"answer\": \"billing\"}\n```" } }], usage: { prompt_tokens: 300, completion_tokens: 20 } }));
  });
  await new Promise<void>(r => upstream.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(upstream.address() as any).port}/v1/`;
});
after(() => { upstream.close(); server.close(); });

const item: Item = { id: "a", text: "charged twice", question: "Which queue?", type: "choice", options: { billing: "Payment", technical: "Broken" }, answer: "billing" };
const conn = (preset: string, key = "sk-test"): Connection => ({ id: preset, preset, label: preset, baseUrl: base, apiKey: key });
const model = (kind: "decision" | "chat", extra: Partial<ModelConfig> = {}): ModelConfig => ({ id: "m", name: "M", connection: "c", kind, model: "x/y", ...extra });

test("decision API: Jev request shape, provider-reported cost wins", async () => {
  const a = await ask(model("decision"), conn("paasta"), item);
  const req = seen.at(-1)!;
  assert.equal(req.path, "/v1/decisions");
  assert.equal(req.headers.authorization, "Bearer sk-test");
  assert.deepEqual(req.body.questions.q, { type: "choice", instructions: "Which queue?", criteria: item.options });
  assert.equal(a.answer, "billing");
  assert.equal(a.cost, 8);
  assert.equal(a.costUnit, "toman");
});

test("decision API: noul probability becomes true/false", async () => {
  const yn: Item = { ...item, type: "noul", options: { true: "yes", false: "no" }, answer: "true" };
  assert.equal((await ask(model("decision"), conn("custom"), yn)).answer, "true");
});

test("OpenAI-compatible chat: parses fenced JSON, prices from config", async () => {
  const a = await ask(model("chat", { price: { input: 1, output: 2, currency: "USD" }, extra: { reasoning: { enabled: false } } }), conn("openrouter"), item);
  const req = seen.at(-1)!;
  assert.equal(req.path, "/v1/chat/completions");
  assert.equal(req.body.temperature, 0);
  assert.deepEqual(req.body.reasoning, { enabled: false });
  assert.equal(a.answer, "billing");
  assert.equal(a.cost, (300 * 1 + 20 * 2) / 1e6);
  assert.equal(a.costUnit, "USD");
});

test("Anthropic: native messages API with x-api-key", async () => {
  const a = await ask(model("chat"), conn("anthropic"), item);
  const req = seen.at(-1)!;
  assert.equal(req.path, "/v1/messages");
  assert.equal(req.headers["x-api-key"], "sk-test");
  assert.equal(req.headers.authorization, undefined);
  assert.equal(a.answer, "technical");
  assert.equal(a.cost, null);
});

test("retries 429 then succeeds", async () => {
  failNext = 2;
  const before = seen.length;
  assert.equal((await ask(model("chat"), conn("openai"), item)).answer, "billing");
  assert.equal(seen.length - before, 3);
});

test("parseLLMAnswer", () => {
  assert.equal(parseLLMAnswer('{"answer":"technical"}', ["billing", "technical"]), "technical");
  assert.equal(parseLLMAnswer("I'd say billing.", ["billing", "technical"]), "billing");
  assert.equal(parseLLMAnswer("no idea", ["billing"]), null);
  assert.equal(parseLLMAnswer(null, ["billing"]), null);
});

test("demo guess works on Persian text", () => {
  assert.equal(demoGuess("مشکل پرداخت دارم", { pay: "پرداخت و فاکتور", bug: "خرابی اپ" }), "pay");
});

test("parseDataset: JSONL and arrays, with clear errors", () => {
  const line = JSON.stringify({ text: "t", options: { a: "A", b: "B" }, answer: "a" });
  assert.equal(parseDataset(line + "\n" + line, "x").length, 2);
  assert.equal(parseDataset(`[${line}]`, "x")[0].id, "x-001");
  assert.throws(() => parseDataset(JSON.stringify({ text: "t", options: { a: "A", b: "B" }, answer: "c" }), "x"), /item 1: answer "c"/);
  assert.throws(() => parseDataset(JSON.stringify({ text: "t", type: "noul", options: { a: "A", b: "B" }, answer: "a" }), "x"), /true and false/);
  assert.throws(() => parseDataset("{bad", "x"), /line 1/);
  assert.deepEqual(parseDataset("  \n", "x"), []);
});

test("extractObjects salvages objects from fenced, wrapped or cut-off LLM output", () => {
  assert.deepEqual(extractObjects('```json\n[{"a":1}]\n```'), [{ a: 1 }]);
  assert.deepEqual(extractObjects('{"items":[{"a":1},{"a":2}]}'), [{ a: 1 }, { a: 2 }]);
  assert.deepEqual(extractObjects('Here: [{"a":"}"}, {"a":2}, {"a":'), [{ a: "}" }, { a: 2 }]);
});

test("summary: errors count as wrong, mixed currencies are not summed", async () => {
  const models = [model("decision", { id: "d" }), model("chat", { id: "c" }), model("chat", { id: "dead" })];
  const items = [item, { ...item, id: "b" }];
  const meta: RunMeta = { id: "r", dataset: "x", started: "", finished: null, status: "running", total: 2, models: models.map(m => ({ id: m.id, name: m.id, kind: m.kind, model: m.model, provider: "p" })) };
  const results: any[] = [];
  await runAll(models, items, async (m, it) => {
    if (m.id === "dead") throw new Error("HTTP 500");
    return { answer: m.id === "d" ? "billing" : "technical", ms: m.id === "d" ? 50 : 500, inTok: 1, outTok: 1, cost: 1, costUnit: m.id === "d" ? "toman" : "USD" };
  }, r => results.push(r), new AbortController().signal);
  const s = summarize(meta, results);
  assert.equal(results.length, 6);
  assert.deepEqual(s.map(x => x.id), ["d", "c", "dead"]);
  assert.equal(s[0].accuracy, 1);
  assert.equal(s[2].errors, 2);
  assert.equal(s[2].accuracy, 0);
  assert.equal(s[0].cost, 2);
  assert.equal(percentile([10, 20, 30, 40], 50), 25);
});

test("server: keys are write-only, cross-site writes and foreign hosts refused", async () => {
  await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(server.address() as any).port}/api/`;
  const put = (body: unknown, h: Record<string, string> = { "X-Arena": "1" }) => fetch(url + "settings", { method: "PUT", headers: { "Content-Type": "application/json", ...h }, body: JSON.stringify(body) });
  const settings = { connections: [{ id: "p", preset: "openai", label: "OpenAI", baseUrl: base, apiKey: "sk-secret" }], models: [{ id: "m", name: "M", connection: "p", kind: "chat", model: "gpt" }] };

  assert.equal((await put(settings, {})).status, 403);
  const saved = await (await put(settings)).json();
  assert.equal(saved.connections[0].hasKey, true);
  assert.ok(!JSON.stringify(saved).includes("sk-secret"));
  // re-saving without apiKey keeps the stored key
  await put({ ...settings, connections: [{ ...settings.connections[0], apiKey: undefined, label: "Renamed" }] });
  const again = await (await fetch(url + "settings")).json();
  assert.equal(again.connections[0].label, "Renamed");
  assert.equal(again.connections[0].hasKey, true);

  const test = await (await fetch(url + "test", { method: "POST", headers: { "X-Arena": "1", "Content-Type": "application/json" }, body: JSON.stringify({ model: settings.models[0] }) })).json();
  assert.equal(test.ok, true);
  assert.equal(seen.at(-1)!.headers.authorization, "Bearer sk-secret");

  // fetch() refuses to fake Host, so use a raw request like a DNS-rebinding page would produce
  const foreign = await new Promise<number>(r => request(url + "settings", { headers: { Host: "evil.example" } }, res => r(res.statusCode!)).end());
  assert.equal(foreign, 403);
  assert.equal((await fetch(url.replace("/api/", "/../src/store.ts"))).status, 404);
});

test("server: question sets, try, generate, and empty sets can't run", async () => {
  const url = `http://127.0.0.1:${(server.address() as any).port}/api/`;
  const call = async (path: string, method: string, body?: unknown) => {
    const r = await fetch(url + path, { method, headers: { "X-Arena": "1", "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, data: await r.json() };
  };
  await call("settings", "PUT", { connections: [{ id: "demo", preset: "demo", label: "Demo", baseUrl: "demo://" }], models: [
    { id: "dd", name: "DD", connection: "demo", kind: "decision", model: "demo-decision" },
    { id: "dl", name: "DL", connection: "demo", kind: "chat", model: "demo-llm" }] });

  const made = await call("datasets", "POST", { name: "My Set", text: "" });
  assert.equal(made.status, 200);
  const file = made.data.file;
  assert.equal((await call("datasets", "POST", { name: "My Set", text: "" })).data.file === file, false, "never overwrites");
  assert.match((await call("runs", "POST", { dataset: file, models: ["dd"] })).data.error, /no questions/);

  assert.equal((await call(`datasets/${file}`, "PUT", { items: [item, item] })).status, 400, "duplicate ids refused");
  assert.equal((await call(`datasets/${file}`, "PUT", { items: [item] })).status, 200);
  assert.equal((await call(`datasets/${file}`, "GET")).data[0].answer, "billing");

  const tried = await call("try", "POST", { item, models: ["dd", "dl"] });
  assert.deepEqual(tried.data.map((t: any) => t.model), ["dd", "dl"]);
  assert.ok(tried.data.every((t: any) => t.error === null));

  assert.equal((await call("generate", "POST", { model: "dd", prompt: "x" })).status, 400, "decision models can't write questions");
  const gen = await call("generate", "POST", { model: "dl", prompt: "support tickets", count: 3 });
  assert.equal(gen.status, 200);
  assert.ok(gen.data.items.length > 0);

  assert.equal((await call(`datasets/${file}`, "DELETE")).status, 200);
  assert.equal((await call("datasets", "GET")).data.some((d: any) => d.name === file), false);
});
