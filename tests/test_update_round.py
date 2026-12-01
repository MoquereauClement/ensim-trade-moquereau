import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from update_round import algorithm, historical_limits, update_round


class RoundUpdateTests(unittest.TestCase):
    def test_historical_limits_do_not_use_later_prices(self):
        rows = [{"turn": turn, "A": price} for turn, price in enumerate([5, 6, 5, 9], 1)]
        limits = historical_limits(rows, ["A"])["A"]
        self.assertEqual(limits["sell"][:2], [None, None])
        self.assertAlmostEqual(limits["sell"][2], 5.58)
        self.assertAlmostEqual(limits["sell"][3], 8.37)

    def test_an_order_and_its_explanation_are_recorded_once_per_round(self):
        timestamp = "2026-11-23T10:06:02Z"
        market = {
            "generated_at": timestamp,
            "products": ["A", "B", "C"],
            "history": [
                {"t": t, "timestamp": timestamp, "A": price, "B": 10, "C": 1}
                for t, price in enumerate([20, 10.3, 9.3, 9.8], 368)
            ],
        }
        holdings = {"money": 2000, "products": {"A": 1000, "B": 1000, "C": 1000}}
        leaderboard = {
            "generated_at": timestamp,
            "leaderboard": [
                {"id": "peer", "name": "Autre élève", "total_value": 19000, "baseline": False},
                {"id": "clement", "name": "Clément", "total_value": 18000, "baseline": False},
                {"id": "random_trader", "name": "Trader aléatoire", "total_value": 17000, "baseline": True},
            ],
        }
        with tempfile.TemporaryDirectory() as folder:
            data_path = Path(folder) / "observations.json"
            decision_path = Path(folder) / "decision.json"
            self.assertTrue(update_round(market, holdings, leaderboard, data_path, decision_path))
            observation = json.loads(data_path.read_text(encoding="utf-8"))
            decision = json.loads(decision_path.read_text(encoding="utf-8"))
            self.assertEqual(observation["decisions"][0]["products"]["A"]["signal"], 1.0)
            self.assertEqual(decision["A"], 1.0)
            self.assertEqual(decision["C"], 0.0)
            c = observation["decisions"][0]["products"]["C"]
            self.assertNotIn("mode", c)
            self.assertIsNone(c["sell_limit"])
            self.assertEqual(observation["performance"][0]["values"], {"clement": 18000, "random_trader": 17000})
            self.assertEqual(observation["leaderboard"], {
                "turn": 371, "at": timestamp, "rows": leaderboard["leaderboard"],
            })
            self.assertEqual(observation["market"]["cash"], holdings["money"])
            self.assertEqual(observation["market"]["stocks"], holdings["products"])
            self.assertEqual(observation["market"]["prices"][-1], {"turn": 371, "A": 9.8, "B": 10, "C": 1})
            self.assertEqual(len(observation["market"]["thresholds"]["A"]["sell"]), 4)

            # Ajouter les nouvelles données au journal existant sans republier l'ordre.
            legacy = {key: value for key, value in observation.items() if key != "leaderboard"}
            data_path.write_text(json.dumps(legacy), encoding="utf-8")
            decision_before = decision_path.read_bytes()
            self.assertTrue(update_round(market, holdings, leaderboard, data_path, decision_path))
            self.assertEqual(decision_path.read_bytes(), decision_before)
            self.assertFalse(update_round(market, holdings, leaderboard, data_path, decision_path))
            self.assertEqual(json.loads(data_path.read_text(encoding="utf-8")), observation)

            # Désactiver la vente continue doit annuler l’ordre pour le tour suivant.
            with patch.object(algorithm, "LIQUIDATE_PRODUCTS", frozenset({"C"})):
                self.assertTrue(update_round(market, holdings, leaderboard, data_path, decision_path))
            self.assertEqual(json.loads(decision_path.read_text(encoding="utf-8"))["C"], -1.0)
            self.assertTrue(update_round(market, holdings, leaderboard, data_path, decision_path))
            self.assertEqual(json.loads(decision_path.read_text(encoding="utf-8"))["C"], 0.0)
            self.assertEqual(len(json.loads(data_path.read_text(encoding="utf-8"))["decisions"]), 1)

            # Un flux qui ne contient plus le premier cours ne le retire pas du graphique.
            market["history"] = market["history"][1:]
            self.assertTrue(update_round(market, holdings, leaderboard, data_path, decision_path))
            self.assertEqual(json.loads(data_path.read_text(encoding="utf-8"))["market"]["prices"], observation["market"]["prices"])

    def test_mismatched_feeds_cannot_overwrite_the_last_record(self):
        market = {"generated_at": "2026-11-23T10:06:02Z", "history": [{"t": 371}]}
        leaderboard = {"generated_at": "2026-11-23T01:19:09Z"}
        with tempfile.TemporaryDirectory() as folder:
            data_path = Path(folder) / "observations.json"
            decision_path = Path(folder) / "decision.json"
            decision_path.write_text("existing decision", encoding="utf-8")
            with self.assertRaises(ValueError):
                update_round(market, {}, leaderboard, data_path, decision_path)
            self.assertEqual(decision_path.read_text(encoding="utf-8"), "existing decision")
            self.assertFalse(data_path.exists())

    def test_changed_sell_tolerance_updates_the_current_order_without_a_duplicate(self):
        timestamp = "2026-11-28T14:52:34Z"
        market = {
            "generated_at": timestamp,
            "products": ["B"],
            "history": [
                {"t": t, "timestamp": timestamp, "B": price}
                for t, price in enumerate([10.1318, 12.7085, 12.7545, 12.5694], 387)
            ],
        }
        holdings = {"money": 957.39, "products": {"B": 200}}
        leaderboard = {"generated_at": timestamp, "leaderboard": []}
        with tempfile.TemporaryDirectory() as folder:
            data_path = Path(folder) / "observations.json"
            decision_path = Path(folder) / "decision.json"
            with patch.object(algorithm, "TARGET_TOLERANCE", 0.03):
                self.assertTrue(update_round(market, holdings, leaderboard, data_path, decision_path))
            self.assertEqual(json.loads(decision_path.read_text(encoding="utf-8"))["B"], 0)
            self.assertTrue(update_round(market, holdings, leaderboard, data_path, decision_path))
            self.assertEqual(json.loads(decision_path.read_text(encoding="utf-8"))["B"], -1)
            log = json.loads(data_path.read_text(encoding="utf-8"))["decisions"]
            self.assertEqual([entry["turn"] for entry in log], [390])
            self.assertEqual(log[0]["products"]["B"]["signal"], -1)
            self.assertFalse(update_round(market, holdings, leaderboard, data_path, decision_path))
