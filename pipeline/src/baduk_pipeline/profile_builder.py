"""Builds data/profile.json with Recent-30-Game stats, Fallback-Bot exclusion, and Rolling 12-Week Trend."""

from __future__ import annotations

import datetime as dt
import statistics
from collections import Counter, defaultdict
from typing import Any, Dict, List, Optional

from .coach_writer import TAXONOMY_LABELS
from .concept_classifier import (
    TAXONOMY_KEYS,
    classify_mistake,
    detect_repeated_misses,
    summarize_playstyle,
)
from .rank_calibration import fit_empirical_rank, format_rank_label, tygem_target_rank


def _is_fallback_bot_game(g: Dict[str, Any]) -> bool:
    """Exclude matches played against the offline Fallback-Bot heuristic from real coaching stats."""
    opp_name = g.get("white_name", "") if g.get("my_color") == "B" else g.get("black_name", "")
    return "fallback-bot" in str(opp_name).lower()


def _metric_block(moves: List[Dict[str, Any]]) -> Dict[str, Any]:
    if not moves:
        return {"moves": 0, "avgLoss": 0.0, "medianLoss": 0.0, "blunder4Rate": 0.0, "blunder8Rate": 0.0, "aiLikeRate": 0.0}
    losses = [m["score_loss"] for m in moves]
    b4 = sum(1 for l in losses if l >= 4.0)
    b8 = sum(1 for l in losses if l >= 8.0)
    ai = sum(1 for m in moves if m.get("played_policy", 0.0) >= 0.15)
    n = len(moves)
    return {
        "moves": n,
        "avgLoss": round(sum(losses) / n, 2),
        "medianLoss": round(statistics.median(losses), 2),
        "blunder4Rate": round(b4 / n, 3),
        "blunder8Rate": round(b8 / n, 3),
        "aiLikeRate": round(ai / n, 3),
    }


def _week_key_for_game(g: Dict[str, Any]) -> str:
    date_str = (g.get("date") or "")[:10]
    try:
        d_obj = dt.date.fromisoformat(date_str)
        iso = d_obj.isocalendar()
        return f"{iso.year}-W{iso.week:02d}"
    except ValueError:
        return "2026-W52"


def build_profile(
    analyzed_games: List[Dict[str, Any]],
    player_id: str = "BCStone",
    target_offset: int = 2,
    existing_history: Optional[List[Dict[str, Any]]] = None,
    competitive_cap: float = 35.0,
    recent_window: int = 30,
    trend_weeks: int = 12,
) -> Dict[str, Any]:
    """Compute complete bilingual-ready player profile:
    - Excludes Fallback-Bot matches so all statistics reflect real opponents / KataGo HumanSL.
    - Headline stats (record, phase loss, B/W split, playstyle, taxonomy, rank calibration)
      use strictly the most recent `recent_window` (default 30) valid games.
    - Weekly stacked trend (`rolling4WeekTaxonomy`) aggregates across ALL valid games + history
      and retains the most recent `trend_weeks` (default 12) ISO weeks.
    """
    valid_games = [g for g in analyzed_games if not _is_fallback_bot_game(g)]
    valid_games.sort(key=lambda g: ((g.get("date") or ""), (g.get("source_file") or "")))
    recent_games = valid_games[-recent_window:] if recent_window > 0 else valid_games

    # 1. Aggregate weekly trend across ALL valid games (stacks up to 12 weeks!)
    weekly_tax: Dict[str, Counter[str]] = defaultdict(Counter)
    weekly_losses: Dict[str, List[float]] = defaultdict(list)
    for g in valid_games:
        week_key = _week_key_for_game(g)
        by_num = {m["move_num"]: m for m in g["analyzed_moves"]}
        for m in g["analyzed_moves"]:
            if m["gtp"] == "pass" or abs(m["score_before"]) >= competitive_cap:
                continue
            if m["is_me"]:
                weekly_losses[week_key].append(m["score_loss"])
                if m["score_loss"] >= 4.0:
                    prev = by_num.get(m["move_num"] - 1)
                    cat = classify_mistake(m, prev)
                    weekly_tax[week_key][cat] += 1

    # 2. Compute headline coaching stats strictly from the most recent 30 valid games
    my_comp: List[Dict[str, Any]] = []
    opp_comp: List[Dict[str, Any]] = []
    tax_counts: Counter[str] = Counter()

    wins, losses_cnt = 0, 0
    b_wins, b_losses, w_wins, w_losses = 0, 0, 0, 0
    tygem_ranks: Counter[str] = Counter()
    nll_agg: Dict[str, List[float]] = defaultdict(list)

    for g in recent_games:
        if g.get("won") is True:
            wins += 1
            if g["my_color"] == "B":
                b_wins += 1
            else:
                w_wins += 1
        elif g.get("won") is False:
            losses_cnt += 1
            if g["my_color"] == "B":
                b_losses += 1
            else:
                w_losses += 1

        my_rank = g["black_rank"] if g["my_color"] == "B" else g["white_rank"]
        if my_rank:
            tygem_ranks[my_rank] += 1

        for prof, val in (g.get("humansl_nll") or {}).items():
            nll_agg[prof].append(float(val))

        by_num = {m["move_num"]: m for m in g["analyzed_moves"]}
        for m in g["analyzed_moves"]:
            if m["gtp"] == "pass" or abs(m["score_before"]) >= competitive_cap:
                continue
            if m["is_me"]:
                my_comp.append(m)
                if m["score_loss"] >= 4.0:
                    prev = by_num.get(m["move_num"] - 1)
                    cat = classify_mistake(m, prev)
                    tax_counts[cat] += 1
            else:
                opp_comp.append(m)

    current_tygem = tygem_ranks.most_common(1)[0][0] if tygem_ranks else "3k"
    target_tygem = tygem_target_rank(current_tygem, offset=target_offset)
    mean_nll = {p: round(sum(v) / len(v), 4) for p, v in nll_agg.items() if v}
    baseline_hsl, target_hsl, slider_bounds = fit_empirical_rank(
        mean_nll, target_offset=target_offset, fallback_tygem_rank=current_tygem
    )

    total_blunders = sum(tax_counts.values())
    taxonomy_list = []
    for k in TAXONOMY_KEYS:
        cnt = tax_counts.get(k, 0)
        taxonomy_list.append(
            {
                "key": k,
                "label": TAXONOMY_LABELS[k],
                "count": cnt,
                "share": round(cnt / max(1, total_blunders), 3),
            }
        )
    taxonomy_list.sort(key=lambda x: x["count"], reverse=True)

    repeated_misses = detect_repeated_misses(recent_games)
    playstyle = summarize_playstyle(recent_games)

    # Merge rolling 12-week taxonomy trend snapshots
    history_map: Dict[str, Dict[str, Any]] = {}
    for snap in (existing_history or []):
        if "week" in snap:
            history_map[snap["week"]] = snap

    for wk in sorted(weekly_losses.keys()):
        w_tot = sum(weekly_tax[wk].values())
        history_map[wk] = {
            "week": wk,
            "avgLoss": round(sum(weekly_losses[wk]) / max(1, len(weekly_losses[wk])), 2),
            "totalBlunders": w_tot,
            "counts": {k: weekly_tax[wk].get(k, 0) for k in TAXONOMY_KEYS},
        }
    rolling_trend = [history_map[k] for k in sorted(history_map.keys())[-trend_weeks:]]

    # Build concise bilingual top coaching priorities driven by actual recent-30 data
    top_blind_spots = []
    for item in taxonomy_list[:3]:
        pct = int(round(item["share"] * 100))
        top_blind_spots.append(
            {
                "key": item["key"],
                "share": item["share"],
                "count": item["count"],
                "title": item["label"],
                "summary": {
                    "en": f"Accounts for {pct}% of your 4+ pt mistakes ({item['count']} occurrences).",
                    "ko": f"4집 이상 실수의 {pct}%({item['count']}회)를 차지하는 핵심 보완 영역입니다.",
                },
            }
        )

    b_moves = [m for m in my_comp if m["color"] == "B"]
    w_moves = [m for m in my_comp if m["color"] == "W"]

    return {
        "schemaVersion": 2,
        "generatedAt": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "player": {
            "tygemId": player_id,
            "gamesAnalyzed": len(recent_games),
            "totalGamesAllTime": len(valid_games),
            "windowSize": recent_window,
            "record": {"wins": wins, "losses": losses_cnt},
            "tygemRank": current_tygem,
            "targetTygemRank": target_tygem,
            "calibratedHumanSL": baseline_hsl,
            "targetHumanSL": target_hsl,
            "sliderBounds": slider_bounds,
            "rankLabels": {
                "current": {
                    "en": f"Tygem {current_tygem} (AI fit: {format_rank_label(baseline_hsl, 'en')})",
                    "ko": f"타이젬 {format_rank_label(current_tygem, 'ko')} (AI 측정: {format_rank_label(baseline_hsl, 'ko')})",
                },
                "target": {
                    "en": f"Tygem {target_tygem} (+2 Trainer: {format_rank_label(target_hsl, 'en')})",
                    "ko": f"타이젬 {format_rank_label(target_tygem, 'ko')} (+2 훈련: {format_rank_label(target_hsl, 'ko')})",
                },
            },
            "humanSLFitNLL": mean_nll,
        },
        "overall": {
            "player": _metric_block(my_comp),
            "opponents": _metric_block(opp_comp),
        },
        "phases": {
            "opening": _metric_block([m for m in my_comp if m["phase"] == "opening"]),
            "middlegame": _metric_block([m for m in my_comp if m["phase"] == "middlegame"]),
            "endgame": _metric_block([m for m in my_comp if m["phase"] == "endgame"]),
        },
        "colorSplit": {
            "black": {
                "record": {"wins": b_wins, "losses": b_losses},
                "overall": _metric_block(b_moves),
                "opening": _metric_block([m for m in b_moves if m["phase"] == "opening"]),
                "middlegame": _metric_block([m for m in b_moves if m["phase"] == "middlegame"]),
                "endgame": _metric_block([m for m in b_moves if m["phase"] == "endgame"]),
            },
            "white": {
                "record": {"wins": w_wins, "losses": w_losses},
                "overall": _metric_block(w_moves),
                "opening": _metric_block([m for m in w_moves if m["phase"] == "opening"]),
                "middlegame": _metric_block([m for m in w_moves if m["phase"] == "middlegame"]),
                "endgame": _metric_block([m for m in w_moves if m["phase"] == "endgame"]),
            },
        },
        "gameStateSplit": {
            "ahead": _metric_block([m for m in my_comp if m["score_before"] > 6.0]),
            "close": _metric_block([m for m in my_comp if -6.0 <= m["score_before"] <= 6.0]),
            "behind": _metric_block([m for m in my_comp if m["score_before"] < -6.0]),
        },
        "playstyle": playstyle,
        "repeatedMisses": {
            "totalStreaks": len(repeated_misses),
            "topExamples": repeated_misses[:5],
        },
        "blunderTaxonomy": taxonomy_list,
        "topBlindSpots": top_blind_spots,
        "rolling4WeekTaxonomy": rolling_trend,
    }
