"""Schema and strict bilingual EN/KO completeness tests for daily packs and profile."""

import json
import re
from pathlib import Path

from baduk_pipeline.daily_pack_gen import generate_daily_packs
from baduk_pipeline.profile_builder import build_profile
from baduk_pipeline.puzzle_verifier import verify_daily_pack

HANGUL_RE = re.compile(r"[\uac00-\ud7a3]")


def _mock_analyzed_game():
    # Generate 45 moves so both middlegame Stage 1 and Stage 3 drills exist cleanly
    base_moves = [
        ["B", "Q4"], ["W", "D16"], ["B", "D4"], ["W", "Q16"],
        ["B", "F3"], ["W", "C6"], ["B", "R14"], ["W", "O17"],
        ["B", "Q14"], ["W", "C14"], ["B", "F17"], ["W", "D14"],
        ["B", "K17"], ["W", "R6"], ["B", "O3"], ["W", "Q8"],
        ["B", "R8"], ["W", "R7"], ["B", "Q7"], ["W", "P8"],
        ["B", "R9"], ["W", "Q6"], ["B", "P7"], ["W", "O8"],
        ["B", "P6"], ["W", "O6"], ["B", "P5"], ["W", "Q5"],
        ["B", "O5"], ["W", "N6"], ["B", "R5"], ["W", "S6"],
        ["B", "C10"], ["W", "E16"], ["B", "F16"], ["W", "E15"],
        ["B", "G17"], ["W", "K4"], ["B", "J3"], ["W", "K3"],
        ["B", "C12"], ["W", "E14"], ["B", "D12"], ["W", "F14"],
        ["B", "G15"], ["W", "H16"], ["B", "J16"], ["W", "J15"],
        ["B", "H15"], ["W", "H14"],
    ]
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
        "moves": base_moves,
        "analyzed_moves": [
            {
                "move_num": 1, "color": "B", "is_me": True, "gtp": "Q4", "phase": "opening",
                "score_before": -0.2, "score_after": -0.2, "score_loss": 0.0,
                "wr_before": 0.49, "wr_after": 0.49, "wr_loss": 0.0,
                "best_move": "Q4", "accepted_moves": ["Q4"], "played_policy": 0.25, "big_own_cells": 0,
                "best_pv": ["Q4"], "refutation_pv": [], "target_human_move": "Q4", "deep_verified": False,
            },
            {
                "move_num": 31, "color": "B", "is_me": True, "gtp": "R5", "phase": "middlegame",
                "score_before": 12.0, "score_after": -5.0, "score_loss": 17.0,
                "wr_before": 0.85, "wr_after": 0.22, "wr_loss": 0.63,
                "best_move": "M4", "accepted_moves": ["M4", "L4"], "played_policy": 0.02, "big_own_cells": 18,
                "best_pv": ["M4", "L3", "M3", "N4"], "refutation_pv": ["M4", "N5", "M5"],
                "verified_overplay_move": "H10", "verified_overplay_loss": 8.5,
                "target_human_move": "M4", "deep_verified": True,
            },
            {
                "move_num": 49, "color": "B", "is_me": True, "gtp": "H15", "phase": "middlegame",
                "score_before": 5.0, "score_after": -4.0, "score_loss": 9.0,
                "wr_before": 0.68, "wr_after": 0.30, "wr_loss": 0.38,
                "best_move": "C8", "accepted_moves": ["C8"], "played_policy": 0.03, "big_own_cells": 12,
                "best_pv": ["C8", "D8", "C9"], "refutation_pv": ["C8", "B7", "D7"],
                "verified_overplay_move": "T2", "verified_overplay_loss": 11.2,
                "target_human_move": "C8", "deep_verified": True,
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

    repo_root = Path(__file__).resolve().parents[2]
    tsumego_src = repo_root / "data" / "tsumego_sources"
    joseki_src = repo_root / "data" / "joseki_sources"
    written = generate_daily_packs(
        analyzed_games=games,
        profile=profile,
        tsumego_dir=tsumego_src,
        joseki_dir=joseki_src,
        dailies_dir=tmp_path / "dailies",
        start_date="2026-12-25",
        days_ahead=3,
    )
    assert len(written) == 3
    for p in written:
        pack = json.loads(p.read_text(encoding="utf-8"))
        _assert_bilingual_strict(pack, p.name)
        errs = verify_daily_pack(pack)
        assert errs == [], f"Daily pack {p.name} failed zero-mistake verifier: {errs}"
        assert pack["totalExercises"] == 10
        assert len(pack["stages"]["stage1_ghost"]["items"]) == 2
        assert len(pack["stages"]["stage2_blindfold"]["items"]) == 2
        assert len(pack["stages"]["stage3_spot_move"]["items"]) == 2
        assert len(pack["stages"]["stage4_joseki"]["items"]) == 2
        assert len(pack["stages"]["stage5_tsumego"]["items"]) == 2


def test_all_committed_daily_packs_pass_zero_mistake_gate():
    repo_root = Path(__file__).resolve().parents[2]
    dailies_dir = repo_root / "data" / "dailies"
    pack_files = sorted(p for p in dailies_dir.glob("202*.json"))
    assert len(pack_files) >= 7
    for p in pack_files:
        pack = json.loads(p.read_text(encoding="utf-8"))
        errs = verify_daily_pack(pack)
        assert errs == [], f"Committed daily pack {p.name} failed zero-mistake gate: {errs}"
