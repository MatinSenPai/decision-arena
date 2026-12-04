// Shared shapes between server and UI. The UI imports this file too, so keep it type-only.

export type Kind = "decision" | "chat";
export type Api = "decisions" | "openai" | "anthropic" | "demo";
export type QType = "choice" | "noul";

/** A provider account: where to send requests and with which key. */
export interface Connection {
  id: string;
  preset: string;
  label: string;
  baseUrl: string;
  apiKey?: string; // never sent to the browser; the UI only sees hasKey
  headers?: Record<string, string>;
}

export interface ModelConfig {
  id: string;
  name: string;
  connection: string; // Connection.id
  kind: Kind;
  model: string;
  path?: string; // overrides the preset's endpoint path
  extra?: Record<string, unknown>; // merged into the request body
  price?: { input: number; output: number; currency: string }; // per 1M tokens
  concurrency?: number;
  timeoutSec?: number;
  enabled?: boolean;
}

export interface Settings {
  connections: Connection[];
  models: ModelConfig[];
}

export interface Item {
  id: string;
  text: string;
  question: string;
  type: QType;
  options: Record<string, string>;
  answer: string;
}

export interface Result {
  model: string; // ModelConfig.id
  item: string;
  answer: string | null;
  expected: string;
  correct: boolean;
  ms: number | null;
  inTok: number | null;
  outTok: number | null;
  cost: number | null;
  costUnit: string | null;
  error: string | null;
}

export interface ModelSummary {
  id: string;
  name: string;
  kind: Kind;
  model: string;
  provider: string;
  items: number;
  done: number;
  correct: number;
  errors: number;
  accuracy: number; // correct / done; errors count as wrong
  p50: number | null;
  p95: number | null;
  cost: number | null;
  costUnit: string | null;
  costPerCorrect: number | null;
}

export interface RunMeta {
  id: string;
  dataset: string;
  started: string;
  finished: string | null;
  status: "running" | "done" | "stopped" | "failed";
  total: number;
  models: { id: string; name: string; kind: Kind; model: string; provider: string }[];
  error?: string;
}

export interface RunDetail {
  meta: RunMeta;
  items: Item[];
  results: Result[];
  summary: ModelSummary[];
}

export interface Preset {
  id: string;
  label: string;
  baseUrl: string;
  kinds: Kind[];
  chatApi: Api;
  decisionPath?: string;
  keyHint?: string; // where to get a key; empty means no key needed
  docs?: string;
}
