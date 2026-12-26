import {
  BOARD_SIZE,
  getGroup,
  gtpToIndex,
  indexToGtp,
  neighbors,
  oppColor,
  playMove,
  type BoardState,
} from '../go/rules';
import type { StoneColor } from '../types';

export const SPATIAL_CHANNELS = 22;
export const GLOBAL_FEATURES = 19;
export const HUMANSL_META_DIM = 192;

export const HUMANSL_LADDER = [
  'rank_18k', 'rank_17k', 'rank_16k', 'rank_15k', 'rank_14k', 'rank_13k',
  'rank_12k', 'rank_11k', 'rank_10k', 'rank_9k', 'rank_8k', 'rank_7k',
  'rank_6k', 'rank_5k', 'rank_4k', 'rank_3k', 'rank_2k', 'rank_1k',
  'rank_1d', 'rank_2d', 'rank_3d', 'rank_4d', 'rank_5d', 'rank_6d',
  'rank_7d', 'rank_8d', 'rank_9d',
] as const;

export function offsetHumanSLProfile(base: string, offset: number): string {
  const idx = HUMANSL_LADDER.indexOf(base as (typeof HUMANSL_LADDER)[number]);
  const safeIdx = idx >= 0 ? idx : HUMANSL_LADDER.indexOf('rank_1k');
  const next = Math.max(0, Math.min(HUMANSL_LADDER.length - 1, safeIdx + offset));
  return HUMANSL_LADDER[next];
}

/**
 * Exact inverseRank mapping from KataGo cpp/neuralnet/sgfmetadata.cpp:
 * 9d -> 1, 8d -> 2, ..., 1d -> 9, 1k -> 10, 2k -> 11, ..., 18k -> 27.
 */
export function inverseRankForProfile(profile: string): number {
  const s = profile.replace(/^rank_/, '').replace(/^preaz_/, '');
  if (s.endsWith('d')) {
    const d = parseInt(s.slice(0, -1), 10);
    if (!Number.isNaN(d)) return Math.max(1, 10 - d);
  }
  if (s.endsWith('k')) {
    const k = parseInt(s.slice(0, -1), 10);
    if (!Number.isNaN(k)) return 9 + k;
  }
  return 11; // default rank_2k
}

/**
 * Exact port of KataGo SGFMetadata::fillMetadataRow + makeBasicRankProfile (KGS, 2020-03-01).
 * Verified to 0.996–1.000 cosine parity against desktop KataGo v1.19.0 HumanSL.
 */
export function buildHumanSLMetadata(humanSLProfile = 'rank_1k'): Float32Array {
  const meta = new Float32Array(HUMANSL_META_DIM);
  const invRank = inverseRankForProfile(humanSLProfile);

  // Both players human
  meta[0] = 1.0;
  meta[1] = 1.0;

  // Thermometer rank encoding: indices 6..39 (player) and 40..73 (opponent)
  const cap = Math.min(invRank, 34);
  for (let i = 0; i < cap; i++) {
    meta[6 + i] = 1.0;
    meta[40 + i] = 1.0;
  }

  // gameRatednessIsUnknown = true -> 0.5
  meta[74] = 0.5;
  // tcIsByoYomi = true -> index 79
  meta[79] = 1.0;

  // mainTime=1200s, periodTime=30s, byoYomiPeriods=5, canadianMoves=0
  meta[82] = 0.4 * (Math.log(1200.0 + 60.0) - 6.5);
  meta[83] = 0.3 * (Math.log(30.0 + 1.0) - 3.0);
  meta[84] = 0.5 * (Math.log(5.0 + 2.0) - 1.5);
  meta[85] = 0.25 * (Math.log(0.0 + 2.0) - 1.5);
  // boardArea = 361 -> log(361/361) = 0
  meta[86] = 0.0;

  // Date: 2020-03-01 (post-AZ KGS profile) -> 18322 days since 1970-01-01
  const daysDiff = 18322;
  let period = 7.0;
  const factor = Math.pow(80000.0, 1.0 / 31.0);
  const twoPi = 2.0 * Math.PI;
  for (let i = 0; i < 32; i++) {
    const rev = daysDiff / period;
    meta[87 + i * 2 + 0] = Math.cos(rev * twoPi);
    meta[87 + i * 2 + 1] = Math.sin(rev * twoPi);
    period *= factor;
  }

  // SOURCE_KGS = 2 in KataGo sgfmetadata.h
  meta[151 + 2] = 1.0;
  return meta;
}

/**
 * Bounded ladder searcher for KataGo V7 spatial planes 14..17.
 * Detects 1-liberty and 2-liberty groups that cannot escape a ladder chase within `maxDepth` plies.
 */
function isLadderCaptured(
  grid: Array<StoneColor | null>,
  targetIdx: number,
  targetColor: StoneColor,
  attackerToMove: boolean,
  depth: number,
): boolean {
  const grp = getGroup(grid, targetIdx);
  const libs = Array.from(grp.liberties);
  if (libs.length === 0) return true;
  if (libs.length >= 3) return false;
  if (depth <= 0) return false;

  const opp = oppColor(targetColor);

  // Check if any adjacent enemy group is already in atari (target can counter-capture to escape)
  for (const s of grp.stones) {
    for (const n of neighbors(s)) {
      if (grid[n] === opp && getGroup(grid, n).liberties.size === 1) {
        return false;
      }
    }
  }

  if (attackerToMove) {
    if (libs.length === 1) return true; // Immediate capture
    // Attacker tries playing each of the 2 liberties to put target into atari
    for (const lib of libs) {
      const nextGrid = grid.slice();
      nextGrid[lib] = opp;
      // Only valid if attacker stone isn't immediately suicide with 0 libs
      if (getGroup(nextGrid, lib).liberties.size === 0) continue;
      if (isLadderCaptured(nextGrid, targetIdx, targetColor, false, depth - 1)) {
        return true;
      }
    }
    return false;
  } else {
    // Defender to move in 1-liberty atari: must extend at the single liberty
    if (libs.length !== 1) return false;
    const escapeLib = libs[0];
    const nextGrid = grid.slice();
    nextGrid[escapeLib] = targetColor;
    // Check if escaping captures an adjacent enemy group
    for (const n of neighbors(escapeLib)) {
      if (nextGrid[n] === opp) {
        const eGrp = getGroup(nextGrid, n);
        if (eGrp.liberties.size === 0) return false;
      }
    }
    const newGrp = getGroup(nextGrid, targetIdx);
    if (newGrp.liberties.size <= 1) return true;
    if (newGrp.liberties.size >= 3) return false;
    return isLadderCaptured(nextGrid, targetIdx, targetColor, true, depth - 1);
  }
}

export interface KataGoFeatureTensors {
  binInputs: Float32Array; // [1, 22, 19, 19]
  globalInputs: Float32Array; // [1, 19, 1, 1]
  metaInputs: Float32Array; // [1, 192, 1, 1]
  maskInputs: Float32Array; // [1, 1, 19, 19]
}

/**
 * Exact port of KataGo NNInputs::fillRowV7 (Korean territory rules) + SGFMetadata for 19x19.
 * Verified against desktop KataGo v1.19.0 Eigen on both Eval b10c128 and HumanSL b18c384nbt.
 */
export function encodeKataGoFeatures(
  state: BoardState,
  komi: number,
  humanSLProfile = 'rank_1k',
): KataGoFeatureTensors {
  const planeSize = BOARD_SIZE * BOARD_SIZE; // 361
  const binInputs = new Float32Array(SPATIAL_CHANNELS * planeSize);
  const globalInputs = new Float32Array(GLOBAL_FEATURES);
  const maskInputs = new Float32Array(planeSize);
  maskInputs.fill(1.0);

  const me = state.toPlay;
  const opp = oppColor(me);

  // Plane 0: On-board mask
  binInputs.fill(1.0, 0, planeSize);

  // Planes 1..5: Own stones, Opp stones, 1/2/3-liberty stones + Plane 14/17 ladder flags
  const seen = new Uint8Array(planeSize);
  for (let i = 0; i < planeSize; i++) {
    const cell = state.grid[i];
    if (!cell) continue;
    if (cell === me) binInputs[1 * planeSize + i] = 1.0;
    else if (cell === opp) binInputs[2 * planeSize + i] = 1.0;

    if (!seen[i]) {
      const grp = getGroup(state.grid, i);
      const libCount = grp.liberties.size;
      for (const s of grp.stones) {
        seen[s] = 1;
        if (libCount === 1) binInputs[3 * planeSize + s] = 1.0;
        else if (libCount === 2) binInputs[4 * planeSize + s] = 1.0;
        else if (libCount === 3) binInputs[5 * planeSize + s] = 1.0;
      }

      // Bounded ladder check for 1- or 2-liberty groups (planes 14 & 17)
      if (libCount === 1) {
        if (isLadderCaptured(state.grid, i, cell, false, 20)) {
          for (const s of grp.stones) {
            binInputs[14 * planeSize + s] = 1.0;
          }
        }
      } else if (libCount === 2 && cell === opp) {
        const libs = Array.from(grp.liberties);
        let anyWorking = false;
        for (const lib of libs) {
          const nextGrid = state.grid.slice();
          nextGrid[lib] = me;
          if (getGroup(nextGrid, lib).liberties.size > 0 && isLadderCaptured(nextGrid, i, opp, false, 18)) {
            anyWorking = true;
            binInputs[17 * planeSize + lib] = 1.0;
          }
        }
        if (anyWorking) {
          for (const s of grp.stones) {
            binInputs[14 * planeSize + s] = 1.0;
          }
        }
      }
    }
  }

  // Plane 6: Simple ko forbidden intersection
  if (state.koPoint !== null && state.koPoint >= 0 && state.koPoint < planeSize) {
    binInputs[6 * planeSize + state.koPoint] = 1.0;
  }

  // Planes 9..13 & Globals 0..4: Previous 5 alternating moves history
  const hist = state.moveHistory;
  let expectedColor: StoneColor = opp;
  for (let k = 0; k < 5; k++) {
    const pos = hist.length - 1 - k;
    if (pos < 0) break;
    const [mc, gtp] = hist[pos];
    if (mc !== expectedColor) break;
    if (gtp === 'pass') {
      globalInputs[k] = 1.0;
    } else {
      const idx = gtpToIndex(gtp);
      if (idx >= 0) {
        binInputs[(9 + k) * planeSize + idx] = 1.0;
      }
    }
    expectedColor = expectedColor === opp ? me : opp;
  }

  // Global 5: selfKomi / 20.0
  // Under Korean (SCORING_TERRITORY) rules, KataGo adjusts whiteBonusScore by
  // +1 for each non-pass Black move and -1 for each non-pass White move.
  let whiteBonus = 0;
  for (let i = 0; i < hist.length; i++) {
    const [mc, gtp] = hist[i];
    if (gtp !== 'pass') {
      whiteBonus += mc === 'B' ? 1 : -1;
    }
  }
  const whiteKomiAdj = komi + whiteBonus;
  const selfKomi = me === 'W' ? whiteKomiAdj : -whiteKomiAdj;
  const clippedKomi = Math.max(-381.0, Math.min(381.0, selfKomi));
  globalInputs[5] = clippedKomi / 20.0;

  // Korean rules: simple ko (6=0, 7=0), no suicide (8=0), SCORING_TERRITORY (9=1), TAX_SEKI (10=1)
  globalInputs[6] = 0.0;
  globalInputs[7] = 0.0;
  globalInputs[8] = 0.0;
  globalInputs[9] = 1.0;
  globalInputs[10] = 1.0;

  // Global 14: passWouldEndPhase (opponent just passed)
  if (hist.length > 0 && hist[hist.length - 1][1] === 'pass') {
    globalInputs[14] = 1.0;
  }

  const metaInputs = buildHumanSLMetadata(humanSLProfile);
  return { binInputs, globalInputs, metaInputs, maskInputs };
}

export interface DecodedKataGoOutput {
  policyLogits: Float32Array; // 362 entries (0..360 board + 361 pass)
  winrate: number; // 0..100 from current player's perspective
  scoreLead: number; // points from current player's perspective
  ownership: Float32Array; // 361 entries in [-1, 1] from current player's perspective
}

/**
 * Decode raw tensors from KataGo `dumponnx -require-exact-nnlen -skip-scale8`
 * supporting both modelVersion 15 (b18c384nbt-humanv0) and modelVersion 8 (kata1-b10c128).
 */
export function decodeKataGoOutputs(
  outputs: Record<string, { data: ArrayLike<number> }>,
): DecodedKataGoOutput {
  const polGridRaw = outputs.OutputPolicy?.data ?? outputs[Object.keys(outputs)[1]]?.data;
  const polPassRaw = outputs.OutputPolicyPass?.data ?? outputs[Object.keys(outputs)[0]]?.data;
  const valRaw = outputs.OutputValue?.data ?? outputs[Object.keys(outputs)[2]]?.data;
  const scoreRaw = outputs.OutputScoreValue?.data ?? outputs[Object.keys(outputs)[3]]?.data;
  const ownRaw = outputs.OutputOwnership?.data ?? outputs[Object.keys(outputs)[4]]?.data;

  // Channel 0 of OutputPolicy [1, C, 19, 19] and OutputPolicyPass [1, C, 1, 1] is the main policy head
  const policyLogits = new Float32Array(362);
  if (polGridRaw) {
    for (let i = 0; i < 361; i++) {
      policyLogits[i] = Number(polGridRaw[i] ?? -20);
    }
  }
  policyLogits[361] = polPassRaw ? Number(polPassRaw[0] ?? -20) : -20;

  // OutputValue [1, 3, 1, 1]: softmax([win, loss, noResult])
  let winrate = 50.0;
  if (valRaw && valRaw.length >= 3) {
    const v0 = Number(valRaw[0]);
    const v1 = Number(valRaw[1]);
    const v2 = Number(valRaw[2]);
    const m = Math.max(v0, v1, v2);
    const e0 = Math.exp(v0 - m);
    const e1 = Math.exp(v1 - m);
    const e2 = Math.exp(v2 - m);
    const s = e0 + e1 + e2 || 1;
    winrate = Math.max(0.1, Math.min(99.9, ((e0 + 0.5 * e2) / s) * 100.0));
  }

  // OutputScoreValue: channel 2 is KataGo's scoreLead (multiplied by 20.0 when -skip-scale8 is set)
  // Channel 0 is scoreMean * 20.0 (fallback if fewer than 3 channels)
  let scoreLead = 0;
  if (scoreRaw) {
    const leadIdx = scoreRaw.length >= 3 ? 2 : 0;
    scoreLead = Number(scoreRaw[leadIdx] ?? 0) * 20.0;
  }

  const ownership = new Float32Array(361);
  if (ownRaw) {
    for (let i = 0; i < 361; i++) {
      ownership[i] = Math.tanh(Number(ownRaw[i] ?? 0));
    }
  }

  return { policyLogits, winrate, scoreLead, ownership };
}

/** Return top-K legal moves sorted by policy probability (excluding pass unless allowPass=true). */
export function getTopPolicyMoves(
  state: BoardState,
  policyLogits: Float32Array,
  k = 3,
  allowPass = false,
): Array<{ move: string; prob: number }> {
  const legal: Array<{ idx: number; logit: number }> = [];
  let maxLogit = -Infinity;

  for (let i = 0; i < 361; i++) {
    if (state.grid[i] !== null || state.koPoint === i) continue;
    const res = playMove(state, indexToGtp(i));
    if (!res.ok) continue;
    const l = policyLogits[i] ?? -20;
    legal.push({ idx: i, logit: l });
    if (l > maxLogit) maxLogit = l;
  }
  if (allowPass) {
    const lp = policyLogits[361] ?? -20;
    legal.push({ idx: 361, logit: lp });
    if (lp > maxLogit) maxLogit = lp;
  }
  if (legal.length === 0) return [{ move: 'pass', prob: 1.0 }];

  let sum = 0;
  const exps = legal.map((x) => {
    const w = Math.exp(x.logit - maxLogit);
    sum += w;
    return w;
  });
  return legal
    .map((x, idx) => ({
      move: x.idx === 361 ? 'pass' : indexToGtp(x.idx),
      prob: exps[idx] / (sum || 1),
    }))
    .sort((a, b) => b.prob - a.prob)
    .slice(0, k);
}
