/// <reference lib="webworker" />
import * as ort from 'onnxruntime-web';
import {
  GLOBAL_FEATURES,
  HUMANSL_META_DIM,
  SPATIAL_CHANNELS,
  encodeKataGoFeatures,
} from './features';
import {
  buildSenseiNudge,
  sampleHumanPolicyMove,
  selectTacticalFallbackMove,
  type EngineMoveProposal,
  type NudgeRegion,
} from './humanPolicy';
import type { BoardState } from '../go/rules';

const MODEL_CACHE_NAME = 'baduk-coach-models-v1';

interface InitMsg {
  type: 'init';
  liteMode: boolean;
  humanUrl: string;
  evalUrl: string;
}

interface DownloadMsg {
  type: 'download_models';
  liteMode: boolean;
  humanUrl: string;
  evalUrl: string;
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

type WorkerInMsg = InitMsg | DownloadMsg | ClearCacheMsg | PlayMsg | NudgeMsg;

let humanSession: ort.InferenceSession | null = null;
let evalSession: ort.InferenceSession | null = null;
let activeBackend: 'webgpu' | 'wasm' | 'fallback' = 'fallback';

async function detectProviders(): Promise<ort.InferenceSession.ExecutionProviderConfig[]> {
  const hasWebGpu = typeof navigator !== 'undefined' && 'gpu' in navigator;
  if (hasWebGpu) {
    try {
      const adapter = await (navigator as unknown as { gpu: { requestAdapter(): Promise<unknown> } }).gpu.requestAdapter();
      if (adapter) {
        return ['webgpu', 'wasm'];
      }
    } catch {
      // Fall through to WASM
    }
  }
  return ['wasm'];
}

async function fetchWithCacheAndProgress(url: string, label: string): Promise<ArrayBuffer | null> {
  try {
    const cache = typeof caches !== 'undefined' ? await caches.open(MODEL_CACHE_NAME) : null;
    if (cache) {
      const cached = await cache.match(url);
      if (cached && cached.ok) {
        self.postMessage({ type: 'progress', label, pct: 100, cached: true });
        return await cached.arrayBuffer();
      }
    }
    const resp = await fetch(url);
    if (!resp.ok) return null;
    const total = Number(resp.headers.get('content-length') || 0);
    if (!resp.body) {
      const buf = await resp.arrayBuffer();
      if (cache) await cache.put(url, new Response(buf.slice(0)));
      return buf;
    }
    const reader = resp.body.getReader();
    const chunks: Uint8Array[] = [];
    let received = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        received += value.length;
        if (total > 0) {
          self.postMessage({
            type: 'progress',
            label,
            pct: Math.min(99, Math.round((received / total) * 100)),
            cached: false,
          });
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
    return combined.buffer;
  } catch {
    return null;
  }
}

async function tryLoadCachedSessions(humanUrl: string, evalUrl: string, liteMode: boolean, downloadIfMissing: boolean): Promise<void> {
  ort.env.wasm.numThreads = 1; // Single-threaded WASM SIMD — no COOP/COEP needed on GitHub Pages
  ort.env.wasm.simd = true;

  const providers = await detectProviders();
  const hasCache = typeof caches !== 'undefined';
  const cache = hasCache ? await caches.open(MODEL_CACHE_NAME) : null;

  const evalReady = downloadIfMissing || Boolean(cache && (await cache.match(evalUrl)));
  const humanReady = !liteMode && (downloadIfMissing || Boolean(cache && (await cache.match(humanUrl))));

  if (evalReady) {
    const buf = await fetchWithCacheAndProgress(evalUrl, 'evalLite');
    if (buf) {
      try {
        evalSession = await ort.InferenceSession.create(buf, { executionProviders: providers });
        activeBackend = providers[0] === 'webgpu' ? 'webgpu' : 'wasm';
      } catch {
        evalSession = null;
      }
    }
  }

  if (humanReady) {
    const buf = await fetchWithCacheAndProgress(humanUrl, 'humanSL');
    if (buf) {
      try {
        humanSession = await ort.InferenceSession.create(buf, { executionProviders: providers });
        activeBackend = providers[0] === 'webgpu' ? 'webgpu' : 'wasm';
      } catch {
        humanSession = null;
      }
    }
  }

  self.postMessage({
    type: 'ready',
    backend: activeBackend,
    hasHumanSL: Boolean(humanSession),
    hasEval: Boolean(evalSession),
  });
}

async function runOnnxPolicy(
  session: ort.InferenceSession,
  state: BoardState,
  komi: number,
  humanSLProfile: string,
  includeMeta: boolean,
): Promise<{ policy: Float32Array; scoreLead: number } | null> {
  try {
    const { binInputs, globalInputs, metaInputs } = encodeKataGoFeatures(state, komi, humanSLProfile);
    const feeds: Record<string, ort.Tensor> = {
      [session.inputNames[0]]: new ort.Tensor('float32', binInputs, [1, SPATIAL_CHANNELS, 19, 19]),
      [session.inputNames[1]]: new ort.Tensor('float32', globalInputs, [1, GLOBAL_FEATURES]),
    };
    if (includeMeta && session.inputNames.length >= 3) {
      feeds[session.inputNames[2]] = new ort.Tensor('float32', metaInputs, [1, HUMANSL_META_DIM]);
    }
    const out = await session.run(feeds);
    const policyTensor = out[session.outputNames[0]];
    const policy = policyTensor.data as Float32Array;
    const scoreLead = session.outputNames.length > 1 ? Number((out[session.outputNames[1]].data as Float32Array)[0] || 0) : 0;
    return { policy, scoreLead };
  } catch {
    return null;
  }
}

self.onmessage = async (ev: MessageEvent<WorkerInMsg>) => {
  const msg = ev.data;
  if (msg.type === 'init') {
    await tryLoadCachedSessions(msg.humanUrl, msg.evalUrl, msg.liteMode, false);
    return;
  }
  if (msg.type === 'download_models') {
    await tryLoadCachedSessions(msg.humanUrl, msg.evalUrl, msg.liteMode, true);
    return;
  }
  if (msg.type === 'clear_cache') {
    humanSession = null;
    evalSession = null;
    activeBackend = 'fallback';
    if (typeof caches !== 'undefined') {
      await caches.delete(MODEL_CACHE_NAME);
    }
    self.postMessage({ type: 'ready', backend: activeBackend, hasHumanSL: false, hasEval: false });
    return;
  }
  if (msg.type === 'genmove') {
    let proposal: EngineMoveProposal | null = null;
    if (humanSession) {
      const res = await runOnnxPolicy(humanSession, msg.state, msg.komi, msg.humanSLProfile, true);
      if (res) {
        const sampled = sampleHumanPolicyMove(msg.state, res.policy, 0.95, msg.state.moveHistory.length > 210);
        proposal = {
          move: sampled.move,
          policyProb: sampled.prob,
          scoreLead: res.scoreLead,
          source: 'onnx-humansl',
        };
      }
    } else if (evalSession) {
      const res = await runOnnxPolicy(evalSession, msg.state, msg.komi, msg.humanSLProfile, false);
      if (res) {
        const temp = Math.max(0.4, 1.15 - msg.difficultyOffset * 0.2);
        const sampled = sampleHumanPolicyMove(msg.state, res.policy, temp, msg.state.moveHistory.length > 210);
        proposal = {
          move: sampled.move,
          policyProb: sampled.prob,
          scoreLead: res.scoreLead,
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
    let best = selectTacticalFallbackMove(msg.state, 2).move;
    const sess = evalSession || humanSession;
    if (sess) {
      const res = await runOnnxPolicy(sess, msg.state, msg.komi, 'rank_1d', Boolean(!evalSession && humanSession));
      if (res) {
        best = sampleHumanPolicyMove(msg.state, res.policy, 0.2, false).move;
      }
    }
    const nudge: NudgeRegion = buildSenseiNudge(msg.state, best);
    self.postMessage({ type: 'nudge_result', reqId: msg.reqId, nudge });
  }
};
