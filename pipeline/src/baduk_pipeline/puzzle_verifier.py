"""Zero-Mistake Automated Verification Gate for all 5 stages of every daily pack."""

from __future__ import annotations

import re
from typing import Any, Dict, List

from .gib_parser import gtp_to_xy

HANGUL_RE = re.compile(r"[\uac00-\ud7a3]")

EXPECTED_STAGE_COUNTS = {
    "stage1_ghost": 2,
    "stage2_blindfold": 2,
    "stage3_spot_move": 2,
    "stage4_joseki": 2,
    "stage5_tsumego": 2,
}


def _check_bilingual(obj: Any, path: str, errors: List[str]) -> None:
    if isinstance(obj, dict):
        if "en" in obj and "ko" in obj and isinstance(obj["en"], str) and isinstance(obj["ko"], str):
            if not obj["en"].strip():
                errors.append(f"Empty EN string at {path}")
            if not obj["ko"].strip():
                errors.append(f"Empty KO string at {path}")
            if HANGUL_RE.search(obj["en"]):
                errors.append(f"Hangul leaked into EN at {path}: {obj['en']}")
        for k, v in obj.items():
            _check_bilingual(v, f"{path}.{k}", errors)
    elif isinstance(obj, list):
        for i, item in enumerate(obj):
            _check_bilingual(item, f"{path}[{i}]", errors)


def _check_board_item(item: Dict[str, Any], label: str, errors: List[str]) -> set[str]:
    bs = set(item.get("blackStones") or [])
    ws = set(item.get("whiteStones") or [])
    overlap = bs & ws
    if overlap:
        errors.append(f"{label}: overlapping B/W stones {sorted(overlap)}")
    for g in bs | ws:
        try:
            if gtp_to_xy(g) is None:
                errors.append(f"{label}: invalid setup stone {g}")
        except Exception:
            errors.append(f"{label}: bad coordinate {g}")
    if item.get("toPlay") not in ("B", "W"):
        errors.append(f"{label}: invalid toPlay {item.get('toPlay')}")
    if not item.get("verifiedBy"):
        errors.append(f"{label}: missing KataGo verifiedBy stamp")
    return bs | ws


def verify_daily_pack(pack: Dict[str, Any]) -> List[str]:
    """Return a list of validation errors; empty list means 100% Zero-Mistake PASS."""
    errors: List[str] = []
    _check_bilingual(pack, pack.get("date", "pack"), errors)

    stages = pack.get("stages") or {}
    total_items = 0

    for skey, req_count in EXPECTED_STAGE_COUNTS.items():
        st = stages.get(skey)
        if not st:
            errors.append(f"Missing stage {skey}")
            continue
        items = st.get("items") or []
        if len(items) != req_count:
            errors.append(f"{skey}: expected exactly {req_count} items, got {len(items)}")
        total_items += len(items)

        for i, it in enumerate(items):
            lbl = f"{skey}[{i}]({it.get('id')})"
            occ = _check_board_item(it, lbl, errors)

            if skey == "stage1_ghost":
                bm = it.get("bestMove")
                acc = it.get("acceptedMoves") or []
                if not bm or bm in occ:
                    errors.append(f"{lbl}: bestMove {bm} missing or occupied")
                if bm not in acc:
                    errors.append(f"{lbl}: bestMove {bm} not in acceptedMoves")
                for a in acc:
                    if a in occ:
                        errors.append(f"{lbl}: accepted move {a} is occupied")

            elif skey == "stage2_blindfold":
                vp = it.get("vitalPoint")
                if not vp or vp in occ:
                    errors.append(f"{lbl}: vitalPoint {vp} missing or occupied")
                if it.get("correctOutcome") not in ("alive", "dead", "ko", "seki"):
                    errors.append(f"{lbl}: invalid correctOutcome {it.get('correctOutcome')}")

            elif skey == "stage3_spot_move":
                if it.get("kind") == "judgment":
                    if it.get("correctBucket") not in ("ahead", "even", "behind"):
                        errors.append(f"{lbl}: invalid correctBucket")
                else:
                    cands = it.get("candidates") or []
                    if len(cands) != 3:
                        errors.append(f"{lbl}: expected 3 candidates, got {len(cands)}")
                    seen_m = set()
                    for c in cands:
                        mv = c.get("move")
                        if not mv or mv in occ or mv in seen_m:
                            errors.append(f"{lbl}: invalid/duplicate/occupied candidate {mv}")
                        seen_m.add(mv)

            elif skey == "stage4_joseki":
                bm = it.get("bestMove")
                acc = it.get("acceptedMoves") or []
                if not bm or bm in occ or bm not in acc:
                    errors.append(f"{lbl}: joseki bestMove {bm} invalid")

            elif skey == "stage5_tsumego":
                sols = it.get("solutions") or []
                bm = it.get("bestMove")
                acc = it.get("acceptedMoves") or []
                if not bm or bm in occ or bm not in acc:
                    errors.append(f"{lbl}: tsumego bestMove {bm} missing, occupied, or not in acceptedMoves")
                if not sols or not sols[0]:
                    errors.append(f"{lbl}: missing solutions")
                else:
                    for s in sols:
                        if not s or s[0] in occ or s[0] not in acc:
                            errors.append(f"{lbl}: solution line {s} starts with invalid/unaccepted move")
                        for mv in s:
                            if gtp_to_xy(mv) is None or mv in occ:
                                errors.append(f"{lbl}: solution move {mv} invalid or occupied by setup stone")

    if total_items != 10:
        errors.append(f"Expected 10 total daily exercises (2 x 5 stages), got {total_items}")

    # Ensure Stage 2 Blindfold and Stage 5 Tsumego don't duplicate the same problem on the same day!
    bf_src = {it.get("sourceTsumegoId") for it in (stages.get("stage2_blindfold", {}).get("items") or [])}
    tsu_ids = {it.get("id") for it in (stages.get("stage5_tsumego", {}).get("items") or [])}
    if bf_src & tsu_ids:
        errors.append(f"Duplicate problem between Stage 2 Blindfold and Stage 5 Tsumego: {bf_src & tsu_ids}")

    return errors
