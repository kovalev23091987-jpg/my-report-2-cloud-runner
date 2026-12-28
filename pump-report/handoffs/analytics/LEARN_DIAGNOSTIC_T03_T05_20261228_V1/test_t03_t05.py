import json
from pathlib import Path
import unittest
from verify import verify


class FrozenDiagnosticChecks(unittest.TestCase):
    def test_t03_reconciliation_and_empty_t05_holdout(self):
        result = verify()
        self.assertEqual(result["status"], "PASS")
        self.assertEqual(result["train"], 43)
        self.assertEqual(result["compare"], 71)
        self.assertEqual(result["excluded_repeat"], ["SKYAI-USDT"])
        self.assertEqual(result["oi_pairs"], 0)
        self.assertEqual(result["t05_rows"], 0)
        self.assertEqual(result["decision"], "INCONCLUSIVE")
        reference = json.loads((Path(__file__).parent / "T03_REFERENCE.json").read_text())
        self.assertEqual(reference["t05_exclusion_counts"]["known_asset_windows_already_used"], 14)
        self.assertFalse(reference["candidate_label_source"]["admitted"])
        self.assertFalse(reference["candidate_label_source"]["data_requested"])


if __name__ == "__main__":
    unittest.main()
