"""Verified Tsumego library loader using KataGo-ownership-checked JSON (and optional SGF)."""

from __future__ import annotations

import hashlib
import json
import random
from pathlib import Path
from typing import Any, Dict, List, Optional

from .gib_parser import gtp_to_xy
from .symmetry import transform_gtp, transform_position, transform_pv

MOTIF_LABELS = {
    "eye_shape": {"en": "Eye-Space Vital Point", "ko": "궁도 급소 (사활)"},
    "group_safety": {"en": "Group Survival & Life", "ko": "대마 안전 및 완생"},
    "throw_in": {"en": "Throw-In Tesuji", "ko": "먹여치기 맥"},
    "snapback": {"en": "Snapback", "ko": "환격"},
    "capturing_race": {"en": "Capturing Race", "ko": "수상전 / 자충"},
    "ko_life": {"en": "Ko for Life", "ko": "패 (팻감 싸움)"},
}


def load_tsumego_library(
    sources_dir: Path | str,
    weak_taxonomy_keys: Optional[List[str]] = None,
    seed: int = 20261225,
) -> List[Dict[str, Any]]:
    """Load KataGo-verified Tsumego problems from verified_tsumego.json with symmetry transforms."""
    root = Path(sources_dir)
    verified_json = root / "verified_tsumego.json"
    if not verified_json.exists():
        return []

    raw_items = json.loads(verified_json.read_text(encoding="utf-8"))

    preferred_motifs = set()
    for wk in (weak_taxonomy_keys or ["tactical_life_death", "local_shape_fighting"]):
        if wk == "tactical_life_death":
            preferred_motifs.update(["eye_shape", "group_safety", "ko_life"])
        elif wk == "local_shape_fighting":
            preferred_motifs.update(["throw_in", "snapback", "capturing_race"])
        else:
            preferred_motifs.update(["ko_life", "group_safety"])

    problems: List[Dict[str, Any]] = []
    for item in raw_items:
        p_seed = int(hashlib.sha256(f"tsu:{seed}:{item['id']}".encode()).hexdigest()[:8], 16)
        rng = random.Random(p_seed)
        pos = transform_position(
            item["blackStones"],
            item["whiteStones"],
            item["toPlay"],
            do_color_flip=False,
            rng=rng,
        )
        sym = str(pos["symmetry"])
        t_best = transform_gtp(item["bestMove"], sym)
        t_accepted = [transform_gtp(m, sym) for m in item["acceptedMoves"]]
        t_solutions = [transform_pv(s, sym) for s in item["solutions"]]
        t_refuts = {transform_gtp(k, sym): transform_pv(v, sym) for k, v in item.get("refutations", {}).items()}

        xy = gtp_to_xy(t_best) or (15, 3)
        quad = ("t" if xy[1] < 9 else "b") + ("l" if xy[0] < 9 else "r")
        motif = item.get("motif", "eye_shape")
        if motif not in MOTIF_LABELS:
            motif = "eye_shape"

        # Rewrite coordinates inside coaching explanation cleanly so they ALWAYS match the transformed board!
        acc_str = " / ".join(t_accepted)
        goal = item.get("goal", "dead")
        if goal == "dead":
            en_c = f"The verified vital point {acc_str} destroys White's second eye and kills the group cleanly."
            ko_c = f"검증된 급소 {acc_str}에 치중하면 백이 두 집을 낼 수 없어 깔끔하게 잡힙니다."
        elif goal == "alive":
            en_c = f"Securing the vital point {acc_str} immediately guarantees two unconditional eyes."
            ko_c = f"검증된 급소 {acc_str}를 먼저 차지해야 백의 치중을 막고 두 집으로 완생합니다."
        else:
            en_c = f"Playing {acc_str} is the only verified move to resist with a Ko; any other move loses outright."
            ko_c = f"{acc_str} 자리가 패로 버티는 유일한 검증 급소입니다. 다른 곳에 두면 무조건 실패합니다."

        problems.append(
            {
                "id": item["id"],
                "motif": motif,
                "motifLabel": MOTIF_LABELS[motif],
                "level": item.get("level", "2k"),
                "goal": goal,
                "priorityScore": 2 if motif in preferred_motifs else 1,
                "focusRegion": quad,
                "blackStones": pos["blackStones"],
                "whiteStones": pos["whiteStones"],
                "toPlay": pos["toPlay"],
                "bestMove": t_best,
                "acceptedMoves": t_accepted,
                "solutions": t_solutions,
                "refutations": t_refuts,
                "prompt": item["prompt"],
                "coaching": {"en": en_c, "ko": ko_c},
                "verifiedBy": item.get("verifiedBy", "katago-b18-ownership-100v"),
            }
        )

    problems.sort(key=lambda p: p["priorityScore"], reverse=True)
    return problems
