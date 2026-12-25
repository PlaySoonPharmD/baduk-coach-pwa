import type { MatchRecord, SrsCard, SyncState } from '../types';

export interface SyncBundle {
  state: SyncState;
  srs: Record<string, SrsCard>;
  matches: MatchRecord[];
}

export interface SyncProvider {
  isConfigured(): boolean;
  pullAndMerge(local: SyncBundle): Promise<SyncBundle>;
  pushState(state: SyncState, srs: Record<string, SrsCard>): Promise<void>;
  uploadMatchSgf(match: MatchRecord): Promise<boolean>;
}

/** Conflict-safe union/timestamp merge across iPhone & iPad offline edits. */
export function mergeSyncStates(local: SyncState, remote: SyncState | null): SyncState {
  if (!remote) return local;

  const useRemoteSettings = remote.updatedAt > local.updatedAt;
  const settings = useRemoteSettings ? { ...local.settings, ...remote.settings } : { ...remote.settings, ...local.settings };

  // Union streak history dates and recompute current/longest streaks accurately
  const historySet = new Set<string>([...local.streak.history, ...remote.streak.history]);
  const history = Array.from(historySet).sort();
  const { current, longest } = computeStreaks(history);

  // Union completed dailies (keep newest completion per date)
  const completedDailies = { ...remote.completedDailies };
  for (const [date, entry] of Object.entries(local.completedDailies)) {
    const existing = completedDailies[date];
    if (!existing || entry.completedAt >= existing.completedAt) {
      completedDailies[date] = entry;
    }
  }

  return {
    version: Math.max(local.version, remote.version),
    updatedAt: local.updatedAt >= remote.updatedAt ? local.updatedAt : remote.updatedAt,
    settings,
    streak: {
      current,
      longest: Math.max(longest, local.streak.longest, remote.streak.longest),
      lastCompletedDate: history.length ? history[history.length - 1] : null,
      history,
    },
    completedDailies,
  };
}

export function mergeSrsMaps(
  local: Record<string, SrsCard>,
  remote: Record<string, SrsCard> | null,
): Record<string, SrsCard> {
  if (!remote) return local;
  const merged: Record<string, SrsCard> = { ...remote };
  for (const [id, card] of Object.entries(local)) {
    const r = merged[id];
    if (!r || card.updatedAt >= r.updatedAt) {
      merged[id] = card;
    }
  }
  return merged;
}

export function computeStreaks(sortedDates: string[]): { current: number; longest: number } {
  if (sortedDates.length === 0) return { current: 0, longest: 0 };
  let longest = 1;
  let run = 1;
  for (let i = 1; i < sortedDates.length; i++) {
    const prev = Date.parse(`${sortedDates[i - 1]}T00:00:00Z`);
    const curr = Date.parse(`${sortedDates[i]}T00:00:00Z`);
    const diffDays = Math.round((curr - prev) / 86400000);
    if (diffDays === 1) {
      run++;
      longest = Math.max(longest, run);
    } else if (diffDays > 1) {
      run = 1;
    }
  }
  return { current: run, longest };
}
