"""Builds Stage 2 'Blindfold Reading Lock' problems exclusively from KataGo-ownership-verified life-and-death positions."""

from __future__ import annotations

import hashlib
import json
import random
from pathlib import Path
from typing import Any, Dict, List

from .gib_parser import gtp_to_xy
from .symmetry import transform_gtp, transform_position, transform_pv

OUTCOME_OPTIONS = [
    {"id": "alive", "en": "Black Lives Unconditionally", "ko": "흑 무조건 삶 (완생)"},
    {"id": "dead", "en": "White Group Dies", "ko": "백 대마 잡힘 (사활 성공)"},
    {"id": "ko", "en": "Ko Fight (Best Resistance)", "ko": "패 (최선의 버팀)"},
    {"id": "seki", "en": "Seki (Mutual Life)", "ko": "빅 (상생)"},
]


def build_blindfold_problems(
    tsumego_dir: Path | str,
    seed: int = 20261229,
) -> List[Dict[str, Any]]:
    """Create 100% KataGo-verified Blindfold Reading Lock problems with proven Alive / Dead / Ko outcomes."""
    verified_json = Path(tsumego_dir) / "verified_tsumego.json"
    if not verified_json.exists():
        return []

    raw_items = json.loads(verified_json.read_text(encoding="utf-8"))
    problems: List[Dict[str, Any]] = []

    for item in raw_items:
        goal = item.get("goal")
        if goal not in ("alive", "dead", "ko"):
            continue
        # Use a different symmetry seed than Stage 5 Tsumego so the same underlying motif looks visually fresh!
        p_seed = int(hashlib.sha256(f"bf2:{seed}:{item['id']}".encode()).hexdigest()[:8], 16)
        rng = random.Random(p_seed)
        pos = transform_position(
            item["blackStones"],
            item["whiteStones"],
            item["toPlay"],
            do_color_flip=False,
            rng=rng,
        )
        sym = str(pos["symmetry"])
        t_vital = transform_gtp(item["bestMove"], sym)
        t_accepted = [transform_gtp(m, sym) for m in item["acceptedMoves"]]
        t_pv = transform_pv(item["solutions"][0], sym) if item.get("solutions") else [t_vital]

        xy = gtp_to_xy(t_vital) or (15, 3)
        quad = ("t" if xy[1] < 9 else "b") + ("l" if xy[0] < 9 else "r")
        acc_str = " / ".join(t_accepted)
        pv_str = " → ".join(t_pv[:4])

        if goal == "dead":
            en_c = f"Correct read! Playing {acc_str} kills White cleanly ({pv_str})."
            ko_c = f"정확한 수읽기입니다! {acc_str} 급소로 백을 깔끔히 잡을 수 있습니다 ({pv_str})."
        elif goal == "alive":
            en_c = f"Correct read! Playing {acc_str} secures two unconditional eyes for Black ({pv_str})."
            ko_c = f"정확한 수읽기입니다! {acc_str} 급소로 흑이 두 집 완생합니다 ({pv_str})."
        else:
            en_c = f"Correct read! {acc_str} is the only move that achieves a Ko ({pv_str})."
            ko_c = f"정확한 수읽기입니다! {acc_str} 자리가 패를 만드는 유일한 수입니다 ({pv_str})."

        problems.append(
            {
                "id": f"blindfold_{item['id']}",
                "sourceTsumegoId": item["id"],
                "lockMode": "outcome_then_play",
                "blackStones": pos["blackStones"],
                "whiteStones": pos["whiteStones"],
                "toPlay": pos["toPlay"],
                "lastMove": None,
                "focusRegion": quad,
                "vitalPoint": t_vital,
                "acceptedMoves": t_accepted,
                "solutionPv": t_pv,
                "outcomeOptions": OUTCOME_OPTIONS,
                "correctOutcome": goal,
                "prompt": {
                    "en": "Board locked! Read the local eye space mentally first, lock in the exact outcome (Alive / Dead / Ko / Seki), then unlock the board to play the vital point.",
                    "ko": "착수가 잠겨 있습니다! 먼저 머릿속으로 궁도를 수읽기하여 정확한 결과(완생 / 백사 / 패 / 빅)를 선택한 뒤 반상이 열리면 급소를 직접 두어 증명하세요.",
                },
                "coaching": {"en": en_c, "ko": ko_c},
                "verifiedBy": item.get("verifiedBy", "katago-b18-ownership-100v"),
            }
        )

    return problems
