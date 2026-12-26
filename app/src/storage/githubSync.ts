import type { MatchRecord, SrsCard, StoneColor, SyncState, TurningPoint } from '../types';
import { getVancouverDateStr } from '../utils/time';
import { kvGet, kvSet } from './db';
import { mergeSrsMaps, mergeSyncStates, type SyncBundle, type SyncProvider } from './syncProvider';

export interface GitHubSyncConfig {
  owner: string;
  repo: string;
  token: string;
  lastSyncedAt?: string;
}

const CONFIG_KEY = 'baduk_coach_gh_sync_v1';
const IDB_CONFIG_KEY = 'githubSyncConfig';

export function loadGitHubSyncConfig(): GitHubSyncConfig {
  try {
    const raw = localStorage.getItem(CONFIG_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<GitHubSyncConfig>;
      return {
        owner: parsed.owner || 'PlaySoonPharmD',
        repo: parsed.repo || 'baduk-coach-data',
        token: parsed.token || '',
        lastSyncedAt: parsed.lastSyncedAt,
      };
    }
  } catch {
    // ignore storage errors
  }
  return { owner: 'PlaySoonPharmD', repo: 'baduk-coach-data', token: '' };
}

export function saveGitHubSyncConfig(cfg: GitHubSyncConfig): void {
  try {
    localStorage.setItem(CONFIG_KEY, JSON.stringify(cfg));
  } catch {
    // ignore
  }
  // Mirror in IndexedDB so iOS Safari localStorage eviction never drops sync credentials
  kvSet(IDB_CONFIG_KEY, cfg).catch(() => {});
}

export function clearGitHubSyncConfig(): void {
  try {
    localStorage.removeItem(CONFIG_KEY);
  } catch {
    // ignore
  }
  kvSet(IDB_CONFIG_KEY, null).catch(() => {});
}

export async function hydrateGitHubSyncConfig(): Promise<GitHubSyncConfig> {
  const fromLs = loadGitHubSyncConfig();
  if (fromLs.token) {
    kvSet(IDB_CONFIG_KEY, fromLs).catch(() => {});
    return fromLs;
  }
  try {
    const fromIdb = await kvGet<GitHubSyncConfig | null>(IDB_CONFIG_KEY, null);
    if (fromIdb && fromIdb.token) {
      saveGitHubSyncConfig(fromIdb);
      return fromIdb;
    }
  } catch {
    // ignore
  }
  return fromLs;
}

export function encodePairingPayload(cfg: GitHubSyncConfig): string {
  const obj = { o: cfg.owner, r: cfg.repo, t: cfg.token };
  return `baduk-sync://${btoa(JSON.stringify(obj))}`;
}

export function decodePairingPayload(raw: string): GitHubSyncConfig | null {
  try {
    const cleaned = raw.trim().replace(/^baduk-sync:\/\//, '');
    const obj = JSON.parse(atob(cleaned)) as { o?: string; r?: string; t?: string };
    if (!obj.o || !obj.r || !obj.t) return null;
    return { owner: obj.o, repo: obj.r, token: obj.t };
  } catch {
    return null;
  }
}

function toBase64Utf8(str: string): string {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function fromBase64Utf8(b64: string): string {
  const bin = atob(b64.replace(/\s+/g, ''));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

interface GhFileResp {
  sha: string;
  content: string;
}

interface RemoteMatchIndexItem {
  id: string;
  date: string;
  mode?: 'full' | 'dropin';
  scenarioId?: string | null;
  playerColor?: StoneColor;
  komi?: number;
  targetHumanSL?: string;
  result?: string;
  moveCount?: number;
  sgfPath?: string;
  top3TurningPoints?: TurningPoint[];
}

export class GitHubSyncProvider implements SyncProvider {
  private cfg: GitHubSyncConfig;
  private writeChain: Promise<unknown> = Promise.resolve();

  constructor(cfg?: GitHubSyncConfig) {
    this.cfg = cfg ?? loadGitHubSyncConfig();
  }

  async hydrate(): Promise<GitHubSyncConfig> {
    if (!this.cfg.token) {
      this.cfg = await hydrateGitHubSyncConfig();
    }
    return this.cfg;
  }

  updateConfig(cfg: GitHubSyncConfig): void {
    this.cfg = cfg;
    saveGitHubSyncConfig(cfg);
  }

  getConfig(): GitHubSyncConfig {
    return this.cfg;
  }

  isConfigured(): boolean {
    return Boolean(this.cfg.owner && this.cfg.repo && this.cfg.token);
  }

  private enqueueWrite<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.writeChain.then(fn, fn);
    this.writeChain = next.catch(() => {});
    return next;
  }

  private headers(): Record<string, string> {
    return {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${this.cfg.token}`,
      'Content-Type': 'application/json',
      'X-GitHub-Api-Version': '2022-11-28',
    };
  }

  private async getFile(path: string): Promise<{ sha: string; text: string } | null> {
    const url = `https://api.github.com/repos/${this.cfg.owner}/${this.cfg.repo}/contents/${path}?t=${Date.now()}`;
    const res = await fetch(url, { headers: this.headers() });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`GitHub GET ${path} failed: ${res.status}`);
    const data = (await res.json()) as GhFileResp;
    return { sha: data.sha, text: fromBase64Utf8(data.content) };
  }

  private async putFile(
    path: string,
    buildText: string | ((remoteText: string | null) => string),
    message: string,
    initialSha?: string,
  ): Promise<void> {
    const url = `https://api.github.com/repos/${this.cfg.owner}/${this.cfg.repo}/contents/${path}`;
    let sha = initialSha;
    let remoteText: string | null = null;

    if (!sha && typeof buildText === 'string') {
      const existing = await this.getFile(path);
      sha = existing?.sha;
    } else if (typeof buildText === 'function' && !sha) {
      const existing = await this.getFile(path);
      sha = existing?.sha;
      remoteText = existing?.text ?? null;
    }

    const attemptPut = async (textToWrite: string, currentSha?: string): Promise<Response> => {
      const body: Record<string, unknown> = {
        message,
        content: toBase64Utf8(textToWrite),
      };
      if (currentSha) body.sha = currentSha;
      return fetch(url, {
        method: 'PUT',
        headers: this.headers(),
        body: JSON.stringify(body),
      });
    };

    const firstText = typeof buildText === 'function' ? buildText(remoteText) : buildText;
    let res = await attemptPut(firstText, sha);

    // Auto-retry once on HTTP 409 Conflict (stale SHA from concurrent write / second device)
    if (res.status === 409) {
      const latest = await this.getFile(path);
      const retryText =
        typeof buildText === 'function' ? buildText(latest?.text ?? null) : buildText;
      res = await attemptPut(retryText, latest?.sha);
    }

    if (!res.ok) {
      throw new Error(`GitHub PUT ${path} failed: ${res.status}`);
    }
  }

  async pullAndMerge(local: SyncBundle): Promise<SyncBundle> {
    if (!this.isConfigured()) return local;

    const [remoteStateFile, remoteSrsFile, remoteIdxFile] = await Promise.all([
      this.getFile('state.json'),
      this.getFile('srs.json'),
      this.getFile('matches/index.json'),
    ]);

    const remoteState = remoteStateFile ? (JSON.parse(remoteStateFile.text) as SyncState) : null;
    const remoteSrsWrap = remoteSrsFile
      ? (JSON.parse(remoteSrsFile.text) as { cards?: Record<string, SrsCard> })
      : null;

    const mergedState = mergeSyncStates(local.state, remoteState);
    const mergedSrs = mergeSrsMaps(local.srs, remoteSrsWrap?.cards ?? null);

    // 1. Flush any queued offline matches automatically
    const matchMap = new Map<string, MatchRecord>();
    for (const m of local.matches) {
      if (m.syncStatus === 'queued' || m.syncStatus === 'local') {
        try {
          const ok = await this.uploadMatchSgf(m);
          matchMap.set(m.id, { ...m, syncStatus: ok ? 'synced' : m.syncStatus });
        } catch {
          matchMap.set(m.id, m);
        }
      } else {
        matchMap.set(m.id, m);
      }
    }

    // 2. Pull any remote matches played on another device (e.g., iPhone <-> iPad)
    if (remoteIdxFile) {
      try {
        const parsedIdx = JSON.parse(remoteIdxFile.text) as { matches?: RemoteMatchIndexItem[] };
        const missingRemote = (parsedIdx.matches ?? []).filter((rm) => rm.id && !matchMap.has(rm.id)).slice(0, 25);
        for (const rm of missingRemote) {
          let sgfText = '';
          if (rm.sgfPath) {
            try {
              const sgfFile = await this.getFile(rm.sgfPath);
              sgfText = sgfFile?.text ?? '';
            } catch {
              // Keep metadata record even if SGF fetch fails temporarily
            }
          }
          matchMap.set(rm.id, {
            id: rm.id,
            date: rm.date,
            mode: rm.mode ?? 'full',
            scenarioId: rm.scenarioId ?? undefined,
            playerColor: rm.playerColor ?? 'B',
            komi: rm.komi ?? 6.5,
            targetHumanSL: rm.targetHumanSL ?? 'rank_2k',
            result: rm.result ?? '',
            moveCount: rm.moveCount ?? 0,
            sgf: sgfText,
            top3TurningPoints: rm.top3TurningPoints ?? [],
            syncStatus: 'synced',
            updatedAt: rm.date,
          });
        }
      } catch {
        // Ignore malformed remote index
      }
    }

    const updatedMatches = Array.from(matchMap.values()).sort((a, b) =>
      b.updatedAt.localeCompare(a.updatedAt),
    );

    // 3. Push merged state/SRS back so both devices converge
    await this.pushState(mergedState, mergedSrs, remoteStateFile?.sha, remoteSrsFile?.sha);
    this.cfg.lastSyncedAt = new Date().toISOString();
    saveGitHubSyncConfig(this.cfg);

    return {
      state: mergedState,
      srs: mergedSrs,
      matches: updatedMatches,
    };
  }

  async pushState(
    state: SyncState,
    srs: Record<string, SrsCard>,
    stateSha?: string,
    srsSha?: string,
  ): Promise<void> {
    if (!this.isConfigured()) return;
    await this.enqueueWrite(async () => {
      await this.putFile(
        'state.json',
        (remoteText) => {
          const remoteParsed = remoteText ? (JSON.parse(remoteText) as SyncState) : null;
          return JSON.stringify(mergeSyncStates(state, remoteParsed), null, 2);
        },
        'Sync Baduk Coach progress',
        stateSha,
      );
      await this.putFile(
        'srs.json',
        (remoteText) => {
          const remoteWrap = remoteText ? (JSON.parse(remoteText) as { cards?: Record<string, SrsCard> }) : null;
          const merged = mergeSrsMaps(srs, remoteWrap?.cards ?? null);
          return JSON.stringify({ version: 1, updatedAt: new Date().toISOString(), cards: merged }, null, 2);
        },
        'Sync Baduk Coach SRS queue',
        srsSha,
      );
      this.cfg.lastSyncedAt = new Date().toISOString();
      saveGitHubSyncConfig(this.cfg);
    });
  }

  async uploadMatchSgf(match: MatchRecord): Promise<boolean> {
    if (!this.isConfigured()) return false;
    return this.enqueueWrite(async () => {
      const sgfPath = `matches/${getVancouverDateStr(match.date)}_${match.id}.sgf`;
      await this.putFile(sgfPath, match.sgf, `Save 19x19 match ${match.id} (${match.result})`);

      await this.putFile(
        'matches/index.json',
        (remoteText) => {
          const idxObj = remoteText
            ? (JSON.parse(remoteText) as { version: number; updatedAt: string; matches: Array<Record<string, unknown>> })
            : { version: 1, updatedAt: '', matches: [] };
          const filtered = (idxObj.matches || []).filter((item) => item.id !== match.id);
          filtered.unshift({
            id: match.id,
            date: match.date,
            mode: match.mode,
            scenarioId: match.scenarioId ?? null,
            playerColor: match.playerColor,
            komi: match.komi,
            targetHumanSL: match.targetHumanSL,
            result: match.result,
            moveCount: match.moveCount,
            sgfPath,
            top3TurningPoints: match.top3TurningPoints,
          });
          idxObj.matches = filtered.slice(0, 200);
          idxObj.updatedAt = new Date().toISOString();
          return JSON.stringify(idxObj, null, 2);
        },
        `Update match index with ${match.id}`,
      );
      this.cfg.lastSyncedAt = new Date().toISOString();
      saveGitHubSyncConfig(this.cfg);
      return true;
    });
  }
}
