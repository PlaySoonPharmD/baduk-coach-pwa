import type { MatchRecord, SrsCard, StoneColor, SyncState, UserSettings } from '../types';

const DB_NAME = 'baduk-coach-db';
const DB_VERSION = 1;

export interface InProgressMatch {
  id: string;
  mode: 'full' | 'dropin';
  scenarioId?: string;
  playerColor: StoneColor;
  komi: number;
  targetHumanSL: string;
  moves: Array<[StoneColor, string]>;
  nudgesRemaining: number;
  updatedAt: string;
}

export interface DailyProgressDraft {
  date: string;
  stageIndex: number;
  itemIndex: number;
  completedStages: number[];
  correctCount: number;
  totalAttempts: number;
  updatedAt: string;
}

export const DEFAULT_SETTINGS: UserSettings = {
  lang: 'en',
  difficultyOffset: 0,
  confirmModeMobile: true,
  confirmModeTablet: false,
  soundEnabled: true,
  showCoords: true,
  liteMode: false,
};

export const DEFAULT_SYNC_STATE: SyncState = {
  version: 1,
  updatedAt: new Date(0).toISOString(),
  settings: DEFAULT_SETTINGS,
  streak: { current: 0, longest: 0, lastCompletedDate: null, history: [] },
  completedDailies: {},
};

const memFallback = new Map<string, unknown>();

function hasIndexedDb(): boolean {
  return typeof indexedDB !== 'undefined';
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
      if (!db.objectStoreNames.contains('matches')) db.createObjectStore('matches', { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function kvGet<T>(key: string, fallback: T): Promise<T> {
  if (!hasIndexedDb()) {
    return (memFallback.has(key) ? memFallback.get(key) : fallback) as T;
  }
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('kv', 'readonly');
    const req = tx.objectStore('kv').get(key);
    req.onsuccess = () => resolve((req.result === undefined ? fallback : req.result) as T);
    req.onerror = () => reject(req.error);
  });
}

export async function kvSet<T>(key: string, value: T): Promise<void> {
  if (!hasIndexedDb()) {
    memFallback.set(key, value);
    return;
  }
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('kv', 'readwrite');
    tx.objectStore('kv').put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function loadSyncState(): Promise<SyncState> {
  return kvGet<SyncState>('syncState', DEFAULT_SYNC_STATE);
}

export async function saveSyncState(state: SyncState): Promise<void> {
  await kvSet('syncState', state);
}

export async function loadSrsCards(): Promise<Record<string, SrsCard>> {
  return kvGet<Record<string, SrsCard>>('srsCards', {});
}

export async function saveSrsCards(cards: Record<string, SrsCard>): Promise<void> {
  await kvSet('srsCards', cards);
}

export async function loadInProgressMatch(): Promise<InProgressMatch | null> {
  return kvGet<InProgressMatch | null>('inProgressMatch', null);
}

export async function saveInProgressMatch(match: InProgressMatch | null): Promise<void> {
  await kvSet('inProgressMatch', match);
}

export async function loadDailyDraft(date: string): Promise<DailyProgressDraft | null> {
  return kvGet<DailyProgressDraft | null>(`dailyDraft:${date}`, null);
}

export async function saveDailyDraft(draft: DailyProgressDraft): Promise<void> {
  await kvSet(`dailyDraft:${draft.date}`, draft);
}

export async function saveMatchRecord(record: MatchRecord): Promise<void> {
  if (!hasIndexedDb()) {
    const list = (memFallback.get('matches') as Record<string, MatchRecord>) || {};
    list[record.id] = record;
    memFallback.set('matches', list);
    return;
  }
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('matches', 'readwrite');
    tx.objectStore('matches').put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function listMatchRecords(): Promise<MatchRecord[]> {
  if (!hasIndexedDb()) {
    const list = (memFallback.get('matches') as Record<string, MatchRecord>) || {};
    return Object.values(list).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('matches', 'readonly');
    const req = tx.objectStore('matches').getAll();
    req.onsuccess = () => {
      const items = (req.result as MatchRecord[]) || [];
      items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      resolve(items);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function requestPersistentStorage(): Promise<void> {
  if (typeof navigator !== 'undefined' && navigator.storage?.persist) {
    try {
      await navigator.storage.persist();
    } catch {
      // Ignore on browsers that decline silently
    }
  }
}
