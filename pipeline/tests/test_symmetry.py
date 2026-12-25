"""Tests for 8-dihedral symmetry transforms and color flipping."""

import random

from baduk_pipeline.symmetry import SYMMETRIES, transform_gtp, transform_position, transform_pv


def test_all_8_symmetries_preserve_distinctness_and_corners():
    corners = {"A19", "T19", "A1", "T1"}
    for sym in SYMMETRIES:
        mapped = {transform_gtp(c, sym) for c in corners}
        assert mapped == corners
        assert transform_gtp("K10", sym) == "K10"
        assert transform_gtp("pass", sym) == "pass"


def test_color_flip_swaps_stones_and_to_play():
    pos = transform_position(
        black_stones=["Q4", "D4"],
        white_stones=["D16"],
        to_play="B",
        sym="rot90",
        do_color_flip=True,
    )
    assert pos["toPlay"] == "W"
    assert len(pos["blackStones"]) == 1
    assert len(pos["whiteStones"]) == 2
    assert pos["colorFlipped"] is True
    assert transform_pv(["Q4", "D16"], "id") == ["Q4", "D16"]
