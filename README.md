# Decision Arena

Benchmark **decision models** (Jev, Laya, any `/decisions`-style API) against **LLMs** (DeepSeek, GPT, Claude, any OpenAI-compatible chat API) on the same questions, and see who is more accurate, faster and cheaper.

- **No dependencies.** Python 3.9+ standard library only. Nothing to `pip install`.
- **One config file** lists the models; **one JSONL file** holds the questions.
- Every run writes a leaderboard as Markdown (for GitHub) and a self-contained HTML report.

## Quick start

```bash
git clone https://github.com/matinsenpai/decision-arena
cd decision-arena
python3 -m arena demo
```

`demo` runs the whole pipeline against two fake local models, so you can see the report with no API key. Open `results/demo/report.html`. The fake models answer by keyword overlap: their scores mean nothing.

## Real run

```bash
cp models.example.json models.json     # pick your models
cp .env.example .env                   # add your API key
python3 -m arena models                # see which model ids your provider offers
python3 -m arena run -d datasets/support-fa.jsonl -n 3   # cheap trial: first 3 items
python3 -m arena run -d datasets/support-fa.jsonl        # full run
```

Run only some models with `--only "Jev 1.14,DeepSeek V4 Flash"`.

## Models (`models.json`)

| field | meaning |
|---|---|
| `name` | label in the report |
| `kind` | `decision` (Jev-style API) or `chat` (OpenAI-compatible) |
| `base_url`, `path` | endpoint. `path` defaults to `decisions` or `chat/completions` |
| `model` | model id sent to the API |
| `api_key_env` | name of the environment variable holding the key (read from `.env` too) |
| `extra` | extra request fields, e.g. `{"reasoning": {"enabled": false}}` |
| `price` | `{"input_per_m": x, "output_per_m": y}` per 1M tokens, used when the API does not report what it charged |
| `concurrency`, `timeout` | parallel requests (default 4) and seconds per request (default 180) |

**Laya** runs locally: `pip install "laya[serve]"`, start `laya-serve` (port 8000), and keep the `Laya (local)` entry. Laya serves the same `POST /v1/systemone` shape as Jev, with [a few differences](https://github.com/NandhaKishorM/laya).

## Datasets

One JSON object per line:

```json
{"id": "fa-01", "text": "…", "question": "Which support queue should handle this message?",
 "options": {"billing": "Payment, invoice, price or refund", "technical": "Something in the app is broken"},
 "answer": "billing"}
```

Add `"type": "noul"` for yes/no questions; the options are then exactly `"true"` and `"false"`.

Included: `support-fa.jsonl` (Persian support tickets, 4 queues) and `yes-no-en.jsonl` (prompt injection, anger, bug reports). PRs with more datasets are welcome.

## How it measures

- **Accuracy:** answers equal to `answer`. A failed request counts as wrong.
- **Latency:** wall time of the successful request, measured from your machine (network included). p50 and p95.
- **Cost:** what the provider says it charged (`paasta.charged_toman`), else tokens × `price`.
- LLMs get `temperature: 0` and are asked to reply `{"answer": "<key>"}`; if they wrap it in prose, the first option key they mention is used.

## Tests

```bash
python3 -m unittest -v
```

---

### فارسی

این پروژه مدل‌های تصمیم‌گیر (مثل Jev و Laya) را با LLMها (مثل DeepSeek و GPT) روی سؤال‌های یکسان مقایسه می‌کند: دقت، سرعت و هزینه. هیچ پکیجی لازم نیست؛ فقط Python 3.9 به بالا. برای دیدن خروجی بدون کلید: `python3 -m arena demo`.

## License

MIT
