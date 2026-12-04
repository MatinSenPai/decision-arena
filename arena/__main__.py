"""decision-arena CLI.

  python3 -m arena demo                                    # no keys needed: fake models, real pipeline
  python3 -m arena run  -d datasets/support-fa.jsonl       # uses models.json and .env
  python3 -m arena models                                  # list model ids your providers offer
"""
import argparse
import json
import os
import sys
import time
import urllib.request
from pathlib import Path

from . import fake, report
from .adapters import ModelError
from .runner import load_dataset, run

ROOT = Path(__file__).resolve().parent.parent


def load_env(path=ROOT / ".env"):
    """KEY=value lines; real environment variables win."""
    if path.exists():
        for line in path.read_text().splitlines():
            k, sep, v = line.partition("=")
            if sep and not line.lstrip().startswith("#"):
                os.environ.setdefault(k.strip(), v.strip().strip('"\''))


def write_report(config, items, rows, dataset, out_dir):
    meta = {"dataset": Path(dataset).name, "items": len(items), "date": time.strftime("%Y-%m-%d %H:%M"),
            "currency": config.get("currency", "toman")}
    summary = report.summarize(rows)
    (out_dir / "summary.json").write_text(json.dumps({"meta": meta, "summary": summary}, ensure_ascii=False, indent=2), encoding="utf-8")
    (out_dir / "report.md").write_text(report.markdown(summary, meta), encoding="utf-8")
    (out_dir / "report.html").write_text(report.page(summary, rows, items, meta), encoding="utf-8")
    print("\n" + report.markdown(summary, meta))
    print(f"Report: {out_dir / 'report.html'}")


def cmd_run(a):
    config = json.loads(Path(a.config).read_text(encoding="utf-8"))
    if a.only:
        keep = {s.strip().lower() for s in a.only.split(",")}
        config["models"] = [m for m in config["models"] if m["name"].lower() in keep]
    items = load_dataset(a.dataset)[: a.limit or None]
    out_dir = ROOT / "results" / f"{time.strftime('%Y%m%d-%H%M%S')}-{Path(a.dataset).stem}"
    print(f"{len(items)} items × {len(config['models'])} models → {out_dir}")
    rows = run(config, items, out_dir)
    write_report(config, items, rows, a.dataset, out_dir)


def cmd_demo(a):
    srv, url = fake.start()
    m = lambda name, kind, model: {"name": name, "kind": kind, "model": model, "base_url": url,
                                   "price": {"input_per_m": 0.05 if kind == "decision" else 0.3, "output_per_m": 1.0}}
    config = {"currency": "USD (fake)", "models": [m("demo-decision-fast", "decision", "fast"), m("demo-llm-slow", "chat", "slow")]}
    items = load_dataset(ROOT / "datasets" / "support-fa.jsonl") + load_dataset(ROOT / "datasets" / "yes-no-en.jsonl")
    out_dir = ROOT / "results" / "demo"
    rows = run(config, items, out_dir)
    write_report(config, items, rows, "demo (fake models)", out_dir)
    srv.shutdown()


def cmd_models(a):
    config = json.loads(Path(a.config).read_text(encoding="utf-8"))
    seen = set()
    for c in config["models"]:
        key = os.environ.get(c.get("api_key_env") or "")
        for path in ("models", "decisions/models"):
            url = c["base_url"].rstrip("/") + "/" + path
            if url in seen:
                continue
            seen.add(url)
            req = urllib.request.Request(url, headers={"Authorization": f"Bearer {key}"} if key else {})
            try:
                with urllib.request.urlopen(req, timeout=30) as r:
                    data = json.loads(r.read())
                ids = [x.get("id", x) if isinstance(x, dict) else x for x in data.get("data") or data.get("models") or []]
                print(f"\n{url}\n  " + "\n  ".join(sorted(map(str, ids))))
            except Exception as e:
                print(f"\n{url}\n  (not available: {e})")


def main():
    load_env()
    p = argparse.ArgumentParser(prog="arena", description="Decision models (Jev, Laya, ...) vs LLMs: accuracy, speed, cost.")
    sub = p.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("run", help="benchmark the models in models.json on a dataset")
    r.add_argument("-d", "--dataset", required=True)
    r.add_argument("-c", "--config", default=str(ROOT / "models.json"))
    r.add_argument("-n", "--limit", type=int, help="only the first N items (cheap trial run)")
    r.add_argument("--only", help="comma-separated model names to run")
    r.set_defaults(fn=cmd_run)
    sub.add_parser("demo", help="run everything against fake local models, no keys").set_defaults(fn=cmd_demo)
    m = sub.add_parser("models", help="list model ids offered by the providers in models.json")
    m.add_argument("-c", "--config", default=str(ROOT / "models.json"))
    m.set_defaults(fn=cmd_models)
    a = p.parse_args()
    try:
        a.fn(a)
    except (ModelError, ValueError, FileNotFoundError) as e:
        sys.exit(f"error: {e}")


if __name__ == "__main__":
    main()
