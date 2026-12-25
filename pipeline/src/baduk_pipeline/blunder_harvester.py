"""Harvests personal 'Ghost of Your Past' blunder puzzles with symmetry & color-flip."""

from __future__ import annotations

import hashlib
import random
from typing import Any, Dict, List

from .coach_writer import TAXONOMY_LABELS, write_ghost_coaching
from .concept_classifier import classify_mistake
from .gib_parser import board_to_stone_lists, reconstruct_board_state
from .symmetry import transform_gtp, transform_position, transform_pv


def harvest_ghost_puzzles(
    analyzed_games: List[Dict[str, Any]],
    blunder_threshold: float = 4.0,
    max_puzzles: int = 40,
    use_ollama: bool = False,
    seed: int = 20261225,
) -> List[Dict[str, Any]]:
    """Extract >=4pt competitive blunders, obfuscated by random D4 symmetry + optional color flip."""
    candidates = []
    for g in analyzed_games:
        by_num = {m["move_num"]: m for m in g["analyzed_moves"]}
        for m in g["analyzed_moves"]:
            if not m["is_me"] or m["gtp"] == "pass":
                continue
            if m["score_loss"] < blunder_threshold or abs(m["score_before"]) >= 38.0:
                continue
            bm = m.get("best_move")
            if not bm or bm == "pass" or bm == m["gtp"]:
                continue
            prev = by_num.get(m["move_num"] - 1)
            tax = classify_mistake(m, prev)
            candidates.append((g, m, prev, tax))

    # Prioritize deep-verified blunders and larger losses, spread across games
    candidates.sort(
        key=lambda item: (
            1 if item[1].get("deep_verified") else 0,
            1 if item[3] == "tactical_life_death" else 0,
            item[1]["score_loss"],
        ),
        reverse=True,
    )

    puzzles: List[Dict[str, Any]] = []
    seen_slots = set()
    per_game_count: Dict[str, int] = {}

    for g, m, prev, tax in candidates:
        if len(puzzles) >= max_puzzles:
            break
        gh = g["game_hash"]
        # Avoid back-to-back moves from the same cluster in the same game
        cluster_key = (gh, m["move_num"] // 6)
        if cluster_key in seen_slots:
            continue
        if per_game_count.get(gh, 0) >= 5:
            continue
        seen_slots.add(cluster_key)
        per_game_count[gh] = per_game_count.get(gh, 0) + 1

        turn_before = m["move_num"] - 1
        board = reconstruct_board_state(
            [(c, mv) for c, mv in g["moves"]],
            up_to_turn=turn_before,
            setup_stones=[(c, mv) for c, mv in g.get("setup_stones", [])],
        )
        b_stones, w_stones = board_to_stone_lists(board)

        # Deterministic per-puzzle RNG so rebuilds are stable yet rotated/flipped blindly
        p_seed = int(hashlib.sha256(f"{seed}:{gh}:{m['move_num']}".encode()).hexdigest()[:8], 16)
        rng = random.Random(p_seed)
        pos = transform_position(b_stones, w_stones, m["color"], rng=rng)
        sym = str(pos["symmetry"])

        t_best = transform_gtp(m["best_move"], sym)
        t_played = transform_gtp(m["gtp"], sym)
        t_last = transform_gtp(prev["gtp"], sym) if prev and prev["gtp"] != "pass" else None
        t_best_pv = transform_pv(m.get("best_pv") or [m["best_move"]], sym)[:5]
        t_refut_pv = transform_pv(m.get("refutation_pv") or [], sym)[:4]
        t_human_move = (
            transform_gtp(m["target_human_move"], sym)
            if m.get("target_human_move") and m["target_human_move"] != "pass"
            else None
        )

        accepted = [t_best]
        if t_human_move and t_human_move != t_played and t_human_move not in accepted:
            # Accept +2 rank human move only if it is adjacent/identical or when score loss was huge
            if t_human_move == t_best:
                pass

        coaching = write_ghost_coaching(
            taxonomy=tax,
            best_move=t_best,
            played_move=t_played,
            score_loss=m["score_loss"],
            score_before=m["score_before"],
            phase=m["phase"],
            use_ollama=use_ollama,
        )

        puzzles.append(
            {
                "id": f"ghost_{gh}_{m['move_num']}",
                "sourceGameHash": gh,
                "sourceMoveNum": m["move_num"],
                "phase": m["phase"],
                "taxonomy": tax,
                "taxonomyLabel": TAXONOMY_LABELS[tax],
                "scoreLoss": round(float(m["score_loss"]), 1),
                "scoreBefore": round(float(m["score_before"]), 1),
                "blackStones": pos["blackStones"],
                "whiteStones": pos["whiteStones"],
                "toPlay": pos["toPlay"],
                "lastMove": t_last,
                "bestMove": t_best,
                "acceptedMoves": accepted,
                "yourBlunder": t_played,
                "bestPv": t_best_pv,
                "refutationPv": t_refut_pv,
                "symmetry": sym,
                "colorFlipped": bool(pos["colorFlipped"]),
                "prompt": {
                    "en": f"Find the stronger move! In a real game, {t_played} lost {m['score_loss']:.1f} points.",
                    "ko": f"더 좋은 수를 찾아보세요! 실전에서 {t_played} 자리는 {m['score_loss']:.1f}집 손실이었습니다.",
                },
                "coaching": coaching,
                "refutationNote": {
                    "en": f"Playing {t_played} allows the opponent to punish immediately ({' → '.join(t_refut_pv[:3]) or 'sharp counterattack'}).",
                    "ko": f"{t_played}로 두면 상대의 즉각적인 응징({' → '.join(t_refut_pv[:3]) or '강력한 반격'})을 허용합니다.",
                },
            }
        )

    return puzzles
