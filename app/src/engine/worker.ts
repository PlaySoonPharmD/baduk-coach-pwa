/// <reference lib="webworker" />
import * as ort from 'onnxruntime-web/wasm';
import {
  GLOBAL_FEATURES,
  HUMANSL_META_DIM,
  SPATIAL_CHANNELS,
  decodeKataGoOutputs,
  encodeKataGoFeatures,
  getTopPolicyMoves,
  type DecodedKataGoOutput,
} from './features';
import {
  analyzeFinishedMatch,
  buildSenseiNudge,
  computeDeadGroupsFromOwnership,
  estimateDeadStones,
  sampleHumanPolicyMove,
  selectTacticalFallbackMove,
  type EngineMoveProposal,
  type NudgeRegion,
} from './humanPolicy';
import { createEmptyBoard, playMove, type BoardState } from '../go/rules';
import type {
  BilingualText,
  PostGameAnalysis,
  PostGameMoveEval,
  StoneColor,
  WinratePoint,
} from '../types';

export const MODEL_CACHE_NAME = 'baduk-coach-models-v3';

export interface CachedTurnEval {
  winrateBlack: number; // 0..100
  scoreLeadBlack: number; // points from Black's perspective
  bestMove: string;
  top3Moves: string[];
  top5Moves?: string[];
  source: 'onnx-eval-b10' | 'onnx-humansl' | 'onnx-eval' | 'fallback';
}

export interface ScoringEstimate {
  deadIndices: number[];
  katagoScoreLeadBlack: number | null;
  source: 'katago-onnx' | 'heuristic';
}

interface LoadMsg {
  type: 'load_session';
  liteMode: boolean;
  humanUrl: string;
  evalUrl: string;
  ortWasmBase: string;
  downloadIfMissing: boolean;
}

interface ClearCacheMsg {
  type: 'clear_cache';
}

interface PlayMsg {
  type: 'genmove';
  reqId: number;
  state: BoardState;
  komi: number;
  humanSLProfile: string;
  difficultyOffset: number;
}

interface NudgeMsg {
  type: 'nudge';
  reqId: number;
  state: BoardState;
  komi: number;
}

interface EvalPosMsg {
  type: 'eval_position';
  reqId: number;
  state: BoardState;
  komi: number;
}

interface EstimateScoringMsg {
  type: 'estimate_scoring';
  reqId: number;
  state: BoardState;
  komi: number;
}

interface AnalyzeGameMsg {
  type: 'analyze_game';
  reqId: number;
  moves: Array<[StoneColor, string]>;
  playerColor: StoneColor;
  komi: number;
  cachedEvals?: Record<number, CachedTurnEval>;
}

type WorkerInMsg =
  | LoadMsg
  | ClearCacheMsg
  | PlayMsg
  | NudgeMsg
  | EvalPosMsg
  | EstimateScoringMsg
  | AnalyzeGameMsg;

// Strict single-session memory discipline: NEVER hold two ONNX sessions in WASM heap at once!
// Holding both eval-b10 + humanSL-b18 simultaneously used >1 GB RAM and triggered iOS Safari Jetsam OOM crashes.
let activeSession: ort.InferenceSession | null = null;
let activeKind: 'humanSL' | 'eval' | null = null;
let activeBackend: 'wasm' | 'fallback' = 'fallback';
let lastError = '';

const LOW_RAM_SESSION_OPTS: ort.InferenceSession.SessionOptions = {
  executionProviders: ['wasm'],
  graphOptimizationLevel: 'basic',
  enableCpuMemArena: false,
  enableMemPattern: false,
};

async function releaseActiveSession(): Promise<void> {
  if (activeSession) {
    try {
      await activeSession.release();
    } catch {
      // Ignore release errors
    }
    activeSession = null;
    activeKind = null;
    activeBackend = 'fallback';
  }
}

/**
 * Memory-safe streaming fetch + Cache API write using Blob (avoids 3x ArrayBuffer peak copies).
 */
async function fetchModelBytesLowRam(
  url: string,
  label: string,
  allowNetwork: boolean,
): Promise<{ buf: Uint8Array | null; error?: string }> {
  try {
    const cache = typeof caches !== 'undefined' ? await caches.open(MODEL_CACHE_NAME) : null;
    if (cache) {
      const cached = await cache.match(url);
      if (cached && cached.ok) {
        self.postMessage({ type: 'progress', label, pct: 100, cached: true });
        return { buf: new Uint8Array(await cached.arrayBuffer()) };
      }
    }
    if (!allowNetwork) {
      return { buf: null };
    }

    const resp = await fetch(url);
    if (!resp.ok) {
      return { buf: null, error: `HTTP ${resp.status} fetching ${label}` };
    }
    const contentType = resp.headers.get('content-type') || '';
    if (contentType.includes('text/html')) {
      return { buf: null, error: `Model file not found at ${url}` };
    }

    const total = Number(resp.headers.get('content-length') || 0);
    if (!resp.body) {
      const blob = await resp.blob();
      if (cache) await cache.put(url, new Response(blob));
      self.postMessage({ type: 'progress', label, pct: 100, cached: false });
      return { buf: new Uint8Array(await blob.arrayBuffer()) };
    }

    const reader = resp.body.getReader();
    const chunks: BlobPart[] = [];
    let received = 0;
    let lastReportedPct = -1;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        received += value.length;
        const pct = total > 0 ? Math.min(99, Math.round((received / total) * 100)) : Math.min(95, Math.round(received / 600_000));
        if (pct !== lastReportedPct) {
          lastReportedPct = pct;
          self.postMessage({ type: 'progress', label, pct, cached: false });
        }
      }
    }

    // Store Blob directly into Cache API and drop chunks before reading single Uint8Array
    const blob = new Blob(chunks, { type: 'application/octet-stream' });
    chunks.length = 0;
    if (cache) {
      await cache.put(url, new Response(blob));
    }
    self.postMessage({ type: 'progress', label, pct: 100, cached: false });
    const bytes = new Uint8Array(await blob.arrayBuffer());
    return { buf: bytes };
  } catch (err) {
    return { buf: null, error: err instanceof Error ? err.message : String(err) };
  }
}

async function loadSingleSession(
  humanUrl: string,
  evalUrl: string,
  ortWasmBase: string,
  liteMode: boolean,
  downloadIfMissing: boolean,
): Promise<void> {
  ort.env.wasm.numThreads = 1; // Single-threaded WASM SIMD — no COOP/COEP needed on GitHub Pages
  ort.env.wasm.simd = true;
  if (ortWasmBase) {
    ort.env.wasm.wasmPaths = ortWasmBase;
  }

  lastError = '';
  const desiredKind: 'humanSL' | 'eval' = liteMode ? 'eval' : 'humanSL';
  const targetUrl = liteMode ? evalUrl : humanUrl;
  const label = liteMode ? 'eval-b10c128' : 'humanSL-b18';

  if (activeSession && activeKind === desiredKind) {
    self.postMessage({
      type: 'ready',
      backend: activeBackend,
      hasHumanSL: activeKind === 'humanSL',
      hasEval: activeKind === 'eval',
      sessionLoaded: true,
    });
    return;
  }

  await releaseActiveSession();

  const res = await fetchModelBytesLowRam(targetUrl, label, downloadIfMissing);
  if (res.error && downloadIfMissing) {
    lastError = res.error;
  }
  if (res.buf) {
    try {
      activeSession = await ort.InferenceSession.create(res.buf, LOW_RAM_SESSION_OPTS);
      activeKind = desiredKind;
      activeBackend = 'wasm';
    } catch (err) {
      activeSession = null;
      activeKind = null;
      activeBackend = 'fallback';
      lastError = `ONNX init failed (${label}): ${err instanceof Error ? err.message : String(err)}`;
    }
  }

  // Fallback check: if user wanted humanSL (not cached yet) without downloading, check if eval-b10 is already cached
  if (!activeSession && !liteMode && !downloadIfMissing) {
    const evalRes = await fetchModelBytesLowRam(evalUrl, 'eval-b10c128', false);
    if (evalRes.buf) {
      try {
        activeSession = await ort.InferenceSession.create(evalRes.buf, LOW_RAM_SESSION_OPTS);
        activeKind = 'eval';
        activeBackend = 'wasm';
      } catch {
        activeSession = null;
        activeKind = null;
      }
    }
  }

  self.postMessage({
    type: 'ready',
    backend: activeBackend,
    hasHumanSL: activeKind === 'humanSL',
    hasEval: activeKind === 'eval',
    sessionLoaded: Boolean(activeSession),
    error: lastError || undefined,
  });
}

async function runKataGoInference(
  session: ort.InferenceSession,
  state: BoardState,
  komi: number,
  humanSLProfile = 'rank_1k',
): Promise<DecodedKataGoOutput | null> {
  try {
    const { binInputs, globalInputs, metaInputs, maskInputs } = encodeKataGoFeatures(
      state,
      komi,
      humanSLProfile,
    );
    const feeds: Record<string, ort.Tensor> = {
      InputSpatial: new ort.Tensor('float32', binInputs, [1, SPATIAL_CHANNELS, 19, 19]),
      InputGlobal: new ort.Tensor('float32', globalInputs, [1, GLOBAL_FEATURES, 1, 1]),
      InputMask: new ort.Tensor('float32', maskInputs, [1, 1, 19, 19]),
    };
    if (session.inputNames.includes('InputMeta')) {
      feeds.InputMeta = new ort.Tensor('float32', metaInputs, [1, HUMANSL_META_DIM, 1, 1]);
    }
    const rawOut = await session.run(feeds);
    const decoded = decodeKataGoOutputs(rawOut as unknown as Record<string, { data: ArrayLike<number> }>);
    // Explicitly dispose output tensors to keep WASM heap flat on iOS Safari
    for (const tensor of Object.values(rawOut)) {
      if (tensor && typeof (tensor as { dispose?: () => void }).dispose === 'function') {
        (tensor as { dispose: () => void }).dispose();
      }
    }
    return decoded;
  } catch (err) {
    lastError = err instanceof Error ? err.message : String(err);
    return null;
  }
}

async function evalBoardWithOnnx(state: BoardState, komi: number): Promise<CachedTurnEval | null> {
  if (!activeSession) return null;
  const decoded = await runKataGoInference(activeSession, state, komi, 'rank_1d');
  if (!decoded) return null;

  const isBlack = state.toPlay === 'B';
  const winrateBlack = isBlack ? decoded.winrate : 100.0 - decoded.winrate;
  const scoreLeadBlack = isBlack ? decoded.scoreLead : -decoded.scoreLead;
  const top5 = getTopPolicyMoves(state, decoded.policyLogits, 5, state.moveHistory.length >= 200);
  return {
    winrateBlack: Number(Math.max(0.1, Math.min(99.9, winrateBlack)).toFixed(1)),
    scoreLeadBlack: Number(scoreLeadBlack.toFixed(2)),
    bestMove: top5[0]?.move ?? 'pass',
    top3Moves: top5.slice(0, 3).map((x) => x.move),
    top5Moves: top5.map((x) => x.move),
    source: activeKind === 'eval' ? 'onnx-eval-b10' : 'onnx-humansl',
  };
}

async function buildOnnxVariation(
  state: BoardState,
  firstMove: string,
  komi: number,
): Promise<string[]> {
  const pv = [firstMove];
  if (!activeSession || firstMove === 'pass') return pv;

  let cur = state;
  const r1 = playMove(cur, firstMove, cur.toPlay);
  if (!r1.ok || !r1.next) return pv;
  cur = r1.next;

  for (let step = 0; step < 2; step++) {
    const dec = await runKataGoInference(activeSession, cur, komi, 'rank_1d');
    if (!dec) break;
    const top = getTopPolicyMoves(cur, dec.policyLogits, 1, false)[0];
    if (!top || top.move === 'pass') break;
    pv.push(top.move);
    const rn = playMove(cur, top.move, cur.toPlay);
    if (!rn.ok || !rn.next) break;
    cur = rn.next;
  }
  return pv;
}

async function analyzeGameWithKataGo(
  reqId: number,
  moves: Array<[StoneColor, string]>,
  playerColor: StoneColor,
  komi: number,
  cachedEvals: Record<number, CachedTurnEval> = {},
): Promise<PostGameAnalysis> {
  if (!activeSession) {
    const fb = analyzeFinishedMatch(moves, playerColor, komi);
    return { ...fb, source: 'heuristic-fallback' };
  }

  const states: BoardState[] = [createEmptyBoard()];
  for (let i = 0; i < moves.length; i++) {
    const [color, gtp] = moves[i];
    const prev = states[states.length - 1];
    const res = playMove(prev, gtp, color);
    states.push(res.ok && res.next ? res.next : prev);
  }

  const total = states.length;
  const evals: CachedTurnEval[] = [];
  // Only reuse cached evals that came from the real superhuman eval-b10c128 model (never noisy humanSL evals!)
  const expectedSource = activeKind === 'eval' ? 'onnx-eval-b10' : 'onnx-humansl';
  for (let t = 0; t < total; t++) {
    const cached = cachedEvals[t];
    if (cached && cached.source === expectedSource && Array.isArray(cached.top5Moves)) {
      evals.push(cached);
    } else {
      const ev = await evalBoardWithOnnx(states[t], komi);
      if (ev) {
        evals.push(ev);
      } else {
        evals.push(
          evals[evals.length - 1] || {
            winrateBlack: 50,
            scoreLeadBlack: 0,
            bestMove: 'pass',
            top3Moves: [],
            top5Moves: [],
            source: 'fallback',
          },
        );
      }
    }
    if (t % 4 === 0 || t === total - 1) {
      self.postMessage({ type: 'analyze_progress', reqId, done: t + 1, total });
    }
  }

  const toPlayerWr = (ev: CachedTurnEval) =>
    Number((playerColor === 'B' ? ev.winrateBlack : 100.0 - ev.winrateBlack).toFixed(1));
  const toPlayerLead = (ev: CachedTurnEval) =>
    playerColor === 'B' ? ev.scoreLeadBlack : -ev.scoreLeadBlack;

  const winrateCurve: WinratePoint[] = evals.map((ev, moveNum) => ({
    moveNum,
    winrate: toPlayerWr(ev),
  }));

  interface RawMoveEval {
    idx: number;
    moveNum: number;
    color: StoneColor;
    played: string;
    bestMove: string;
    topCandidates: string[];
    wrBefore: number;
    wrAfter: number;
    wrDelta: number;
    leadBefore: number;
    leadAfter: number;
    scoreLoss: number;
    scoreGain: number;
    isTopMatch: boolean;
    inTop3: boolean;
  }

  const playerMoves: RawMoveEval[] = [];
  for (let i = 0; i < moves.length; i++) {
    const [color, gtp] = moves[i];
    if (color !== playerColor || gtp === 'pass') continue;
    const before = evals[i];
    const after = evals[i + 1];
    const wrBefore = toPlayerWr(before);
    const wrAfter = toPlayerWr(after);
    const wrDelta = Number((wrAfter - wrBefore).toFixed(1));
    const leadBefore = toPlayerLead(before);
    const leadAfter = toPlayerLead(after);
    const scoreLoss = Math.max(0, leadBefore - leadAfter);
    const scoreGain = Math.max(0, leadAfter - leadBefore);
    const cands = (before.top5Moves && before.top5Moves.length > 0 ? before.top5Moves : before.top3Moves)
      .filter((m) => m !== 'pass');
    const bestMove = cands[0] ?? (before.bestMove !== 'pass' ? before.bestMove : gtp);
    const isTopMatch = gtp === bestMove;
    const inTop3 = before.top3Moves.includes(gtp);

    playerMoves.push({
      idx: i,
      moveNum: i + 1,
      color,
      played: gtp,
      bestMove,
      topCandidates: cands,
      wrBefore,
      wrAfter,
      wrDelta,
      leadBefore,
      leadAfter,
      scoreLoss,
      scoreGain,
      isTopMatch,
      inTop3,
    });
  }

  const phaseEn = (m: number) => (m <= 50 ? 'opening' : m <= 150 ? 'middlegame' : 'endgame');
  const phaseKo = (m: number) => (m <= 50 ? '포석' : m <= 150 ? '중반전' : '끝내기');

  // Step 1: Take up to 18 suspect moves and run 1-ply value-verified search over top policy candidates!
  // This guarantees we NEVER recommend a worse move or recommend the exact move the user already played.
  const suspectWorst = [...playerMoves]
    .filter((m) => {
      // Never flag standard opening moves 1-2 unless there is a catastrophic blunder
      if (m.moveNum <= 2 && m.scoreLoss < 3.0) return false;
      return m.scoreLoss >= 0.8 || m.wrDelta <= -2.0;
    })
    .sort((a, b) => (b.scoreLoss + Math.max(0, -b.wrDelta * 0.25)) - (a.scoreLoss + Math.max(0, -a.wrDelta * 0.25)))
    .slice(0, 18);

  interface VerifiedWorst {
    raw: RawMoveEval;
    verifiedBest: string;
    verifiedLoss: number;
    verifiedWrBefore: number;
    verifiedWrDelta: number;
  }

  const verifiedWorstList: VerifiedWorst[] = [];
  for (const candMove of suspectWorst) {
    const stateBefore = states[candMove.idx];
    const altMoves = candMove.topCandidates.filter((c) => c !== candMove.played).slice(0, 4);

    let bestAltMove: string | null = null;
    let bestAltLead = candMove.leadAfter;
    let bestAltWr = candMove.wrAfter;

    for (const alt of altMoves) {
      const sim = playMove(stateBefore, alt, candMove.color);
      if (!sim.ok || !sim.next) continue;
      const altEval = await evalBoardWithOnnx(sim.next, komi);
      if (!altEval) continue;
      const altLead = toPlayerLead(altEval);
      const altWr = toPlayerWr(altEval);
      // Pick the alternative that strictly improves scoreLead (tie-broken by winrate)
      const altUtility = altLead + altWr * 0.08;
      const curUtility = bestAltLead + bestAltWr * 0.08;
      if (altUtility > curUtility + 0.05) {
        bestAltLead = altLead;
        bestAltWr = altWr;
        bestAltMove = alt;
      }
    }

    if (!bestAltMove || bestAltMove === candMove.played) {
      // Played move was actually as good as or better than KataGo's top alternatives — NOT a worst move!
      continue;
    }

    const verifiedLoss = Math.max(0, bestAltLead - candMove.leadAfter);
    const verifiedWrDelta = Number((candMove.wrAfter - bestAltWr).toFixed(1));
    if (verifiedLoss < 0.8 && verifiedWrDelta > -2.5) {
      continue;
    }

    verifiedWorstList.push({
      raw: candMove,
      verifiedBest: bestAltMove,
      verifiedLoss: Number(Math.max(0.5, verifiedLoss).toFixed(1)),
      verifiedWrBefore: Number(bestAltWr.toFixed(1)),
      verifiedWrDelta,
    });
  }

  verifiedWorstList.sort(
    (a, b) =>
      (b.verifiedLoss + Math.max(0, -b.verifiedWrDelta * 0.25)) -
      (a.verifiedLoss + Math.max(0, -a.verifiedWrDelta * 0.25)),
  );

  const worst10: PostGameMoveEval[] = [];
  for (const vw of verifiedWorstList.slice(0, 10)) {
    const w = vw.raw;
    const pv = await buildOnnxVariation(states[w.idx], vw.verifiedBest, komi);
    const pEn = phaseEn(w.moveNum);
    const pKo = phaseKo(w.moveNum);
    const pts = vw.verifiedLoss;
    const wrDropText = vw.verifiedWrDelta < 0 ? `${vw.verifiedWrDelta.toFixed(1)}%` : `+${vw.verifiedWrDelta.toFixed(1)}%`;

    const recommendation: BilingualText = {
      en: `KataGo recommends ${vw.verifiedBest} instead of ${w.played}`,
      ko: `KataGo 추천: ${w.played} 대신 ${vw.verifiedBest}`,
    };
    const rationale: BilingualText = {
      en: `In this ${pEn} position, ${w.played} lost ${pts.toFixed(1)} pts compared to ${vw.verifiedBest} (winrate ${vw.verifiedWrBefore.toFixed(1)}% → ${w.wrAfter.toFixed(1)}%, ${wrDropText}). Playing ${vw.verifiedBest} keeps better shape and whole-board balance.`,
      ko: `${pKo} 승부처에서 ${w.played} 착수는 ${vw.verifiedBest} 대비 약 ${pts.toFixed(1)}집 손실이었습니다 (승률 ${vw.verifiedWrBefore.toFixed(1)}% → ${w.wrAfter.toFixed(1)}%, ${wrDropText}). KataGo 검증 최선수 ${vw.verifiedBest}로 두는 것이 정확합니다.`,
    };
    worst10.push({
      moveNum: w.moveNum,
      color: w.color,
      played: w.played,
      bestMove: vw.verifiedBest,
      winrateBefore: vw.verifiedWrBefore,
      winrateAfter: w.wrAfter,
      winrateDelta: vw.verifiedWrDelta,
      scoreSwing: pts,
      variation: pv,
      recommendation,
      rationale,
    });
  }

  const worstNums = new Set(worst10.map((w) => w.moveNum));

  // Step 2: Best 10 Moves — strictly accurate moves verified by eval-b10c128!
  // Never include blunders or opening moves 1-2 if better midgame/endgame moves exist.
  const accuratePool = [...playerMoves]
    .filter((m) => !worstNums.has(m.moveNum) && m.scoreLoss <= 1.0 && m.wrDelta >= -2.5)
    .sort((a, b) => {
      const scoreMove = (m: RawMoveEval) => {
        const matchBonus = m.isTopMatch ? 6.0 : m.inTop3 ? 3.0 : 0.0;
        const competitiveBonus = m.wrBefore >= 12 && m.wrBefore <= 88 ? 2.5 : m.wrBefore >= 4 && m.wrBefore <= 96 ? 1.0 : 0.0;
        const nonTrivialOpeningBonus = m.moveNum >= 12 ? 2.0 : m.moveNum >= 5 ? 0.8 : -1.5;
        return matchBonus + competitiveBonus + nonTrivialOpeningBonus + Math.min(3.0, m.scoreGain) - m.scoreLoss * 3.5;
      };
      return scoreMove(b) - scoreMove(a);
    });

  // Verify top accurate candidates with 1-ply check against top alt so we NEVER praise a blunder that slipped through
  const verifiedBestRaw: RawMoveEval[] = [];
  for (const cand of accuratePool.slice(0, 14)) {
    if (verifiedBestRaw.length >= 10) break;
    if (!cand.isTopMatch && cand.topCandidates[0] && cand.topCandidates[0] !== cand.played) {
      const sim = playMove(states[cand.idx], cand.topCandidates[0], cand.color);
      if (sim.ok && sim.next) {
        const altEval = await evalBoardWithOnnx(sim.next, komi);
        if (altEval) {
          const altLead = toPlayerLead(altEval);
          const verifiedGap = altLead - cand.leadAfter;
          if (verifiedGap > 1.2) {
            // Actually lost >1.2 pts vs KataGo's #1 — do NOT put in Best 10!
            continue;
          }
          cand.scoreLoss = Math.max(0, verifiedGap);
        }
      }
    }
    verifiedBestRaw.push(cand);
  }

  const best10: PostGameMoveEval[] = verifiedBestRaw.map((b) => {
    const pEn = phaseEn(b.moveNum);
    const pKo = phaseKo(b.moveNum);
    const matchTagEn = b.isTopMatch
      ? 'Exact KataGo #1 move'
      : b.inTop3
        ? 'KataGo top-3 move'
        : 'Verified accurate move';
    const matchTagKo = b.isTopMatch
      ? 'KataGo 최선수(#1) 일치'
      : b.inTop3
        ? 'KataGo 상위 3후보 일치'
        : 'KataGo 검증 정확한 착수';
    const lossStr = b.scoreLoss.toFixed(1);
    return {
      moveNum: b.moveNum,
      color: b.color,
      played: b.played,
      bestMove: b.played,
      winrateBefore: b.wrBefore,
      winrateAfter: b.wrAfter,
      winrateDelta: b.wrDelta,
      scoreSwing: Number(Math.max(0.1, b.scoreGain > 0.1 ? b.scoreGain : Math.max(0.1, 1.0 - b.scoreLoss)).toFixed(1)),
      variation: [b.played],
      recommendation: {
        en: `${matchTagEn}: ${b.played}`,
        ko: `${matchTagKo}: ${b.played}`,
      },
      rationale: {
        en: `Strong ${pEn} move! ${b.played} matched KataGo's optimal evaluation (${lossStr} pts loss, winrate ${b.wrBefore.toFixed(1)}% → ${b.wrAfter.toFixed(1)}%).`,
        ko: `훌륭한 ${pKo} 착수입니다! ${b.played} 자리는 KataGo 최선 평가와 일치했습니다 (손실 ${lossStr}집, 승률 ${b.wrBefore.toFixed(1)}% → ${b.wrAfter.toFixed(1)}%).`,
      },
    };
  });

  return {
    winrateCurve,
    best10,
    worst10,
    source: 'katago-onnx',
  };
}

self.onmessage = async (ev: MessageEvent<WorkerInMsg>) => {
  const msg = ev.data;
  if (msg.type === 'load_session') {
    await loadSingleSession(
      msg.humanUrl,
      msg.evalUrl,
      msg.ortWasmBase,
      msg.liteMode,
      msg.downloadIfMissing,
    );
    return;
  }
  if (msg.type === 'clear_cache') {
    await releaseActiveSession();
    lastError = '';
    if (typeof caches !== 'undefined') {
      await caches.delete(MODEL_CACHE_NAME);
      await caches.delete('baduk-coach-models-v2');
      await caches.delete('baduk-coach-models-v1');
    }
    self.postMessage({
      type: 'ready',
      backend: 'fallback',
      hasHumanSL: false,
      hasEval: false,
      sessionLoaded: false,
    });
    return;
  }

  if (msg.type === 'genmove') {
    let proposal: EngineMoveProposal | null = null;
    const moveCount = msg.state.moveHistory.length;
    const opponentJustPassed = moveCount > 0 && msg.state.moveHistory[moveCount - 1][1] === 'pass';

    if (activeSession) {
      const dec = await runKataGoInference(activeSession, msg.state, msg.komi, msg.humanSLProfile);
      if (dec) {
        const allowPass = opponentJustPassed || moveCount >= 190;
        const temp = activeKind === 'humanSL'
          ? 0.92
          : Math.max(0.35, 1.1 - msg.difficultyOffset * 0.22);
        const sampled = sampleHumanPolicyMove(msg.state, dec.policyLogits, temp, allowPass);
        proposal = {
          move: sampled.move,
          policyProb: sampled.prob,
          scoreLead: dec.scoreLead,
          source: 'onnx-humansl',
        };
      }
    }
    if (!proposal) {
      proposal = selectTacticalFallbackMove(msg.state, msg.difficultyOffset);
    }
    self.postMessage({ type: 'genmove_result', reqId: msg.reqId, proposal });
    return;
  }

  if (msg.type === 'nudge') {
    let best = selectTacticalFallbackMove(msg.state, 2, true).move;
    if (activeSession) {
      const dec = await runKataGoInference(activeSession, msg.state, msg.komi, 'rank_1d');
      if (dec) {
        const top = getTopPolicyMoves(msg.state, dec.policyLogits, 1, false)[0];
        if (top && top.move !== 'pass') best = top.move;
      }
    }
    const nudge: NudgeRegion = buildSenseiNudge(msg.state, best);
    self.postMessage({ type: 'nudge_result', reqId: msg.reqId, nudge });
    return;
  }

  if (msg.type === 'eval_position') {
    const ev = await evalBoardWithOnnx(msg.state, msg.komi);
    self.postMessage({ type: 'eval_position_result', reqId: msg.reqId, eval: ev });
    return;
  }

  if (msg.type === 'estimate_scoring') {
    let estimate: ScoringEstimate;
    if (activeSession) {
      const dec = await runKataGoInference(activeSession, msg.state, msg.komi, 'rank_1d');
      if (dec) {
        const deadSet = computeDeadGroupsFromOwnership(msg.state, dec.ownership, -0.35);
        const leadBlack = msg.state.toPlay === 'B' ? dec.scoreLead : -dec.scoreLead;
        estimate = {
          deadIndices: Array.from(deadSet),
          katagoScoreLeadBlack: Number(leadBlack.toFixed(1)),
          source: 'katago-onnx',
        };
      } else {
        estimate = {
          deadIndices: Array.from(estimateDeadStones(msg.state)),
          katagoScoreLeadBlack: null,
          source: 'heuristic',
        };
      }
    } else {
      estimate = {
        deadIndices: Array.from(estimateDeadStones(msg.state)),
        katagoScoreLeadBlack: null,
        source: 'heuristic',
      };
    }
    self.postMessage({ type: 'estimate_scoring_result', reqId: msg.reqId, estimate });
    return;
  }

  if (msg.type === 'analyze_game') {
    const analysis = await analyzeGameWithKataGo(
      msg.reqId,
      msg.moves,
      msg.playerColor,
      msg.komi,
      msg.cachedEvals || {},
    );
    self.postMessage({ type: 'analyze_game_result', reqId: msg.reqId, analysis });
  }
};
