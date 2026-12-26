import {
  getGroup,
  indexToGtp,
  indexToXy,
  neighbors,
  oppColor,
  playMove,
  type BoardState,
} from '../go/rules';
import type {
  BilingualText,
  PostGameAnalysis,
  PostGameMoveEval,
  StoneColor,
  TurningPoint,
  WinratePoint,
} from '../types';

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
  deterministic = false,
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

    // Slight controlled noise scaled inversely with difficultyOffset (disabled in deterministic analysis)
    if (!deterministic) {
      const noiseScale = Math.max(1.5, 5.5 - difficultyOffset * 1.4);
      score += Math.random() * noiseScale;
    }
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
    scoreLead: pick.score,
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

/**
 * Determine dead stone indices from KataGo's 361-element `OutputOwnership` array
 * (values in [-1, 1] from `state.toPlay`'s perspective: +1 = owned by toPlay, -1 = owned by opponent).
 * Uses connected-group mean ownership so a connected group is always marked wholly alive or wholly dead.
 */
export function computeDeadGroupsFromOwnership(
  state: BoardState,
  ownershipCurrentPlayer: Float32Array | number[],
  threshold = -0.35,
): Set<number> {
  const dead = new Set<number>();
  const visited = new Set<number>();
  const toPlay = state.toPlay;

  for (let i = 0; i < 361; i++) {
    const col = state.grid[i];
    if (!col || visited.has(i)) continue;
    const grp = getGroup(state.grid, i);
    for (const s of grp.stones) visited.add(s);

    // Ownership from the stone's own color perspective:
    // +1 means this stone's color owns the intersection (alive); -1 means opponent owns it (dead).
    const sign = col === toPlay ? 1 : -1;
    let sum = 0;
    for (const s of grp.stones) {
      sum += Number(ownershipCurrentPlayer[s] ?? 0) * sign;
    }
    const meanOwn = sum / Math.max(1, grp.stones.length);
    if (meanOwn < threshold) {
      for (const s of grp.stones) dead.add(s);
    }
  }
  return dead;
}

/** Fallback dead-stone heuristic used only when KataGo ONNX is not downloaded yet. */
export function estimateDeadStones(state: BoardState): Set<number> {
  const dead = new Set<number>();
  const visited = new Set<number>();
  for (let i = 0; i < 361; i++) {
    const col = state.grid[i];
    if (!col || visited.has(i)) continue;
    const grp = getGroup(state.grid, i);
    for (const s of grp.stones) visited.add(s);
    if (grp.stones.length <= 3 && grp.liberties.size <= 1) {
      for (const s of grp.stones) dead.add(s);
      continue;
    }
    // Also catch isolated single stones with <= 2 liberties completely surrounded by enemy stones
    if (grp.stones.length === 1 && grp.liberties.size <= 2) {
      const opp = oppColor(col);
      let oppAdj = 0;
      for (const lib of grp.liberties) {
        if (neighbors(lib).some((n) => state.grid[n] === opp)) oppAdj++;
      }
      if (oppAdj === grp.liberties.size) {
        dead.add(i);
      }
    }
  }
  return dead;
}

/** Fast deterministic board position evaluator returning Black's estimated point lead. */
function evaluateBlackScoreLead(state: BoardState, komi: number): number {
  let score = (state.captures.B - state.captures.W) * 2.0 - komi;
  const visited = new Set<number>();

  // 1. Group health & positional value (corners/3rd-4th line vs 1st line, liberty pressure)
  for (let i = 0; i < 361; i++) {
    const col = state.grid[i];
    if (!col) continue;
    const sign = col === 'B' ? 1 : -1;
    const [x, y] = indexToXy(i);
    const minLine = Math.min(Math.min(x, 18 - x), Math.min(y, 18 - y)) + 1;
    if (minLine === 3 || minLine === 4) score += sign * 0.55;
    else if (minLine === 2) score += sign * 0.35;
    else if (minLine === 1) score += sign * 0.1;
    else score += sign * 0.42;

    if (!visited.has(i)) {
      const grp = getGroup(state.grid, i);
      for (const s of grp.stones) visited.add(s);
      if (grp.liberties.size === 1) {
        score -= sign * (5.5 + Math.min(10, grp.stones.length * 1.6));
      } else if (grp.liberties.size === 2) {
        score -= sign * (1.8 + Math.min(4, grp.stones.length * 0.45));
      } else if (grp.liberties.size >= 5) {
        score += sign * 0.7;
      }
    }
  }

  // 2. Local territory / influence control on empty intersections
  for (let i = 0; i < 361; i++) {
    if (state.grid[i] !== null) continue;
    let bAdj = 0;
    let wAdj = 0;
    for (const n of neighbors(i)) {
      if (state.grid[n] === 'B') bAdj++;
      else if (state.grid[n] === 'W') wAdj++;
    }
    if (bAdj > 0 && wAdj === 0) score += bAdj >= 3 ? 1.0 : 0.45;
    else if (wAdj > 0 && bAdj === 0) score -= wAdj >= 3 ? 1.0 : 0.45;
  }

  return score;
}

function leadToWinrate(leadFromPlayer: number): number {
  const wr = 100 / (1 + Math.exp(-leadFromPlayer / 11.5));
  return Math.max(1, Math.min(99, Number(wr.toFixed(1))));
}

function buildShortVariation(state: BoardState, firstMove: string): string[] {
  const pv: string[] = [firstMove];
  const r1 = playMove(state, firstMove, state.toPlay);
  if (!r1.ok || !r1.next) return pv;
  const reply = selectTacticalFallbackMove(r1.next, 2, true);
  if (reply.move !== 'pass') {
    pv.push(reply.move);
    const r2 = playMove(r1.next, reply.move, r1.next.toPlay);
    if (r2.ok && r2.next) {
      const follow = selectTacticalFallbackMove(r2.next, 2, true);
      if (follow.move !== 'pass') pv.push(follow.move);
    }
  }
  return pv;
}

/**
 * Full post-game match analysis:
 * 1. Move-by-move Winrate Line Graph (0-100% from player's perspective)
 * 2. Top 10 Best Moves (strongest tactical & positional decisions)
 * 3. Top 10 Worst Moves with concrete recommendations & bilingual EN/KO rationale
 */
export function analyzeFinishedMatch(
  moves: Array<[StoneColor, string]>,
  playerColor: StoneColor,
  komi = 6.5,
): PostGameAnalysis {
  let state: BoardState = {
    grid: new Array(361).fill(null),
    toPlay: 'B',
    captures: { B: 0, W: 0 },
    koPoint: null,
    lastMove: null,
    moveHistory: [],
    consecutivePasses: 0,
  };

  const lead0 = evaluateBlackScoreLead(state, komi);
  const myLead0 = playerColor === 'B' ? lead0 : -lead0;
  const winrateCurve: WinratePoint[] = [{ moveNum: 0, winrate: leadToWinrate(myLead0) }];

  interface RawEval {
    evalItem: PostGameMoveEval;
    worstScore: number;
    bestScore: number;
  }
  const allPlayerMoves: RawEval[] = [];

  for (let i = 0; i < moves.length; i++) {
    const [color, gtp] = moves[i];
    const leadBefore = evaluateBlackScoreLead(state, komi);
    const myLeadBefore = playerColor === 'B' ? leadBefore : -leadBefore;
    const wrBefore = leadToWinrate(myLeadBefore);

    const nextRes = playMove(state, gtp, color);
    if (!nextRes.ok || !nextRes.next) {
      winrateCurve.push({ moveNum: i + 1, winrate: wrBefore });
      continue;
    }

    const nextState = nextRes.next;
    const leadAfter = evaluateBlackScoreLead(nextState, komi);
    const myLeadAfter = playerColor === 'B' ? leadAfter : -leadAfter;
    const wrAfter = leadToWinrate(myLeadAfter);
    winrateCurve.push({ moveNum: i + 1, winrate: wrAfter });

    if (color === playerColor && gtp !== 'pass') {
      const rec = selectTacticalFallbackMove(state, 2, true);
      const bestGtp = rec.move !== 'pass' ? rec.move : gtp;
      const recRes = bestGtp !== gtp ? playMove(state, bestGtp, color) : nextRes;
      const recLeadBlack = recRes.ok && recRes.next ? evaluateBlackScoreLead(recRes.next, komi) : leadAfter;
      const recMyLead = playerColor === 'B' ? recLeadBlack : -recLeadBlack;

      const pointGap = Math.max(0, recMyLead - myLeadAfter);
      const wrDelta = Number((wrAfter - wrBefore).toFixed(1));

      const playedIdx = nextState.lastMove ?? 0;
      const ownAfter = getGroup(nextState.grid, playedIdx);
      const isSelfAtari = ownAfter.liberties.size === 1 && (nextRes.capturedCount ?? 0) === 0;
      const captured = nextRes.capturedCount ?? 0;
      const recCaptured = recRes.capturedCount ?? 0;
      const missedCapture = recCaptured > captured;

      const prevAtari = state.grid.some((c, idx) => c === color && getGroup(state.grid, idx).liberties.size === 1);
      const postAtari = nextState.grid.some((c, idx) => c === color && getGroup(nextState.grid, idx).liberties.size === 1);
      const ignoredAtari = prevAtari && postAtari;
      const savedAtari = prevAtari && !postAtari;

      const [px, py] = indexToXy(playedIdx);
      const playedLine = Math.min(Math.min(px, 18 - px), Math.min(py, 18 - py)) + 1;
      const earlyFirstLine = playedLine === 1 && i < 110;

      // Quantify mistake severity & move quality cleanly
      let mistakePts = pointGap;
      if (isSelfAtari) mistakePts += 6.5;
      if (ignoredAtari) mistakePts += 7.5;
      if (missedCapture) mistakePts += 4.0 + recCaptured * 1.8;
      if (earlyFirstLine) mistakePts += 3.5;

      let qualityScore = (myLeadAfter - myLeadBefore) + (gtp === bestGtp ? 3.5 : 0);
      if (captured > 0) qualityScore += 5.0 + captured * 2.2;
      if (savedAtari) qualityScore += 6.0;
      if (ownAfter.liberties.size >= 4 && (playedLine === 3 || playedLine === 4) && i < 60) {
        qualityScore += 2.2;
      }
      qualityScore -= mistakePts * 0.9;

      const moveNum = i + 1;
      const phaseLabelEn = moveNum <= 50 ? 'opening' : moveNum <= 150 ? 'middlegame' : 'endgame';
      const phaseLabelKo = moveNum <= 50 ? '포석' : moveNum <= 150 ? '중반전' : '끝내기';

      let recommendation: BilingualText;
      let rationale: BilingualText;

      if (isSelfAtari) {
        recommendation = {
          en: `Play ${bestGtp} instead of ${gtp}`,
          ko: `${gtp} 대신 ${bestGtp} 추천`,
        };
        rationale = {
          en: `${gtp} puts your own stones into self-atari with 1 liberty. ${bestGtp} keeps healthy liberties and maintains initiative in the ${phaseLabelEn}.`,
          ko: `${gtp} 자리는 스스로 1수(단수) 자충에 빠져 상대에게 잡힐 위험이 큽니다. ${bestGtp}에 두어 활로와 탄탄한 행마를 먼저 확보해야 합니다.`,
        };
      } else if (ignoredAtari) {
        recommendation = {
          en: `Defend immediately at ${bestGtp}`,
          ko: `${bestGtp}로 즉시 수비 추천`,
        };
        rationale = {
          en: `One of your groups was already in atari before move ${moveNum}. Ignoring it with ${gtp} allows an immediate capture; ${bestGtp} rescues the group cleanly.`,
          ko: `${moveNum}수 직전 아군 돌이 이미 단수 상태였습니다. ${gtp}로 손을 빼면 즉시 따내기를 허용하므로 ${bestGtp}로 먼저 살아두어야 합니다.`,
        };
      } else if (missedCapture) {
        recommendation = {
          en: `Capture at ${bestGtp} instead of ${gtp}`,
          ko: `${gtp} 대신 ${bestGtp} 따내기 추천`,
        };
        rationale = {
          en: `${bestGtp} captures ${recCaptured} opponent stone(s) cleanly, stabilizing your shape and securing immediate territory rather than playing slowly at ${gtp}.`,
          ko: `${bestGtp} 자리로 상대 돌 ${recCaptured}점을 깔끔하게 따내며 실리와 안형을 동시에 확정할 수 있었습니다. ${gtp}는 완착입니다.`,
        };
      } else if (earlyFirstLine) {
        recommendation = {
          en: `Switch to ${bestGtp} for whole-board value`,
          ko: `대세점 ${bestGtp} 추천`,
        };
        rationale = {
          en: `Playing on the 1st line at ${gtp} during the ${phaseLabelEn} is too small and lets your opponent take sente. ${bestGtp} claims far bigger territory and influence.`,
          ko: `${phaseLabelKo} 단계에서 1선 ${gtp}는 너무 작고 후수입니다. ${bestGtp}로 시야를 넓혀 큰 자리와 주도권을 먼저 차지하세요.`,
        };
      } else if (mistakePts >= 2.0 && bestGtp !== gtp) {
        recommendation = {
          en: `Prefer ${bestGtp} over ${gtp}`,
          ko: `${gtp} 대신 ${bestGtp} 추천`,
        };
        rationale = {
          en: `In this ${phaseLabelEn} position, ${bestGtp} creates stronger pressure on opponent liberties and better whole-board balance than ${gtp} (~${mistakePts.toFixed(1)} pt swing).`,
          ko: `${phaseLabelKo} 승부처에서 ${gtp}보다 ${bestGtp}가 상대 활로를 압박하고 반상 전체의 균형을 잡는 데 훨씬 유리합니다 (약 ${mistakePts.toFixed(1)}집 차이).`,
        };
      } else if (captured > 0) {
        recommendation = {
          en: `Strong tactical capture at ${gtp}`,
          ko: `${gtp} 정확한 따내기 호수`,
        };
        rationale = {
          en: `Decisive tactical execution! Capturing at ${gtp} removes opponent aji, expands your liberties, and swings momentum in your favor.`,
          ko: `정확한 수읽기입니다! ${gtp}로 상대 돌을 따내 뒷맛을 깔끔히 없애고 승기를 가져왔습니다.`,
        };
      } else if (savedAtari) {
        recommendation = {
          en: `Timely group defense at ${gtp}`,
          ko: `${gtp} 정확한 대마 수비`,
        };
        rationale = {
          en: `Spotting the atari immediately and reinforcing at ${gtp} protected your group's eye shape and prevented a game-losing collapse.`,
          ko: `위험한 단수를 정확히 포착해 ${gtp}로 수비했습니다. 대마 안전을 지키며 중반 주도권을 유지한 좋은 수입니다.`,
        };
      } else {
        recommendation = {
          en: `Solid ${phaseLabelEn} move at ${gtp}`,
          ko: `${gtp} 탄탄한 ${phaseLabelKo} 호수`,
        };
        rationale = {
          en: `${gtp} matches strong +2 rank shape priorities in the ${phaseLabelEn}, keeping liberties wide and pressing key territorial boundaries.`,
          ko: `${phaseLabelKo}에서 ${gtp} 자리는 행마와 방향이 정확해 상대의 침입을 억제하고 두터움을 쌓는 좋은 선택이었습니다.`,
        };
      }

      const variation = bestGtp !== gtp ? buildShortVariation(state, bestGtp) : [gtp];

      allPlayerMoves.push({
        evalItem: {
          moveNum,
          color,
          played: gtp,
          bestMove: bestGtp,
          winrateBefore: wrBefore,
          winrateAfter: wrAfter,
          winrateDelta: wrDelta,
          scoreSwing: Number(Math.max(0.1, mistakePts).toFixed(1)),
          variation,
          recommendation,
          rationale,
        },
        worstScore: mistakePts + Math.max(0, -wrDelta * 0.45),
        bestScore: qualityScore + Math.max(0, wrDelta * 0.45),
      });
    }

    state = nextState;
  }

  // Pick up to 10 Worst Moves (highest mistake score, preferring distinct moves with bestMove !== played)
  const worstCandidates = [...allPlayerMoves]
    .filter((x) => x.evalItem.bestMove !== x.evalItem.played || x.worstScore >= 1.5)
    .sort((a, b) => b.worstScore - a.worstScore);

  const worst10 = worstCandidates.slice(0, 10).map((x) => x.evalItem);
  const worstMoveNums = new Set(worst10.map((x) => x.moveNum));

  // Pick up to 10 Best Moves (disjoint from worst10 when possible)
  const bestPool = [...allPlayerMoves]
    .filter((x) => !worstMoveNums.has(x.evalItem.moveNum))
    .sort((a, b) => b.bestScore - a.bestScore);
  const bestFallback = [...allPlayerMoves].sort((a, b) => b.bestScore - a.bestScore);
  const chosenBest = (bestPool.length >= 3 ? bestPool : bestFallback).slice(0, 10).map((x) => ({
    ...x.evalItem,
    scoreSwing: Number(Math.max(0.5, x.bestScore).toFixed(1)),
  }));

  return {
    winrateCurve,
    best10: chosenBest,
    worst10,
  };
}

/** Extract Top 3 Turning Points (compatibility helper for SGF export & legacy consumers). */
export function computePostGameTurningPoints(
  moves: Array<[StoneColor, string]>,
  playerColor: StoneColor,
  komi = 6.5,
): TurningPoint[] {
  const analysis = analyzeFinishedMatch(moves, playerColor, komi);
  return analysis.worst10.slice(0, 3).map((w) => ({
    moveNum: w.moveNum,
    color: w.color,
    played: w.played,
    bestMove: w.bestMove,
    scoreSwing: w.scoreSwing,
    variation: w.variation,
    note: w.rationale,
  }));
}
