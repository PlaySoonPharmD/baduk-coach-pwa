"""Tests for SHA-256 deduplication during sync-update ingestion."""

from pathlib import Path

from baduk_pipeline.sync_update import ingest_and_deduplicate

GIB_TEMPLATE = """\\HS
\\[GAMECONDITION=호선 : 흑 공제 6집반\\]
\\[GAMERESULT=백 불계승\\]
\\[GAMEGONGJE=65\\]
\\[GAMEDATE=2026-12-23-07-36-06\\]
\\[GAMEWHITENAME=bcstone (3급)\\]
\\[GAMEWHITELEVEL=15\\]
\\[GAMEWHITENICK=bcstone\\]
\\[GAMEBLACKNAME=opp (3급)\\]
\\[GAMEBLACKLEVEL=15\\]
\\[GAMEBLACKNICK=opp\\]
\\HE
\\GS
INI 0 1 0 &4
STO 0 2 1 15 15
STO 0 3 2 3 3
\\GE
"""


def test_deduplication_ignores_reuploaded_identical_game(tmp_path: Path):
    archive = tmp_path / "archive"
    uploads = tmp_path / "uploads"
    uploads.mkdir()
    (uploads / "game_a.txt").write_text(GIB_TEMPLATE, encoding="utf-8")

    games1, new1 = ingest_and_deduplicate([uploads], archive, player_id="BCStone")
    assert len(games1) == 1
    assert new1 == 1

    # Re-uploading under a different filename with same moves must deduplicate
    (uploads / "game_a_copy.txt").write_text(GIB_TEMPLATE, encoding="utf-8")
    games2, new2 = ingest_and_deduplicate([uploads], archive, player_id="BCStone")
    assert len(games2) == 1
    assert new2 == 0
