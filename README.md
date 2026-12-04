# Decision Arena

[![CI](https://github.com/MatinSenPai/decision-arena/actions/workflows/ci.yml/badge.svg)](https://github.com/MatinSenPai/decision-arena/actions/workflows/ci.yml)
![Node](https://img.shields.io/badge/node-%E2%89%A524.2-339933)
![Dependencies](https://img.shields.io/badge/runtime%20dependencies-0-blue)
[![License: MIT](https://img.shields.io/badge/license-MIT-lightgrey)](LICENSE)

Put **decision models** (Jev, Laya, anything with a `/decisions`-style API) and **LLMs** (DeepSeek, GPT, Claude, Gemini, Llama…) on the same questions and see which one is more accurate, faster and cheaper, on **your** data.

It's a local web app. You add providers and models in the UI, write or import your questions, press Start, and watch the leaderboard fill in live.

![Results page](docs/results.png)

## Quick start

You need [Node.js 24.2 or newer](https://nodejs.org). Nothing else: no `npm install`, no build step, no database.

```bash
git clone https://github.com/MatinSenPai/decision-arena
cd decision-arena
npm start
```

The app opens at <http://127.0.0.1:5177>. Two offline **demo** models are set up so you can try a run right away. Their answers are fake.

## Add your models

Open **Models**, add a provider and paste its API key, then add models from it. **Load list** fetches the provider's model ids for you, and **Test** sends one question to check it works.

![Models page](docs/models.png)

| Provider | Decision models | LLMs | Notes |
|---|:-:|:-:|---|
| Paasta Cloud | ✓ | ✓ | Jev and ~35 other decision models; reports the real charge per request |
| Laya (local `laya-serve`) | ✓ | | `pip install "laya[serve]"`, runs on port 8000 |
| OpenAI, Anthropic, Google Gemini, DeepSeek, OpenRouter, Groq, Together, Mistral, xAI | | ✓ | |
| Ollama, LM Studio | | ✓ | local, no key |
| **Custom endpoint** | ✓ | ✓ | anything OpenAI-compatible or Jev-compatible: vLLM, Azure, a gateway… Extra headers supported |

Anthropic uses its native Messages API. Every other LLM goes through the OpenAI chat format, which nearly every host supports. Decision models use the Jev request shape (`model`, `state`, `questions`).

**Keys** are saved only in `data/settings.json` on your computer (owner-only file permissions, git-ignored). The browser never gets them back: the UI only knows whether a key is saved.

## Questions

Questions live in sets. Two are included: `support-fa` (Persian support tickets, 4 queues) and `yes-no-en` (prompt injection, anger, bug reports). Open **Questions** to make your own:

- **Write one:** the text, the question, the options, and which option is correct. **Try on models** asks your models before you save it. ⌘/Ctrl+Enter adds it and keeps the form for the next one.
- **Paste many:** one shared question and options, then one `text | answer` per line. Or paste JSON.
- **Generate:** describe what you want and an LLM drafts questions. You tick the ones to keep.

![Questions page](docs/questions.png)

Sets are plain files in `datasets/`, as JSONL or a JSON array, so you can also import or edit them directly:

```json
{"id": "t-01", "text": "I was charged twice", "question": "Which queue should handle this?",
 "options": {"billing": "Payment or refund", "technical": "The app is broken"}, "answer": "billing"}
```

For yes/no questions add `"type": "noul"` and use exactly `true` and `false` as the options.

## How it measures

- **Accuracy:** the share of answers equal to `answer`. A failed request counts as wrong.
- **Latency:** time of the successful request, measured from your machine, so your network is included. Median and p95.
- **Cost:** what the provider says it charged when it reports it (Paasta does). Otherwise tokens × the price you set on the model. Costs in different currencies are never added together.
- **LLM prompt:** `temperature: 0`, and the model is asked to reply `{"answer": "<option key>"}`. If it wraps that in prose, the first option key it mentions is used.
- Rate limits (429) and gateway errors are retried with backoff, honouring `Retry-After`.

Every run is saved in `data/runs/<id>/`. Use **Copy as Markdown** to paste a leaderboard into an issue or a README, or download the full JSON.

## Development

```bash
npm install          # only for the type checker
npm test             # node:test, uses a fake provider; no network
npm run typecheck
```

The code is plain TypeScript that Node runs directly, and the server strips types from the UI files on the fly. The layout:

| | |
|---|---|
| `src/providers.ts` | provider presets and the three wire formats |
| `src/bench.ts` | datasets, the runner, the leaderboard maths (shared with the UI) |
| `src/server.ts` | local server and JSON API |
| `src/store.ts` | settings, datasets and runs on disk |
| `web/` | the UI; its visual rules are in [DESIGN.md](DESIGN.md) |

Settings: `PORT` (default 5177), `NO_OPEN=1` to skip opening the browser, `ARENA_DATA` to keep data elsewhere.

---

### فارسی

این برنامه مدل‌های تصمیم‌گیر (مثل Jev و Laya) رو با LLMها (مثل DeepSeek و GPT) روی سؤال‌های خودت مقایسه می‌کنه: دقت، سرعت و هزینه. فقط Node.js نسخه‌ی 24.2 یا بالاتر لازمه. `npm start` رو بزن، برنامه تو مرورگر باز می‌شه، مدل‌ها و کلیدها رو از صفحه‌ی Models اضافه می‌کنی و سؤال‌ها رو از صفحه‌ی Questions: تک‌تک، دسته‌ای، یا با کمک یه LLM. کلیدها فقط روی کامپیوتر خودت ذخیره می‌شن.

## License

MIT
