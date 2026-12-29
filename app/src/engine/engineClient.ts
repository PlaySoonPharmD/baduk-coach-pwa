import type { BoardState } from '../go/rules';
import type { PostGameAnalysis, StoneColor } from '../types';
import {
  analyzeFinishedMatch,
  buildSenseiNudge,
  estimateDeadStones,
  selectTacticalFallbackMove,
  type EngineMoveProposal,
  type NudgeRegion,
} from './humanPolicy';
import type { CachedTurnEval, ScoringEstimate } from './worker';

export type { CachedTurnEval, ScoringEstimate };

const MODEL_CACHE_NAME = 'baduk-coach-models-v3';
const CRASH_GUARD_KEY = 'baduk_coach_onnx_loading_v2';
const FORCE_LITE_KEY = 'baduk_coach_force_lite_v2';

export interface EngineStatus {
  backend: 'webgpu' | 'wasm' | 'fallback';
  hasHumanSL: boolean;
  hasEval: boolean;
  sessionLoaded: boolean;
  effectiveLiteMode: boolean;
  isMobilePhone: boolean;
  crashFallbackActive: boolean;
  downloading: boolean;
  progressLabel: string;
  progressPct: number;
  error?: string;
}

type StatusListener = (status: EngineStatus) => void;

function resolvePageAssetUrl(relPath: string): string {
  if (typeof window !== 'undefined' && window.location?.href) {
    try {
      return new URL(relPath, window.location.href).href;
    } catch {
      return relPath;
    }
  }
  return relPath;
}

/** Detect iPhones / small mobile phones so we free WASM memory when leaving the Match tab. */
export function isConstrainedMobilePhone(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  return /iPhone|iPod/i.test(ua) || (/Android/i.test(ua) && /Mobile/i.test(ua));
}

function readCrashGuardForceLite(): boolean {
  if (typeof localStorage === 'undefined') return false;
  try {
    // If a previous session crashed mid-load or mid-inference of humanSL-b18-int8,
    // automatically lock this device to safe 6 MB Eval-b10 Lite Mode instead of looping!
    const interrupted = localStorage.getItem(CRASH_GUARD_KEY);
    if (interrupted === 'humanSL') {
      localStorage.removeItem(CRASH_GUARD_KEY);
      localStorage.setItem(FORCE_LITE_KEY, '1');
      return true;
    }
    return localStorage.getItem(FORCE_LITE_KEY) === '1';
  } catch {
    return false;
  }
}

export class BadukEngineClient {
  private worker: Worker | null = null;
  private reqCounter = 1;
  private pendingMove = new Map<number, (p: EngineMoveProposal) => void>();
  private pendingNudge = new Map<number, (n: NudgeRegion) => void>();
  private pendingEval = new Map<number, (e: CachedTurnEval | null) => void>();
  private pendingScoring = new Map<number, (s: ScoringEstimate) => void>();
  private pendingAnalyze = new Map<
    number,
    { resolve: (a: PostGameAnalysis) => void; onProgress?: (done: number, total: number) => void }
  >();
  private pendingLoadResolvers: Array<() => void> = [];
  private listeners = new Set<StatusListener>();
  private readonly mobilePhone = isConstrainedMobilePhone();
  private forceLite = readCrashGuardForceLite();
  private loadedKind: 'humanSL' | 'eval' | null = null;
  private status: EngineStatus = {
    backend: 'fallback',
    hasHumanSL: false,
    hasEval: false,
    sessionLoaded: false,
    effectiveLiteMode: this.forceLite,
    isMobilePhone: this.mobilePhone,
    crashFallbackActive: this.forceLite,
    downloading: false,
    progressLabel: '',
    progressPct: 0,
  };

  private get humanUrl(): string {
    return resolvePageAssetUrl('./models/b18c384nbt-humanv0-int8.onnx');
  }
  private get evalUrl(): string {
    return resolvePageAssetUrl('./models/eval-b10c128-fp16.onnx');
  }
  private get ortWasmBase(): string {
    return resolvePageAssetUrl('./ort/');
  }

  private resolveEffectiveLite(userLiteMode: boolean): boolean {
    return userLiteMode || this.forceLite;
  }

  private ensureWorker(): Worker | null {
    if (this.worker) return this.worker;
    if (typeof Worker === 'undefined') return null;
    try {
      this.worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
      this.worker.onmessage = (ev: MessageEvent) => this.handleMessage(ev.data);
      this.worker.onerror = (ev: ErrorEvent) => {
        try {
          localStorage.removeItem(CRASH_GUARD_KEY);
        } catch {
          // Ignore
        }
        this.status = {
          ...this.status,
          downloading: false,
          sessionLoaded: false,
          error: ev.message || 'ONNX worker failed to start',
        };
        this.emit();
        this.worker = null;
        this.flushLoadResolvers();
      };
      return this.worker;
    } catch {
      this.worker = null;
      return null;
    }
  }

  private flushLoadResolvers(): void {
    const list = this.pendingLoadResolvers.splice(0);
    for (const fn of list) fn();
  }

  getStatus(): EngineStatus {
    return { ...this.status };
  }

  subscribe(fn: StatusListener): () => void {
    this.listeners.add(fn);
    fn(this.status);
    return () => this.listeners.delete(fn);
  }

  private emit(): void {
    for (const fn of this.listeners) fn({ ...this.status });
  }

  private handleMessage(msg: Record<string, unknown>): void {
    if (msg.type === 'progress') {
      this.status = {
        ...this.status,
        downloading: true,
        progressLabel: String(msg.label || ''),
        progressPct: Number(msg.pct || 0),
        error: undefined,
      };
      this.emit();
    } else if (msg.type === 'ready') {
      try {
        localStorage.removeItem(CRASH_GUARD_KEY);
      } catch {
        // Ignore
      }
      const loadedHuman = Boolean(msg.hasHumanSL);
      const loadedEval = Boolean(msg.hasEval);
      this.loadedKind = msg.sessionLoaded ? (loadedEval ? 'eval' : loadedHuman ? 'humanSL' : null) : null;
      this.status = {
        ...this.status,
        backend: (msg.backend as EngineStatus['backend']) || 'fallback',
        hasHumanSL: loadedHuman || this.status.hasHumanSL,
        hasEval: loadedEval || this.status.hasEval,
        sessionLoaded: Boolean(msg.sessionLoaded),
        downloading: false,
        progressLabel: '',
        progressPct: 100,
        error: msg.error ? String(msg.error) : undefined,
      };
      this.emit();
      this.flushLoadResolvers();
    } else if (msg.type === 'genmove_result') {
      const cb = this.pendingMove.get(Number(msg.reqId));
      if (cb) {
        this.pendingMove.delete(Number(msg.reqId));
        cb(msg.proposal as EngineMoveProposal);
      }
    } else if (msg.type === 'nudge_result') {
      const cb = this.pendingNudge.get(Number(msg.reqId));
      if (cb) {
        this.pendingNudge.delete(Number(msg.reqId));
        cb(msg.nudge as NudgeRegion);
      }
    } else if (msg.type === 'eval_position_result') {
      const cb = this.pendingEval.get(Number(msg.reqId));
      if (cb) {
        this.pendingEval.delete(Number(msg.reqId));
        cb((msg.eval as CachedTurnEval | null) ?? null);
      }
    } else if (msg.type === 'estimate_scoring_result') {
      const cb = this.pendingScoring.get(Number(msg.reqId));
      if (cb) {
        this.pendingScoring.delete(Number(msg.reqId));
        cb(msg.estimate as ScoringEstimate);
      }
    } else if (msg.type === 'analyze_progress') {
      const entry = this.pendingAnalyze.get(Number(msg.reqId));
      entry?.onProgress?.(Number(msg.done || 0), Number(msg.total || 1));
    } else if (msg.type === 'analyze_game_result') {
      const entry = this.pendingAnalyze.get(Number(msg.reqId));
      if (entry) {
        this.pendingAnalyze.delete(Number(msg.reqId));
        entry.resolve(msg.analysis as PostGameAnalysis);
      }
    }
  }

  /**
   * Zero-RAM startup check: inspects Cache API metadata only (NO Worker spawned, NO WASM loaded on boot).
   * Prevents iOS Safari OOM crash loops completely!
   */
  async init(userLiteMode: boolean): Promise<void> {
    const effLite = this.resolveEffectiveLite(userLiteMode);
    let hasHuman = false;
    let hasEval = false;
    try {
      if (typeof caches !== 'undefined') {
        const cache = await caches.open(MODEL_CACHE_NAME);
        const [eHit, hHit] = await Promise.all([
          cache.match(this.evalUrl),
          effLite ? Promise.resolve(undefined) : cache.match(this.humanUrl),
        ]);
        hasEval = Boolean(eHit && eHit.ok);
        hasHuman = Boolean(hHit && hHit.ok);
      }
    } catch {
      // Cache API unavailable in private browsing
    }
    this.status = {
      ...this.status,
      effectiveLiteMode: effLite,
      hasEval,
      hasHumanSL: hasHuman,
      backend: hasEval || hasHuman ? 'wasm' : 'fallback',
    };
    this.emit();
  }

  /** Lazily load the single cached ONNX model into WASM only when actually playing a Match. */
  async ensureLoaded(userLiteMode: boolean): Promise<void> {
    const effLite = this.resolveEffectiveLite(userLiteMode);
    const desiredKind: 'humanSL' | 'eval' = effLite ? 'eval' : 'humanSL';
    if (this.status.sessionLoaded && this.loadedKind === desiredKind) return;
    if (!this.status.hasEval && !this.status.hasHumanSL) return;

    const w = this.ensureWorker();
    if (!w) return;

    if (!effLite) {
      try {
        localStorage.setItem(CRASH_GUARD_KEY, 'humanSL');
      } catch {
        // Ignore
      }
    }

    return new Promise((resolve) => {
      this.pendingLoadResolvers.push(resolve);
      w.postMessage({
        type: 'load_session',
        liteMode: effLite,
        humanUrl: this.humanUrl,
        evalUrl: this.evalUrl,
        ortWasmBase: this.ortWasmBase,
        downloadIfMissing: false,
      });
    });
  }

  /**
   * Swap the single WASM session to the superhuman 6 MB eval-b10c128 net for post-game analysis.
   * Unlike HumanSL (which imitates human kyu/dan play), eval-b10c128 gives accurate KataGo winrate,
   * scoreLead, and optimal best10/worst10 recommendations while using only ~65 MB RAM.
   */
  async ensureEvalForAnalysis(): Promise<void> {
    if (this.status.sessionLoaded && this.loadedKind === 'eval') return;
    const w = this.ensureWorker();
    if (!w) return;
    return new Promise((resolve) => {
      this.pendingLoadResolvers.push(resolve);
      w.postMessage({
        type: 'load_session',
        liteMode: true,
        humanUrl: this.humanUrl,
        evalUrl: this.evalUrl,
        ortWasmBase: this.ortWasmBase,
        downloadIfMissing: true,
      });
    });
  }

  downloadModels(userLiteMode: boolean): void {
    const effLite = this.resolveEffectiveLite(userLiteMode);
    const w = this.ensureWorker();
    if (!w) return;

    if (!effLite) {
      try {
        localStorage.setItem(CRASH_GUARD_KEY, 'humanSL');
      } catch {
        // Ignore
      }
    }

    this.status = {
      ...this.status,
      effectiveLiteMode: effLite,
      downloading: true,
      progressPct: 2,
      progressLabel: effLite ? 'eval-b10c128' : 'humanSL-b18',
      error: undefined,
    };
    this.emit();
    w.postMessage({
      type: 'load_session',
      liteMode: effLite,
      humanUrl: this.humanUrl,
      evalUrl: this.evalUrl,
      ortWasmBase: this.ortWasmBase,
      downloadIfMissing: true,
    });
  }

  /** Terminate the ONNX worker to immediately return 100% of WASM linear memory to iOS Safari. */
  unloadSession(): void {
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    this.loadedKind = null;
    this.pendingMove.clear();
    this.pendingNudge.clear();
    this.pendingEval.clear();
    this.pendingScoring.clear();
    this.pendingAnalyze.clear();
    this.flushLoadResolvers();
    this.status = {
      ...this.status,
      sessionLoaded: false,
    };
    this.emit();
  }

  async clearModelCache(): Promise<void> {
    try {
      localStorage.removeItem(CRASH_GUARD_KEY);
      localStorage.removeItem(FORCE_LITE_KEY);
      this.forceLite = false;
    } catch {
      // Ignore
    }
    this.unloadSession();
    if (typeof caches !== 'undefined') {
      await caches.delete(MODEL_CACHE_NAME);
      await caches.delete('baduk-coach-models-v2');
      await caches.delete('baduk-coach-models-v1');
    }
    this.status = {
      ...this.status,
      backend: 'fallback',
      hasHumanSL: false,
      hasEval: false,
      sessionLoaded: false,
      effectiveLiteMode: false,
      crashFallbackActive: false,
      downloading: false,
      progressPct: 0,
      progressLabel: '',
      error: undefined,
    };
    this.emit();
  }

  async generateMove(
    state: BoardState,
    komi: number,
    humanSLProfile: string,
    difficultyOffset: number,
    userLiteMode = false,
  ): Promise<EngineMoveProposal> {
    if (this.status.hasEval || this.status.hasHumanSL) {
      await this.ensureLoaded(userLiteMode);
    }
    if (!this.worker || !this.status.sessionLoaded) {
      return selectTacticalFallbackMove(state, difficultyOffset);
    }
    const effLite = this.resolveEffectiveLite(userLiteMode);
    if (!effLite) {
      try {
        localStorage.setItem(CRASH_GUARD_KEY, 'humanSL');
      } catch {
        // Ignore
      }
    }
    const reqId = this.reqCounter++;
    return new Promise((resolve) => {
      this.pendingMove.set(reqId, (proposal) => {
        try {
          localStorage.removeItem(CRASH_GUARD_KEY);
        } catch {
          // Ignore
        }
        resolve(proposal);
      });
      this.worker!.postMessage({
        type: 'genmove',
        reqId,
        state,
        komi,
        humanSLProfile,
        difficultyOffset,
      });
    });
  }

  async getSenseiNudge(state: BoardState, komi: number, userLiteMode = false): Promise<NudgeRegion> {
    if (this.status.hasEval || this.status.hasHumanSL) {
      await this.ensureLoaded(userLiteMode);
    }
    if (!this.worker || !this.status.sessionLoaded) {
      const rec = selectTacticalFallbackMove(state, 2, true);
      return buildSenseiNudge(state, rec.move);
    }
    const reqId = this.reqCounter++;
    return new Promise((resolve) => {
      this.pendingNudge.set(reqId, resolve);
      this.worker!.postMessage({ type: 'nudge', reqId, state, komi });
    });
  }

  async evaluatePosition(state: BoardState, komi: number): Promise<CachedTurnEval | null> {
    if (!this.worker || !this.status.sessionLoaded) {
      return null;
    }
    const reqId = this.reqCounter++;
    return new Promise((resolve) => {
      this.pendingEval.set(reqId, resolve);
      this.worker!.postMessage({ type: 'eval_position', reqId, state, komi });
    });
  }

  async estimateScoring(
    state: BoardState,
    komi: number,
    userLiteMode = false,
  ): Promise<ScoringEstimate> {
    if (this.status.hasEval || this.status.hasHumanSL) {
      await this.ensureLoaded(userLiteMode);
    }
    if (!this.worker || !this.status.sessionLoaded) {
      return {
        deadIndices: Array.from(estimateDeadStones(state)),
        katagoScoreLeadBlack: null,
        source: 'heuristic',
      };
    }
    const reqId = this.reqCounter++;
    return new Promise((resolve) => {
      this.pendingScoring.set(reqId, resolve);
      this.worker!.postMessage({ type: 'estimate_scoring', reqId, state, komi });
    });
  }

  async analyzeFinishedMatchOnnx(
    moves: Array<[StoneColor, string]>,
    playerColor: StoneColor,
    komi: number,
    cachedEvals: Record<number, CachedTurnEval> = {},
    onProgress?: (done: number, total: number) => void,
    userLiteMode = false,
  ): Promise<PostGameAnalysis> {
    // Prefer the superhuman 6 MB eval-b10c128 model for post-game accuracy (winrate + best10/worst10)
    await this.ensureEvalForAnalysis();
    if (!this.status.sessionLoaded && (this.status.hasEval || this.status.hasHumanSL)) {
      await this.ensureLoaded(userLiteMode);
    }
    if (!this.worker || !this.status.sessionLoaded) {
      return { ...analyzeFinishedMatch(moves, playerColor, komi), source: 'heuristic-fallback' };
    }
    const reqId = this.reqCounter++;
    return new Promise((resolve) => {
      this.pendingAnalyze.set(reqId, { resolve, onProgress });
      this.worker!.postMessage({
        type: 'analyze_game',
        reqId,
        moves,
        playerColor,
        komi,
        cachedEvals,
      });
    });
  }
}

export const engineClient = new BadukEngineClient();
