"""Deterministic Go concept, Blunder Taxonomy, and Repeated Miss classifier."""

from __future__ import annotations

from collections import Counter
from typing import Any, Dict, List, Optional, Tuple

from .gib_parser import gtp_to_xy

TAXONOMY_KEYS = (
    "tactical_life_death",
    "local_shape_fighting",
    "slow_local_tunnel_vision",
    "endgame_leak",
    "direction",
    "premature_tenuki",
)


def manhattan(a: Optional[Tuple[int, int]], b: Optional[Tuple[int, int]]) -> Optional[int]:
    if not a or not b:
        return None
    return abs(a[0] - b[0]) + abs(a[1] - b[1])


def board_line(xy: Optional[Tuple[int, int]]) -> Optional[int]:
    if not xy:
        return None
    x, y = xy
    return min(x, 18 - x, y, 18 - y) + 1


def board_quadrant(gtp: str) -> str:
    xy = gtp_to_xy(gtp)
    if not xy:
        return "center"
    x, y = xy
    if 6 <= x <= 12 and 6 <= y <= 12:
        return "center"
    vert = "upper" if y < 9 else "lower"
    horiz = "left" if x < 9 else "right"
    return f"{vert}_{horiz}"


def classify_mistake(
    move: Dict[str, Any],
    prev_move: Optional[Dict[str, Any]],
) -> str:
    """Classify a >=4pt blunder into a specific coaching taxonomy bucket."""
    xy = gtp_to_xy(move.get("gtp", ""))
    bxy = gtp_to_xy(move.get("best_move") or "")
    pxy = gtp_to_xy(prev_move.get("gtp", "")) if prev_move else None

    d_prev = manhattan(xy, pxy)
    d_best_prev = manhattan(bxy, pxy)
    d_played_best = manhattan(xy, bxy)
    is_tenuki = d_prev is not None and d_prev >= 8

    if int(move.get("big_own_cells", 0)) >= 10:
        return "tactical_life_death"
    if move.get("phase") == "endgame":
        return "endgame_leak"
    if is_tenuki and d_best_prev is not None and d_best_prev <= 6:
        return "premature_tenuki"
    if (not is_tenuki) and d_best_prev is not None and d_best_prev >= 8:
        return "slow_local_tunnel_vision"
    if d_played_best is not None and d_played_best >= 7:
        return "direction"
    return "local_shape_fighting"


def detect_repeated_misses(
    analyzed_games: List[Dict[str, Any]],
    blunder_threshold: float = 4.0,
    competitive_cap: float = 35.0,
) -> List[Dict[str, Any]]:
    """Find sequences where the user missed the same urgent intersection 2+ turns in a row."""
    streaks: List[Dict[str, Any]] = []
    for g in analyzed_games:
        my_moves = [m for m in g["analyzed_moves"] if m["is_me"] and m["gtp"] != "pass"]
        cur_target: Optional[str] = None
        cur_runs: List[Dict[str, Any]] = []

        def flush():
            if cur_target and len(cur_runs) >= 2:
                streaks.append(
                    {
                        "game_hash": g["game_hash"],
                        "source_file": g["source_file"],
                        "missed_point": cur_target,
                        "count": len(cur_runs),
                        "move_nums": [r["move_num"] for r in cur_runs],
                        "max_loss": max(r["score_loss"] for r in cur_runs),
                    }
                )

        for m in my_moves:
            bm = m.get("best_move")
            is_blund = m["score_loss"] >= blunder_threshold and abs(m["score_before"]) < competitive_cap
            if is_blund and bm and bm != "pass":
                if cur_target and manhattan(gtp_to_xy(bm), gtp_to_xy(cur_target)) is not None and manhattan(gtp_to_xy(bm), gtp_to_xy(cur_target)) <= 2:
                    cur_runs.append(m)
                else:
                    flush()
                    cur_target = bm
                    cur_runs = [m]
            else:
                flush()
                cur_target = None
                cur_runs = []
        flush()

    streaks.sort(key=lambda s: (s["count"], s["max_loss"]), reverse=True)
    return streaks


def summarize_playstyle(analyzed_games: List[Dict[str, Any]]) -> Dict[str, Any]:
    """Extract territoriality, tenuki ratio, and local-vs-tenuki blunder tendencies."""
    opening_lines: Counter[int] = Counter()
    tenuki_n, tenuki_b = 0, 0
    local_n, local_b = 0, 0

    for g in analyzed_games:
        by_num = {m["move_num"]: m for m in g["analyzed_moves"]}
        for m in g["analyzed_moves"]:
            if not m["is_me"] or m["gtp"] == "pass" or abs(m["score_before"]) >= 35.0:
                continue
            xy = gtp_to_xy(m["gtp"])
            if m["move_num"] <= 40 and xy:
                ln = board_line(xy)
                if ln:
                    opening_lines[min(ln, 5)] += 1
            prev = by_num.get(m["move_num"] - 1)
            pxy = gtp_to_xy(prev["gtp"]) if prev else None
            d = manhattan(xy, pxy)
            if d is None:
                continue
            if d >= 8:
                tenuki_n += 1
                if m["score_loss"] >= 4.0:
                    tenuki_b += 1
            else:
                local_n += 1
                if m["score_loss"] >= 4.0:
                    local_b += 1

    l3 = opening_lines.get(3, 0)
    l4 = opening_lines.get(4, 0)
    l5 = opening_lines.get(5, 0)
    total_op = max(1, l3 + l4 + l5)
    territorial_index = round((l3 - (l4 + l5)) / total_op, 2)  # >0 territorial, <0 influence
    tenuki_rate = round(tenuki_n / max(1, tenuki_n + local_n), 3)

    if territorial_index >= 0.12:
        style_key = "territorial"
    elif territorial_index <= -0.12:
        style_key = "influence"
    else:
        style_key = "balanced"

    return {
        "styleKey": style_key,
        "territorialIndex": territorial_index,
        "openingLineCounts": {"line3": l3, "line4": l4, "line5Plus": l5},
        "tenukiRate": tenuki_rate,
        "tenukiBlunderRate": round(tenuki_b / max(1, tenuki_n), 3),
        "localBlunderRate": round(local_b / max(1, local_n), 3),
    }
