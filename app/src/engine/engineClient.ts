import type { BoardState } from '../go/rules';
import type { PostGameAnalysis, StoneColor } from '../types';
import {
  analyzeFinishedMatch,
  buildSenseiNudge,
  selectTacticalFallbackMove,
  type EngineMoveProposal,
  type NudgeRegion,
} from './humanPolicy';
import type { CachedTurnEval } from './worker';

export type { CachedTurnEval };

export interface EngineStatus {
  backend: 'webgpu' | 'wasm' | 'fallback';
  hasHumanSL: boolean;
  hasEval: boolean;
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

export class BadukEngineClient {
  private worker: Worker | null = null;
  private reqCounter = 1;
  private pendingMove = new Map<number, (p: EngineMoveProposal) => void>();
  private pendingNudge = new Map<number, (n: NudgeRegion) => void>();
  private pendingEval = new Map<number, (e: CachedTurnEval | null) => void>();
  private pendingAnalyze = new Map<
    number,
    { resolve: (a: PostGameAnalysis) => void; onProgress?: (done: number, total: number) => void }
  >();
  private listeners = new Set<StatusListener>();
  private status: EngineStatus = {
    backend: 'fallback',
    hasHumanSL: false,
    hasEval: false,
    downloading: false,
    progressLabel: '',
    progressPct: 0,
  };

  private get humanUrl(): string {
    return resolvePageAssetUrl('./models/b18c384nbt-humanv0-fp16.onnx');
  }
  private get evalUrl(): string {
    return resolvePageAssetUrl('./models/eval-b10c128-fp16.onnx');
  }
  private get ortWasmBase(): string {
    return resolvePageAssetUrl('./ort/');
  }

  constructor() {
    if (typeof Worker !== 'undefined') {
      try {
        this.worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
        this.worker.onmessage = (ev: MessageEvent) => this.handleMessage(ev.data);
        this.worker.onerror = (ev: ErrorEvent) => {
          this.status = {
            ...this.status,
            downloading: false,
            error: ev.message || 'ONNX worker failed to start',
          };
          this.emit();
          this.worker = null;
        };
      } catch {
        this.worker = null;
      }
    }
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
      this.status = {
        backend: (msg.backend as EngineStatus['backend']) || 'fallback',
        hasHumanSL: Boolean(msg.hasHumanSL),
        hasEval: Boolean(msg.hasEval),
        downloading: false,
        progressLabel: '',
        progressPct: 100,
        error: msg.error ? String(msg.error) : undefined,
      };
      this.emit();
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

  init(liteMode: boolean): void {
    this.worker?.postMessage({
      type: 'init',
      liteMode,
      humanUrl: this.humanUrl,
      evalUrl: this.evalUrl,
      ortWasmBase: this.ortWasmBase,
    });
  }

  downloadModels(liteMode: boolean): void {
    this.status = {
      ...this.status,
      downloading: true,
      progressPct: 2,
      progressLabel: 'eval-b10c128',
      error: undefined,
    };
    this.emit();
    this.worker?.postMessage({
      type: 'download_models',
      liteMode,
      humanUrl: this.humanUrl,
      evalUrl: this.evalUrl,
      ortWasmBase: this.ortWasmBase,
    });
  }

  clearModelCache(): void {
    this.worker?.postMessage({ type: 'clear_cache' });
  }

  async generateMove(
    state: BoardState,
    komi: number,
    humanSLProfile: string,
    difficultyOffset: number,
  ): Promise<EngineMoveProposal> {
    if (!this.worker) {
      return selectTacticalFallbackMove(state, difficultyOffset);
    }
    const reqId = this.reqCounter++;
    return new Promise((resolve) => {
      this.pendingMove.set(reqId, resolve);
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

  async getSenseiNudge(state: BoardState, komi: number): Promise<NudgeRegion> {
    if (!this.worker) {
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
    if (!this.worker || (!this.status.hasEval && !this.status.hasHumanSL)) {
      return null;
    }
    const reqId = this.reqCounter++;
    return new Promise((resolve) => {
      this.pendingEval.set(reqId, resolve);
      this.worker!.postMessage({ type: 'eval_position', reqId, state, komi });
    });
  }

  async analyzeFinishedMatchOnnx(
    moves: Array<[StoneColor, string]>,
    playerColor: StoneColor,
    komi: number,
    cachedEvals: Record<number, CachedTurnEval> = {},
    onProgress?: (done: number, total: number) => void,
  ): Promise<PostGameAnalysis> {
    if (!this.worker || (!this.status.hasEval && !this.status.hasHumanSL)) {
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
