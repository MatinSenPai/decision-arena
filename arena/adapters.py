"""Two ways to ask a model one question: a decision API (Jev, Laya, any /decisions clone) or a chat LLM."""
import json
import os
import re
import time
import urllib.error
import urllib.request

RETRYABLE = {429, 502, 503, 504}
LLM_SYSTEM = ("You are a classifier. Read the text and answer the question by picking exactly one option key. "
              'Reply with JSON only, no explanation: {"answer": "<option key>"}')


class ModelError(Exception):
    def __init__(self, msg, status=None):
        super().__init__(msg)
        self.status = status


def post(url, body, key, timeout=180, max_retries=5):
    """POST JSON, retrying rate limits and gateway errors. Returns (json, elapsed_ms of the successful try)."""
    headers = {"Content-Type": "application/json", "User-Agent": "decision-arena"}
    if key:
        headers["Authorization"] = "Bearer " + key
    data = json.dumps(body).encode()
    for attempt in range(max_retries + 1):
        req = urllib.request.Request(url, data=data, headers=headers, method="POST")
        t0 = time.perf_counter()
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r:
                raw = r.read()
            return json.loads(raw), (time.perf_counter() - t0) * 1000
        except urllib.error.HTTPError as e:
            text = e.read()[:300].decode("utf-8", "replace")
            if e.code in RETRYABLE and attempt < max_retries:
                time.sleep(min(60, float(e.headers.get("Retry-After") or 2 ** attempt * 2)))
                continue
            raise ModelError(f"HTTP {e.code}: {text}", e.code)
        except (urllib.error.URLError, TimeoutError, ConnectionError) as e:
            if attempt < max_retries:
                time.sleep(2 ** attempt)
                continue
            raise ModelError(f"network: {e}")
        except ValueError as e:
            raise ModelError(f"bad JSON from server: {e}")


def parse_llm_answer(content, keys):
    """LLMs wrap JSON in prose or code fences; fall back to the first option key they mention."""
    if not content:
        return None
    m = re.search(r"\{[\s\S]*\}", content)
    if m:
        try:
            a = str(json.loads(m.group(0)).get("answer"))
            if a in keys:
                return a
        except (ValueError, AttributeError):
            pass
    return next((k for k in keys if re.search(r"\b" + re.escape(k) + r"\b", content)), None)


class Model:
    def __init__(self, cfg):
        self.name = cfg["name"]
        self.kind = cfg["kind"]
        self.model = cfg["model"]
        self.url = cfg["base_url"].rstrip("/") + "/" + cfg.get("path", "decisions" if self.kind == "decision" else "chat/completions").lstrip("/")
        env = cfg.get("api_key_env")
        self.key = os.environ.get(env) if env else None
        if env and not self.key:
            raise ModelError(f"{self.name}: environment variable {env} is not set")
        self.extra = cfg.get("extra", {})
        self.price = cfg.get("price")  # {"input_per_m": x, "output_per_m": y}, same currency as the report
        self.concurrency = int(cfg.get("concurrency", 4))
        self.timeout = int(cfg.get("timeout", 180))

    def cost(self, data, in_tok, out_tok):
        charged = (data.get("paasta") or {}).get("charged_toman")
        if charged is not None:
            return float(charged)
        if self.price and in_tok is not None:
            return (in_tok * self.price.get("input_per_m", 0) + (out_tok or 0) * self.price.get("output_per_m", 0)) / 1e6
        return None

    def ask(self, item):
        """Returns {answer, ms, in_tok, out_tok, cost}. Raises ModelError."""
        keys = list(item["options"])
        if self.kind == "decision":
            q = {"type": item["type"], "instructions": item["question"], "criteria": item["options"]}
            data, ms = post(self.url, {"model": self.model, "state": item["text"], "questions": {"q": q}, **self.extra},
                            self.key, self.timeout)
            a = (data.get("answers") or {}).get("q") or {}
            answer = a.get("choice") if item["type"] == "choice" else (None if a.get("noul") is None else str(a["noul"] >= 0.5).lower())
            u = data.get("usage") or {}
            in_tok, out_tok = u.get("input_tokens"), u.get("output_tokens")
        else:
            opts = "\n".join(f"- {k}: {v}" for k, v in item["options"].items())
            body = {"model": self.model, "temperature": 0,
                    "messages": [{"role": "system", "content": LLM_SYSTEM},
                                 {"role": "user", "content": f"Text:\n{item['text']}\n\nQuestion: {item['question']}\nOptions:\n{opts}"}],
                    **self.extra}
            data, ms = post(self.url, body, self.key, self.timeout)
            content = ((data.get("choices") or [{}])[0].get("message") or {}).get("content")
            answer = parse_llm_answer(content, keys)
            u = data.get("usage") or {}
            in_tok, out_tok = u.get("prompt_tokens"), u.get("completion_tokens")
        return {"answer": answer, "ms": round(ms), "in_tok": in_tok, "out_tok": out_tok, "cost": self.cost(data, in_tok, out_tok)}
