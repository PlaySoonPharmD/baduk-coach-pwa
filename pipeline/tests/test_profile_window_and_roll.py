"""Tests for recent-30-game profile window, 12-week stacked trend, Fallback-Bot exclusion, and roll-dailies."""

from __future__ import annotations

import datetime as dt
import json
from pathlib import Path

from baduk_pipeline.daily_pack_gen import roll_dailies_from_existing
from baduk_pipeline.profile_builder import build_profile
from baduk_pipeline.puzzle_verifier import verify_daily_pack


def _make_game(idx: int, date_str: str, loss: float, opp_name: str = "KataGo-HumanSL-rank_2k", won: bool = True):
    return {
        "game_hash": f"h_{idx}",
        "source_file": f"game_{idx:03d}.sgf",
        "date": date_str,
        "my_color": "B",
        "black_name": "BCStone",
        "white_name": opp_name,
        "black_rank": "3k",
        "white_rank": "2k",
        "won": won,
        "humansl_nll": {"rank_2k": 1.4},
        "analyzed_moves": [
            {
                "move_num": 10,
                "color": "B",
                "is_me": True,
                "gtp": "Q4",
                "best_move": "Q4" if loss == 0 else "D16",
                "score_before": 0.5,
                "score_after": 0.5 - loss,
                "score_loss": loss,
                "played_policy": 0.25 if loss == 0 else 0.02,
                "phase": "opening",
            }
        ],
    }


def test_recent_30_window_12_week_trend_and_fallback_exclusion():
    # 40 valid games across 15 distinct ISO weeks:
    # First 10 games (oldest) have huge 10.0 pt loss; recent 30 games have clean 1.0 pt loss.
    # Plus 3 Fallback-Bot games with 20.0 pt loss that must be completely excluded!
    games = []
    base = dt.date(2026, 1, 5)
    for i in range(40):
        week_idx = i // 3  # spans ~14 weeks
        d = (base + dt.timedelta(days=week_idx * 7 + (i % 3))).isoformat()
        loss = 10.0 if i < 10 else 1.0
        games.append(_make_game(i, d, loss=loss, won=(i >= 10)))

    # Add Fallback-Bot games in the most recent week — must be excluded!
    for j in range(3):
        games.append(_make_game(100 + j, "2026-12-26", loss=20.0, opp_name="Fallback-Bot", won=False))

    # Add 2 older history weeks so total distinct weeks > 12
    existing_history = [
        {"week": "2025-W50", "avgLoss": 3.5, "totalBlunders": 5, "counts": {}},
        {"week": "2025-W51", "avgLoss": 3.2, "totalBlunders": 4, "counts": {}},
    ]

    prof = build_profile(games, existing_history=existing_history)
    # Headline stats strictly reflect recent 30 valid games (Fallback-Bot excluded!)
    assert prof["player"]["gamesAnalyzed"] == 30
    assert prof["player"]["totalGamesAllTime"] == 40
    assert prof["player"]["windowSize"] == 30
    assert prof["player"]["record"] == {"wins": 30, "losses": 0}
    assert prof["overall"]["player"]["avgLoss"] == 1.0

    # Bottom weekly trend stacks up to 12 most recent weeks (excluding Fallback-Bot's 2026-W52!)
    weeks = [w["week"] for w in prof["rolling4WeekTaxonomy"]]
    assert len(weeks) == 12
    assert "2026-W52" not in weeks


def test_roll_dailies_generates_30_verified_packs():
    pwa_repo = Path(__file__).resolve().parents[2]
    written = roll_dailies_from_existing(pwa_repo, start_date="2026-12-25", days_ahead=30, overwrite_existing=False)
    dailies_dir = pwa_repo / "data" / "dailies"
    idx = json.loads((dailies_dir / "index.json").read_text(encoding="utf-8"))
    assert len(idx["dates"]) >= 30
    for d in idx["dates"]:
        pack = json.loads((dailies_dir / f"{d}.json").read_text(encoding="utf-8"))
        errs = verify_daily_pack(pack)
        assert errs == [], f"Pack {d} failed verification: {errs}"
