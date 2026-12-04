// Everything on disk: settings (with keys) in data/, datasets in datasets/, runs in data/runs/.
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync, appendFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseDataset, validateItem } from "./bench.ts";
import type { Item, Result, RunMeta, Settings } from "./types.ts";

export const ROOT = resolve(import.meta.dirname, "..");
const DATA = process.env.ARENA_DATA ?? join(ROOT, "data");
const DATASETS = process.env.ARENA_DATASETS ?? join(ROOT, "datasets"); // tests point this at a temp dir
const RUNS = join(DATA, "runs");
const SETTINGS = join(DATA, "settings.json");

const DEFAULTS: Settings = {
  connections: [{ id: "demo", preset: "demo", label: "Demo", baseUrl: "demo://" }],
  models: [
    { id: "demo-decision", name: "Demo decision model", connection: "demo", kind: "decision", model: "demo-decision", price: { input: 0.05, output: 1, currency: "USD" }, concurrency: 4 },
    { id: "demo-llm", name: "Demo LLM", connection: "demo", kind: "chat", model: "demo-llm", price: { input: 0.3, output: 1.2, currency: "USD" }, concurrency: 4 },
  ],
};

export function loadSettings(): Settings {
  if (!existsSync(SETTINGS)) return structuredClone(DEFAULTS);
  return JSON.parse(readFileSync(SETTINGS, "utf8"));
}

export function saveSettings(s: Settings): void {
  mkdirSync(DATA, { recursive: true });
  writeFileSync(SETTINGS, JSON.stringify(s, null, 2), { mode: 0o600 });
  chmodSync(SETTINGS, 0o600); // the file holds API keys: owner-only even if it existed before
}

const SAFE = /^[\w.-]+$/;

export function listDatasets(): { name: string; items: number; error?: string }[] {
  mkdirSync(DATASETS, { recursive: true });
  return readdirSync(DATASETS).filter(f => /\.(jsonl|json)$/.test(f)).sort().map(f => {
    try { return { name: f, items: loadDataset(f).length }; }
    catch (e) { return { name: f, items: 0, error: (e as Error).message }; }
  });
}

export function loadDataset(name: string): Item[] {
  if (!SAFE.test(name)) throw new Error("bad dataset name");
  return parseDataset(readFileSync(join(DATASETS, name), "utf8"), name.replace(/\.jsonl?$/, ""));
}

export function saveDataset(name: string, text: string): { file: string; items: number } {
  const base = name.replace(/\.jsonl?$/i, "").replace(/[^\w.-]+/g, "-").replace(/^[.-]+/, "") || "dataset";
  let file = `${base}.jsonl`;
  for (let n = 2; existsSync(join(DATASETS, file)); n++) file = `${base}-${n}.jsonl`; // never overwrite a dataset
  const items = parseDataset(text, file.replace(/\.jsonl$/, "")); // refuse to store anything that will not run
  writeFileSync(join(DATASETS, file), items.map(i => JSON.stringify(i)).join("\n") + "\n");
  return { file, items: items.length };
}

/** Replaces a dataset's questions. Every item must be valid and ids unique, so a saved set always runs. */
export function writeItems(name: string, raw: unknown[]): number {
  if (!SAFE.test(name) || !/\.jsonl?$/.test(name)) throw new Error("bad dataset name");
  if (!existsSync(join(DATASETS, name))) throw new Error("no such dataset");
  const ids = new Set<string>();
  const items = raw.map((x, i) => {
    const v = validateItem(x, `q-${String(i + 1).padStart(3, "0")}`);
    if (!v.ok) throw new Error(`question ${i + 1}: ${v.reason}`);
    if (ids.has(v.item.id)) throw new Error(`question ${i + 1}: duplicate id ${v.item.id}`);
    ids.add(v.item.id);
    return v.item;
  });
  writeFileSync(join(DATASETS, name), items.map(i => JSON.stringify(i)).join("\n") + (items.length ? "\n" : ""));
  return items.length;
}

export function deleteDataset(name: string): void {
  if (!SAFE.test(name) || !/\.jsonl?$/.test(name)) throw new Error("bad dataset name");
  rmSync(join(DATASETS, name));
}

const runDir = (id: string) => {
  if (!SAFE.test(id)) throw new Error("bad run id");
  return join(RUNS, id);
};

export function createRun(meta: RunMeta, items: Item[]): void {
  const d = runDir(meta.id);
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, "items.json"), JSON.stringify(items));
  writeFileSync(join(d, "results.jsonl"), "");
  saveMeta(meta);
}

export const saveMeta = (meta: RunMeta) => writeFileSync(join(runDir(meta.id), "meta.json"), JSON.stringify(meta, null, 2));
export const appendResult = (id: string, r: Result) => appendFileSync(join(runDir(id), "results.jsonl"), JSON.stringify(r) + "\n");

export function readRun(id: string): { meta: RunMeta; items: Item[]; results: Result[] } {
  const d = runDir(id);
  const meta: RunMeta = JSON.parse(readFileSync(join(d, "meta.json"), "utf8"));
  const items: Item[] = JSON.parse(readFileSync(join(d, "items.json"), "utf8"));
  const results = readFileSync(join(d, "results.jsonl"), "utf8").split("\n").filter(Boolean).map(l => JSON.parse(l) as Result);
  return { meta, items, results };
}

export function listRuns(): RunMeta[] {
  if (!existsSync(RUNS)) return [];
  return readdirSync(RUNS).filter(d => existsSync(join(RUNS, d, "meta.json")))
    .map(d => JSON.parse(readFileSync(join(RUNS, d, "meta.json"), "utf8")) as RunMeta)
    .sort((a, b) => b.started.localeCompare(a.started));
}
