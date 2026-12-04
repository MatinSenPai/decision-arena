import json
import tempfile
import unittest
from pathlib import Path

from arena import fake, report
from arena.adapters import Model, parse_llm_answer
from arena.runner import load_dataset, run

ROOT = Path(__file__).resolve().parent.parent


class ArenaTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.srv, cls.url = fake.start()

    @classmethod
    def tearDownClass(cls):
        cls.srv.shutdown()

    def test_parse_llm_answer(self):
        keys = ["billing", "technical"]
        self.assertEqual(parse_llm_answer('```json\n{"answer": "technical"}\n```', keys), "technical")
        self.assertEqual(parse_llm_answer("I think billing fits.", keys), "billing")
        self.assertIsNone(parse_llm_answer("no idea", keys))

    def test_datasets_are_valid(self):
        for p in (ROOT / "datasets").glob("*.jsonl"):
            self.assertTrue(load_dataset(p), p)

    def test_bad_answer_is_rejected(self):
        with tempfile.NamedTemporaryFile("w", suffix=".jsonl", delete=False) as f:
            f.write(json.dumps({"text": "x", "options": {"a": "A", "b": "B"}, "answer": "c"}) + "\n")
        with self.assertRaises(ValueError):
            load_dataset(f.name)

    def test_both_adapters_and_summary(self):
        cfg = {"models": [
            {"name": "dec", "kind": "decision", "model": "fast", "base_url": self.url, "price": {"input_per_m": 1, "output_per_m": 1}},
            {"name": "llm", "kind": "chat", "model": "fast", "base_url": self.url},
            {"name": "down", "kind": "chat", "model": "fast", "base_url": "http://127.0.0.1:9/"},
        ]}
        items = load_dataset(ROOT / "datasets" / "yes-no-en.jsonl")[:4]
        import arena.adapters as ad
        ad.time.sleep = lambda s: None  # skip retry backoff for the dead model
        with tempfile.TemporaryDirectory() as d:
            rows = run(cfg, items, Path(d), log=lambda *_: None)
            self.assertEqual(len((Path(d) / "results.jsonl").read_text().splitlines()), 12)
        s = report.summarize(rows)
        self.assertEqual(s["down"]["errors"], 4)
        self.assertEqual(s["down"]["accuracy"], 0)
        self.assertAlmostEqual(s["dec"]["cost"], 4 * 121 / 1e6)
        self.assertTrue(all(r["answer"] in ("true", "false") for r in rows if r["model"] != "down"))
        self.assertIn("<table>", report.page(s, rows, items, {"dataset": "t", "items": 4, "date": "now", "currency": "USD"}))

    def test_paasta_charge_wins_over_price(self):
        m = Model({"name": "x", "kind": "chat", "model": "m", "base_url": self.url, "price": {"input_per_m": 1}})
        self.assertEqual(m.cost({"paasta": {"charged_toman": 8}}, 100, 1), 8.0)


if __name__ == "__main__":
    unittest.main()
