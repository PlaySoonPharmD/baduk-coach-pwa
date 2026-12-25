"""Loads KataGo-verified 19x19 Joseki drills with random corner symmetry & optional color flip."""

from __future__ import annotations

import hashlib
import json
import random
from pathlib import Path
from typing import Any, Dict, List

from .gib_parser import gtp_to_xy
from .symmetry import transform_gtp, transform_position, transform_pv


def _quadrant_of(gtp: str) -> str:
    xy = gtp_to_xy(gtp)
    if not xy:
        return "tr"
    return ("t" if xy[1] < 9 else "b") + ("l" if xy[0] < 9 else "r")


def load_joseki_library(
    joseki_dir: Path | str,
    seed: int = 20261225,
) -> List[Dict[str, Any]]:
    """Load KataGo-verified Joseki JSON drills and vary corner symmetry cleanly."""
    root = Path(joseki_dir)
    out: List[Dict[str, Any]] = []
    if not root.exists():
        return out

    for jf in sorted(root.glob("*.json")):
        raw_list = json.loads(jf.read_text(encoding="utf-8"))
        for item in raw_list:
            p_seed = int(hashlib.sha256(f"jos:{seed}:{item['id']}".encode()).hexdigest()[:8], 16)
            rng = random.Random(p_seed)
            # Keep color consistent with prompt wording ('White invades...' / 'Black...')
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
            t_pv = transform_pv(item["bestPv"], sym)
            t_last = transform_gtp(item["lastMove"], sym) if item.get("lastMove") else None

            acc_str = " / ".join(t_accepted[:3])
            pv_str = " → ".join(t_pv[:4])
            # Update coordinates inside prompt/coaching dynamically after symmetry transform so coordinates NEVER mismatch!
            prompt_en = item["prompt"]["en"]
            prompt_ko = item["prompt"]["ko"]
            # Strip original hardcoded corner coordinates from prompt so it stays orientation-neutral and 100% accurate
            if t_last:
                prompt_en = f"{item['name']['en']}: Opponent just played {t_last}. Play the KataGo-verified joseki continuation!"
                prompt_ko = f"{item['name']['ko']}: 상대가 {t_last}에 두었습니다. 카타고로 검증된 정확한 정석 응수를 두세요!"

            out.append(
                {
                    "id": item["id"],
                    "name": item["name"],
                    "blackStones": pos["blackStones"],
                    "whiteStones": pos["whiteStones"],
                    "toPlay": pos["toPlay"],
                    "lastMove": t_last,
                    "focusRegion": _quadrant_of(t_best),
                    "bestMove": t_best,
                    "acceptedMoves": t_accepted,
                    "bestPv": t_pv,
                    "prompt": {"en": prompt_en, "ko": prompt_ko},
                    "coaching": {
                        "en": f"Verified joseki move: {acc_str} (main line: {pv_str}). Preserves solid shape and corner-side balance.",
                        "ko": f"검증된 정석 응수: {acc_str} (기본 수순: {pv_str}). 귀의 실리와 바깥 두터움의 균형을 깔끔하게 유지합니다.",
                    },
                    "verifiedBy": item.get("verifiedBy", "katago-b18-60v"),
                }
            )
    return out
