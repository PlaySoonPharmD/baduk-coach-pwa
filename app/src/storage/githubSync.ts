import type { MatchRecord, SrsCard, SyncState } from '../types';
import { mergeSrsMaps, mergeSyncStates, type SyncBundle, type SyncProvider } from './syncProvider';

export interface GitHubSyncConfig {
  owner: string;
  repo: string;
  token: string;
  lastSyncedAt?: string;
}

const CONFIG_KEY = 'baduk_coach_gh_sync_v1';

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
}

export function clearGitHubSyncConfig(): void {
  try {
    localStorage.removeItem(CONFIG_KEY);
  } catch {
    // ignore
  }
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

export class GitHubSyncProvider implements SyncProvider {
  private cfg: GitHubSyncConfig;

  constructor(cfg?: GitHubSyncConfig) {
    this.cfg = cfg ?? loadGitHubSyncConfig();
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

  private async putFile(path: string, text: string, message: string, sha?: string): Promise<void> {
    const url = `https://api.github.com/repos/${this.cfg.owner}/${this.cfg.repo}/contents/${path}`;
    let existingSha = sha;
    if (!existingSha) {
      const existing = await this.getFile(path);
      existingSha = existing?.sha;
    }
    const body: Record<string, unknown> = {
      message,
      content: toBase64Utf8(text),
    };
    if (existingSha) body.sha = existingSha;

    const res = await fetch(url, {
      method: 'PUT',
      headers: this.headers(),
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      throw new Error(`GitHub PUT ${path} failed: ${res.status}`);
    }
  }

  async pullAndMerge(local: SyncBundle): Promise<SyncBundle> {
    if (!this.isConfigured()) return local;

    const [remoteStateFile, remoteSrsFile] = await Promise.all([
      this.getFile('state.json'),
      this.getFile('srs.json'),
    ]);

    const remoteState = remoteStateFile ? (JSON.parse(remoteStateFile.text) as SyncState) : null;
    const remoteSrsWrap = remoteSrsFile
      ? (JSON.parse(remoteSrsFile.text) as { cards?: Record<string, SrsCard> })
      : null;

    const mergedState = mergeSyncStates(local.state, remoteState);
    const mergedSrs = mergeSrsMaps(local.srs, remoteSrsWrap?.cards ?? null);

    // Flush any queued offline matches automatically
    const updatedMatches: MatchRecord[] = [];
    for (const m of local.matches) {
      if (m.syncStatus === 'queued' || m.syncStatus === 'local') {
        try {
          const ok = await this.uploadMatchSgf(m);
          updatedMatches.push({ ...m, syncStatus: ok ? 'synced' : m.syncStatus });
        } catch {
          updatedMatches.push(m);
        }
      } else {
        updatedMatches.push(m);
      }
    }

    // Push merged state/SRS back so both devices converge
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
    await this.putFile('state.json', JSON.stringify(state, null, 2), 'Sync Baduk Coach progress', stateSha);
    await this.putFile(
      'srs.json',
      JSON.stringify({ version: 1, updatedAt: new Date().toISOString(), cards: srs }, null, 2),
      'Sync Baduk Coach SRS queue',
      srsSha,
    );
    this.cfg.lastSyncedAt = new Date().toISOString();
    saveGitHubSyncConfig(this.cfg);
  }

  async uploadMatchSgf(match: MatchRecord): Promise<boolean> {
    if (!this.isConfigured()) return false;
    const sgfPath = `matches/${match.date.slice(0, 10)}_${match.id}.sgf`;
    await this.putFile(sgfPath, match.sgf, `Save 19x19 match ${match.id} (${match.result})`);

    // Update matches/index.json
    const idxFile = await this.getFile('matches/index.json');
    const idxObj = idxFile
      ? (JSON.parse(idxFile.text) as { version: number; updatedAt: string; matches: Array<Record<string, unknown>> })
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
    await this.putFile(
      'matches/index.json',
      JSON.stringify(idxObj, null, 2),
      `Update match index with ${match.id}`,
      idxFile?.sha,
    );
    this.cfg.lastSyncedAt = new Date().toISOString();
    saveGitHubSyncConfig(this.cfg);
    return true;
  }
}
