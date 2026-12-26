/// <reference lib="webworker" />
import * as ort from 'onnxruntime-web';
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

const MODEL_CACHE_NAME = 'baduk-coach-models-v2';

export interface CachedTurnEval {
  winrateBlack: number; // 0..100
  scoreLeadBlack: number; // points from Black's perspective
  bestMove: string;
  top3Moves: string[];
  source: 'onnx-eval' | 'fallback';
}

interface InitMsg {
  type: 'init';
  liteMode: boolean;
  humanUrl: string;
  evalUrl: string;
  ortWasmBase: string;
}

interface DownloadMsg {
  type: 'download_models';
  liteMode: boolean;
  humanUrl: string;
  evalUrl: string;
  ortWasmBase: string;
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

interface AnalyzeGameMsg {
  type: 'analyze_game';
  reqId: number;
  moves: Array<[StoneColor, string]>;
  playerColor: StoneColor;
  komi: number;
  cachedEvals?: Record<number, CachedTurnEval>;
}

type WorkerInMsg =
  | InitMsg
  | DownloadMsg
  | ClearCacheMsg
  | PlayMsg
  | NudgeMsg
  | EvalPosMsg
  | AnalyzeGameMsg;

let humanSession: ort.InferenceSession | null = null;
let evalSession: ort.InferenceSession | null = null;
let activeBackend: 'webgpu' | 'wasm' | 'fallback' = 'fallback';
let lastError = '';

async function hasWebGpuAdapter(): Promise<boolean> {
  if (typeof navigator === 'undefined' || !('gpu' in navigator)) return false;
  try {
    const gpu = (navigator as unknown as { gpu: { requestAdapter(): Promise<unknown> } }).gpu;
    const adapter = await gpu.requestAdapter();
    return Boolean(adapter);
  } catch {
    return false;
  }
}

async function createSessionSafe(
  buf: ArrayBuffer,
  preferWebGpu: boolean,
): Promise<{ session: ort.InferenceSession; backend: 'webgpu' | 'wasm' }> {
  if (preferWebGpu) {
    try {
      const session = await ort.InferenceSession.create(buf, {
        executionProviders: ['webgpu', 'wasm'],
      });
      return { session, backend: 'webgpu' };
    } catch {
      // Cleanly fall back to pure WASM SIMD if WebGPU shader/adapter fails on this device
    }
  }
  const session = await ort.InferenceSession.create(buf, {
    executionProviders: ['wasm'],
  });
  return { session, backend: 'wasm' };
}

async function fetchWithCacheAndProgress(
  url: string,
  label: string,
  allowNetwork: boolean,
): Promise<{ buf: ArrayBuffer | null; error?: string }> {
  try {
    const cache = typeof caches !== 'undefined' ? await caches.open(MODEL_CACHE_NAME) : null;
    if (cache) {
      const cached = await cache.match(url);
      if (cached && cached.ok) {
        self.postMessage({ type: 'progress', label, pct: 100, cached: true });
        return { buf: await cached.arrayBuffer() };
      }
    }
    if (!allowNetwork) {
      return { buf: null };
    }

    const resp = await fetch(url);
    if (!resp.ok) {
      return { buf: null, error: `HTTP ${resp.status} fetching ${label} (${url})` };
    }
    const contentType = resp.headers.get('content-type') || '';
    if (contentType.includes('text/html')) {
      return { buf: null, error: `Model file not found at ${url} (received HTML)` };
    }

    const total = Number(resp.headers.get('content-length') || 0);
    if (!resp.body) {
      const buf = await resp.arrayBuffer();
      if (cache) await cache.put(url, new Response(buf.slice(0)));
      self.postMessage({ type: 'progress', label, pct: 100, cached: false });
      return { buf };
    }

    const reader = resp.body.getReader();
    const chunks: Uint8Array[] = [];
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
    const combined = new Uint8Array(received);
    let offset = 0;
    for (const c of chunks) {
      combined.set(c, offset);
      offset += c.length;
    }
    if (cache) {
      await cache.put(url, new Response(combined.buffer.slice(0)));
    }
    self.postMessage({ type: 'progress', label, pct: 100, cached: false });
    return { buf: combined.buffer };
  } catch (err) {
    return { buf: null, error: err instanceof Error ? err.message : String(err) };
  }
}

async function tryLoadSessions(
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
  const preferWebGpu = await hasWebGpuAdapter();
  const errors: string[] = [];

  // 1. Load Eval b10c128 (~6 MB) first — fast feedback & powers Winrate Graph + Sensei Nudge
  if (!evalSession) {
    const res = await fetchWithCacheAndProgress(evalUrl, 'eval-b10c128', downloadIfMissing);
    if (res.error && downloadIfMissing) errors.push(res.error);
    if (res.buf) {
      try {
        const created = await createSessionSafe(res.buf, preferWebGpu);
        evalSession = created.session;
        activeBackend = created.backend;
      } catch (err) {
        evalSession = null;
        errors.push(`Eval ONNX init failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  // 2. Load HumanSL b18c384nbt (~53.8 MB) unless liteMode is enabled
  if (!liteMode && !humanSession) {
    const res = await fetchWithCacheAndProgress(humanUrl, 'humanSL-b18', downloadIfMissing);
    if (res.error && downloadIfMissing) errors.push(res.error);
    if (res.buf) {
      try {
        const created = await createSessionSafe(res.buf, preferWebGpu);
        humanSession = created.session;
        activeBackend = created.backend;
      } catch (err) {
        humanSession = null;
        errors.push(`HumanSL ONNX init failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  if (!humanSession && !evalSession) {
    activeBackend = 'fallback';
  }
  lastError = errors.join(' | ');

  self.postMessage({
    type: 'ready',
    backend: activeBackend,
    hasHumanSL: Boolean(humanSession),
    hasEval: Boolean(evalSession),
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
    return decodeKataGoOutputs(rawOut as unknown as Record<string, { data: ArrayLike<number> }>);
  } catch (err) {
    lastError = err instanceof Error ? err.message : String(err);
    return null;
  }
}

async function evalBoardWithOnnx(state: BoardState, komi: number): Promise<CachedTurnEval | null> {
  const sess = evalSession || humanSession;
  if (!sess) return null;
  const decoded = await runKataGoInference(sess, state, komi, 'rank_1d');
  if (!decoded) return null;

  const isBlack = state.toPlay === 'B';
  const winrateBlack = isBlack ? decoded.winrate : 100.0 - decoded.winrate;
  const scoreLeadBlack = isBlack ? decoded.scoreLead : -decoded.scoreLead;
  const top3 = getTopPolicyMoves(state, decoded.policyLogits, 3, state.moveHistory.length >= 200);
  return {
    winrateBlack: Number(Math.max(0.1, Math.min(99.9, winrateBlack)).toFixed(1)),
    scoreLeadBlack: Number(scoreLeadBlack.toFixed(2)),
    bestMove: top3[0]?.move ?? 'pass',
    top3Moves: top3.map((x) => x.move),
    source: 'onnx-eval',
  };
}

async function buildOnnxVariation(
  state: BoardState,
  firstMove: string,
  komi: number,
): Promise<string[]> {
  const pv = [firstMove];
  const sess = evalSession || humanSession;
  if (!sess || firstMove === 'pass') return pv;

  let cur = state;
  const r1 = playMove(cur, firstMove, cur.toPlay);
  if (!r1.ok || !r1.next) return pv;
  cur = r1.next;

  for (let step = 0; step < 2; step++) {
    const dec = await runKataGoInference(sess, cur, komi, 'rank_1d');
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
  if (!evalSession && !humanSession) {
    const fb = analyzeFinishedMatch(moves, playerColor, komi);
    return { ...fb, source: 'heuristic-fallback' };
  }

  // Build states for turns 0..moves.length
  const states: BoardState[] = [createEmptyBoard()];
  for (let i = 0; i < moves.length; i++) {
    const [color, gtp] = moves[i];
    const prev = states[states.length - 1];
    const res = playMove(prev, gtp, color);
    states.push(res.ok && res.next ? res.next : prev);
  }

  const total = states.length;
  const evals: CachedTurnEval[] = [];
  for (let t = 0; t < total; t++) {
    const cached = cachedEvals[t];
    if (cached && cached.source === 'onnx-eval') {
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
    wrBefore: number;
    wrAfter: number;
    wrDelta: number;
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
    const bestMove = before.bestMove !== 'pass' ? before.bestMove : gtp;
    const isTopMatch = gtp === bestMove;
    const inTop3 = before.top3Moves.includes(gtp);

    playerMoves.push({
      idx: i,
      moveNum: i + 1,
      color,
      played: gtp,
      bestMove,
      wrBefore,
      wrAfter,
      wrDelta,
      scoreLoss,
      scoreGain,
      isTopMatch,
      inTop3,
    });
  }

  const phaseEn = (m: number) => (m <= 50 ? 'opening' : m <= 150 ? 'middlegame' : 'endgame');
  const phaseKo = (m: number) => (m <= 50 ? '포석' : m <= 150 ? '중반전' : '끝내기');

  // Top 10 Worst Moves by KataGo point loss + winrate drop
  const worstRaw = [...playerMoves]
    .filter((m) => !m.isTopMatch || m.scoreLoss >= 0.8)
    .sort((a, b) => (b.scoreLoss + Math.max(0, -b.wrDelta * 0.25)) - (a.scoreLoss + Math.max(0, -a.wrDelta * 0.25)))
    .slice(0, 10);

  const worst10: PostGameMoveEval[] = [];
  for (const w of worstRaw) {
    const pv = w.bestMove !== w.played
      ? await buildOnnxVariation(states[w.idx], w.bestMove, komi)
      : [w.played];
    const pEn = phaseEn(w.moveNum);
    const pKo = phaseKo(w.moveNum);
    const pts = Number(Math.max(0.1, w.scoreLoss).toFixed(1));
    const wrDropText = w.wrDelta < 0 ? `${w.wrDelta.toFixed(1)}%` : `+${w.wrDelta.toFixed(1)}%`;

    const recommendation: BilingualText = {
      en: `KataGo recommends ${w.bestMove} instead of ${w.played}`,
      ko: `KataGo 추천: ${w.played} 대신 ${w.bestMove}`,
    };
    const rationale: BilingualText = {
      en: `In this ${pEn} position, ${w.played} lost ${pts.toFixed(1)} pts (winrate ${w.wrBefore.toFixed(1)}% → ${w.wrAfter.toFixed(1)}%, ${wrDropText}). KataGo's top choice ${w.bestMove} keeps initiative and preserves better whole-board balance.`,
      ko: `${pKo} 승부처에서 ${w.played} 착수는 약 ${pts.toFixed(1)}집 손실이었습니다 (승률 ${w.wrBefore.toFixed(1)}% → ${w.wrAfter.toFixed(1)}%, ${wrDropText}). KataGo 최선수 ${w.bestMove}로 두어 선수와 반상 균형을 지키는 것이 정확합니다.`,
    };
    worst10.push({
      moveNum: w.moveNum,
      color: w.color,
      played: w.played,
      bestMove: w.bestMove,
      winrateBefore: w.wrBefore,
      winrateAfter: w.wrAfter,
      winrateDelta: w.wrDelta,
      scoreSwing: pts,
      variation: pv,
      recommendation,
      rationale,
    });
  }

  const worstNums = new Set(worst10.map((w) => w.moveNum));

  // Top 10 Best Moves: KataGo top-1/top-3 matches with lowest loss / highest positive swing
  const bestPool = [...playerMoves]
    .filter((m) => !worstNums.has(m.moveNum))
    .sort((a, b) => {
      const sa = (a.isTopMatch ? 6.0 : a.inTop3 ? 2.5 : 0) + a.scoreGain + Math.max(0, a.wrDelta * 0.2) - a.scoreLoss * 2.0;
      const sb = (b.isTopMatch ? 6.0 : b.inTop3 ? 2.5 : 0) + b.scoreGain + Math.max(0, b.wrDelta * 0.2) - b.scoreLoss * 2.0;
      return sb - sa;
    });

  const chosenBestRaw = (bestPool.length >= 3 ? bestPool : [...playerMoves]).slice(0, 10);
  const best10: PostGameMoveEval[] = chosenBestRaw.map((b) => {
    const pEn = phaseEn(b.moveNum);
    const pKo = phaseKo(b.moveNum);
    const matchTagEn = b.isTopMatch
      ? 'Exact KataGo #1 move'
      : b.inTop3
        ? 'KataGo top-3 candidate'
        : 'Accurate +2 rank choice';
    const matchTagKo = b.isTopMatch
      ? 'KataGo 최선수(#1) 일치'
      : b.inTop3
        ? 'KataGo 상위 3후보 일치'
        : '정확한 +2급 감각의 호수';
    return {
      moveNum: b.moveNum,
      color: b.color,
      played: b.played,
      bestMove: b.bestMove,
      winrateBefore: b.wrBefore,
      winrateAfter: b.wrAfter,
      winrateDelta: b.wrDelta,
      scoreSwing: Number(Math.max(0.2, b.scoreGain > 0.1 ? b.scoreGain : Math.max(0.2, 1.5 - b.scoreLoss)).toFixed(1)),
      variation: [b.played],
      recommendation: {
        en: `${matchTagEn}: ${b.played}`,
        ko: `${matchTagKo}: ${b.played}`,
      },
      rationale: {
        en: `Strong ${pEn} decision! ${b.played} aligned closely with KataGo's evaluation (loss only ${b.scoreLoss.toFixed(1)} pts, winrate ${b.wrBefore.toFixed(1)}% → ${b.wrAfter.toFixed(1)}%).`,
        ko: `훌륭한 ${pKo} 착수입니다! ${b.played} 자리는 KataGo 평가와 일치하며 손실이 ${b.scoreLoss.toFixed(1)}집에 불과했습니다 (승률 ${b.wrBefore.toFixed(1)}% → ${b.wrAfter.toFixed(1)}%).`,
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
  if (msg.type === 'init') {
    await tryLoadSessions(msg.humanUrl, msg.evalUrl, msg.ortWasmBase, msg.liteMode, false);
    return;
  }
  if (msg.type === 'download_models') {
    await tryLoadSessions(msg.humanUrl, msg.evalUrl, msg.ortWasmBase, msg.liteMode, true);
    return;
  }
  if (msg.type === 'clear_cache') {
    humanSession = null;
    evalSession = null;
    activeBackend = 'fallback';
    lastError = '';
    if (typeof caches !== 'undefined') {
      await caches.delete(MODEL_CACHE_NAME);
      await caches.delete('baduk-coach-models-v1');
    }
    self.postMessage({ type: 'ready', backend: activeBackend, hasHumanSL: false, hasEval: false });
    return;
  }

  if (msg.type === 'genmove') {
    let proposal: EngineMoveProposal | null = null;
    const moveCount = msg.state.moveHistory.length;
    const opponentJustPassed = moveCount > 0 && msg.state.moveHistory[moveCount - 1][1] === 'pass';

    if (humanSession) {
      const dec = await runKataGoInference(humanSession, msg.state, msg.komi, msg.humanSLProfile);
      if (dec) {
        // Pass-gating: prevent premature passing in opening/midgame; allow pass late or when opponent passed
        const allowPass = opponentJustPassed || moveCount >= 190;
        const sampled = sampleHumanPolicyMove(msg.state, dec.policyLogits, 0.92, allowPass);
        proposal = {
          move: sampled.move,
          policyProb: sampled.prob,
          scoreLead: dec.scoreLead,
          source: 'onnx-humansl',
        };
      }
    } else if (evalSession) {
      const dec = await runKataGoInference(evalSession, msg.state, msg.komi, msg.humanSLProfile);
      if (dec) {
        const temp = Math.max(0.35, 1.1 - msg.difficultyOffset * 0.2);
        const allowPass = opponentJustPassed || moveCount >= 190;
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
    const sess = evalSession || humanSession;
    if (sess) {
      const dec = await runKataGoInference(sess, msg.state, msg.komi, 'rank_1d');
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
