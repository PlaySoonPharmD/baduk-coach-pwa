"""8-dihedral board symmetries and Black/White color flips for blind puzzle review."""

from __future__ import annotations

import random
from typing import Dict, List, Optional, Tuple

from .gib_parser import gtp_to_xy, xy_to_gtp

SYMMETRIES = ("id", "rot90", "rot180", "rot270", "flip_x", "flip_y", "diag1", "diag2")


def transform_xy(x: int, y: int, sym: str) -> Tuple[int, int]:
    """Apply one of the 8 D4 symmetries to 0-indexed (x, y) on a 19x19 board."""
    if sym == "id":
        return (x, y)
    if sym == "rot90":
        return (18 - y, x)
    if sym == "rot180":
        return (18 - x, 18 - y)
    if sym == "rot270":
        return (y, 18 - x)
    if sym == "flip_x":
        return (18 - x, y)
    if sym == "flip_y":
        return (x, 18 - y)
    if sym == "diag1":
        return (y, x)
    if sym == "diag2":
        return (18 - y, 18 - x)
    raise ValueError(f"Unknown symmetry: {sym}")


def transform_gtp(gtp: str, sym: str) -> str:
    xy = gtp_to_xy(gtp)
    if xy is None:
        return "pass"
    nx, ny = transform_xy(xy[0], xy[1], sym)
    return xy_to_gtp(nx, ny)


def flip_color(color: str) -> str:
    return "W" if color == "B" else "B"


def transform_position(
    black_stones: List[str],
    white_stones: List[str],
    to_play: str,
    sym: Optional[str] = None,
    do_color_flip: Optional[bool] = None,
    rng: Optional[random.Random] = None,
) -> Dict[str, object]:
    """Apply symmetry + optional color flip to a board snapshot."""
    r = rng or random.Random()
    chosen_sym = sym if sym is not None else r.choice(SYMMETRIES)
    chosen_flip = do_color_flip if do_color_flip is not None else r.choice([False, True])

    t_black = [transform_gtp(g, chosen_sym) for g in black_stones]
    t_white = [transform_gtp(g, chosen_sym) for g in white_stones]

    if chosen_flip:
        t_black, t_white = t_white, t_black
        t_to_play = flip_color(to_play)
    else:
        t_to_play = to_play

    return {
        "blackStones": sorted(t_black),
        "whiteStones": sorted(t_white),
        "toPlay": t_to_play,
        "symmetry": chosen_sym,
        "colorFlipped": chosen_flip,
    }


def transform_pv(pv: List[str], sym: str) -> List[str]:
    return [transform_gtp(m, sym) for m in pv]
