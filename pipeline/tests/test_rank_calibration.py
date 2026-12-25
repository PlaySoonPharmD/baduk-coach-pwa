"""Tests for empirical HumanSL rank calibration and +2 target ladder."""

from baduk_pipeline.rank_calibration import (
    fit_empirical_rank,
    format_rank_label,
    offset_humansl_rank,
    tygem_target_rank,
)


def test_empirical_rank_fit_selects_min_nll_and_plus2_target():
    nll = {"rank_6k": 2.18, "rank_4k": 2.14, "rank_3k": 2.12, "rank_2k": 2.16, "rank_1k": 2.21}
    base, target, slider = fit_empirical_rank(nll, target_offset=2)
    assert base == "rank_3k"
    assert target == "rank_1k"
    assert slider == {"min": "rank_3k", "default": "rank_1k", "max": "rank_2d"}


def test_rank_formatting_strict_en_ko():
    assert format_rank_label("rank_3k", "en") == "3k"
    assert format_rank_label("rank_3k", "ko") == "3급"
    assert format_rank_label("rank_2d", "en") == "2d"
    assert format_rank_label("rank_2d", "ko") == "2단"
    assert tygem_target_rank("3k", 2) == "1k"
    assert offset_humansl_rank("rank_1k", 1) == "rank_1d"
