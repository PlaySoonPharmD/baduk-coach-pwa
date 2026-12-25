import { BOARD_SIZE, getGroup, gtpToIndex, oppColor, type BoardState } from '../go/rules';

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

export interface KataGoFeatureTensors {
  binInputs: Float32Array; // [1, 22, 19, 19]
  globalInputs: Float32Array; // [1, 19]
  metaInputs: Float32Array; // [1, 192]
}

/**
 * Encodes a 19x19 BoardState into KataGo spatial (22x19x19), global (19),
 * and HumanSL metadata (192) tensors under Korean territory rules.
 */
export function encodeKataGoFeatures(
  state: BoardState,
  komi: number,
  humanSLProfile = 'rank_1k',
): KataGoFeatureTensors {
  const planeSize = BOARD_SIZE * BOARD_SIZE; // 361
  const binInputs = new Float32Array(SPATIAL_CHANNELS * planeSize);
  const globalInputs = new Float32Array(GLOBAL_FEATURES);
  const metaInputs = new Float32Array(HUMANSL_META_DIM);

  const me = state.toPlay;
  const opp = oppColor(me);

  // Plane 0: On-board mask
  binInputs.fill(1.0, 0, planeSize);

  // Compute group liberties once per stone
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
    }
  }

  // Plane 6: Simple ko forbidden intersection
  if (state.koPoint !== null && state.koPoint >= 0 && state.koPoint < planeSize) {
    binInputs[6 * planeSize + state.koPoint] = 1.0;
  }

  // Planes 9..13: Previous 5 moves history (most recent = plane 9)
  const hist = state.moveHistory;
  for (let k = 0; k < 5; k++) {
    const pos = hist.length - 1 - k;
    if (pos < 0) break;
    const [, gtp] = hist[pos];
    const idx = gtpToIndex(gtp);
    if (idx >= 0) {
      binInputs[(9 + k) * planeSize + idx] = 1.0;
    } else {
      // Global features 0..4 encode passes in last 5 moves
      globalInputs[k] = 1.0;
    }
  }

  // Global feature 5: self komi / 20.0 (from current player's perspective)
  const selfKomi = me === 'W' ? komi : -komi;
  globalInputs[5] = Math.max(-1.0, Math.min(1.0, selfKomi / 20.0));
  // Global feature 6..8: Korean / Japanese territory scoring rules indicator
  globalInputs[6] = 1.0; // territory scoring
  globalInputs[7] = 0.0; // no self-play suicide
  globalInputs[8] = 0.0; // simple ko

  // HumanSL 192-dim metadata vector: encode rank index smoothly into KataGo's rank bucket slots
  const rankIdx = HUMANSL_LADDER.indexOf(humanSLProfile as (typeof HUMANSL_LADDER)[number]);
  const safeRank = rankIdx >= 0 ? rankIdx : HUMANSL_LADDER.indexOf('rank_1k');
  metaInputs[0] = 1.0; // rank profile active flag
  if (safeRank < 34) {
    metaInputs[1 + safeRank] = 1.0;
  }
  metaInputs[40] = safeRank / (HUMANSL_LADDER.length - 1);

  return { binInputs, globalInputs, metaInputs };
}
