import type { BoardState } from '../go/rules';
import {
  buildSenseiNudge,
  selectTacticalFallbackMove,
  type EngineMoveProposal,
  type NudgeRegion,
} from './humanPolicy';

export interface EngineStatus {
  backend: 'webgpu' | 'wasm' | 'fallback';
  hasHumanSL: boolean;
  hasEval: boolean;
  downloading: boolean;
  progressLabel: string;
  progressPct: number;
}

type StatusListener = (status: EngineStatus) => void;

export class BadukEngineClient {
  private worker: Worker | null = null;
  private reqCounter = 1;
  private pendingMove = new Map<number, (p: EngineMoveProposal) => void>();
  private pendingNudge = new Map<number, (n: NudgeRegion) => void>();
  private listeners = new Set<StatusListener>();
  private status: EngineStatus = {
    backend: 'fallback',
    hasHumanSL: false,
    hasEval: false,
    downloading: false,
    progressLabel: '',
    progressPct: 0,
  };

  private readonly humanUrl = './models/b18c384nbt-humanv0-fp16.onnx';
  private readonly evalUrl = './models/eval-lite-fp16.onnx';

  constructor() {
    if (typeof Worker !== 'undefined') {
      try {
        this.worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
        this.worker.onmessage = (ev: MessageEvent) => this.handleMessage(ev.data);
        this.worker.onerror = () => {
          this.worker = null;
        };
      } catch {
        this.worker = null;
      }
    }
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
        downloading: Number(msg.pct) < 100,
        progressLabel: String(msg.label || ''),
        progressPct: Number(msg.pct || 0),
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
    }
  }

  init(liteMode: boolean): void {
    this.worker?.postMessage({
      type: 'init',
      liteMode,
      humanUrl: this.humanUrl,
      evalUrl: this.evalUrl,
    });
  }

  downloadModels(liteMode: boolean): void {
    this.status = { ...this.status, downloading: true, progressPct: 2, progressLabel: 'models' };
    this.emit();
    this.worker?.postMessage({
      type: 'download_models',
      liteMode,
      humanUrl: this.humanUrl,
      evalUrl: this.evalUrl,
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
      const rec = selectTacticalFallbackMove(state, 2);
      return buildSenseiNudge(state, rec.move);
    }
    const reqId = this.reqCounter++;
    return new Promise((resolve) => {
      this.pendingNudge.set(reqId, resolve);
      this.worker!.postMessage({ type: 'nudge', reqId, state, komi });
    });
  }
}

export const engineClient = new BadukEngineClient();
