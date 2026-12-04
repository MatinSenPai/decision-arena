"""Load a dataset, run every model on every item, write one JSON line per (model, item)."""
import json
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from .adapters import Model, ModelError

TYPES = {"choice", "noul"}


def load_dataset(path):
    """JSONL, one item per line: {id?, text, question?, type?, options: {key: description}, answer}.
    type "noul" is a yes/no question: options must be exactly true/false."""
    items = []
    for n, line in enumerate(Path(path).read_text(encoding="utf-8").splitlines(), 1):
        if not line.strip():
            continue
        it = json.loads(line)
        it.setdefault("id", f"{Path(path).stem}-{n}")
        it.setdefault("type", "choice")
        it.setdefault("question", "Which option fits the text best?")
        opts = it.get("options")
        if it["type"] not in TYPES:
            raise ValueError(f"{path}:{n}: type must be one of {TYPES}")
        if not isinstance(opts, dict) or not 2 <= len(opts) <= 100:
            raise ValueError(f"{path}:{n}: options must be an object with 2-100 keys")
        if it["type"] == "noul" and set(opts) != {"true", "false"}:
            raise ValueError(f"{path}:{n}: noul options must be exactly true and false")
        if it.get("answer") not in opts:
            raise ValueError(f"{path}:{n}: answer {it.get('answer')!r} is not one of the options")
        items.append(it)
    return items


def run_model(model, items, on_result):
    def one(item):
        try:
            r = model.ask(item)
            r["error"] = None
        except ModelError as e:
            r = {"answer": None, "ms": None, "in_tok": None, "out_tok": None, "cost": None, "error": str(e)}
        r.update(model=model.name, kind=model.kind, item=item["id"], expected=item["answer"], correct=r["answer"] == item["answer"])
        on_result(r)
        return r

    with ThreadPoolExecutor(model.concurrency) as pool:
        return list(pool.map(one, items))


def run(config, items, out_dir, log=print):
    models = [Model(c) for c in config["models"]]
    out_dir.mkdir(parents=True, exist_ok=True)
    out = (out_dir / "results.jsonl").open("w", encoding="utf-8")

    def write(r):
        out.write(json.dumps(r, ensure_ascii=False) + "\n")
        out.flush()
        mark = "✓" if r["correct"] else ("!" if r["error"] else "✗")
        log(f"  {mark} {r['model']:<24} {r['item']:<20} {r['answer']!s:<12} {r['ms'] or '-'} ms")

    # one pool per model, all models at once: a slow or rate-limited model never holds up the others
    with ThreadPoolExecutor(len(models)) as pool:
        rows = [r for rs in pool.map(lambda m: run_model(m, items, write), models) for r in rs]
    out.close()
    return rows
