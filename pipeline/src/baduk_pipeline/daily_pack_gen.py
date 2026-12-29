"""Generates pre-baked bilingual 5-stage (2 each = 10/day) daily circuit JSON packs with Zero-Mistake verification."""

from __future__ import annotations

import datetime as dt
import json
from pathlib import Path
from typing import Any, Dict, List, Optional

from .blindfold_builder import build_blindfold_problems
from .blunder_harvester import harvest_ghost_puzzles
from .gib_parser import board_to_stone_lists, reconstruct_board_state
from .joseki_loader import load_joseki_library
from .puzzle_verifier import verify_daily_pack
from .stage3_builder import build_stage3_drills
from .tsumego_importer import load_tsumego_library


def build_dropin_scenarios(analyzed_games: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Build 3 targeted Drop-In Scenario presets directly from BCStone's analyzed games."""
    scenarios: List[Dict[str, Any]] = []

    def snap_from(g: Dict[str, Any], turn: int, sid: str, preset_type: str, title: Dict[str, str], desc: Dict[str, str], lead: float) -> Dict[str, Any]:
        board = reconstruct_board_state(
            [(c, m) for c, m in g["moves"]],
            up_to_turn=turn,
            setup_stones=[(c, m) for c, m in g.get("setup_stones", [])],
        )
        b_stones, w_stones = board_to_stone_lists(board)
        moves_prefix = [list(x) for x in g["moves"][:turn]]
        to_play = "W" if (moves_prefix and moves_prefix[-1][0] == "B") else "B"
        return {
            "id": sid,
            "presetType": preset_type,
            "title": title,
            "description": desc,
            "startMove": turn,
            "targetSprintMoves": 40,
            "komi": g["komi"],
            "playerColor": g["my_color"],
            "toPlay": to_play,
            "initialLead": round(lead, 1),
            "movesPrefix": moves_prefix,
            "blackStones": b_stones,
            "whiteStones": w_stones,
        }

    even_pick = None
    for g in analyzed_games:
        for m in g["analyzed_moves"]:
            if m["is_me"] and 44 <= m["move_num"] <= 58 and abs(m["score_before"]) <= 3.5:
                even_pick = (g, m["move_num"] - 1, m["score_before"])
                break
        if even_pick:
            break
    if even_pick:
        scenarios.append(
            snap_from(
                even_pick[0], even_pick[1],
                "dropin_even_midgame", "even_midgame",
                {"en": "Even Middle Game (Move 45–55)", "ko": "호각 중반전 (45~55수)"},
                {
                    "en": "Jump straight into an even middle-game fight for a crisp 40-move +2 rank sprint.",
                    "ko": "호각의 중반 접전에서 바로 시작하는 40수 집중 실전 훈련입니다.",
                },
                even_pick[2],
            )
        )

    lead_pick = None
    for g in analyzed_games:
        for m in g["analyzed_moves"]:
            if m["is_me"] and 95 <= m["move_num"] <= 135 and 10.0 <= m["score_before"] <= 22.0:
                lead_pick = (g, m["move_num"] - 1, m["score_before"])
                break
        if lead_pick:
            break
    if lead_pick:
        scenarios.append(
            snap_from(
                lead_pick[0], lead_pick[1],
                "dropin_close_lead", "close_lead",
                {"en": "Close Out a +15 Lead (Safety Drill)", "ko": "유리한 바둑 정리 (+15집 우세)"},
                {
                    "en": "You hold a commanding lead—protect thin groups, simplify cleanly, and refuse a -20pt collapse.",
                    "ko": "우세한 국면에서 얇은 돌을 먼저 보강하고 안전하게 승리까지 마무리하는 훈련입니다.",
                },
                lead_pick[2],
            )
        )

    black_pick = None
    for g in analyzed_games:
        if g["my_color"] != "B" or g["komi"] < 6.0:
            continue
        for m in g["analyzed_moves"]:
            if m["is_me"] and 18 <= m["move_num"] <= 32:
                black_pick = (g, m["move_num"] - 1, m["score_before"])
                break
        if black_pick:
            break
    if black_pick:
        scenarios.append(
            snap_from(
                black_pick[0], black_pick[1],
                "dropin_black_opening", "black_opening",
                {"en": "Black Opening & Corner Fight (6.5 Komi)", "ko": "흑 포석·귀 접전 (덤 6집반)"},
                {
                    "en": "Targeted drill for your Black opening split—handle early corner fights with clean shape and direction.",
                    "ko": "흑번 포석 보완 맞춤 시나리오—초반 귀 접전을 깔끔한 행마와 대세 감각으로 풀어보세요.",
                },
                black_pick[2],
            )
        )

    return scenarios


def _vancouver_today() -> dt.date:
    try:
        from zoneinfo import ZoneInfo
        return dt.datetime.now(ZoneInfo("America/Vancouver")).date()
    except Exception:
        return dt.date.today()


def generate_daily_packs(
    analyzed_games: List[Dict[str, Any]],
    profile: Dict[str, Any],
    tsumego_dir: Path | str,
    joseki_dir: Path | str,
    dailies_dir: Path | str,
    start_date: Optional[str] = None,
    days_ahead: int = 30,
    use_ollama: bool = False,
    overwrite_existing: bool = False,
    refresh_future_only: bool = False,
) -> List[Path]:
    """Generate `days_ahead` bilingual 5-stage (2 each = 10/day) verified daily circuit packs.
    When `refresh_future_only=True`, today's pack (America/Vancouver) is preserved if it already
    exists, while tomorrow..+days_ahead are refreshed with the latest analyzed games."""
    out_dir = Path(dailies_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    today_van = _vancouver_today()
    base_date = dt.date.fromisoformat(start_date) if start_date else today_van

    target_hsl = profile.get("player", {}).get("targetHumanSL", "rank_2k")
    weak_keys = [item["key"] for item in profile.get("blunderTaxonomy", [])[:3]]
    ghosts = harvest_ghost_puzzles(analyzed_games, use_ollama=use_ollama)
    blindfolds = build_blindfold_problems(tsumego_dir)
    stage3_all = build_stage3_drills(analyzed_games)
    josekis = load_joseki_library(joseki_dir)
    tsumegos = load_tsumego_library(tsumego_dir, weak_taxonomy_keys=weak_keys, target_human_sl=target_hsl)

    s3_spot = [d for d in stage3_all if d["kind"] == "spot_plus2"]
    s3_extra = [d for d in stage3_all if d["kind"] != "spot_plus2"]

    written: List[Path] = []
    for day_idx in range(days_ahead):
        d = base_date + dt.timedelta(days=day_idx)
        date_str = d.isoformat()
        pack_path = out_dir / f"{date_str}.json"
        if pack_path.exists():
            if refresh_future_only:
                if d <= today_van:
                    continue
            elif not overwrite_existing:
                continue

        # 2 items per stage x 5 stages = 10 verified exercises per day!
        day_ghosts = [ghosts[(day_idx * 2 + i) % len(ghosts)] for i in range(2)] if ghosts else []
        day_blind = [blindfolds[(day_idx * 2 + i) % len(blindfolds)] for i in range(2)] if blindfolds else []

        # Ensure Stage 5 Tsumego never duplicates Stage 2 Blindfold on the same day!
        used_bf_sources = {b.get("sourceTsumegoId") for b in day_blind}
        disjoint_tsus = [t for t in tsumegos if t["id"] not in used_bf_sources]
        day_tsu = [disjoint_tsus[(day_idx * 2 + i) % len(disjoint_tsus)] for i in range(2)] if disjoint_tsus else []

        day_s3: List[Dict[str, Any]] = []
        if s3_spot:
            day_s3.append(s3_spot[day_idx % len(s3_spot)])
        if s3_extra:
            day_s3.append(s3_extra[day_idx % len(s3_extra)])
        elif len(s3_spot) > 1:
            day_s3.append(s3_spot[(day_idx + 1) % len(s3_spot)])

        day_joseki = [josekis[(day_idx * 2 + i) % len(josekis)] for i in range(2)] if josekis else []

        pack = {
            "schemaVersion": 2,
            "date": date_str,
            "targetMinutes": 12,
            "totalExercises": 10,
            "playerId": profile["player"]["tygemId"],
            "targetHumanSL": profile["player"]["targetHumanSL"],
            "focusTheme": {
                "en": "Zero-Mistake 10-Drill Circuit · Group Safety, Joseki & Tunnel-Vision Break",
                "ko": "무오류 10문제 훈련 · 대마 안전, 정석 및 국지전 탈출",
            },
            "stages": {
                "stage1_ghost": {
                    "targetMinutes": 2,
                    "title": {"en": "Ghost of Your Past", "ko": "과거의 나 이기기"},
                    "items": day_ghosts,
                },
                "stage2_blindfold": {
                    "targetMinutes": 3,
                    "title": {"en": "Blindfold Reading Lock", "ko": "착수 잠금 수읽기"},
                    "items": day_blind,
                },
                "stage3_spot_move": {
                    "targetMinutes": 2,
                    "title": {"en": "Spot the +2 Rank Move", "ko": "+2급의 한 수 & 형세판단"},
                    "items": day_s3,
                },
                "stage4_joseki": {
                    "targetMinutes": 2,
                    "title": {"en": "Joseki Essentials", "ko": "실전 정석 훈련"},
                    "items": day_joseki,
                },
                "stage5_tsumego": {
                    "targetMinutes": 3,
                    "title": {"en": "Targeted Tsumego", "ko": "맞춤 사활 훈련"},
                    "items": day_tsu,
                },
            },
        }

        # HARD ZERO-MISTAKE GATE: refuse to emit any pack with even 1 error!
        errors = verify_daily_pack(pack)
        if errors:
            raise ValueError(f"Zero-Mistake Verification FAILED for {date_str}:\n" + "\n".join(errors))

        pack_path.write_text(json.dumps(pack, ensure_ascii=False, indent=2), encoding="utf-8")
        written.append(pack_path)

    available = sorted(p.stem for p in out_dir.glob("????-??-??.json"))
    index_obj = {
        "schemaVersion": 2,
        "updatedAt": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "latestDate": available[-1] if available else None,
        "dates": available,
    }
    (out_dir / "index.json").write_text(json.dumps(index_obj, ensure_ascii=False, indent=2), encoding="utf-8")
    return written


def roll_dailies_from_existing(
    pwa_repo: Path | str,
    start_date: Optional[str] = None,
    days_ahead: int = 30,
    overwrite_existing: bool = False,
) -> List[Path]:
    """Zero-secret fallback roller: harvests all verified exercises already in `data/dailies/`,
    `data/tsumego_sources/`, and `data/joseki_sources/` and emits `days_ahead` freshly rotated,
    Zero-Mistake verified 10-drill daily packs starting at `start_date` (default: today UTC)."""
    import shutil

    repo = Path(pwa_repo)
    data_dir = repo / "data"
    out_dir = data_dir / "dailies"
    out_dir.mkdir(parents=True, exist_ok=True)

    profile = json.loads((data_dir / "profile.json").read_text(encoding="utf-8"))
    weak_keys = [item["key"] for item in profile.get("blunderTaxonomy", [])[:3]]

    # Collect unique verified Stage 1 Ghost & Stage 3 drills from existing packs
    ghost_by_id: Dict[str, Dict[str, Any]] = {}
    s3_spot_by_id: Dict[str, Dict[str, Any]] = {}
    s3_extra_by_id: Dict[str, Dict[str, Any]] = {}
    for p in sorted(out_dir.glob("????-??-??.json")):
        try:
            pk = json.loads(p.read_text(encoding="utf-8"))
        except Exception:
            continue
        for item in pk.get("stages", {}).get("stage1_ghost", {}).get("items", []):
            ghost_by_id[item["id"]] = item
        for item in pk.get("stages", {}).get("stage3_spot_move", {}).get("items", []):
            if item.get("kind") == "spot_plus2":
                s3_spot_by_id[item["id"]] = item
            else:
                s3_extra_by_id[item["id"]] = item

    ghosts = list(ghost_by_id.values())
    s3_spot = list(s3_spot_by_id.values())
    s3_extra = list(s3_extra_by_id.values())
    target_hsl = profile.get("player", {}).get("targetHumanSL", "rank_2k")
    blindfolds = build_blindfold_problems(data_dir / "tsumego_sources")
    josekis = load_joseki_library(data_dir / "joseki_sources")
    tsumegos = load_tsumego_library(
        data_dir / "tsumego_sources",
        weak_taxonomy_keys=weak_keys,
        target_human_sl=target_hsl,
    )

    base_date = dt.date.fromisoformat(start_date) if start_date else dt.datetime.now(dt.timezone.utc).date()
    epoch = dt.date(2026, 1, 1)

    written: List[Path] = []
    for day_offset in range(days_ahead):
        d = base_date + dt.timedelta(days=day_offset)
        date_str = d.isoformat()
        pack_path = out_dir / f"{date_str}.json"
        if pack_path.exists() and not overwrite_existing:
            continue

        seed = (d - epoch).days
        day_ghosts = [ghosts[(seed * 2 + i) % len(ghosts)] for i in range(2)] if ghosts else []
        day_blind = [blindfolds[(seed * 2 + i) % len(blindfolds)] for i in range(2)] if blindfolds else []

        used_bf_sources = {b.get("sourceTsumegoId") for b in day_blind}
        disjoint_tsus = [t for t in tsumegos if t["id"] not in used_bf_sources]
        day_tsu = [disjoint_tsus[(seed * 2 + i) % len(disjoint_tsus)] for i in range(2)] if disjoint_tsus else []

        day_s3: List[Dict[str, Any]] = []
        if s3_spot:
            day_s3.append(s3_spot[seed % len(s3_spot)])
        if s3_extra:
            day_s3.append(s3_extra[seed % len(s3_extra)])
        elif len(s3_spot) > 1:
            day_s3.append(s3_spot[(seed + 1) % len(s3_spot)])

        day_joseki = [josekis[(seed * 2 + i) % len(josekis)] for i in range(2)] if josekis else []

        pack = {
            "schemaVersion": 2,
            "date": date_str,
            "targetMinutes": 12,
            "totalExercises": 10,
            "playerId": profile["player"]["tygemId"],
            "targetHumanSL": profile["player"]["targetHumanSL"],
            "focusTheme": {
                "en": "Zero-Mistake 10-Drill Circuit · Group Safety, Joseki & Tunnel-Vision Break",
                "ko": "무오류 10문제 훈련 · 대마 안전, 정석 및 국지전 탈출",
            },
            "stages": {
                "stage1_ghost": {
                    "targetMinutes": 2,
                    "title": {"en": "Ghost of Your Past", "ko": "과거의 나 이기기"},
                    "items": day_ghosts,
                },
                "stage2_blindfold": {
                    "targetMinutes": 3,
                    "title": {"en": "Blindfold Reading Lock", "ko": "착수 잠금 수읽기"},
                    "items": day_blind,
                },
                "stage3_spot_move": {
                    "targetMinutes": 2,
                    "title": {"en": "Spot the +2 Rank Move", "ko": "+2급의 한 수 & 형세판단"},
                    "items": day_s3,
                },
                "stage4_joseki": {
                    "targetMinutes": 2,
                    "title": {"en": "Joseki Essentials", "ko": "실전 정석 훈련"},
                    "items": day_joseki,
                },
                "stage5_tsumego": {
                    "targetMinutes": 3,
                    "title": {"en": "Targeted Tsumego", "ko": "맞춤 사활 훈련"},
                    "items": day_tsu,
                },
            },
        }

        errors = verify_daily_pack(pack)
        if errors:
            raise ValueError(f"Zero-Mistake Verification FAILED for {date_str}:\n" + "\n".join(errors))

        pack_path.write_text(json.dumps(pack, ensure_ascii=False, indent=2), encoding="utf-8")
        written.append(pack_path)

    available = sorted(p.stem for p in out_dir.glob("????-??-??.json"))
    index_obj = {
        "schemaVersion": 2,
        "updatedAt": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "latestDate": available[-1] if available else None,
        "dates": available,
    }
    (out_dir / "index.json").write_text(json.dumps(index_obj, ensure_ascii=False, indent=2), encoding="utf-8")

    # Mirror into app/public/data/dailies for Vite & GitHub Pages
    app_dailies = repo / "app" / "public" / "data" / "dailies"
    app_dailies.mkdir(parents=True, exist_ok=True)
    shutil.copytree(out_dir, app_dailies, dirs_exist_ok=True)
    return written
