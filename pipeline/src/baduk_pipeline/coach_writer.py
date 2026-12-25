"""Strict bilingual (EN / KO) coaching note generator with optional local Ollama polish."""

from __future__ import annotations

import json
import urllib.error
import urllib.request
from typing import Dict, Optional

from .concept_classifier import board_quadrant

QUADRANT_EN = {
    "upper_left": "upper-left",
    "upper_right": "upper-right",
    "lower_left": "lower-left",
    "lower_right": "lower-right",
    "center": "center",
}

QUADRANT_KO = {
    "upper_left": "좌상귀 방면",
    "upper_right": "우상귀 방면",
    "lower_left": "좌하귀 방면",
    "lower_right": "우하귀 방면",
    "center": "중앙 방면",
}

TAXONOMY_LABELS = {
    "tactical_life_death": {
        "en": "Group Safety & Life-and-Death",
        "ko": "대마 안전 및 사활 수읽기",
    },
    "local_shape_fighting": {
        "en": "Local Shape & Fighting",
        "ko": "국지 행마 및 전투 수읽기",
    },
    "slow_local_tunnel_vision": {
        "en": "Tunnel Vision (Slow Local Play)",
        "ko": "국지전 집착 (완착)",
    },
    "endgame_leak": {
        "en": "Endgame Gote & Value",
        "ko": "끝내기 후수 및 손실",
    },
    "direction": {
        "en": "Direction of Play",
        "ko": "포석 및 대세 방향",
    },
    "premature_tenuki": {
        "en": "Premature Tenuki",
        "ko": "성급한 손빼기",
    },
}


def _try_ollama(prompt: str, url: str, model: str, timeout: float = 12.0) -> Optional[str]:
    try:
        req = urllib.request.Request(
            url,
            data=json.dumps({"model": model, "prompt": prompt, "stream": False}).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            payload = json.loads(resp.read().decode("utf-8"))
            text = (payload.get("response") or "").strip()
            return text if len(text) >= 12 else None
    except (urllib.error.URLError, TimeoutError, ValueError, OSError):
        return None


def write_ghost_coaching(
    taxonomy: str,
    best_move: str,
    played_move: str,
    score_loss: float,
    score_before: float,
    phase: str,
    use_ollama: bool = False,
    ollama_url: str = "http://localhost:11434/api/generate",
    ollama_model: str = "qwen2.5:7b",
) -> Dict[str, str]:
    """Generate authentic, strictly unmixed EN and KO coaching takeaways for a Ghost blunder."""
    q = board_quadrant(best_move)
    q_en = QUADRANT_EN[q]
    q_ko = QUADRANT_KO[q]
    pts = f"{score_loss:.1f}"

    lead_en = "While ahead, protect weak groups before grabbing side points. " if score_before > 6 else ""
    lead_ko = "유리한 국면에서는 작은 실리보다 약한 돌을 먼저 보강해야 합니다. " if score_before > 6 else ""

    templates: Dict[str, Dict[str, str]] = {
        "tactical_life_death": {
            "en": f"{lead_en}Playing {played_move} overlooked a critical group-safety vital point ({pts} pts lost). Securing {best_move} in the {q_en} settles eye shape and stops the opponent's killing cut.",
            "ko": f"{lead_ko}{played_move} 수는 대마의 생사를 가르는 급소를 놓친 실착입니다(-{pts}집). {q_ko} {best_move}에 먼저 두어 안형을 확보하고 상대의 절단 맥을 차단해야 합니다.",
        },
        "slow_local_tunnel_vision": {
            "en": f"{lead_en}Following locally at {played_move} fell into tunnel vision (-{pts} pts). Tenuki to the urgent point at {best_move} in the {q_en} takes sente and transforms the whole board.",
            "ko": f"{lead_ko}{played_move}에 국지적으로 응수한 것은 시야가 좁아진 완착입니다(-{pts}집). 손을 빼고 {q_ko}의 급소인 {best_move}로 전환해야 선수를 잡으며 판을 주도할 수 있습니다.",
        },
        "local_shape_fighting": {
            "en": f"{played_move} left heavy shape and surrendered initiative (-{pts} pts). Playing {best_move} keeps crisp shape, preserves liberties, and keeps pressure on the opponent.",
            "ko": f"{played_move} 수는 행마가 무거워 주도권을 내준 악수입니다(-{pts}집). {best_move}로 탄력 있는 행마를 두어야 수를 늘리면서 상대를 계속 압박할 수 있습니다.",
        },
        "endgame_leak": {
            "en": f"In the endgame, {played_move} fell into gote and leaked {pts} points. Claiming the sente endgame point at {best_move} in the {q_en} secures the border cleanly.",
            "ko": f"끝내기에서 {played_move} 수는 후수로 밀려 {pts}집을 손해 보았습니다. {q_ko} {best_move}의 큰 선수 끝내기를 먼저 두어 집 차이를 굳혀야 합니다.",
        },
        "direction": {
            "en": f"{played_move} played in the smaller sector (-{pts} pts). Expanding toward the open {q_en} at {best_move} follows the true direction of play and balances territory with influence.",
            "ko": f"{played_move} 수는 대세의 방향이 어긋난 작은 자리입니다(-{pts}집). 넓은 {q_ko} {best_move}로 향해야 실리와 두터움의 균형을 맞출 수 있습니다.",
        },
        "premature_tenuki": {
            "en": f"Tenuki at {played_move} left an unfinished local fight (-{pts} pts). Finishing the vital exchange at {best_move} first prevents a devastating counterattack.",
            "ko": f"{played_move}로 성급하게 손을 빼면서 국지전이 무너졌습니다(-{pts}집). 먼저 {best_move}로 국지 형태를 정리해야 상대의 반격을 막을 수 있습니다.",
        },
    }

    note = dict(templates.get(taxonomy, templates["local_shape_fighting"]))
    if use_ollama:
        en_prompt = (
            f"Write 2 concise sentences in natural English Go coaching tone (no Korean words). "
            f"Context: {note['en']}"
        )
        ko_prompt = (
            f"자연스러운 한국어 바둑 사범 어조로 2문장 이내로 작성하세요 (영어 단어 금지). "
            f"내용: {note['ko']}"
        )
        en_ai = _try_ollama(en_prompt, ollama_url, ollama_model)
        ko_ai = _try_ollama(ko_prompt, ollama_url, ollama_model)
        if en_ai:
            note["en"] = en_ai
        if ko_ai:
            note["ko"] = ko_ai
    return note


def write_stage3_explanation(
    drill_kind: str,
    best_move: str,
    current_rank_move: str,
    overplay_move: str,
    score_gap: float,
    taxonomy: str,
) -> Dict[str, str]:
    """Generate concise 2-sentence bilingual explanations for Stage 3 drills."""
    q = board_quadrant(best_move)
    q_en, q_ko = QUADRANT_EN[q], QUADRANT_KO[q]

    if drill_kind == "judgment":
        return {
            "en": f"Whole-board counting shows the position is decided by roughly {abs(score_gap):.1f} points. Accurate positional judgment prevents passive gote when behind and risky overplays when ahead.",
            "ko": f"형세판단 결과 약 {abs(score_gap):.1f}집 차이의 국면입니다. 정확한 형세판단이 바탕이 되어야 유리할 때의 무리수와 불리할 때의 완착을 모두 줄일 수 있습니다.",
        }
    if drill_kind == "endgame_value":
        return {
            "en": f"{best_move} in the {q_en} is the largest sente endgame sequence, worth roughly {score_gap:.1f} points more than {current_rank_move}. Always play sente boundary moves before gote reductions.",
            "ko": f"{q_ko} {best_move}는 약 {score_gap:.1f}집 더 큰 선수 끝내기 급소입니다. 후수 자리인 {current_rank_move}보다 선수 끝내기를 먼저 결정짓는 습관이 1급 도약의 핵심입니다.",
        }
    if taxonomy == "slow_local_tunnel_vision":
        return {
            "en": f"A typical 3k player stays glued locally at {current_rank_move}, while {overplay_move} over-forces without support. The +2 rank switch to {best_move} in the {q_en} breaks tunnel vision and seizes the biggest urgent point.",
            "ko": f"보통 3급에서는 {current_rank_move}처럼 국지전에 매달리기 쉽고, {overplay_move}는 무리수입니다. 1급 감각으로 {q_ko} {best_move}로 과감히 전환해야 대세의 주도권을 쥘 수 있습니다.",
        }
    return {
        "en": f"{best_move} in the {q_en} strikes the balanced +2 rank direction of play, gaining {score_gap:.1f} points over the slow {current_rank_move}. Avoid {overplay_move}, which leaves thin cutting points.",
        "ko": f"{q_ko} {best_move}는 완착인 {current_rank_move}보다 {score_gap:.1f}집 앞서는 1급 감각의 대세점입니다. {overplay_move}처럼 얇은 무리수를 피하고 균형 있게 판을 짜야 합니다.",
    }
