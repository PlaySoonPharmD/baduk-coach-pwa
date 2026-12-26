import { gtpToSgf, sgfToGtp } from './rules';
import type { StoneColor, TurningPoint } from '../types';
import { getVancouverDateStr } from '../utils/time';

function escapeSgf(val: string): string {
  return val.replace(/\\/g, '\\\\').replace(/\]/g, '\\]');
}

export interface SerializeSgfOptions {
  blackName: string;
  whiteName: string;
  blackRank: string;
  whiteRank: string;
  komi: number;
  date: string;
  result: string;
  scenario?: string;
  moves: Array<[StoneColor, string]>;
  turningPoints?: TurningPoint[];
}

export function serializeMatchToSgf(opts: SerializeSgfOptions): string {
  const tpByMove = new Map<number, TurningPoint>();
  for (const tp of opts.turningPoints ?? []) {
    tpByMove.set(tp.moveNum, tp);
  }

  const header = [
    '(;FF[4]GM[1]SZ[19]RU[Korean]',
    `KM[${opts.komi}]`,
    `PB[${escapeSgf(opts.blackName)}]`,
    `PW[${escapeSgf(opts.whiteName)}]`,
    `BR[${escapeSgf(opts.blackRank)}]`,
    `WR[${escapeSgf(opts.whiteRank)}]`,
    `DT[${escapeSgf(getVancouverDateStr(opts.date))}]`,
    `RE[${escapeSgf(opts.result)}]`,
    `GN[${escapeSgf(opts.scenario ? `Drop-In: ${opts.scenario}` : 'Baduk Coach Daily 19x19')}]`,
  ];
  if (opts.scenario) {
    header.push(`PC[${escapeSgf(opts.scenario)}]`);
  }

  const moveNodes = opts.moves.map(([color, gtp], idx) => {
    const moveNum = idx + 1;
    let node = `;${color}[${gtpToSgf(gtp)}]`;
    const tp = tpByMove.get(moveNum);
    if (tp) {
      const comment = `Turning Point (${tp.scoreSwing.toFixed(1)} pts): Best ${tp.bestMove}. ${tp.note.en} / ${tp.note.ko}`;
      node += `C[${escapeSgf(comment)}]`;
    }
    return node;
  });

  return `${header.join('')}${moveNodes.join('')})`;
}

export function parseSimpleSgfMoves(sgf: string): Array<[StoneColor, string]> {
  const moves: Array<[StoneColor, string]> = [];
  const re = /;\s*([BW])\[([a-t]{0,2})\]/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(sgf)) !== null) {
    moves.push([match[1] as StoneColor, sgfToGtp(match[2])]);
  }
  return moves;
}
