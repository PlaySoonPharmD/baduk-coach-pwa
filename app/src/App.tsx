import { useEffect, useRef, useState } from 'preact/hooks';
import { LanguageToggle } from './components/LanguageToggle';
import { engineClient, type EngineStatus } from './engine/engineClient';
import { DailyCircuit } from './features/daily/DailyCircuit';
import { DailyMatch } from './features/match/DailyMatch';
import { ProfileDashboard } from './features/profile/ProfileDashboard';
import { SettingsView } from './features/settings/SettingsView';
import { t } from './i18n';
import {
  DEFAULT_SYNC_STATE,
  listMatchRecords,
  loadSrsCards,
  loadSyncState,
  requestPersistentStorage,
  saveMatchRecord,
  saveSrsCards,
  saveSyncState,
} from './storage/db';
import { GitHubSyncProvider, type GitHubSyncConfig } from './storage/githubSync';
import { reviewSrsCard } from './storage/srs';
import { computeStreaks } from './storage/syncProvider';
import { getVancouverDateStr, getVancouverDayOfYear } from './utils/time';
import type {
  DailyPack,
  DropInScenario,
  MatchRecord,
  ProfileData,
  SrsCard,
  SyncState,
  UserSettings,
} from './types';

type Tab = 'daily' | 'match' | 'profile' | 'settings';

function useIsTabletLandscape(): boolean {
  const [wide, setWide] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 900 : false,
  );
  useEffect(() => {
    const mq = window.matchMedia('(min-width: 900px)');
    const onChange = () => setWide(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  return wide;
}

export function App() {
  const isTablet = useIsTabletLandscape();
  const [tab, setTab] = useState<Tab>('daily');
  const [syncState, setSyncState] = useState<SyncState>(DEFAULT_SYNC_STATE);
  const [srsCards, setSrsCards] = useState<Record<string, SrsCard>>({});
  const [matches, setMatches] = useState<MatchRecord[]>([]);
  const [profile, setProfile] = useState<ProfileData | null>(null);
  const [dailyPack, setDailyPack] = useState<DailyPack | null>(null);
  const [scenarios, setScenarios] = useState<DropInScenario[]>([]);
  const [syncBusy, setSyncBusy] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [reviewMatchId, setReviewMatchId] = useState<string | null>(null);
  const [engineStatus, setEngineStatus] = useState<EngineStatus>(() => engineClient.getStatus());

  const syncRef = useRef(new GitHubSyncProvider());
  const settings = syncState.settings;
  const lang = settings.lang;

  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);

  // Load persisted IndexedDB state, static coaching data, and run background sync
  useEffect(() => {
    requestPersistentStorage();
    const unsubEngine = engineClient.subscribe(setEngineStatus);

    (async () => {
      const [st, srs, mt] = await Promise.all([
        loadSyncState(),
        loadSrsCards(),
        listMatchRecords(),
      ]);
      setSyncState(st);
      setSrsCards(srs);
      setMatches(mt);
      engineClient.init(st.settings.liteMode);

      // Load pre-baked static profile, scenarios, and today's (Vancouver time) daily pack
      try {
        const [profRes, idxRes, scenRes] = await Promise.all([
          fetch('./data/profile.json'),
          fetch('./data/dailies/index.json'),
          fetch('./data/scenarios.json'),
        ]);
        if (profRes.ok) setProfile((await profRes.json()) as ProfileData);
        if (scenRes.ok) {
          const sObj = (await scenRes.json()) as { scenarios?: DropInScenario[] };
          setScenarios(sObj.scenarios ?? []);
        }
        if (idxRes.ok) {
          const idx = (await idxRes.json()) as { dates?: string[]; latestDate?: string };
          const now = new Date();
          const today = getVancouverDateStr(now);
          const dates = idx.dates ?? [];
          let chosen: string | undefined;
          if (dates.includes(today)) {
            chosen = today;
          } else if (dates.length > 0) {
            const dayOfYear = getVancouverDayOfYear(now);
            chosen = dates[dayOfYear % dates.length];
          } else {
            chosen = idx.latestDate;
          }
          if (chosen) {
            const pRes = await fetch(`./data/dailies/${chosen}.json`);
            if (pRes.ok) setDailyPack((await pRes.json()) as DailyPack);
          }
        }
      } catch {
        // Offline cache handled by Service Worker
      }

      await syncRef.current.hydrate();
      if (syncRef.current.isConfigured()) {
        runSyncPull(st, srs, mt);
      }
    })();

    // Auto-pull on foreground resume (switching between iPhone & iPad)
    const onVis = () => {
      if (document.visibilityState === 'visible' && syncRef.current.isConfigured()) {
        Promise.all([loadSyncState(), loadSrsCards(), listMatchRecords()]).then(([st, srs, mt]) => {
          runSyncPull(st, srs, mt);
        });
      }
    };
    document.addEventListener('visibilitychange', onVis);

    return () => {
      unsubEngine();
      document.removeEventListener('visibilitychange', onVis);
    };
  }, []);

  async function runSyncPull(curState: SyncState, curSrs: Record<string, SrsCard>, curMatches: MatchRecord[]) {
    if (!syncRef.current.isConfigured()) return;
    setSyncBusy(true);
    setSyncError(null);
    try {
      const merged = await syncRef.current.pullAndMerge({
        state: curState,
        srs: curSrs,
        matches: curMatches,
      });
      setSyncState(merged.state);
      setSrsCards(merged.srs);
      setMatches(merged.matches);
      await saveSyncState(merged.state);
      await saveSrsCards(merged.srs);
      for (const m of merged.matches) await saveMatchRecord(m);
    } catch (err) {
      setSyncError(err instanceof Error ? err.message : 'Sync failed');
    } finally {
      setSyncBusy(false);
    }
  }

  async function persistAndPushState(nextState: SyncState, nextSrs: Record<string, SrsCard>) {
    setSyncState(nextState);
    setSrsCards(nextSrs);
    await saveSyncState(nextState);
    await saveSrsCards(nextSrs);
    if (syncRef.current.isConfigured()) {
      syncRef.current.pushState(nextState, nextSrs).catch(() => {});
    }
  }

  function handleUpdateSettings(patch: Partial<UserSettings>) {
    const next: SyncState = {
      ...syncState,
      updatedAt: new Date().toISOString(),
      settings: { ...syncState.settings, ...patch },
    };
    persistAndPushState(next, srsCards);
  }

  function handleReviewSrs(problemId: string, passed: boolean) {
    const today = dailyPack?.date || getVancouverDateStr();
    const updatedCard = reviewSrsCard(srsCards[problemId], problemId, passed, today);
    const nextSrs = { ...srsCards, [problemId]: updatedCard };
    const nextState = { ...syncState, updatedAt: new Date().toISOString() };
    persistAndPushState(nextState, nextSrs);
  }

  function handleFinishCircuit(scorePct: number) {
    const date = dailyPack?.date || getVancouverDateStr();
    const history = Array.from(new Set([...syncState.streak.history, date])).sort();
    const { current, longest } = computeStreaks(history);
    const nextState: SyncState = {
      ...syncState,
      updatedAt: new Date().toISOString(),
      streak: {
        current,
        longest: Math.max(longest, syncState.streak.longest),
        lastCompletedDate: date,
        history,
      },
      completedDailies: {
        ...syncState.completedDailies,
        [date]: { completedAt: new Date().toISOString(), stagesDone: [0, 1, 2, 3, 4], scorePct },
      },
    };
    persistAndPushState(nextState, srsCards);
  }

  async function handleFinishMatch(record: MatchRecord): Promise<MatchRecord> {
    let finalRec = { ...record };
    if (syncRef.current.isConfigured()) {
      try {
        const ok = await syncRef.current.uploadMatchSgf(finalRec);
        finalRec.syncStatus = ok ? 'synced' : 'queued';
      } catch {
        finalRec.syncStatus = 'queued';
      }
    }
    await saveMatchRecord(finalRec);
    const updatedList = [finalRec, ...matches.filter((m) => m.id !== finalRec.id)];
    setMatches(updatedList);
    return finalRec;
  }

  async function handleUpdateMatchRecord(updated: MatchRecord): Promise<void> {
    await saveMatchRecord(updated);
    setMatches((prev) => [updated, ...prev.filter((m) => m.id !== updated.id)]);
  }

  function handleOpenMatchReview(matchId: string) {
    setReviewMatchId(matchId);
    setTab('match');
  }

  async function handleConnectSync(cfg: GitHubSyncConfig) {
    syncRef.current.updateConfig(cfg);
    await runSyncPull(syncState, srsCards, matches);
  }

  function handleExportBackup() {
    const payload = { version: 1, exportedAt: new Date().toISOString(), state: syncState, srs: srsCards, matches };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `baduk-coach-backup-${getVancouverDateStr()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function handleImportBackup(file: File) {
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as { state?: SyncState; srs?: Record<string, SrsCard>; matches?: MatchRecord[] };
      if (parsed.state) {
        await persistAndPushState(parsed.state, parsed.srs ?? srsCards);
      }
      if (parsed.matches) {
        for (const m of parsed.matches) await saveMatchRecord(m);
        setMatches(await listMatchRecords());
      }
    } catch {
      // Ignore malformed JSON
    }
  }

  function handleExportRecentSgfs() {
    const bundle = matches.map((m) => m.sgf).join('\n\n');
    const blob = new Blob([bundle], { type: 'application/x-go-sgf' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `bcstone-matches-${getVancouverDateStr()}.sgf`;
    a.click();
    URL.revokeObjectURL(url);
  }

  const useDragConfirm = isTablet ? settings.confirmModeTablet : settings.confirmModeMobile;
  const baseTargetHumanSL = profile?.player.targetHumanSL || 'rank_2k';
  const completedToday = Boolean(dailyPack && syncState.completedDailies[dailyPack.date]);

  return (
    <div class="app-shell">
      <header class="topbar">
        <div class="brand">
          <div class="brand-mark" />
          <div>
            <div class="brand-title">{t(lang, 'appTitle')}</div>
            <div class="brand-sub">{t(lang, 'appSubtitle')}</div>
          </div>
        </div>
        <div class="topbar-right">
          <span class="streak-chip">
            🔥 {syncState.streak.current} {t(lang, 'dailyStreak')}
          </span>
          <LanguageToggle lang={lang} onChange={(l) => handleUpdateSettings({ lang: l })} />
        </div>
      </header>

      <nav class="bottom-nav" aria-label="Main navigation">
        {(
          [
            { id: 'daily', icon: '◎', label: t(lang, 'navDaily') },
            { id: 'match', icon: '●', label: t(lang, 'navMatch') },
            { id: 'profile', icon: '▤', label: t(lang, 'navProfile') },
            { id: 'settings', icon: '⚙', label: t(lang, 'navSettings') },
          ] as const
        ).map((item) => (
          <button
            key={item.id}
            id={`nav-${item.id}`}
            class={`nav-item ${tab === item.id ? 'active' : ''}`}
            onClick={() => setTab(item.id)}
          >
            <span style={{ fontSize: '16px', lineHeight: 1 }}>{item.icon}</span>
            <span>{item.label}</span>
          </button>
        ))}
      </nav>

      <main class="main-content">
        {tab === 'daily' &&
          (dailyPack ? (
            <DailyCircuit
              pack={dailyPack}
              lang={lang}
              showCoords={settings.showCoords}
              useDragConfirm={useDragConfirm}
              soundEnabled={settings.soundEnabled}
              srsCards={srsCards}
              completedToday={completedToday}
              onReviewSrs={handleReviewSrs}
              onFinishCircuit={handleFinishCircuit}
              onGoToMatch={() => setTab('match')}
            />
          ) : (
            <div class="card">{t(lang, 'loadingData')}</div>
          ))}

        {tab === 'match' && (
          <DailyMatch
            lang={lang}
            showCoords={settings.showCoords}
            useDragConfirm={useDragConfirm}
            soundEnabled={settings.soundEnabled}
            liteMode={settings.liteMode}
            baseTargetHumanSL={baseTargetHumanSL}
            difficultyOffset={settings.difficultyOffset}
            scenarios={scenarios}
            matches={matches}
            initialReviewMatchId={reviewMatchId}
            onClearInitialReview={() => setReviewMatchId(null)}
            engineStatus={engineStatus}
            onFinishMatch={handleFinishMatch}
            onUpdateMatchRecord={handleUpdateMatchRecord}
          />
        )}

        {tab === 'profile' &&
          (profile ? (
            <ProfileDashboard profile={profile} matches={matches} lang={lang} />
          ) : (
            <div class="card">{t(lang, 'loadingData')}</div>
          ))}

        {tab === 'settings' && (
          <SettingsView
            settings={settings}
            baseTargetHumanSL={baseTargetHumanSL}
            engineStatus={engineStatus}
            matches={matches}
            syncBusy={syncBusy}
            syncError={syncError}
            onUpdateSettings={handleUpdateSettings}
            onConnectSync={handleConnectSync}
            onManualSync={() => runSyncPull(syncState, srsCards, matches)}
            onExportBackup={handleExportBackup}
            onImportBackup={handleImportBackup}
            onExportRecentSgfs={handleExportRecentSgfs}
            onReviewMatch={handleOpenMatchReview}
          />
        )}
      </main>
    </div>
  );
}
