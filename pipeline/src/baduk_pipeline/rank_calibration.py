"""Empirical HumanSL rank calibration and Tygem-to-HumanSL +2 rank ladder."""

from __future__ import annotations

from typing import Dict, List, Optional, Tuple

# Ordered HumanSL rank ladder supported by KataGo b18c384nbt-humanv0
HUMANSL_LADDER: List[str] = [
    "rank_18k", "rank_17k", "rank_16k", "rank_15k", "rank_14k", "rank_13k",
    "rank_12k", "rank_11k", "rank_10k", "rank_9k", "rank_8k", "rank_7k",
    "rank_6k", "rank_5k", "rank_4k", "rank_3k", "rank_2k", "rank_1k",
    "rank_1d", "rank_2d", "rank_3d", "rank_4d", "rank_5d", "rank_6d",
    "rank_7d", "rank_8d", "rank_9d",
]

# Fallback static Tygem -> HumanSL baseline mapping when empirical NLL is unavailable
TYGEM_TO_HUMANSL_FALLBACK: Dict[str, str] = {
    "18k": "rank_18k", "15k": "rank_16k", "12k": "rank_14k", "10k": "rank_12k",
    "8k": "rank_10k", "6k": "rank_8k", "5k": "rank_7k", "4k": "rank_5k",
    "3k": "rank_3k", "2k": "rank_2k", "1k": "rank_1k",
    "1d": "rank_1k", "2d": "rank_1d", "3d": "rank_2d", "4d": "rank_3d",
    "5d": "rank_4d", "6d": "rank_5d", "7d": "rank_6d", "8d": "rank_7d", "9d": "rank_8d",
}


def offset_humansl_rank(profile: str, delta: int) -> str:
    """Shift a HumanSL rank profile by `delta` ranks (positive = stronger)."""
    if profile not in HUMANSL_LADDER:
        raise ValueError(f"Unknown HumanSL profile: {profile}")
    idx = HUMANSL_LADDER.index(profile)
    new_idx = max(0, min(len(HUMANSL_LADDER) - 1, idx + delta))
    return HUMANSL_LADDER[new_idx]


def tygem_rank_to_humansl_fallback(tygem_rank: str) -> str:
    key = tygem_rank.strip().lower()
    return TYGEM_TO_HUMANSL_FALLBACK.get(key, "rank_3k")


def format_rank_label(profile: str, lang: str = "en") -> str:
    """Render HumanSL profile cleanly in strict English or strict Korean."""
    raw = profile.replace("rank_", "")
    if raw.endswith("k"):
        n = int(raw[:-1])
        return f"{n}급" if lang == "ko" else f"{n}k"
    if raw.endswith("d"):
        n = int(raw[:-1])
        return f"{n}단" if lang == "ko" else f"{n}d"
    return raw


def tygem_target_rank(tygem_rank: str, offset: int = 2) -> str:
    """Compute target Tygem rank string (+2 ranks from e.g. '3k' -> '1k', '1k' -> '2d')."""
    ladder = [f"{k}k" for k in range(18, 0, -1)] + [f"{d}d" for d in range(1, 10)]
    key = tygem_rank.strip().lower()
    if key not in ladder:
        return "1k"
    idx = min(len(ladder) - 1, ladder.index(key) + offset)
    return ladder[idx]


def fit_empirical_rank(
    nll_by_profile: Dict[str, float],
    target_offset: int = 2,
    fallback_tygem_rank: str = "3k",
) -> Tuple[str, str, Dict[str, str]]:
    """Select the empirical HumanSL baseline minimizing NLL and compute +2 target rank.

    Returns (baseline_profile, target_profile, slider_bounds).
    """
    valid = {k: v for k, v in nll_by_profile.items() if k in HUMANSL_LADDER and v > 0}
    if valid:
        baseline = min(valid.items(), key=lambda kv: kv[1])[0]
    else:
        baseline = tygem_rank_to_humansl_fallback(fallback_tygem_rank)

    target = offset_humansl_rank(baseline, target_offset)
    slider = {
        "min": offset_humansl_rank(target, -2),
        "default": target,
        "max": offset_humansl_rank(target, 2),
    }
    return baseline, target, slider
