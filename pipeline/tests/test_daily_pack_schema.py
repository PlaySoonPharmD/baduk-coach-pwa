"""Schema and strict bilingual EN/KO completeness tests for daily packs and profile."""

import json
import re
from pathlib import Path

from baduk_pipeline.daily_pack_gen import generate_daily_packs
from baduk_pipeline.profile_builder import build_profile

HANGUL_RE = re.compile(r"[\uac00-\ud7a3]")


def _mock_analyzed_game():
    return {
        "game_hash": "abc1234567890def",
        "source_file": "mock_game.txt",
        "source_type": "tygem",
        "date": "2026-12-23T07:36:06",
        "black_name": "bcstone (3급)",
        "white_name": "opp (3급)",
        "black_rank": "3k",
        "white_rank": "3k",
        "my_color": "B",
        "komi": 6.5,
        "condition": "호선 : 흑 공제 6집반",
        "result_raw": "백 불계승",
        "winner": "W",
        "won": False,
        "setup_stones": [],
        "moves": [["B", "Q4"], ["W", "D16"], ["B", "D4"], ["W", "Q16"], ["B", "F3"], ["W", "C6"]],
        "analyzed_moves": [
            {
                "move_num": 1, "color": "B", "is_me": True, "gtp": "Q4", "phase": "opening",
                "score_before": -0.2, "score_after": -0.2, "score_loss": 0.0,
                "wr_before": 0.49, "wr_after": 0.49, "wr_loss": 0.0,
                "best_move": "Q4", "played_policy": 0.25, "big_own_cells": 0,
                "best_pv": ["Q4"], "refutation_pv": [], "target_human_move": "Q4", "deep_verified": False,
            },
            {
                "move_num": 5, "color": "B", "is_me": True, "gtp": "F3", "phase": "middlegame",
                "score_before": 12.0, "score_after": -5.0, "score_loss": 17.0,
                "wr_before": 0.85, "wr_after": 0.22, "wr_loss": 0.63,
                "best_move": "R14", "played_policy": 0.02, "big_own_cells": 18,
                "best_pv": ["R14", "Q14", "R13", "P16"], "refutation_pv": ["R14", "Q15", "S16"],
                "target_human_move": "R14", "deep_verified": True,
            },
        ],
        "humansl_nll": {"rank_6k": 2.2, "rank_3k": 2.1, "rank_1k": 2.25},
    }


def _assert_bilingual_strict(obj, path="root"):
    """Ensure every {en, ko} object has non-empty strings and EN contains zero Hangul."""
    if isinstance(obj, dict):
        if "en" in obj and "ko" in obj and isinstance(obj["en"], str) and isinstance(obj["ko"], str):
            assert obj["en"].strip(), f"Empty EN string at {path}"
            assert obj["ko"].strip(), f"Empty KO string at {path}"
            assert not HANGUL_RE.search(obj["en"]), f"Hangul leaked into EN at {path}: {obj['en']}"
        for k, v in obj.items():
            _assert_bilingual_strict(v, f"{path}.{k}")
    elif isinstance(obj, list):
        for i, item in enumerate(obj):
            _assert_bilingual_strict(item, f"{path}[{i}]")


def test_profile_and_daily_pack_generation_bilingual(tmp_path: Path):
    games = [_mock_analyzed_game()]
    profile = build_profile(games, player_id="BCStone")
    assert profile["player"]["calibratedHumanSL"] == "rank_3k"
    assert profile["player"]["targetHumanSL"] == "rank_1k"
    _assert_bilingual_strict(profile, "profile")

    tsumego_src = Path(__file__).resolve().parents[2] / "data" / "tsumego_sources"
    written = generate_daily_packs(
        analyzed_games=games,
        profile=profile,
        tsumego_dir=tsumego_src,
        dailies_dir=tmp_path / "dailies",
        start_date="2026-12-25",
        days_ahead=3,
    )
    assert len(written) == 3
    for p in written:
        pack = json.loads(p.read_text(encoding="utf-8"))
        _assert_bilingual_strict(pack, p.name)
        assert len(pack["stages"]["stage1_ghost"]["items"]) >= 1
        assert len(pack["stages"]["stage2_blindfold"]["items"]) >= 1
        assert len(pack["stages"]["stage4_tsumego"]["items"]) >= 4
