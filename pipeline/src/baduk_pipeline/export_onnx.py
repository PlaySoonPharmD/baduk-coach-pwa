"""ONNX model export & manifest helper for GitHub Actions Pages bundling.

In browser Phase 4, the PWA loads WebGPU/WASM-friendly FP16 ONNX models served same-origin
from `dist/models/` (built during GitHub Actions so large binaries never bloat git history).
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Dict

MODEL_MANIFEST_TEMPLATE: Dict[str, object] = {
    "schemaVersion": 1,
    "models": {
        "humanSL": {
            "id": "b18c384nbt-humanv0-fp16",
            "sourceUrl": "https://github.com/lightvector/KataGo/releases/download/v1.15.0/b18c384nbt-humanv0.bin.gz",
            "onnxFilename": "b18c384nbt-humanv0-fp16.onnx",
            "approxSizeMB": 58,
            "inputNames": ["bin_inputs", "global_inputs", "meta_inputs"],
            "defaultVisits": 1,
            "license": "MIT (KataGo / lightvector)",
        },
        "evalLite": {
            "id": "b10c128-eval-fp16",
            "sourceUrl": "https://media.katagotraining.org/uploaded/networks/models/kata1/kata1-b18c384nbt-s9996604416-d4316597426.bin.gz",
            "onnxFilename": "eval-lite-fp16.onnx",
            "approxSizeMB": 14,
            "inputNames": ["bin_inputs", "global_inputs"],
            "defaultVisits": 1,
            "license": "MIT (KataGo / katagotraining.org)",
        },
    },
}


def write_model_manifest(out_path: Path | str) -> Path:
    p = Path(out_path)
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(json.dumps(MODEL_MANIFEST_TEMPLATE, indent=2), encoding="utf-8")
    return p
