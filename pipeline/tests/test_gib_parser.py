"""Tests for UTF-8 primary (+CP949 fallback) Tygem .txt/.gib & SGF parser."""

from pathlib import Path

from baduk_pipeline.gib_parser import (
    board_to_stone_lists,
    decode_gibo_bytes,
    parse_game_file,
    parse_korean_result,
    parse_sgf_text,
    parse_tygem_gib_text,
    reconstruct_board_state,
    tygem_level_to_rank,
)

SAMPLE_GIB = """\\HS
\\[GAMECONDITION=호선 : 흑 공제 6집반\\]
\\[GAMERESULT=흑 접속장애패\\]
\\[GAMEGONGJE=65\\]
\\[GAMEDATE=2026-12-23-07-36-06\\]
\\[GAMEWHITENAME=rival (3급)\\]
\\[GAMEWHITELEVEL=15\\]
\\[GAMEWHITENICK=rival\\]
\\[GAMEBLACKNAME=bcstone (3급)\\]
\\[GAMEBLACKLEVEL=15\\]
\\[GAMEBLACKNICK=bcstone\\]
\\HE
\\GS
INI 0 1 0 &4
STO 0 2 1 15 15
STO 0 3 2 3 3
SKI 0 4
STO 0 5 2 15 3
\\GE
"""


def test_parse_tygem_utf8_ski_pass_and_disconnect_loss():
    g = parse_tygem_gib_text(SAMPLE_GIB, "test_game.txt", player_id="BCStone")
    assert g.my_color == "B"
    assert g.black_rank == "3k"
    assert g.komi == 6.5
    assert g.winner == "W"
    assert g.won is False
    assert g.moves == [("B", "Q4"), ("W", "D16"), ("B", "pass"), ("W", "Q16")]
    sgf = g.to_sgf()
    assert "RU[Korean]" in sgf
    assert "KM[6.5]" in sgf
    assert ";B[]" in sgf  # pass encoded cleanly


def test_cp949_legacy_fallback():
    raw = SAMPLE_GIB.encode("cp949")
    text, enc = decode_gibo_bytes(raw)
    assert enc == "cp949"
    assert "호선" in text


def test_parse_korean_results():
    assert parse_korean_result("백 불계승") == "W"
    assert parse_korean_result("흑 불계승") == "B"
    assert parse_korean_result("백 19집반승") == "W"
    assert parse_korean_result("백 시간승") == "W"
    assert parse_korean_result("흑 접속장애패") == "W"
    assert parse_korean_result("백 접속장애패") == "B"


def test_tygem_level_conversion():
    assert tygem_level_to_rank(14) == "4k"
    assert tygem_level_to_rank(15) == "3k"
    assert tygem_level_to_rank(17) == "1k"
    assert tygem_level_to_rank(18) == "1d"
    assert tygem_level_to_rank(20) == "3d"


def test_sgf_roundtrip_and_capture_simulation():
    sgf = "(;FF[4]GM[1]SZ[19]RU[Korean]KM[6.5]PB[BCStone]PW[KataGo-rank_1k]RE[B+R];B[dd];W[cd];B[cc];W[dc];B[ed];W[ec];B[de];W[ee])"
    g = parse_sgf_text(sgf, "match.sgf", player_id="BCStone")
    assert g.my_color == "B"
    assert g.won is True
    assert g.komi == 6.5
    assert len(g.moves) == 8

    # Simple capture: Black surrounds White at A19 (0,0) with B19 (1,0) and A18 (0,1)
    board = reconstruct_board_state([("W", "A19"), ("B", "B19"), ("W", "Q4"), ("B", "A18")], up_to_turn=4)
    bs, ws = board_to_stone_lists(board)
    assert "A19" not in ws
    assert "B19" in bs and "A18" in bs


def test_parse_all_real_archived_gibos_if_present():
    data_gibos = Path("/home/antigravity/PlaySoonPharmD/baduk-coach-data/gibos")
    if not data_gibos.exists():
        return
    files = sorted(data_gibos.glob("*.txt"))
    assert len(files) >= 14
    for f in files:
        g = parse_game_file(f, player_id="BCStone")
        assert g.my_color in ("B", "W")
        assert len(g.moves) > 50
        assert g.komi in (0.0, 6.5)
