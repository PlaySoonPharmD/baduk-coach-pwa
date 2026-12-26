"""CLI entrypoint for baduk-pipeline."""

from __future__ import annotations

import argparse
import json
from pathlib import Path

from .daily_pack_gen import roll_dailies_from_existing
from .export_onnx import write_model_manifest
from .gib_parser import parse_game_file
from .sync_update import run_sync_update


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(prog="baduk-pipeline", description="Personal AI Go Coach offline pipeline")
    sub = parser.add_subparsers(dest="command", required=True)

    p_parse = sub.add_parser("parse", help="Parse a Tygem .txt/.gib or .sgf file and emit SGF")
    p_parse.add_argument("input_file", type=Path)
    p_parse.add_argument("--player-id", default="BCStone")
    p_parse.add_argument("--out", type=Path, default=None)

    p_sync = sub.add_parser("sync-update", help="Ingest uploads, run incremental KataGo, refresh profile & dailies")
    p_sync.add_argument("--pwa-repo", type=Path, required=True)
    p_sync.add_argument("--data-repo", type=Path, required=True)
    p_sync.add_argument("--upload-dir", type=Path, default=None)
    p_sync.add_argument("--katago-bin", type=Path, required=True)
    p_sync.add_argument("--eval-model", type=Path, required=True)
    p_sync.add_argument("--human-model", type=Path, default=None)
    p_sync.add_argument("--player-id", default="BCStone")
    p_sync.add_argument("--start-date", default=None)
    p_sync.add_argument("--days-ahead", type=int, default=30)
    p_sync.add_argument("--overwrite-dailies", action="store_true")
    p_sync.add_argument("--refresh-future-dailies", action="store_true")
    p_sync.add_argument("--use-ollama", action="store_true")
    p_sync.add_argument("--push", action="store_true")

    p_roll = sub.add_parser("roll-dailies", help="Generate upcoming verified 10-drill daily packs from existing verified pools")
    p_roll.add_argument("--pwa-repo", type=Path, required=True)
    p_roll.add_argument("--start-date", default=None)
    p_roll.add_argument("--days-ahead", type=int, default=30)
    p_roll.add_argument("--overwrite", action="store_true")

    p_manifest = sub.add_parser("write-model-manifest", help="Write ONNX model manifest JSON")
    p_manifest.add_argument("--out", type=Path, required=True)

    args = parser.parse_args(argv)
    if args.command == "parse":
        g = parse_game_file(args.input_file, player_id=args.player_id)
        sgf = g.to_sgf()
        if args.out:
            args.out.write_text(sgf, encoding="utf-8")
        else:
            print(sgf)
        return 0

    if args.command == "sync-update":
        summary = run_sync_update(
            pwa_repo=args.pwa_repo,
            data_repo=args.data_repo,
            katago_bin=args.katago_bin,
            eval_model=args.eval_model,
            human_model=args.human_model,
            upload_dir=args.upload_dir,
            player_id=args.player_id,
            start_date=args.start_date,
            days_ahead=args.days_ahead,
            overwrite_dailies=args.overwrite_dailies,
            refresh_future_dailies=args.refresh_future_dailies,
            use_ollama=args.use_ollama,
            push=args.push,
        )
        print(json.dumps(summary, ensure_ascii=False, indent=2))
        return 0

    if args.command == "roll-dailies":
        written = roll_dailies_from_existing(
            pwa_repo=args.pwa_repo,
            start_date=args.start_date,
            days_ahead=args.days_ahead,
            overwrite_existing=args.overwrite,
        )
        print(json.dumps({"writtenCount": len(written), "files": [p.name for p in written]}, indent=2))
        return 0

    if args.command == "write-model-manifest":
        write_model_manifest(args.out)
        return 0

    return 1


if __name__ == "__main__":
    raise SystemExit(main())
