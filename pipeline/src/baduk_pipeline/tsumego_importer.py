"""SGF Tsumego importer using verified human solution trees as primary truth + motif weighting."""

from __future__ import annotations

import hashlib
import random
import re
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from .gib_parser import sgf_to_gtp
from .symmetry import transform_gtp, transform_position, transform_pv

MOTIF_LABELS = {
    "eye_shape": {"en": "Eye-Space Vital Point", "ko": "궁도 급소 (사활)"},
    "group_safety": {"en": "Group Survival / Escape", "ko": "대마 안전 및 타개"},
    "throw_in": {"en": "Throw-In Tesuji", "ko": "먹여치기 맥"},
    "snapback": {"en": "Snapback", "ko": "환격"},
    "capturing_race": {"en": "Capturing Race / Shortage of Liberties", "ko": "수상전 / 자충"},
    "ko_life": {"en": "Ko for Life", "ko": "패로 사는 수"},
}


def _parse_single_tsumego_sgf(sgf_block: str, idx: int) -> Optional[Dict[str, Any]]:
    def get_prop(tag: str) -> str:
        m = re.search(rf"\b{tag}\[((?:\\.|[^\]])*)\]", sgf_block)
        return m.group(1).replace("\\]", "]").replace("\\\\", "\\") if m else ""

    ab = [sgf_to_gtp(c) for blk in re.findall(r"\bAB((?:\[[a-s]{2}\])+)", sgf_block) for c in re.findall(r"\[([a-s]{2})\]", blk)]
    aw = [sgf_to_gtp(c) for blk in re.findall(r"\bAW((?:\[[a-s]{2}\])+)", sgf_block) for c in re.findall(r"\[([a-s]{2})\]", blk)]
    if not ab or not aw:
        return None

    to_play = get_prop("PL") or "B"
    title_raw = get_prop("GN") or f"Tsumego #{idx + 1}"
    comment_raw = get_prop("C")

    # Extract structured metadata if encoded as "motif=... | rank=... | en=... | ko=..."
    meta = {}
    for part in comment_raw.split("|"):
        if "=" in part:
            k, v = part.split("=", 1)
            meta[k.strip().lower()] = v.strip()

    motif = meta.get("motif", "eye_shape")
    if motif not in MOTIF_LABELS:
        motif = "eye_shape"
    level = meta.get("rank", "2k")

    # Parse branches: look for main solution (;B[..] ... C[RIGHT]) and wrong variations (;B[..] ... C[WRONG])
    # Supports flat branch syntax: (...;B[xx];W[yy]...C[RIGHT])
    branches = re.findall(r"\(\s*;([BW]\[[a-s]{2}\][^()]*)\)", sgf_block)
    solutions: List[List[str]] = []
    refutations: Dict[str, List[str]] = {}

    if not branches:
        # Linear main line fallback
        seq = [sgf_to_gtp(c) for _, c in re.findall(r";\s*([BW])\[([a-s]{2})\]", sgf_block)]
        if seq:
            solutions.append(seq)
    else:
        for br in branches:
            seq = [sgf_to_gtp(c) for _, c in re.findall(r"([BW])\[([a-s]{2})\]", br)]
            if not seq:
                continue
            if "WRONG" in br.upper() or "FAIL" in br.upper():
                refutations[seq[0]] = seq[1:] if len(seq) > 1 else []
            else:
                solutions.append(seq)

    if not solutions:
        return None

    return {
        "rawId": re.sub(r"[^a-zA-Z0-9_-]", "_", title_raw).lower(),
        "motif": motif,
        "level": level,
        "blackStones": sorted(ab),
        "whiteStones": sorted(aw),
        "toPlay": to_play,
        "solutions": solutions,
        "refutations": refutations,
        "enHint": meta.get("en", "Find the vital point to decide the group's life and death."),
        "koHint": meta.get("ko", "돌의 생사를 가르는 급소를 정확히 읽어보세요."),
        "enExplain": meta.get("en_exp", "This vital point secures life or destroys the opponent's eye shape cleanly."),
        "koExplain": meta.get("ko_exp", "이 급소에 먼저 두어야 안형을 확실히 확보하거나 상대의 눈을 없앨 수 있습니다."),
    }


def load_tsumego_library(
    sources_dir: Path | str,
    weak_taxonomy_keys: Optional[List[str]] = None,
    seed: int = 20261225,
) -> List[Dict[str, Any]]:
    """Load all .sgf Tsumego files in `sources_dir`, apply symmetry, and prioritize weak motifs."""
    root = Path(sources_dir)
    raw_items: List[Dict[str, Any]] = []

    if root.exists():
        for sgf_file in sorted(root.glob("*.sgf")):
            content = sgf_file.read_text(encoding="utf-8-sig")
            # Split multi-problem SGF collections separated by blank lines or top-level "(;FF[4]"
            blocks = re.split(r"(?=\(\s*;FF\[4\])", content)
            for idx, blk in enumerate(blocks):
                blk = blk.strip()
                if not blk.startswith("("):
                    continue
                parsed = _parse_single_tsumego_sgf(blk, len(raw_items))
                if parsed:
                    raw_items.append(parsed)

    # Map profile weaknesses -> preferred Tsumego motifs
    preferred_motifs = set()
    for wk in (weak_taxonomy_keys or ["tactical_life_death", "local_shape_fighting"]):
        if wk == "tactical_life_death":
            preferred_motifs.update(["eye_shape", "group_safety", "capturing_race"])
        elif wk == "local_shape_fighting":
            preferred_motifs.update(["throw_in", "snapback", "capturing_race"])
        else:
            preferred_motifs.update(["ko_life", "group_safety"])

    problems: List[Dict[str, Any]] = []
    for item in raw_items:
        p_seed = int(hashlib.sha256(f"tsu:{seed}:{item['rawId']}".encode()).hexdigest()[:8], 16)
        rng = random.Random(p_seed)
        # Keep corner orientation recognizable but vary quadrant/reflection subtly
        pos = transform_position(
            item["blackStones"],
            item["whiteStones"],
            item["toPlay"],
            do_color_flip=False,
            rng=rng,
        )
        sym = str(pos["symmetry"])
        t_solutions = [transform_pv(s, sym) for s in item["solutions"]]
        t_refuts = {transform_gtp(k, sym): transform_pv(v, sym) for k, v in item["refutations"].items()}

        first_move = t_solutions[0][0]
        from .gib_parser import gtp_to_xy

        xy = gtp_to_xy(first_move) or (15, 3)
        quad = ("t" if xy[1] < 9 else "b") + ("l" if xy[0] < 9 else "r")

        problems.append(
            {
                "id": f"tsumego_{item['rawId']}",
                "motif": item["motif"],
                "motifLabel": MOTIF_LABELS[item["motif"]],
                "level": item["level"],
                "priorityScore": 2 if item["motif"] in preferred_motifs else 1,
                "focusRegion": quad,
                "blackStones": pos["blackStones"],
                "whiteStones": pos["whiteStones"],
                "toPlay": pos["toPlay"],
                "solutions": t_solutions,
                "refutations": t_refuts,
                "prompt": {"en": item["enHint"], "ko": item["koHint"]},
                "coaching": {"en": item["enExplain"], "ko": item["koExplain"]},
            }
        )

    problems.sort(key=lambda p: p["priorityScore"], reverse=True)
    return problems
