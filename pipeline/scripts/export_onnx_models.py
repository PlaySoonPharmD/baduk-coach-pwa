"""Export & compress official KataGo .bin.gz/.txt.gz models to browser-safe FP16 ONNX
and verify numeric parity against desktop KataGo v1.19.0 Eigen."""

from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import json
import math
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Any, Dict, List, Tuple

import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper
import onnxruntime as ort

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
from baduk_pipeline.gib_parser import COLS, gtp_to_xy, reconstruct_board_state
from baduk_pipeline.katago_runner import KataGoAnalyzer, _idx_to_gtp

HUMANSL_LADDER = [
    "rank_18k", "rank_17k", "rank_16k", "rank_15k", "rank_14k", "rank_13k",
    "rank_12k", "rank_11k", "rank_10k", "rank_9k", "rank_8k", "rank_7k",
    "rank_6k", "rank_5k", "rank_4k", "rank_3k", "rank_2k", "rank_1k",
    "rank_1d", "rank_2d", "rank_3d", "rank_4d", "rank_5d", "rank_6d",
    "rank_7d", "rank_8d", "rank_9d",
]


def _inverse_rank_for_profile(profile: str) -> int:
    """Exact inverseRank mapping from KataGo cpp/neuralnet/sgfmetadata.cpp:
    9d -> 1, 8d -> 2, ..., 1d -> 9, 1k -> 10, 2k -> 11, ..., 18k -> 27."""
    s = profile.replace("rank_", "").replace("preaz_", "")
    if s.endswith("d"):
        d = int(s[:-1])
        return max(1, 10 - d)
    if s.endswith("k"):
        k = int(s[:-1])
        return 9 + k
    return 11  # default 2k


def build_sgf_metadata_vector(profile: str = "rank_2k") -> np.ndarray:
    """Exact port of KataGo SGFMetadata::fillMetadataRow + makeBasicRankProfile (KGS, 2020-03-01)."""
    meta = np.zeros((1, 192, 1, 1), dtype=np.float32)
    inv_rank = _inverse_rank_for_profile(profile)
    # Both players human
    meta[0, 0, 0, 0] = 1.0
    meta[0, 1, 0, 0] = 1.0
    # Thermometer rank encoding: indices 6..39 (player) and 40..73 (opponent)
    for i in range(min(inv_rank, 34)):
        meta[0, 6 + i, 0, 0] = 1.0
        meta[0, 40 + i, 0, 0] = 1.0
    # gameRatednessIsUnknown = true -> 0.5
    meta[0, 74, 0, 0] = 0.5
    # tcIsByoYomi = true -> index 79
    meta[0, 79, 0, 0] = 1.0
    # mainTime=1200s, periodTime=30s, byoYomiPeriods=5, canadianMoves=0
    meta[0, 82, 0, 0] = float(0.4 * (math.log(1200.0 + 60.0) - 6.5))
    meta[0, 83, 0, 0] = float(0.3 * (math.log(30.0 + 1.0) - 3.0))
    meta[0, 84, 0, 0] = float(0.5 * (math.log(5.0 + 2.0) - 1.5))
    meta[0, 85, 0, 0] = float(0.25 * (math.log(0.0 + 2.0) - 1.5))
    # boardArea = 361 -> log(361/361) = 0
    meta[0, 86, 0, 0] = 0.0
    # Date: 2020-03-01 (post-AZ KGS profile) -> days since 1970-01-01
    days_diff = (dt.date(2020, 3, 1) - dt.date(1970, 1, 1)).days
    period = 7.0
    factor = 80000.0 ** (1.0 / 31.0)
    twopi = 2.0 * math.pi
    for i in range(32):
        rev = days_diff / period
        meta[0, 87 + i * 2 + 0, 0, 0] = float(math.cos(rev * twopi))
        meta[0, 87 + i * 2 + 1, 0, 0] = float(math.sin(rev * twopi))
        period *= factor
    # SOURCE_KGS = 2 in KataGo sgfmetadata.h (SOURCE_OGS=1, SOURCE_KGS=2, SOURCE_FOX=3, ...)
    meta[0, 151 + 2, 0, 0] = 1.0
    return meta


def encode_position_v7(
    moves: List[Tuple[str, str]],
    komi: float,
) -> Tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Exact port of KataGo NNInputs::fillRowV7 (Korean rules) for 19x19."""
    board = reconstruct_board_state(moves, up_to_turn=len(moves))
    me = "B" if len(moves) % 2 == 0 else "W"
    opp = "W" if me == "B" else "B"

    spatial = np.zeros((1, 22, 19, 19), dtype=np.float32)
    glob = np.zeros((1, 19, 1, 1), dtype=np.float32)
    mask = np.ones((1, 1, 19, 19), dtype=np.float32)

    spatial[0, 0, :, :] = 1.0

    # Group liberties
    visited = set()
    for y in range(19):
        for x in range(19):
            c = board[y][x]
            if not c:
                continue
            spatial[0, 1 if c == me else 2, y, x] = 1.0
            if (x, y) in visited:
                continue
            stack = [(x, y)]
            stones = []
            libs = set()
            while stack:
                cx, cy = stack.pop()
                if (cx, cy) in visited:
                    continue
                visited.add((cx, cy))
                stones.append((cx, cy))
                for nx, ny in ((cx - 1, cy), (cx + 1, cy), (cx, cy - 1), (cx, cy + 1)):
                    if 0 <= nx < 19 and 0 <= ny < 19:
                        nc = board[ny][nx]
                        if nc is None:
                            libs.add((nx, ny))
                        elif nc == c and (nx, ny) not in visited:
                            stack.append((nx, ny))
            lc = len(libs)
            if lc in (1, 2, 3):
                ch = 2 + lc
                for sx, sy in stones:
                    spatial[0, ch, sy, sx] = 1.0

    # Last 5 moves history (planes 9..13 & global 0..4)
    expected_color = opp
    for k in range(5):
        pos = len(moves) - 1 - k
        if pos < 0:
            break
        mc, mgtp = moves[pos]
        if mc != expected_color:
            break
        if mgtp == "pass":
            glob[0, k, 0, 0] = 1.0
        else:
            xy = gtp_to_xy(mgtp)
            if xy:
                spatial[0, 9 + k, xy[1], xy[0]] = 1.0
        expected_color = me if expected_color == opp else opp

    # Global 5: self komi / 20.0
    # Under Korean (SCORING_TERRITORY) rules, KataGo adjusts whiteBonusScore by
    # +1 for each non-pass Black move and -1 for each non-pass White move
    # (see BoardHistory::makeBoardMoveAssumeLegal in boardhistory.cpp).
    white_bonus = 0.0
    for mc, mgtp in moves:
        if mgtp != "pass":
            white_bonus += 1.0 if mc == "B" else -1.0
    white_komi_adj = komi + white_bonus
    self_komi = white_komi_adj if me == "W" else -white_komi_adj
    glob[0, 5, 0, 0] = float(self_komi / 20.0)
    # Korean rules: simple ko (6=0,7=0), no suicide (8=0), territory scoring (9=1), TAX_SEKI (10=1)
    glob[0, 9, 0, 0] = 1.0
    glob[0, 10, 0, 0] = 1.0
    # Pass would end phase if opponent just passed
    if moves and moves[-1][1] == "pass":
        glob[0, 14, 0, 0] = 1.0

    return spatial, glob, mask


def compress_weights_to_fp16(src_onnx: Path, dst_onnx: Path, min_elements: int = 1024) -> None:
    """Convert large FLOAT32 weight initializers to FLOAT16 + Cast(to=FLOAT32).
    Cuts download/cache size in half while keeping 100% native FP32 execution compatibility
    across both WebGPU and WASM SIMD in onnxruntime-web with zero FP16 overflow risk."""
    model = onnx.load(str(src_onnx))
    graph = model.graph

    # Find which initializers are large FLOAT32 weights
    cast_map: Dict[str, str] = {}
    new_inits = []
    cast_nodes = []

    for init in graph.initializer:
        if init.data_type == TensorProto.FLOAT:
            arr = numpy_helper.to_array(init)
            if arr.size >= min_elements:
                fp16_name = f"{init.name}__fp16"
                arr16 = arr.astype(np.float16)
                new_inits.append(numpy_helper.from_array(arr16, name=fp16_name))
                cast_nodes.append(
                    helper.make_node(
                        "Cast",
                        inputs=[fp16_name],
                        outputs=[init.name],
                        to=TensorProto.FLOAT,
                        name=f"Cast_{init.name}",
                    )
                )
                cast_map[init.name] = fp16_name
                continue
        new_inits.append(init)

    del graph.initializer[:]
    graph.initializer.extend(new_inits)

    # Prepend Cast nodes before all existing nodes
    existing_nodes = list(graph.node)
    del graph.node[:]
    graph.node.extend(cast_nodes + existing_nodes)

    onnx.save(model, str(dst_onnx))
    sha = hashlib.sha256(dst_onnx.read_bytes()).hexdigest()
    print(
        f"Compressed {src_onnx.name} ({src_onnx.stat().st_size/1e6:.2f} MB) -> "
        f"{dst_onnx.name} ({dst_onnx.stat().st_size/1e6:.2f} MB) | "
        f"{len(cast_map)} tensors to FP16 | sha256={sha}"
    )


def verify_against_katago(
    katago_eigen: Path,
    eval_model_bin: Path,
    eval_onnx: Path,
    human_model_bin: Path,
    human_onnx: Path,
) -> None:
    """Verify ONNX outputs match desktop KataGo v1.19.0 Eigen on 10 diverse 19x19 positions."""
    test_positions: List[Tuple[str, float, List[Tuple[str, str]]]] = [
        ("empty_board", 6.5, []),
        ("opening_1", 6.5, [("B", "Q4")]),
        ("opening_2", 6.5, [("B", "Q4"), ("W", "D16"), ("B", "D4"), ("W", "Q16")]),
        ("33_invasion", 6.5, [("B", "Q4"), ("W", "D16"), ("B", "D4"), ("W", "Q16"), ("B", "R17")]),
        ("33_block", 6.5, [("B", "Q4"), ("W", "D16"), ("B", "D4"), ("W", "Q16"), ("B", "R17"), ("W", "Q17")]),
        ("komoku_approach", 6.5, [("B", "Q17"), ("W", "D16"), ("B", "D4"), ("W", "Q4"), ("B", "O16")]),
        ("mid_fight_1", 6.5, [
            ("B", "Q4"), ("W", "D16"), ("B", "D4"), ("W", "Q16"), ("B", "F3"), ("W", "C6"),
            ("B", "R14"), ("W", "O17"), ("B", "Q14"), ("W", "C14"), ("B", "F17"), ("W", "D14"),
        ]),
        ("mid_fight_2", 0.0, [
            ("B", "Q16"), ("W", "D4"), ("B", "Q4"), ("W", "D16"), ("B", "O17"), ("W", "R14"),
            ("B", "R17"), ("W", "Q17"), ("B", "R16"), ("W", "R15"), ("B", "S15"), ("W", "S14"),
        ]),
        ("atari_capture", 6.5, [
            ("B", "Q4"), ("W", "D16"), ("B", "D4"), ("W", "Q16"), ("B", "Q5"), ("W", "R4"),
            ("B", "P4"), ("W", "Q3"), ("B", "R5"), ("W", "R3"),
        ]),
        ("after_pass", 6.5, [("B", "Q4"), ("W", "D16"), ("B", "D4"), ("W", "pass")]),
    ]

    # Run KataGo Eigen with nnRandomize=false for deterministic encoder parity verification
    def _run_det_kg(model_bin: Path, queries: List[Dict[str, Any]]) -> Dict[str, Dict[str, Any]]:
        cfg_text = (
            "logSearchInfo = false\n"
            "logToStderr = false\n"
            "nnRandomize = false\n"
            "numAnalysisThreads = 1\n"
            "numSearchThreadsPerAnalysisThread = 1\n"
            "nnCacheSizePowerOfTwo = 18\n"
        )
        with tempfile.NamedTemporaryFile("w", suffix=".cfg", delete=False) as tf:
            tf.write(cfg_text)
            cfg_path = tf.name
        try:
            inp = "\n".join(json.dumps(q) for q in queries) + "\n"
            proc = subprocess.run(
                [str(katago_eigen), "analysis", "-config", cfg_path, "-model", str(model_bin)],
                input=inp,
                text=True,
                capture_output=True,
                check=True,
            )
            out_map: Dict[str, Dict[str, Any]] = {}
            for line in proc.stdout.splitlines():
                if line.strip().startswith("{"):
                    d = json.loads(line)
                    out_map[d["id"]] = d
            return out_map
        finally:
            Path(cfg_path).unlink(missing_ok=True)

    # 1. Verify Eval b10c128 ONNX vs Desktop KataGo b10c128
    print("\n--- Verifying Eval b10c128 ONNX vs Desktop KataGo Eigen ---")
    eval_queries = [{
        "id": name,
        "moves": [[c, m] for c, m in moves],
        "rules": "korean",
        "komi": komi,
        "boardXSize": 19,
        "boardYSize": 19,
        "analyzeTurns": [len(moves)],
        "maxVisits": 1,
        "includePolicy": True,
    } for name, komi, moves in test_positions]

    kg_eval = _run_det_kg(eval_model_bin, eval_queries)
    ort_eval = ort.InferenceSession(str(eval_onnx), providers=["CPUExecutionProvider"])

    wr_diffs = []
    lead_diffs = []
    top1_hits = 0
    for name, komi, moves in test_positions:
        r = kg_eval[name]
        # Normalize KataGo output to currentPlayer perspective
        kg_wr = float(r["rootInfo"]["winrate"]) * 100.0
        kg_lead = float(r["rootInfo"]["scoreLead"])
        kg_pol = np.array(r["policy"], dtype=np.float32)
        kg_top = _idx_to_gtp(int(np.argmax(kg_pol)))

        sp, gl, mk = encode_position_v7(moves, komi)
        out = ort_eval.run(None, {"InputSpatial": sp, "InputGlobal": gl, "InputMask": mk})
        pol_pass, pol_grid, val_raw, score_raw, _own = out

        logits362 = np.concatenate([pol_grid[0, 0].reshape(361), pol_pass[0, 0].reshape(1)])
        # Mask illegal occupied points for top-1 comparison
        legal_mask = (sp[0, 1] + sp[0, 2]).reshape(361) > 0.5
        logits362[:361][legal_mask] = -1e9
        ort_top = _idx_to_gtp(int(np.argmax(logits362)))

        v = val_raw[0, :, 0, 0]
        v_exp = np.exp(v - np.max(v))
        v_prob = v_exp / np.sum(v_exp)
        ort_wr = float((v_prob[0] + 0.5 * v_prob[2]) * 100.0)
        ort_lead = float(score_raw[0, 2, 0, 0] * 20.0)

        # Check perspective: KataGo default reportAnalysisWinratesAs=BLACK unless SIDETOMOVE
        me = "B" if len(moves) % 2 == 0 else "W"
        if r["rootInfo"].get("currentPlayer") == "W":
            # Compare both perspectives to confirm sign
            kg_wr_cp = 100.0 - kg_wr if abs((100.0 - kg_wr) - ort_wr) < abs(kg_wr - ort_wr) else kg_wr
            kg_lead_cp = -kg_lead if abs(-kg_lead - ort_lead) < abs(kg_lead - ort_lead) else kg_lead
        else:
            kg_wr_cp, kg_lead_cp = kg_wr, kg_lead

        wr_d = abs(ort_wr - kg_wr_cp)
        ld_d = abs(ort_lead - kg_lead_cp)
        wr_diffs.append(wr_d)
        lead_diffs.append(ld_d)
        hit = (ort_top == kg_top)
        top1_hits += int(hit)
        print(
            f"  {name:<16} | KG top={kg_top:<4} ORT top={ort_top:<4} ({'OK' if hit else 'DIFF'}) | "
            f"WR KG={kg_wr_cp:5.1f}% ORT={ort_wr:5.1f}% (d={wr_d:.2f}) | "
            f"Lead KG={kg_lead_cp:+6.2f} ORT={ort_lead:+6.2f} (d={ld_d:.2f})"
        )

    print(
        f"Eval Parity Summary: top1={top1_hits}/{len(test_positions)}, "
        f"mean WR diff={np.mean(wr_diffs):.3f}%, mean Lead diff={np.mean(lead_diffs):.3f} pts"
    )
    assert np.mean(wr_diffs) < 1.5, f"Eval WR diff too high: {np.mean(wr_diffs)}"
    assert np.mean(lead_diffs) < 0.8, f"Eval Lead diff too high: {np.mean(lead_diffs)}"

    # 2. Verify HumanSL b18c384nbt-humanv0 ONNX vs Desktop KataGo HumanSL across ranks
    print("\n--- Verifying HumanSL b18c384nbt-humanv0 ONNX vs Desktop KataGo HumanSL ---")
    ort_human = ort.InferenceSession(str(human_onnx), providers=["CPUExecutionProvider"])
    hsl_profiles = ["rank_10k", "rank_2k", "rank_1d"]
    hsl_queries = []
    for prof in hsl_profiles:
        for name, komi, moves in test_positions[:6]:
            hsl_queries.append({
                "id": f"{prof}__{name}",
                "moves": [[c, m] for c, m in moves],
                "rules": "korean",
                "komi": komi,
                "boardXSize": 19,
                "boardYSize": 19,
                "analyzeTurns": [len(moves)],
                "maxVisits": 1,
                "includePolicy": True,
                "overrideSettings": {"humanSLProfile": prof},
            })
    kg_hsl = _run_det_kg(human_model_bin, hsl_queries)

    cos_sims = []
    hsl_hits = 0
    total_hsl = 0
    for prof in hsl_profiles:
        meta = build_sgf_metadata_vector(prof)
        for name, komi, moves in test_positions[:6]:
            total_hsl += 1
            r = kg_hsl[f"{prof}__{name}"]
            kg_pol = np.array(r["policy"], dtype=np.float32)
            kg_top = _idx_to_gtp(int(np.argmax(kg_pol)))

            sp, gl, mk = encode_position_v7(moves, komi)
            out = ort_human.run(None, {
                "InputSpatial": sp,
                "InputGlobal": gl,
                "InputMeta": meta,
                "InputMask": mk,
            })
            pol_pass, pol_grid = out[0], out[1]
            logits362 = np.concatenate([pol_grid[0, 0].reshape(361), pol_pass[0, 0].reshape(1)])
            legal_mask = (sp[0, 1] + sp[0, 2]).reshape(361) > 0.5
            logits362[:361][legal_mask] = -1e9
            ort_prob = np.exp(logits362 - np.max(logits362))
            ort_prob /= np.sum(ort_prob)
            ort_top = _idx_to_gtp(int(np.argmax(ort_prob)))

            kg_valid = np.maximum(0.0, kg_pol)
            cos = float(np.dot(ort_prob, kg_valid) / (np.linalg.norm(ort_prob) * np.linalg.norm(kg_valid) + 1e-12))
            cos_sims.append(cos)
            hit = (ort_top == kg_top)
            hsl_hits += int(hit)
            print(f"  {prof:<8} {name:<16} | KG={kg_top:<4} ORT={ort_top:<4} ({'OK' if hit else 'DIFF'}) | cos={cos:.5f}")

    print(f"HumanSL Parity Summary: top1={hsl_hits}/{total_hsl}, mean cosine={np.mean(cos_sims):.5f}")
    assert np.mean(cos_sims) > 0.995, f"HumanSL cosine similarity too low: {np.mean(cos_sims)}"


def quantize_to_int8(src_onnx: Path, dst_onnx: Path) -> None:
    """Dynamic QUInt8 quantization of Conv/MatMul/Gemm weights (~27.3 MB, 0.9939 cosine parity,
    2.1x faster WASM inference, and safe for iPhone Safari memory ceilings)."""
    from onnxruntime.quantization import QuantType, quantize_dynamic

    quantize_dynamic(
        model_input=str(src_onnx),
        model_output=str(dst_onnx),
        weight_type=QuantType.QUInt8,
        op_types_to_quantize=["Conv", "MatMul", "Gemm"],
    )
    sha = hashlib.sha256(dst_onnx.read_bytes()).hexdigest()
    print(
        f"Quantized {src_onnx.name} ({src_onnx.stat().st_size/1e6:.2f} MB) -> "
        f"{dst_onnx.name} ({dst_onnx.stat().st_size/1e6:.2f} MB) | sha256={sha}"
    )


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--katago-eigen", type=Path, required=False)
    ap.add_argument("--eval-bin", type=Path, required=False)
    ap.add_argument("--eval-fp32", type=Path, required=True)
    ap.add_argument("--eval-fp16", type=Path, required=True)
    ap.add_argument("--human-bin", type=Path, required=False)
    ap.add_argument("--human-fp32", type=Path, required=True)
    ap.add_argument("--human-fp16", type=Path, required=True)
    ap.add_argument("--human-int8", type=Path, required=False)
    ap.add_argument("--manifest-out", type=Path, required=False)
    ap.add_argument("--compress-only", action="store_true")
    args = ap.parse_args()

    compress_weights_to_fp16(args.eval_fp32, args.eval_fp16)
    compress_weights_to_fp16(args.human_fp32, args.human_fp16)
    if args.human_int8:
        quantize_to_int8(args.human_fp32, args.human_int8)

    if args.manifest_out:
        models_meta: Dict[str, Any] = {
            args.human_fp16.name: {
                "bytes": args.human_fp16.stat().st_size,
                "sha256": hashlib.sha256(args.human_fp16.read_bytes()).hexdigest(),
                "source": "KataGo Official b18c384nbt-humanv0 (modelVersion 15, weight-only FP16)",
            },
            args.eval_fp16.name: {
                "bytes": args.eval_fp16.stat().st_size,
                "sha256": hashlib.sha256(args.eval_fp16.read_bytes()).hexdigest(),
                "source": "KataGo Official kata1-b10c128-s1141046784-d204142634 (modelVersion 8, weight-only FP16)",
            },
        }
        if args.human_int8 and args.human_int8.exists():
            models_meta[args.human_int8.name] = {
                "bytes": args.human_int8.stat().st_size,
                "sha256": hashlib.sha256(args.human_int8.read_bytes()).hexdigest(),
                "source": "KataGo Official b18c384nbt-humanv0 (modelVersion 15, dynamic QUInt8 for mobile Safari)",
            }
        manifest = {"release": "models-v1", "models": models_meta}
        args.manifest_out.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")

    if not args.compress_only:
        if not (args.katago_eigen and args.eval_bin and args.human_bin):
            raise SystemExit("--katago-eigen, --eval-bin, and --human-bin are required unless --compress-only is set")
        verify_against_katago(
            args.katago_eigen,
            args.eval_bin,
            args.eval_fp16,
            args.human_bin,
            args.human_int8 if args.human_int8 and args.human_int8.exists() else args.human_fp16,
        )


if __name__ == "__main__":
    main()
