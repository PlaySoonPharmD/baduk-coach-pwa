import type { StoneColor } from '../types';

export const BOARD_SIZE = 19;
export const COLS = 'ABCDEFGHJKLMNOPQRST'; // skips I
export const SGF_COORDS = 'abcdefghijklmnopqrs';

export type Cell = StoneColor | null;

export interface BoardState {
  grid: Cell[]; // length 361, index = y * 19 + x
  toPlay: StoneColor;
  captures: { B: number; W: number }; // stones captured BY B and BY W
  koPoint: number | null; // forbidden intersection index for simple ko
  lastMove: number | null; // index or -1 for pass
  moveHistory: Array<[StoneColor, string]>;
  consecutivePasses: number;
}

export function xyToIndex(x: number, y: number): number {
  return y * BOARD_SIZE + x;
}

export function indexToXy(idx: number): [number, number] {
  return [idx % BOARD_SIZE, Math.floor(idx / BOARD_SIZE)];
}

export function xyToGtp(x: number, y: number): string {
  return `${COLS[x]}${19 - y}`;
}

export function indexToGtp(idx: number): string {
  if (idx < 0) return 'pass';
  const [x, y] = indexToXy(idx);
  return xyToGtp(x, y);
}

export function gtpToIndex(gtp: string): number {
  if (!gtp || gtp.toLowerCase() === 'pass') return -1;
  const col = COLS.indexOf(gtp[0].toUpperCase());
  const row = 19 - parseInt(gtp.slice(1), 10);
  if (col < 0 || col >= 19 || row < 0 || row >= 19 || Number.isNaN(row)) {
    throw new Error(`Invalid GTP coordinate: ${gtp}`);
  }
  return xyToIndex(col, row);
}

export function gtpToSgf(gtp: string): string {
  const idx = gtpToIndex(gtp);
  if (idx < 0) return '';
  const [x, y] = indexToXy(idx);
  return `${SGF_COORDS[x]}${SGF_COORDS[y]}`;
}

export function sgfToGtp(coord: string): string {
  if (!coord || coord.length !== 2 || coord === 'tt') return 'pass';
  const x = SGF_COORDS.indexOf(coord[0].toLowerCase());
  const y = SGF_COORDS.indexOf(coord[1].toLowerCase());
  if (x < 0 || y < 0) return 'pass';
  return xyToGtp(x, y);
}

export function oppColor(c: StoneColor): StoneColor {
  return c === 'B' ? 'W' : 'B';
}

export function createEmptyBoard(toPlay: StoneColor = 'B'): BoardState {
  return {
    grid: new Array<Cell>(361).fill(null),
    toPlay,
    captures: { B: 0, W: 0 },
    koPoint: null,
    lastMove: null,
    moveHistory: [],
    consecutivePasses: 0,
  };
}

export function createBoardFromStones(
  blackStones: string[],
  whiteStones: string[],
  toPlay: StoneColor = 'B',
  lastMoveGtp: string | null = null,
): BoardState {
  const st = createEmptyBoard(toPlay);
  for (const g of blackStones) {
    const idx = gtpToIndex(g);
    if (idx >= 0) st.grid[idx] = 'B';
  }
  for (const g of whiteStones) {
    const idx = gtpToIndex(g);
    if (idx >= 0) st.grid[idx] = 'W';
  }
  if (lastMoveGtp) {
    st.lastMove = gtpToIndex(lastMoveGtp);
  }
  return st;
}

export function neighbors(idx: number): number[] {
  const [x, y] = indexToXy(idx);
  const out: number[] = [];
  if (x > 0) out.push(idx - 1);
  if (x < 18) out.push(idx + 1);
  if (y > 0) out.push(idx - 19);
  if (y < 18) out.push(idx + 19);
  return out;
}

export function getGroup(grid: Cell[], startIdx: number): { stones: number[]; liberties: Set<number> } {
  const color = grid[startIdx];
  if (!color) return { stones: [], liberties: new Set() };
  const visited = new Set<number>([startIdx]);
  const liberties = new Set<number>();
  const stack = [startIdx];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    for (const n of neighbors(cur)) {
      const val = grid[n];
      if (val === null) {
        liberties.add(n);
      } else if (val === color && !visited.has(n)) {
        visited.add(n);
        stack.push(n);
      }
    }
  }
  return { stones: Array.from(visited), liberties };
}

export interface PlayResult {
  ok: boolean;
  reason?: 'occupied' | 'ko' | 'suicide';
  next?: BoardState;
  capturedCount?: number;
}

export function playMove(state: BoardState, gtp: string, colorOverride?: StoneColor): PlayResult {
  const color = colorOverride ?? state.toPlay;
  const idx = gtpToIndex(gtp);

  if (idx < 0) {
    return {
      ok: true,
      capturedCount: 0,
      next: {
        grid: state.grid.slice(),
        toPlay: oppColor(color),
        captures: { ...state.captures },
        koPoint: null,
        lastMove: -1,
        moveHistory: [...state.moveHistory, [color, 'pass']],
        consecutivePasses: state.consecutivePasses + 1,
      },
    };
  }

  if (state.grid[idx] !== null) return { ok: false, reason: 'occupied' };
  if (state.koPoint === idx) return { ok: false, reason: 'ko' };

  const nextGrid = state.grid.slice();
  nextGrid[idx] = color;
  const opp = oppColor(color);
  const captured: number[] = [];

  for (const n of neighbors(idx)) {
    if (nextGrid[n] === opp) {
      const grp = getGroup(nextGrid, n);
      if (grp.liberties.size === 0) {
        for (const s of grp.stones) {
          nextGrid[s] = null;
          captured.push(s);
        }
      }
    }
  }

  const ownGroup = getGroup(nextGrid, idx);
  if (ownGroup.liberties.size === 0) {
    return { ok: false, reason: 'suicide' };
  }

  // Simple ko check: single stone captured AND newly played stone has single stone with 1 liberty
  let nextKo: number | null = null;
  if (captured.length === 1 && ownGroup.stones.length === 1 && ownGroup.liberties.size === 1) {
    nextKo = captured[0];
  }

  const captures = { ...state.captures };
  captures[color] += captured.length;

  return {
    ok: true,
    capturedCount: captured.length,
    next: {
      grid: nextGrid,
      toPlay: opp,
      captures,
      koPoint: nextKo,
      lastMove: idx,
      moveHistory: [...state.moveHistory, [color, indexToGtp(idx)]],
      consecutivePasses: 0,
    },
  };
}

export function replayMoves(
  moves: Array<[StoneColor, string]>,
  initial?: BoardState,
): BoardState {
  let cur = initial ?? createEmptyBoard('B');
  for (const [color, gtp] of moves) {
    const res = playMove(cur, gtp, color);
    if (res.ok && res.next) {
      cur = res.next;
    }
  }
  return cur;
}

export interface KoreanScoreResult {
  blackTerritory: number;
  whiteTerritory: number;
  blackCaptures: number;
  whiteCaptures: number;
  deadWhiteStones: number;
  deadBlackStones: number;
  komi: number;
  blackTotal: number;
  whiteTotal: number;
  diffBlackMinusWhite: number;
  winner: StoneColor;
  margin: number;
  territoryMap: Array<'B' | 'W' | 'dame' | null>;
}

/** Korean/Japanese territory scoring with user-marked dead stone indices. */
export function scoreKoreanRules(
  state: BoardState,
  deadIndices: Set<number>,
  komi = 6.5,
): KoreanScoreResult {
  const cleanGrid: Cell[] = state.grid.map((cell, i) => (deadIndices.has(i) ? null : cell));
  let deadWhite = 0;
  let deadBlack = 0;
  for (const idx of deadIndices) {
    if (state.grid[idx] === 'W') deadWhite++;
    else if (state.grid[idx] === 'B') deadBlack++;
  }

  const visited = new Set<number>();
  const territoryMap: Array<'B' | 'W' | 'dame' | null> = new Array(361).fill(null);
  let blackTerritory = 0;
  let whiteTerritory = 0;

  for (let i = 0; i < 361; i++) {
    if (cleanGrid[i] !== null || visited.has(i)) continue;
    const region: number[] = [];
    const stack = [i];
    visited.add(i);
    let touchesB = false;
    let touchesW = false;
    while (stack.length > 0) {
      const cur = stack.pop()!;
      region.push(cur);
      for (const n of neighbors(cur)) {
        const val = cleanGrid[n];
        if (val === 'B') touchesB = true;
        else if (val === 'W') touchesW = true;
        else if (!visited.has(n)) {
          visited.add(n);
          stack.push(n);
        }
      }
    }
    if (touchesB && !touchesW) {
      blackTerritory += region.length;
      for (const p of region) territoryMap[p] = 'B';
    } else if (touchesW && !touchesB) {
      whiteTerritory += region.length;
      for (const p of region) territoryMap[p] = 'W';
    } else {
      for (const p of region) territoryMap[p] = 'dame';
    }
  }

  const blackTotal = blackTerritory + state.captures.B + deadWhite;
  const whiteTotal = whiteTerritory + state.captures.W + deadBlack + komi;
  const diff = Number((blackTotal - whiteTotal).toFixed(1));
  const winner: StoneColor = diff >= 0 ? 'B' : 'W';
  return {
    blackTerritory,
    whiteTerritory,
    blackCaptures: state.captures.B,
    whiteCaptures: state.captures.W,
    deadWhiteStones: deadWhite,
    deadBlackStones: deadBlack,
    komi,
    blackTotal,
    whiteTotal,
    diffBlackMinusWhite: diff,
    winner,
    margin: Math.abs(diff),
    territoryMap,
  };
}
