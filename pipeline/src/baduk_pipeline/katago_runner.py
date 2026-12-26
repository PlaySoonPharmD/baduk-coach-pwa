"""Incremental cached KataGo Analysis Engine + HumanSL runner."""

from __future__ import annotations

import json
import math
import subprocess
import tempfile
from collections import defaultdict
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence

from .gib_parser import COLS, ParsedGame, gtp_to_xy

DEFAULT_CALIBRATION_PROFILES = [
    "rank_10k", "rank_8k", "rank_6k", "rank_5k",
    "rank_4k", "rank_3k", "rank_2k", "rank_1k",
    "rank_1d", "rank_2d", "rank_3d", "rank_4d", "rank_5d",
]


def _policy_index(gtp: str) -> int:
    xy = gtp_to_xy(gtp)
    if xy is None:
        return 361
    return xy[1] * 19 + xy[0]


def _idx_to_gtp(idx: int) -> str:
    if idx == 361:
        return "pass"
    return f"{COLS[idx % 19]}{19 - (idx // 19)}"


def get_phase(move_num: int) -> str:
    if move_num <= 50:
        return "opening"
    if move_num <= 150:
        return "middlegame"
    return "endgame"


class KataGoAnalyzer:
    """Runs KataGo analysis engine in batch with per-game SHA-256 disk caching."""

    def __init__(
        self,
        katago_bin: Path | str,
        eval_model: Path | str,
        human_model: Optional[Path | str] = None,
        cache_dir: Optional[Path | str] = None,
        num_threads: int = 4,
    ) -> None:
        self.katago_bin = Path(katago_bin)
        self.eval_model = Path(eval_model)
        self.human_model = Path(human_model) if human_model else None
        self.cache_dir = Path(cache_dir) if cache_dir else None
        self.num_threads = num_threads
        if self.cache_dir:
            self.cache_dir.mkdir(parents=True, exist_ok=True)

    def _run_batch(
        self,
        queries: List[Dict[str, Any]],
        model: Path,
        max_visits: int,
        human_model: Optional[Path] = None,
    ) -> Dict[tuple[str, int], Dict[str, Any]]:
        if not queries:
            return {}
        analysis_threads = 4 if max_visits <= 2 else 2
        search_threads = 1 if max_visits <= 2 else max(1, self.num_threads // 2)
        cfg_text = (
            "logToStderr = false\n"
            "logSearchInfo = false\n"
            f"numAnalysisThreads = {analysis_threads}\n"
            f"numSearchThreadsPerAnalysisThread = {search_threads}\n"
            "nnMaxBatchSize = 16\n"
            "nnCacheSizePowerOfTwo = 18\n"
            "nnMutexPoolSizePowerOfTwo = 14\n"
            f"maxVisits = {max_visits}\n"
        )
        with tempfile.NamedTemporaryFile("w", suffix=".cfg", delete=False) as tf:
            tf.write(cfg_text)
            cfg_path = Path(tf.name)
        try:
            cmd = [str(self.katago_bin), "analysis", "-config", str(cfg_path), "-model", str(model)]
            if human_model:
                cmd += ["-human-model", str(human_model)]
            proc = subprocess.Popen(
                cmd,
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
            )
            payload = "\n".join(json.dumps(q) for q in queries) + "\n"
            out, err = proc.communicate(payload)
            results: Dict[tuple[str, int], Dict[str, Any]] = {}
            for line in out.splitlines():
                s = line.strip()
                if not s:
                    continue
                obj = json.loads(s)
                if "error" in obj:
                    continue
                results[(obj["id"], int(obj["turnNumber"]))] = obj
            if proc.returncode != 0 and not results:
                raise RuntimeError(f"KataGo failed ({proc.returncode}): {err[-800:]}")
            return results
        finally:
            cfg_path.unlink(missing_ok=True)

    def _cache_path(self, game_hash: str) -> Optional[Path]:
        if not self.cache_dir:
            return None
        return self.cache_dir / f"{game_hash}.json"

    def load_cached(self, game_hash: str) -> Optional[Dict[str, Any]]:
        p = self._cache_path(game_hash)
        if p and p.exists():
            return json.loads(p.read_text(encoding="utf-8"))
        return None

    def save_cached(self, game_hash: str, data: Dict[str, Any]) -> None:
        p = self._cache_path(game_hash)
        if p:
            p.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")

    def analyze_games(
        self,
        games: Sequence[ParsedGame],
        deep_visits: int = 30,
        blunder_threshold: float = 4.0,
        target_humansl: str = "rank_1k",
        calibration_profiles: Sequence[str] = DEFAULT_CALIBRATION_PROFILES,
    ) -> List[Dict[str, Any]]:
        """Incrementally analyze games: reuses cached JSON for already-analyzed hashes."""
        analyzed_by_hash: Dict[str, Dict[str, Any]] = {}
        uncached: List[ParsedGame] = []

        for g in games:
            cached = self.load_cached(g.game_hash)
            if cached is not None:
                analyzed_by_hash[g.game_hash] = cached
            else:
                uncached.append(g)

        if uncached:
            newly_analyzed = self._analyze_uncached(
                uncached,
                deep_visits=deep_visits,
                blunder_threshold=blunder_threshold,
                target_humansl=target_humansl,
                calibration_profiles=calibration_profiles,
            )
            for item in newly_analyzed:
                analyzed_by_hash[item["game_hash"]] = item
                self.save_cached(item["game_hash"], item)

        return [analyzed_by_hash[g.game_hash] for g in games if g.game_hash in analyzed_by_hash]

    def _analyze_uncached(
        self,
        games: Sequence[ParsedGame],
        deep_visits: int,
        blunder_threshold: float,
        target_humansl: str,
        calibration_profiles: Sequence[str],
    ) -> List[Dict[str, Any]]:
        # Pass 1: Full-game sweep at 1 visit with b18c384nbt (policy + ownership)
        sweep_queries = []
        for g in games:
            q: Dict[str, Any] = {
                "id": g.game_hash,
                "moves": [[c, m] for c, m in g.moves],
                "rules": "korean",
                "komi": g.komi,
                "boardXSize": 19,
                "boardYSize": 19,
                "analyzeTurns": list(range(0, len(g.moves) + 1)),
                "maxVisits": 1,
                "includePolicy": True,
                "includeOwnership": True,
            }
            if g.setup_stones:
                q["initialStones"] = [[c, m] for c, m in g.setup_stones]
            sweep_queries.append(q)

        # Add a tiny calibration probe (komi 0.0 empty board t0 & t1) to detect perspective sign
        probe_q = {
            "id": "__persp_probe__",
            "moves": [["B", "Q4"]],
            "rules": "korean",
            "komi": 0.0,
            "boardXSize": 19,
            "boardYSize": 19,
            "analyzeTurns": [0, 1],
            "maxVisits": 1,
        }
        sweep_res = self._run_batch(sweep_queries + [probe_q], self.eval_model, max_visits=1)
        p0 = sweep_res.get(("__persp_probe__", 0))
        p1 = sweep_res.get(("__persp_probe__", 1))
        is_cp_persp = bool(
            p0 and p1 and p0["rootInfo"]["scoreLead"] * p1["rootInfo"]["scoreLead"] < 0
        )

        def to_black_score(r: Dict[str, Any]) -> float:
            s = float(r["rootInfo"]["scoreLead"])
            if is_cp_persp and r["rootInfo"].get("currentPlayer") == "W":
                return -s
            return s

        def to_black_wr(r: Dict[str, Any]) -> float:
            w = float(r["rootInfo"]["winrate"])
            if is_cp_persp and r["rootInfo"].get("currentPlayer") == "W":
                return 1.0 - w
            return w

        per_game_moves: Dict[str, List[Dict[str, Any]]] = {}
        deep_turns: Dict[str, set[int]] = defaultdict(set)

        for g in games:
            recs: List[Dict[str, Any]] = []
            for idx, (color, gtp) in enumerate(g.moves):
                rb = sweep_res.get((g.game_hash, idx))
                ra = sweep_res.get((g.game_hash, idx + 1))
                if not rb or not ra:
                    continue
                bs_b, bs_a = to_black_score(rb), to_black_score(ra)
                bw_b, bw_a = to_black_wr(rb), to_black_wr(ra)
                ms_b = bs_b if color == "B" else -bs_b
                ms_a = bs_a if color == "B" else -bs_a
                mw_b = bw_b if color == "B" else 1.0 - bw_b
                mw_a = bw_a if color == "B" else 1.0 - bw_a
                loss = max(0.0, ms_b - ms_a)

                pol = rb.get("policy") or []
                best_pol_idx = max(range(len(pol)), key=lambda i: pol[i]) if pol else None
                best_move = _idx_to_gtp(best_pol_idx) if best_pol_idx is not None else None
                played_pol = pol[_policy_index(gtp)] if pol else 0.0

                ob = rb.get("ownership")
                oa = ra.get("ownership")
                big_own = 0
                if ob and oa:
                    sb_sign = -1.0 if (is_cp_persp and rb["rootInfo"].get("currentPlayer") == "W") else 1.0
                    sa_sign = -1.0 if (is_cp_persp and ra["rootInfo"].get("currentPlayer") == "W") else 1.0
                    big_own = sum(1 for i in range(361) if abs(oa[i] * sa_sign - ob[i] * sb_sign) >= 0.45)

                rec = {
                    "move_num": idx + 1,
                    "color": color,
                    "is_me": (color == g.my_color),
                    "gtp": gtp,
                    "phase": get_phase(idx + 1),
                    "score_before": round(ms_b, 2),
                    "score_after": round(ms_a, 2),
                    "score_loss": round(loss, 2),
                    "wr_before": round(mw_b, 4),
                    "wr_after": round(mw_a, 4),
                    "wr_loss": round(max(0.0, mw_b - mw_a), 4),
                    "best_move": best_move,
                    "played_policy": round(float(played_pol), 4),
                    "big_own_cells": big_own,
                    "best_pv": [],
                    "refutation_pv": [],
                    "target_human_move": None,
                    "deep_verified": False,
                }
                recs.append(rec)

                # Schedule deep verification on BCStone's competitive >= threshold blunders
                if rec["is_me"] and loss >= blunder_threshold and abs(ms_b) < 40.0 and gtp != "pass":
                    deep_turns[g.game_hash].add(idx)
                    deep_turns[g.game_hash].add(idx + 1)

            per_game_moves[g.game_hash] = recs

        # Pass 2: Deep 30-visit verification on top competitive blunders (cap 10/game)
        deep_queries = []
        game_map = {g.game_hash: g for g in games}
        for gh, recs in per_game_moves.items():
            cand = [
                r for r in recs
                if r["is_me"] and r["score_loss"] >= blunder_threshold and abs(r["score_before"]) < 40.0 and r["gtp"] != "pass"
            ]
            cand.sort(key=lambda r: r["score_loss"], reverse=True)
            turns = set()
            for r in cand[:8]:
                turns.add(r["move_num"] - 1)
                turns.add(r["move_num"])
            if not turns:
                continue
            g = game_map[gh]
            q = {
                "id": gh,
                "moves": [[c, m] for c, m in g.moves],
                "rules": "korean",
                "komi": g.komi,
                "boardXSize": 19,
                "boardYSize": 19,
                "analyzeTurns": sorted(turns),
                "maxVisits": deep_visits,
                "includePolicy": True,
            }
            if g.setup_stones:
                q["initialStones"] = [[c, m] for c, m in g.setup_stones]
            if self.human_model:
                q["overrideSettings"] = {"humanSLProfile": target_humansl}
            deep_queries.append(q)

        deep_res = self._run_batch(
            deep_queries, self.eval_model, max_visits=deep_visits, human_model=self.human_model
        )

        def _mi_mover_score(mi: Dict[str, Any], mover_color: str) -> float:
            s = float(mi.get("scoreLead", 0.0))
            if is_cp_persp:
                return s
            return s if mover_color == "B" else -s

        overplay_probe_queries: List[Dict[str, Any]] = []
        overplay_probe_meta: Dict[str, tuple[Dict[str, Any], str, float]] = {}

        for gh, recs in per_game_moves.items():
            g = game_map[gh]
            for r in recs:
                rb = deep_res.get((gh, r["move_num"] - 1))
                ra = deep_res.get((gh, r["move_num"]))
                if not rb or not ra:
                    continue
                bs_b, bs_a = to_black_score(rb), to_black_score(ra)
                bw_b, bw_a = to_black_wr(rb), to_black_wr(ra)
                ms_b = bs_b if r["color"] == "B" else -bs_b
                ms_a = bs_a if r["color"] == "B" else -bs_a
                mw_b = bw_b if r["color"] == "B" else 1.0 - bw_b
                mw_a = bw_a if r["color"] == "B" else 1.0 - bw_a
                mis = rb.get("moveInfos") or []
                top_mi = mis[0] if mis else {}
                ref_mi = ra["moveInfos"][0] if ra.get("moveInfos") else {}
                hpol = rb.get("humanPolicy")
                h_move = _idx_to_gtp(max(range(len(hpol)), key=lambda i: hpol[i])) if hpol else None
                best_mv = top_mi.get("move") or r["best_move"]
                best_sc = _mi_mover_score(top_mi, r["color"]) if top_mi else ms_b

                accepted: List[str] = []
                overplay_mv: Optional[str] = None
                overplay_loss: Optional[float] = None
                for mi in mis:
                    mv = mi.get("move")
                    if not mv or mv == "pass":
                        continue
                    gap = best_sc - _mi_mover_score(mi, r["color"])
                    if gap <= 1.5 and mv != r["gtp"] and mv not in accepted:
                        accepted.append(mv)
                    if gap >= 4.5 and mv != best_mv and mv != r["gtp"]:
                        if overplay_mv is None or abs(gap - 7.0) < abs((overplay_loss or 99.0) - 7.0):
                            overplay_mv = mv
                            overplay_loss = round(gap, 1)
                if best_mv and best_mv != "pass" and best_mv not in accepted:
                    accepted.insert(0, best_mv)

                r["score_before"] = round(ms_b, 2)
                r["score_after"] = round(ms_a, 2)
                r["score_loss"] = round(max(0.0, ms_b - ms_a), 2)
                r["wr_before"] = round(mw_b, 4)
                r["wr_after"] = round(mw_a, 4)
                r["wr_loss"] = round(max(0.0, mw_b - mw_a), 4)
                r["best_move"] = best_mv
                r["accepted_moves"] = accepted
                r["best_pv"] = list(top_mi.get("pv", []))[:6]
                r["refutation_pv"] = list(ref_mi.get("pv", []))[:5]
                r["target_human_move"] = h_move
                r["verified_overplay_move"] = overplay_mv
                r["verified_overplay_loss"] = overplay_loss
                r["deep_verified"] = True

                # If moveInfos didn't explore a >=4.5pt blunder candidate, queue 2 plausible policy moves for fast verification
                if overplay_mv is None and r["score_loss"] >= blunder_threshold and rb.get("policy"):
                    pol = rb["policy"]
                    ranked = sorted(
                        [(pol[i], _idx_to_gtp(i)) for i in range(361) if pol[i] > 0.0],
                        reverse=True,
                    )
                    skip = set(accepted) | {best_mv, r["gtp"], "pass"}
                    probes = [mv for _, mv in ranked[6:28] if mv not in skip][:2]
                    for pi, cand in enumerate(probes):
                        pid = f"ovp__{gh}__{r['move_num']}__{pi}"
                        pq: Dict[str, Any] = {
                            "id": pid,
                            "moves": [[c, m] for c, m in g.moves[: r["move_num"] - 1]] + [[r["color"], cand]],
                            "rules": "korean",
                            "komi": g.komi,
                            "boardXSize": 19,
                            "boardYSize": 19,
                            "analyzeTurns": [r["move_num"]],
                            "maxVisits": 10,
                        }
                        if g.setup_stones:
                            pq["initialStones"] = [[c, m] for c, m in g.setup_stones]
                        overplay_probe_queries.append(pq)
                        overplay_probe_meta[pid] = (r, cand, best_sc)

        if overplay_probe_queries:
            ovp_res = self._run_batch(overplay_probe_queries, self.eval_model, max_visits=10)
            for pid, (r, cand, best_sc) in overplay_probe_meta.items():
                if r.get("verified_overplay_move"):
                    continue
                res = ovp_res.get((pid, r["move_num"]))
                if not res:
                    continue
                bs_after = to_black_score(res)
                ms_after = bs_after if r["color"] == "B" else -bs_after
                gap = best_sc - ms_after
                if gap >= 4.5:
                    r["verified_overplay_move"] = cand
                    r["verified_overplay_loss"] = round(gap, 1)

        # Pass 3: HumanSL policy NLL per game (14 evenly spaced moves per game)
        hsl_nll_by_game: Dict[str, Dict[str, List[float]]] = {
            g.game_hash: {p: [] for p in calibration_profiles} for g in games
        }
        if self.human_model and calibration_profiles:
            hsl_queries = []
            sampled: Dict[str, List[int]] = {}
            for g in games:
                my_idx = [i for i, (c, m) in enumerate(g.moves) if c == g.my_color and m != "pass" and i >= 6]
                step = max(1, len(my_idx) // 14)
                turns = my_idx[::step][:14]
                sampled[g.game_hash] = turns
                if not turns:
                    continue
                for prof in calibration_profiles:
                    q = {
                        "id": f"{prof}__{g.game_hash}",
                        "moves": [[c, m] for c, m in g.moves],
                        "rules": "korean",
                        "komi": g.komi,
                        "boardXSize": 19,
                        "boardYSize": 19,
                        "analyzeTurns": turns,
                        "maxVisits": 1,
                        "includePolicy": True,
                        "overrideSettings": {"humanSLProfile": prof},
                    }
                    if g.setup_stones:
                        q["initialStones"] = [[c, m] for c, m in g.setup_stones]
                    hsl_queries.append(q)

            hsl_res = self._run_batch(hsl_queries, self.human_model, max_visits=1)
            for g in games:
                for prof in calibration_profiles:
                    for t in sampled[g.game_hash]:
                        res = hsl_res.get((f"{prof}__{g.game_hash}", t))
                        if not res or "policy" not in res:
                            continue
                        pidx = _policy_index(g.moves[t][1])
                        prob = max(1e-6, float(res["policy"][pidx]))
                        hsl_nll_by_game[g.game_hash][prof].append(-math.log(prob))

        output: List[Dict[str, Any]] = []
        for g in games:
            nll_means = {
                prof: round(sum(vals) / len(vals), 4)
                for prof, vals in hsl_nll_by_game[g.game_hash].items()
                if vals
            }
            output.append(
                {
                    "game_hash": g.game_hash,
                    "source_file": g.source_file,
                    "source_type": g.source_type,
                    "date": g.date,
                    "black_name": g.black_name,
                    "white_name": g.white_name,
                    "black_rank": g.black_rank,
                    "white_rank": g.white_rank,
                    "my_color": g.my_color,
                    "komi": g.komi,
                    "condition": g.condition,
                    "result_raw": g.result_raw,
                    "winner": g.winner,
                    "won": g.won,
                    "setup_stones": [list(x) for x in g.setup_stones],
                    "moves": [list(x) for x in g.moves],
                    "analyzed_moves": per_game_moves[g.game_hash],
                    "humansl_nll": nll_means,
                }
            )
        return output
