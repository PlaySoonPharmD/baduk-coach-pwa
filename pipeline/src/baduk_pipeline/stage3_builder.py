"""Builds Stage 3 drills: KataGo-verified Spot +2 Rank Move (all 3 candidates verified) + clear-margin 형세판단."""

from __future__ import annotations

import hashlib
import random
from typing import Any, Dict, List

from .coach_writer import write_stage3_explanation
from .concept_classifier import classify_mistake
from .gib_parser import board_to_stone_lists, reconstruct_board_state
from .symmetry import transform_gtp, transform_position


def build_stage3_drills(
    analyzed_games: List[Dict[str, Any]],
    max_drills: int = 24,
    seed: int = 20261225,
) -> List[Dict[str, Any]]:
    """Build Stage 3 drills where EVERY candidate A/B/C is KataGo-verified (zero random unverified squares)."""
    spot_candidates = []
    endgame_candidates = []
    judgment_candidates = []

    for g in analyzed_games:
        by_num = {m["move_num"]: m for m in g["analyzed_moves"]}
        for m in g["analyzed_moves"]:
            if not m["is_me"] or m["gtp"] == "pass":
                continue
            bm = m.get("best_move")
            # For candidate comparison drills, require deep_verified AND a KataGo-verified 3rd bad move!
            alt_bad = m.get("verified_overplay_move")
            if (
                m.get("deep_verified")
                and bm
                and bm != "pass"
                and bm != m["gtp"]
                and alt_bad
                and alt_bad not in (bm, m["gtp"], "pass")
                and m["score_loss"] >= 4.0
                and abs(m["score_before"]) < 32.0
            ):
                prev = by_num.get(m["move_num"] - 1)
                tax = classify_mistake(m, prev)
                if 30 <= m["move_num"] <= 145:
                    spot_candidates.append((g, m, prev, tax, alt_bad))
                elif m["move_num"] > 145:
                    endgame_candidates.append((g, m, prev, tax, alt_bad))

            # Clear-margin Whole-Board Judgment drills only (never borderline 4..7pt trick positions!)
            sb = float(m["score_before"])
            is_clear_margin = (abs(sb) >= 9.0 and abs(sb) <= 28.0) or abs(sb) <= 3.0
            if m["move_num"] in (65, 95, 125) and is_clear_margin:
                prev = by_num.get(m["move_num"] - 1)
                judgment_candidates.append((g, m, prev))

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

    def make_candidate_drill(g, m, prev, tax, alt_bad: str, kind: str) -> Dict[str, Any] | None:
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
        occupied = set(pos["blackStones"]) | set(pos["whiteStones"])

        t_best = transform_gtp(m["best_move"], sym)
        t_curr = transform_gtp(m["gtp"], sym)
        t_over = transform_gtp(alt_bad, sym)
        if any(x in occupied for x in (t_best, t_curr, t_over)) or len({t_best, t_curr, t_over}) < 3:
            return None
        t_last = transform_gtp(prev["gtp"], sym) if prev and prev["gtp"] != "pass" else None

        raw_opts = [
            {
                "move": t_best,
                "role": "plus2_rank",
                "tag": {"en": "+2 Rank Best Move", "ko": "+2급 최선 수"},
            },
            {
                "move": t_curr,
                "role": "current_rank",
                "tag": {"en": f"Game Mistake (-{m['score_loss']:.1f} pts)", "ko": f"실전 실착 (-{m['score_loss']:.1f}집)"},
            },
            {
                "move": t_over,
                "role": "overplay",
                "tag": {"en": f"Blunder (-{m.get('verified_overplay_loss', 6.0):.1f} pts)", "ko": f"무리수 (-{m.get('verified_overplay_loss', 6.0):.1f}집)"},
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
                "en": "Endgame Value Check: Which candidate claims the largest sente endgame sequence?",
                "ko": "끝내기 가치 비교: 가장 큰 선수 끝내기 급소는 A, B, C 중 어디인가요?",
            }
            if kind == "endgame_value"
            else {
                "en": "Spot the +2 Rank Move: All 3 candidates are KataGo-verified. Find the strongest whole-board move!",
                "ko": "+2급의 한 수 찾기: A, B, C 세 후보 모두 카타고로 검증되었습니다. 가장 강한 대세점을 고르세요!",
            }
        )

        return {
            "id": f"stage3_{kind}_{g['game_hash']}_{m['move_num']}",
            "kind": kind,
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
            "verifiedBy": "katago-b18-3cand-verified",
        }

    for g, m, prev, tax, alt_bad in spot_candidates:
        if len(drills) >= 14:
            break
        key = (g["game_hash"], m["move_num"] // 15)
        if key in used:
            continue
        item = make_candidate_drill(g, m, prev, tax, alt_bad, "spot_plus2")
        if item:
            used.add(key)
            drills.append(item)

    for g, m, prev, tax, alt_bad in endgame_candidates[:6]:
        key = ("end", g["game_hash"], m["move_num"] // 15)
        if key in used:
            continue
        item = make_candidate_drill(g, m, prev, tax, alt_bad, "endgame_value")
        if item:
            used.add(key)
            drills.append(item)

    for g, m, prev in judgment_candidates[:6]:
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

        mover_lead = float(m["score_before"])
        if mover_lead >= 9.0:
            correct_bucket = "ahead"
        elif mover_lead <= -9.0:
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
                    {"id": "ahead", "en": "Clearly Ahead (+9 pts or more)", "ko": "확실한 우세 (+9집 이상 유리)"},
                    {"id": "even", "en": "Close Game (-3 to +3 pts)", "ko": "미세 / 호각 (-3~+3집)"},
                    {"id": "behind", "en": "Clearly Behind (-9 pts or worse)", "ko": "확실한 열세 (-9집 이상 불리)"},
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
                "verifiedBy": "katago-b18-clear-margin",
            }
        )

    return drills[:max_drills]
