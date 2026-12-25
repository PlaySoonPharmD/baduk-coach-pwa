import {
  getGroup,
  indexToGtp,
  indexToXy,
  neighbors,
  oppColor,
  playMove,
  type BoardState,
} from '../go/rules';
import type { BilingualText, StoneColor, TurningPoint } from '../types';

export interface EngineMoveProposal {
  move: string;
  policyProb: number;
  scoreLead: number; // from mover perspective
  source: 'onnx-humansl' | 'tactical-fallback';
}

export interface NudgeRegion {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  clue: BilingualText;
}

/**
 * Sample a human-like move from a 362-dim KataGo HumanSL policy vector (1-visit temperature sampling)
 * with pass-gating so weak/mid-kyu HumanSL profiles never pass prematurely.
 */
export function sampleHumanPolicyMove(
  state: BoardState,
  policyLogits: Float32Array | number[],
  temperature = 1.0,
  allowPass = false,
): { move: string; prob: number } {
  const legal: Array<{ idx: number; logit: number }> = [];
  let maxLogit = -Infinity;

  for (let i = 0; i < 361; i++) {
    if (state.grid[i] !== null || state.koPoint === i) continue;
    const res = playMove(state, indexToGtp(i));
    if (!res.ok) continue;
    const val = policyLogits[i] ?? -10;
    legal.push({ idx: i, logit: val });
    if (val > maxLogit) maxLogit = val;
  }

  if (allowPass && policyLogits.length > 361) {
    const pVal = policyLogits[361];
    legal.push({ idx: 361, logit: pVal });
    if (pVal > maxLogit) maxLogit = pVal;
  }

  if (legal.length === 0) return { move: 'pass', prob: 1.0 };

  const invT = 1.0 / Math.max(0.15, temperature);
  let sum = 0;
  const weights = legal.map((item) => {
    const w = Math.exp((item.logit - maxLogit) * invT);
    sum += w;
    return w;
  });

  // Top-p nucleus sampling (p = 0.88) avoids bizarre 0.1% random tail blunders while preserving human feel
  const indexed = legal
    .map((item, i) => ({ idx: item.idx, prob: weights[i] / sum }))
    .sort((a, b) => b.prob - a.prob);

  const kept: typeof indexed = [];
  let acc = 0;
  for (const item of indexed) {
    kept.push(item);
    acc += item.prob;
    if (acc >= 0.88 && kept.length >= 2) break;
  }

  let r = Math.random() * acc;
  for (const item of kept) {
    r -= item.prob;
    if (r <= 0) {
      return { move: item.idx === 361 ? 'pass' : indexToGtp(item.idx), prob: item.prob };
    }
  }
  const top = kept[0];
  return { move: top.idx === 361 ? 'pass' : indexToGtp(top.idx), prob: top.prob };
}

/**
 * Fast zero-download tactical Go heuristic (used immediately before ONNX weights are downloaded,
 * and as a pass/sanity guard). Evaluates captures, atari defense, corner/side development, and shape.
 */
export function selectTacticalFallbackMove(
  state: BoardState,
  difficultyOffset = 0,
): EngineMoveProposal {
  const me = state.toPlay;
  const opp = oppColor(me);
  const moveNum = state.moveHistory.length;

  // Pass cleanly if very late and almost no meaningful intersections remain
  const emptyCount = state.grid.filter((c) => c === null).length;
  if (moveNum >= 240 && emptyCount < 42) {
    return { move: 'pass', policyProb: 0.7, scoreLead: 0, source: 'tactical-fallback' };
  }

  const scored: Array<{ idx: number; score: number }> = [];
  const lastXy = state.lastMove !== null && state.lastMove >= 0 ? indexToXy(state.lastMove) : null;

  for (let i = 0; i < 361; i++) {
    if (state.grid[i] !== null || state.koPoint === i) continue;
    const res = playMove(state, indexToGtp(i));
    if (!res.ok || !res.next) continue;

    const [x, y] = indexToXy(i);
    const lineX = Math.min(x, 18 - x) + 1;
    const lineY = Math.min(y, 18 - y) + 1;
    const minLine = Math.min(lineX, lineY);
    let score = 0;

    // 1. Capturing enemy stones is top priority
    if ((res.capturedCount ?? 0) > 0) {
      score += 40 + (res.capturedCount ?? 0) * 18;
    }

    // 2. Saving own groups in atari (1 liberty) or attacking enemy groups in atari/2 liberties
    const nextGrp = getGroup(res.next.grid, i);
    for (const n of neighbors(i)) {
      if (state.grid[n] === me) {
        const prevGrp = getGroup(state.grid, n);
        if (prevGrp.liberties.size === 1 && nextGrp.liberties.size >= 2) {
          score += 34 + prevGrp.stones.length * 10;
        } else if (prevGrp.liberties.size === 2 && nextGrp.liberties.size >= 3) {
          score += 12;
        }
      } else if (state.grid[n] === opp) {
        const oppPrev = getGroup(state.grid, n);
        if (oppPrev.liberties.size === 2) score += 18 + oppPrev.stones.length * 3;
        else if (oppPrev.liberties.size === 3) score += 8;
      }
    }

    // Penalize self-atari unless capturing
    if (nextGrp.liberties.size === 1 && (res.capturedCount ?? 0) === 0) {
      score -= 35;
    }
    // Avoid filling own true eye
    const allOwnNeighbors = neighbors(i).every((n) => state.grid[n] === me);
    if (allOwnNeighbors) score -= 50;

    // 3. Opening star/komoku/enclosure & side preference (moves 0..40)
    if (moveNum < 36) {
      const isCornerPoint =
        (lineX === 3 || lineX === 4) && (lineY === 3 || lineY === 4);
      const isApproach =
        ((lineX === 3 || lineX === 4) && (lineY === 5 || lineY === 6)) ||
        ((lineY === 3 || lineY === 4) && (lineX === 5 || lineX === 6));
      const isSideStar = (minLine === 3 || minLine === 4) && (x === 9 || y === 9);
      if (isCornerPoint) score += 22;
      else if (isApproach) score += 15;
      else if (isSideStar) score += 12;
      else if (minLine === 3 || minLine === 4) score += 7;
      else if (minLine === 1) score -= 18;
    } else {
      // Middle/endgame: value proximity to active fight AND 3rd/4th-line territorial border
      if (lastXy) {
        const d = Math.abs(x - lastXy[0]) + Math.abs(y - lastXy[1]);
        if (d >= 1 && d <= 3) score += 13;
        else if (d <= 6) score += 7;
      }
      if (minLine === 2 || minLine === 3 || minLine === 4) score += 4;
      if (minLine === 1 && moveNum < 140) score -= 10;
    }

    // Slight controlled noise scaled inversely with difficultyOffset
    const noiseScale = Math.max(1.5, 5.5 - difficultyOffset * 1.4);
    score += Math.random() * noiseScale;
    scored.push({ idx: i, score });
  }

  if (scored.length === 0) {
    return { move: 'pass', policyProb: 1.0, scoreLead: 0, source: 'tactical-fallback' };
  }
  scored.sort((a, b) => b.score - a.score);
  const pick = scored[0];
  return {
    move: indexToGtp(pick.idx),
    policyProb: 0.42,
    scoreLead: 0,
    source: 'tactical-fallback',
  };
}

/** Build a 4x4 Sensei Nudge highlight box around a recommended move without spoiling the exact intersection. */
export function buildSenseiNudge(state: BoardState, bestGtp: string): NudgeRegion {
  const bestIdx = bestGtp === 'pass' ? 180 : (() => {
    const col = 'ABCDEFGHJKLMNOPQRST'.indexOf(bestGtp[0]);
    const row = 19 - parseInt(bestGtp.slice(1), 10);
    return row * 19 + col;
  })();
  const [bx, by] = indexToXy(bestIdx);
  // Offset the 4x4 box slightly randomly so the best move isn't always dead-center
  const ox = Math.max(0, Math.min(15, bx - 1 - Math.floor(Math.random() * 2)));
  const oy = Math.max(0, Math.min(15, by - 1 - Math.floor(Math.random() * 2)));

  const moveNum = state.moveHistory.length;
  const nearOpp = neighbors(bestIdx).some((n) => state.grid[n] === oppColor(state.toPlay));
  const nearMe = neighbors(bestIdx).some((n) => state.grid[n] === state.toPlay);

  let clue: BilingualText;
  if (moveNum < 45) {
    clue = {
      en: 'Look inside this 4×4 zone for the urgent opening direction — settle corners or claim the open side first.',
      ko: '강조된 4×4 구역에서 포석의 대세를 확인하세요 — 귀 안정이나 넓은 변의 큰 자리를 먼저 점령할 차례입니다.',
    };
  } else if (nearOpp && nearMe) {
    clue = {
      en: 'Key tactical contact point inside this 4×4 area! Read liberties and eye shape before answering passively.',
      ko: '강조된 4×4 구역 안에 승부처 접촉 급소가 있습니다! 수와 안형을 먼저 수읽기해 보세요.',
    };
  } else if (moveNum > 140) {
    clue = {
      en: 'Largest sente endgame boundary sits in this 4×4 sector — check if your group also needs one clean eye.',
      ko: '이 4×4 구역에 가장 큰 선수 끝내기 급소가 있습니다 — 대마 안전과 함께 확인해 보세요.',
    };
  } else {
    clue = {
      en: 'Break local tunnel vision! The strongest +2 rank move switches to this 4×4 zone for whole-board initiative.',
      ko: '국지전에서 시야를 넓히세요! +2급 감각의 한 수는 이 4×4 구역의 급소로 전환해 선수를 잡습니다.',
    };
  }

  return { minX: ox, maxX: ox + 3, minY: oy, maxY: oy + 3, clue };
}

/** Estimate likely dead stones on the board (used to pre-populate Scoring Modal). */
export function estimateDeadStones(state: BoardState): Set<number> {
  const dead = new Set<number>();
  const visited = new Set<number>();
  for (let i = 0; i < 361; i++) {
    if (!state.grid[i] || visited.has(i)) continue;
    const grp = getGroup(state.grid, i);
    for (const s of grp.stones) visited.add(s);
    // Tiny isolated groups with only 1 liberty at scoring time are typically dead
    if (grp.stones.length <= 3 && grp.liberties.size <= 1) {
      for (const s of grp.stones) dead.add(s);
    }
  }
  return dead;
}

/** Extract Top 3 Turning Points from a finished match using fast positional/tactical swing scan. */
export function computePostGameTurningPoints(
  moves: Array<[StoneColor, string]>,
  playerColor: StoneColor,
): TurningPoint[] {
  const swings: TurningPoint[] = [];
  let state: BoardState = {
    grid: new Array(361).fill(null),
    toPlay: 'B',
    captures: { B: 0, W: 0 },
    koPoint: null,
    lastMove: null,
    moveHistory: [],
    consecutivePasses: 0,
  };

  for (let i = 0; i < moves.length; i++) {
    const [color, gtp] = moves[i];
    if (color === playerColor && gtp !== 'pass' && i >= 12) {
      const rec = selectTacticalFallbackMove(state, 2);
      const playedRes = playMove(state, gtp, color);
      if (playedRes.ok && playedRes.next && rec.move !== 'pass' && rec.move !== gtp) {
        // Measure tactical swing: missed capture/atari or self-atari
        const playedIdx = playedRes.next.lastMove!;
        const ownAfter = getGroup(playedRes.next.grid, playedIdx);
        const recRes = playMove(state, rec.move, color);
        let swing = 0;
        if ((recRes.capturedCount ?? 0) > (playedRes.capturedCount ?? 0)) {
          swing += 6.5 + (recRes.capturedCount ?? 0) * 2.5;
        }
        if (ownAfter.liberties.size === 1) {
          swing += 8.0;
        }
        // Check if player ignored an enemy atari on an adjacent group
        const prevAtari = state.grid.some((c, idx) => c === color && getGroup(state.grid, idx).liberties.size === 1);
        const postAtari = playedRes.next.grid.some((c, idx) => c === color && getGroup(playedRes.next!.grid, idx).liberties.size === 1);
        if (prevAtari && postAtari) swing += 9.5;

        if (swing >= 5.0) {
          swings.push({
            moveNum: i + 1,
            color,
            played: gtp,
            bestMove: rec.move,
            scoreSwing: Number(swing.toFixed(1)),
            variation: [rec.move],
            note: {
              en: `Move ${i + 1}: ${gtp} missed a critical tactical point at ${rec.move} (~${swing.toFixed(1)} pt swing). Check group liberties before switching away.`,
              ko: `${i + 1}수: ${gtp} 대신 ${rec.move} 급소가 승부처였습니다 (약 ${swing.toFixed(1)}집 변동). 손을 빼기 전 돌의 수와 연결을 먼저 확인하세요.`,
            },
          });
        }
      }
    }
    const nextRes = playMove(state, gtp, color);
    if (nextRes.ok && nextRes.next) state = nextRes.next;
  }

  swings.sort((a, b) => b.scoreSwing - a.scoreSwing);
  return swings.slice(0, 3);
}
