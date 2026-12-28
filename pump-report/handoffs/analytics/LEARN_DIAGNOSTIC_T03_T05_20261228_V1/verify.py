"""Offline consistency checks for the frozen T03 reproduction and empty T05 slice."""
import json
from pathlib import Path

HERE = Path(__file__).resolve().parent


def verify():
    reference = json.loads((HERE / "T03_REFERENCE.json").read_text())
    reproduced = json.loads((HERE / "ARCHIVE_REPRO.json").read_text())
    frozen = json.loads((HERE / "T05_FREEZE.json").read_text())
    eps = reference["epsilon"]
    assert reproduced["scope"] == reference["scope"]
    assert reproduced["source_sha256"] == reference["archive_inputs"]
    assert reproduced["plan_sha256"] == reference["archive_reproduction"]["window_plan_sha256"]
    assert reproduced["known_snapshots"] == reference["archive_reproduction"]["known_snapshots"] == 9
    assert len(set(reproduced["source_sha256"].values())) == 3
    assert len(reproduced["offset_cases"]) == 2
    assert all(row[1] == 60000 and row[2] == 304 for row in reproduced["offset_cases"])
    assert reproduced["groups"][0]["used"] == reference["archive_reproduction"]["training_windows"] == 43
    assert reproduced["groups"][1]["used"] == reference["archive_reproduction"]["comparison_windows"] == 71
    assert reproduced["excluded_repeat_tickers"] == reference["archive_reproduction"]["excluded_repeat_tickers"] == ["SKYAI-USDT"]
    for key, expected in reference["archive_reproduction"]["metrics"].items():
        assert abs(reproduced["score_by_model"][key] - expected) <= eps, (key, reproduced["score_by_model"][key], expected)
    labels = reference["source_label_status"]
    assert reproduced["oi"] == {"NOT_CHECKED": 9}
    assert labels["verified_oi_pairs"] == 0 and labels["forced_execution_labels"] == 0
    assert labels["independent_mass_labels"] == 0 and labels["h_unknown"] == 9
    assert labels["h_publishable"] == 0 and labels["first_available_proven"] == 0
    assert reproduced["real_future_predictions"] == 0
    assert reproduced["verified_liquidation_labels"] == 0
    assert reproduced["eligible_for_activation"] is False
    assert frozen["selected_rows"] == []
    assert frozen["eligible_independent_future_rows"] == 0
    assert frozen["intended_population_denominator"] is None
    exclusions = frozen["already_exposed_development_windows_excluded"]
    expected_exclusions = reference["t05_exclusion_counts"]
    assert exclusions["training_43"] == expected_exclusions["training_windows_already_used"]
    assert exclusions["prior_new_asset_comparison_71"] == expected_exclusions["new_asset_comparison_windows_already_used"]
    assert exclusions["prior_known_asset_comparison_14"] == expected_exclusions["known_asset_windows_already_used"]
    assert frozen["coverage"]["status"] == "UNKNOWN_DENOMINATOR"
    assert frozen["decision"] == "INCONCLUSIVE" and frozen["publishable"] is False
    assert frozen["shadow_register_read_or_write"] is False
    return {"status": "PASS", "m0_m3": reproduced["score_by_model"], "train": 43, "compare": 71,
            "excluded_repeat": ["SKYAI-USDT"], "oi_pairs": 0, "t05_rows": 0, "decision": "INCONCLUSIVE"}
