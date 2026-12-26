"""One-command closed-loop ingest, dedup, incremental KataGo analysis, and GitHub push."""

from __future__ import annotations

import json
import shutil
import subprocess
import unicodedata
from pathlib import Path
from typing import Dict, List, Optional, Tuple

from .daily_pack_gen import build_dropin_scenarios, generate_daily_packs
from .gib_parser import ParsedGame, parse_game_file
from .katago_runner import KataGoAnalyzer
from .profile_builder import build_profile


def ingest_and_deduplicate(
    sources: List[Path],
    archive_gibos_dir: Path,
    player_id: str = "BCStone",
) -> Tuple[List[ParsedGame], int]:
    """Parse games from all source dirs, copy new Tygem files to private archive, deduplicate by hash."""
    archive_gibos_dir.mkdir(parents=True, exist_ok=True)

    # First index all existing archived gibos by hash
    games_by_hash: Dict[str, ParsedGame] = {}
    for p in sorted(archive_gibos_dir.glob("*")):
        if p.suffix.lower() not in (".txt", ".gib", ".sgf"):
            continue
        try:
            g = parse_game_file(p, player_id=player_id)
            games_by_hash[g.game_hash] = g
        except Exception:
            continue

    newly_archived = 0
    for src_dir in sources:
        if not src_dir.exists():
            continue
        for p in sorted(src_dir.glob("*")):
            if p.suffix.lower() not in (".txt", ".gib", ".sgf"):
                continue
            try:
                g = parse_game_file(p, player_id=player_id)
            except Exception:
                continue
            if g.game_hash in games_by_hash:
                continue
            games_by_hash[g.game_hash] = g
            # Archive Tygem uploads privately into baduk-coach-data/gibos/
            if g.source_type == "tygem" and p.parent.resolve() != archive_gibos_dir.resolve():
                norm_name = unicodedata.normalize("NFC", p.name)
                dest = archive_gibos_dir / norm_name
                if dest.exists():
                    dest = archive_gibos_dir / f"{dest.stem}_{g.game_hash[:6]}{dest.suffix}"
                shutil.copy2(p, dest)
                newly_archived += 1

    ordered = sorted(games_by_hash.values(), key=lambda x: (x.date, x.source_file))
    return ordered, newly_archived


def _git(repo: Path, *args: str) -> None:
    subprocess.run(["git", "-C", str(repo), *args], check=True)


def run_sync_update(
    pwa_repo: Path,
    data_repo: Path,
    katago_bin: Path,
    eval_model: Path,
    human_model: Optional[Path] = None,
    upload_dir: Optional[Path] = None,
    player_id: str = "BCStone",
    start_date: Optional[str] = None,
    days_ahead: int = 30,
    overwrite_dailies: bool = False,
    refresh_future_dailies: bool = False,
    use_ollama: bool = False,
    push: bool = False,
) -> Dict[str, object]:
    """Execute full closed-loop update across both repositories."""
    gibos_dir = data_repo / "gibos"
    matches_dir = data_repo / "matches"
    cache_dir = data_repo / "analysis_cache"
    tax_hist_path = data_repo / "taxonomy_history.json"

    sources = [gibos_dir, matches_dir]
    if upload_dir and upload_dir.exists():
        sources.append(upload_dir)

    games, newly_archived = ingest_and_deduplicate(sources, gibos_dir, player_id=player_id)
    if not games:
        raise RuntimeError("No valid games found to analyze.")

    analyzer = KataGoAnalyzer(
        katago_bin=katago_bin,
        eval_model=eval_model,
        human_model=human_model,
        cache_dir=cache_dir,
    )
    cached_before = sum(1 for g in games if analyzer.load_cached(g.game_hash) is not None)
    analyzed = analyzer.analyze_games(games)
    newly_analyzed = len(analyzed) - cached_before

    existing_hist = []
    if tax_hist_path.exists():
        existing_hist = json.loads(tax_hist_path.read_text(encoding="utf-8")).get("snapshots", [])

    profile = build_profile(analyzed, player_id=player_id, existing_history=existing_hist)

    # Write profile.json, scenarios.json, and bilingual daily packs into public PWA repo
    data_out = pwa_repo / "data"
    data_out.mkdir(parents=True, exist_ok=True)
    (data_out / "profile.json").write_text(
        json.dumps(profile, ensure_ascii=False, indent=2), encoding="utf-8"
    )

    scenarios = build_dropin_scenarios(analyzed)
    (data_out / "scenarios.json").write_text(
        json.dumps({"schemaVersion": 1, "scenarios": scenarios}, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )

    written_dailies = generate_daily_packs(
        analyzed_games=analyzed,
        profile=profile,
        tsumego_dir=data_out / "tsumego_sources",
        joseki_dir=data_out / "joseki_sources",
        dailies_dir=data_out / "dailies",
        start_date=start_date,
        days_ahead=days_ahead,
        use_ollama=use_ollama,
        overwrite_existing=overwrite_dailies,
        refresh_future_only=refresh_future_dailies,
    )

    # Mirror generated JSONs into app/public/data so Vite serves them cleanly in dev & Pages build
    app_data = pwa_repo / "app" / "public" / "data"
    app_data.mkdir(parents=True, exist_ok=True)
    shutil.copy2(data_out / "profile.json", app_data / "profile.json")
    shutil.copy2(data_out / "scenarios.json", app_data / "scenarios.json")
    shutil.copytree(data_out / "dailies", app_data / "dailies", dirs_exist_ok=True)

    # Persist rolling taxonomy history into private data repo
    tax_hist_path.write_text(
        json.dumps(
            {
                "version": 1,
                "updatedAt": profile["generatedAt"],
                "snapshots": profile["rolling4WeekTaxonomy"],
            },
            ensure_ascii=False,
            indent=2,
        ),
        encoding="utf-8",
    )

    if push:
        # Commit & push private data repo first, then public PWA repo
        for repo, msg in (
            (data_repo, f"Archive {newly_archived} new gibos & cache {newly_analyzed} analyzed games"),
            (pwa_repo, f"Refresh coaching profile ({len(analyzed)} games) & {len(written_dailies)} daily packs"),
        ):
            status = subprocess.check_output(["git", "-C", str(repo), "status", "--porcelain"], text=True).strip()
            if status:
                _git(repo, "add", "-A")
                _git(repo, "commit", "-m", msg)
                try:
                    _git(repo, "pull", "--rebase", "--autostash")
                except subprocess.CalledProcessError:
                    pass
                _git(repo, "push")

    return {
        "totalGames": len(analyzed),
        "newlyArchived": newly_archived,
        "newlyAnalyzed": newly_analyzed,
        "calibratedHumanSL": profile["player"]["calibratedHumanSL"],
        "targetHumanSL": profile["player"]["targetHumanSL"],
        "writtenDailies": [p.name for p in written_dailies],
        "scenariosCount": len(scenarios),
    }
