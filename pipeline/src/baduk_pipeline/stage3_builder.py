"""Builds Stage 3 drills: Spot the +2 Rank / Tunnel-Vision Switch + 형세판단 & 끝내기 micro-drills."""

from __future__ import annotations

import hashlib
import random
from typing import Any, Dict, List

from .coach_writer import write_stage3_explanation
from .concept_classifier import classify_mistake, manhattan
from .gib_parser import board_to_stone_lists, gtp_to_xy, reconstruct_board_state, xy_to_gtp
from .symmetry import transform_gtp, transform_position


def _pick_overplay_candidate(
    occupied: set[str],
    best: str,
    played: str,
    rng: random.Random,
) -> str:
    """Select a plausible nearby overplay intersection not occupied and distinct from best/played."""
    bxy = gtp_to_xy(best)
    pxy = gtp_to_xy(played)
    anchor = pxy or bxy or (9, 9)
    offsets = [
        (1, 0), (-1, 0), (0, 1), (0, -1),
        (1, 1), (-1, -1), (1, -1), (-1, 1),
        (2, 0), (0, 2), (-2, 0), (0, -2),
    ]
    rng.shuffle(offsets)
    for dx, dy in offsets:
        nx, ny = anchor[0] + dx, anchor[1] + dy
        if 1 <= nx <= 17 and 1 <= ny <= 17:
            g = xy_to_gtp(nx, ny)
            if g not in occupied and g != best and g != played:
                return g
    return "K10"


def build_stage3_drills(
    analyzed_games: List[Dict[str, Any]],
    max_drills: int = 24,
    seed: int = 20261225,
) -> List[Dict[str, Any]]:
    """Build Spot-the-+2-Rank (with Tunnel-Vision focus), Whole-Board Judgment, and Endgame Value drills."""
    spot_candidates = []
    endgame_candidates = []
    judgment_candidates = []

    for g in analyzed_games:
        by_num = {m["move_num"]: m for m in g["analyzed_moves"]}
        for m in g["analyzed_moves"]:
            if not m["is_me"] or m["gtp"] == "pass" or abs(m["score_before"]) >= 30.0:
                continue
            bm = m.get("best_move")
            if not bm or bm == "pass" or bm == m["gtp"]:
                continue
            prev = by_num.get(m["move_num"] - 1)
            tax = classify_mistake(m, prev)

            if 35 <= m["move_num"] <= 145 and m["score_loss"] >= 4.0:
                spot_candidates.append((g, m, prev, tax))
            elif m["move_num"] > 150 and m["score_loss"] >= 4.0:
                endgame_candidates.append((g, m, prev, tax))

            if m["move_num"] in (65, 95, 125) and abs(m["score_before"]) >= 3.0:
                judgment_candidates.append((g, m, prev))

    # Prioritize tunnel-vision switches & direction errors for BCStone's profile
    spot_candidates.sort(
        key=lambda x: (
            2 if x[3] == "slow_local_tunnel_vision" else (1 if x[3] == "direction" else 0),
            x[1]["score_loss"],
        ),
        reverse=True,
    )
    endgame_candidates.sort(key=lambda x: x[1]["score_loss"], reverse=True)

    drills: List[Dict[str, Any]] = []
    used = set()

    def make_candidate_drill(g, m, prev, tax, kind: str) -> Dict[str, Any]:
        board = reconstruct_board_state(
            [(c, mv) for c, mv in g["moves"]],
            up_to_turn=m["move_num"] - 1,
            setup_stones=[(c, mv) for c, mv in g.get("setup_stones", [])],
        )
        b_stones, w_stones = board_to_stone_lists(board)
        p_seed = int(hashlib.sha256(f"s3:{kind}:{seed}:{g['game_hash']}:{m['move_num']}".encode()).hexdigest()[:8], 16)
        rng = random.Random(p_seed)
        pos = transform_position(b_stones, w_stones, m["color"], rng=rng)
        sym = str(pos["symmetry"])

        t_best = transform_gtp(m["best_move"], sym)
        t_curr = transform_gtp(m["gtp"], sym)
        occupied = set(pos["blackStones"]) | set(pos["whiteStones"])
        t_over = _pick_overplay_candidate(occupied, t_best, t_curr, rng)
        t_last = transform_gtp(prev["gtp"], sym) if prev and prev["gtp"] != "pass" else None

        raw_opts = [
            {
                "move": t_best,
                "role": "plus2_rank",
                "tag": {"en": "+2 Rank Move", "ko": "+2급(1급) 정착"},
            },
            {
                "move": t_curr,
                "role": "current_rank",
                "tag": {"en": "Typical 3k Move", "ko": "일반 3급 감각"},
            },
            {
                "move": t_over,
                "role": "overplay",
                "tag": {"en": "Overplay / Thin", "ko": "무리수 / 얇은 수"},
            },
        ]
        rng.shuffle(raw_opts)
        labels = ["A", "B", "C"]
        candidates_out = []
        correct_label = "A"
        for lbl, opt in zip(labels, raw_opts):
            opt["label"] = lbl
            if opt["role"] == "plus2_rank":
                correct_label = lbl
            candidates_out.append(opt)

        explanation = write_stage3_explanation(
            drill_kind=kind,
            best_move=t_best,
            current_rank_move=t_curr,
            overplay_move=t_over,
            score_gap=float(m["score_loss"]),
            taxonomy=tax,
        )
        prompt = (
            {
                "en": "Endgame Value Check: Which candidate claims the biggest sente endgame sequence?",
                "ko": "끝내기 가치 비교: 가장 큰 선수 끝내기 급소는 A, B, C 중 어디인가요?",
            }
            if kind == "endgame_value"
            else {
                "en": "Spot the +2 Rank Move: Compare A, B, and C. Don't get trapped locally—find the stronger whole-board move!",
                "ko": "+2급의 한 수 찾기: A, B, C 중 국지전에 갇히지 않고 판을 주도하는 1급 감각의 수는?",
            }
        )

        return {
            "id": f"stage3_{kind}_{g['game_hash']}_{m['move_num']}",
            "kind": kind,  # "spot_plus2" | "endgame_value"
            "taxonomy": tax,
            "blackStones": pos["blackStones"],
            "whiteStones": pos["whiteStones"],
            "toPlay": pos["toPlay"],
            "lastMove": t_last,
            "candidates": candidates_out,
            "correctLabel": correct_label,
            "bestMove": t_best,
            "scoreGap": round(float(m["score_loss"]), 1),
            "prompt": prompt,
            "explanation": explanation,
        }

    # Add primary Spot +2 Rank / Tunnel-Vision Switch drills
    for g, m, prev, tax in spot_candidates:
        if len(drills) >= 14:
            break
        key = (g["game_hash"], m["move_num"] // 15)
        if key in used:
            continue
        used.add(key)
        drills.append(make_candidate_drill(g, m, prev, tax, "spot_plus2"))

    # Add Endgame Value drills
    for g, m, prev, tax in endgame_candidates[:5]:
        key = ("end", g["game_hash"], m["move_num"] // 15)
        if key in used:
            continue
        used.add(key)
        drills.append(make_candidate_drill(g, m, prev, tax, "endgame_value"))

    # Add Whole-Board Score Judgment (형세판단) micro-drills
    for g, m, prev in judgment_candidates[:5]:
        board = reconstruct_board_state(
            [(c, mv) for c, mv in g["moves"]],
            up_to_turn=m["move_num"] - 1,
            setup_stones=[(c, mv) for c, mv in g.get("setup_stones", [])],
        )
        b_stones, w_stones = board_to_stone_lists(board)
        p_seed = int(hashlib.sha256(f"s3:judg:{seed}:{g['game_hash']}:{m['move_num']}".encode()).hexdigest()[:8], 16)
        rng = random.Random(p_seed)
        pos = transform_position(b_stones, w_stones, m["color"], do_color_flip=False, rng=rng)
        sym = str(pos["symmetry"])
        t_last = transform_gtp(prev["gtp"], sym) if prev and prev["gtp"] != "pass" else None

        # score_before is from mover's perspective
        mover_lead = float(m["score_before"])
        if mover_lead >= 6.0:
            correct_bucket = "ahead"
        elif mover_lead <= -6.0:
            correct_bucket = "behind"
        else:
            correct_bucket = "even"

        drills.append(
            {
                "id": f"stage3_judgment_{g['game_hash']}_{m['move_num']}",
                "kind": "judgment",
                "taxonomy": "direction",
                "blackStones": pos["blackStones"],
                "whiteStones": pos["whiteStones"],
                "toPlay": pos["toPlay"],
                "lastMove": t_last,
                "komi": g["komi"],
                "scoreLeadMover": round(mover_lead, 1),
                "judgmentOptions": [
                    {"id": "ahead", "en": "Clearly Ahead (+6 pts or more)", "ko": "우세 (+6집 이상 유리)"},
                    {"id": "even", "en": "Close Game (-6 to +6 pts)", "ko": "미세 / 호각 (-6~+6집)"},
                    {"id": "behind", "en": "Clearly Behind (-6 pts or worse)", "ko": "열세 (-6집 이상 불리)"},
                ],
                "correctBucket": correct_bucket,
                "prompt": {
                    "en": f"Whole-Board Judgment (Komi {g['komi']:g}): From the side to play, how does the score stand right now?",
                    "ko": f"형세판단 (덤 {g['komi']:g}집): 현재 둘 차례 입장에서 전체 형세는 어떤가요?",
                },
                "explanation": write_stage3_explanation(
                    drill_kind="judgment",
                    best_move="K10",
                    current_rank_move="K10",
                    overplay_move="K10",
                    score_gap=mover_lead,
                    taxonomy="direction",
                ),
            }
        )

    return drills[:max_drills]
