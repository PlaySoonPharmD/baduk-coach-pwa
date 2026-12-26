import { useEffect, useState } from 'preact/hooks';
import QRCode from 'qrcode';
import { LanguageToggle } from '../../components/LanguageToggle';
import { engineClient, type EngineStatus } from '../../engine/engineClient';
import { offsetHumanSLProfile } from '../../engine/features';
import { t } from '../../i18n';
import {
  clearGitHubSyncConfig,
  decodePairingPayload,
  encodePairingPayload,
  loadGitHubSyncConfig,
  type GitHubSyncConfig,
} from '../../storage/githubSync';
import type { Lang, MatchRecord, UserSettings } from '../../types';
import { formatVancouverDateTime } from '../../utils/time';

interface SettingsViewProps {
  settings: UserSettings;
  baseTargetHumanSL: string;
  engineStatus: EngineStatus;
  matches: MatchRecord[];
  syncBusy: boolean;
  syncError: string | null;
  onUpdateSettings: (patch: Partial<UserSettings>) => void;
  onConnectSync: (cfg: GitHubSyncConfig) => Promise<void>;
  onManualSync: () => Promise<void>;
  onExportBackup: () => void;
  onImportBackup: (file: File) => void;
  onExportRecentSgfs: () => void;
  onReviewMatch: (matchId: string) => void;
}

export function SettingsView({
  settings,
  baseTargetHumanSL,
  engineStatus,
  matches,
  syncBusy,
  syncError,
  onUpdateSettings,
  onConnectSync,
  onManualSync,
  onExportBackup,
  onImportBackup,
  onExportRecentSgfs,
  onReviewMatch,
}: SettingsViewProps) {
  const lang: Lang = settings.lang;
  const [ghCfg, setGhCfg] = useState<GitHubSyncConfig>(() => loadGitHubSyncConfig());
  const [showQr, setShowQr] = useState(false);
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [pairInput, setPairInput] = useState('');

  const effectiveTarget = offsetHumanSLProfile(baseTargetHumanSL, settings.difficultyOffset);
  const isConnected = Boolean(ghCfg.owner && ghCfg.repo && ghCfg.token);

  useEffect(() => {
    if (showQr && isConnected) {
      QRCode.toDataURL(encodePairingPayload(ghCfg), { width: 220, margin: 1 })
        .then(setQrDataUrl)
        .catch(() => setQrDataUrl(''));
    }
  }, [showQr, ghCfg.owner, ghCfg.repo, ghCfg.token]);

  async function handleSaveSync() {
    if (!ghCfg.owner || !ghCfg.repo || !ghCfg.token) return;
    await onConnectSync(ghCfg);
    setGhCfg(loadGitHubSyncConfig());
  }

  function handleDisconnect() {
    clearGitHubSyncConfig();
    setGhCfg({ owner: 'PlaySoonPharmD', repo: 'baduk-coach-data', token: '' });
    setShowQr(false);
  }

  async function handleApplyPairString() {
    const decoded = decodePairingPayload(pairInput);
    if (!decoded) return;
    setGhCfg(decoded);
    setPairInput('');
    await onConnectSync(decoded);
  }

  return (
    <div class="section-stack">
      <h1 style={{ margin: 0, fontSize: '20px', fontFamily: 'var(--font-serif)' }}>
        {t(lang, 'settingsTitle')}
      </h1>

      {/* Coaching & Board Preferences */}
      <div class="card">
        <h2 class="card-title">{t(lang, 'settingsTrainerSection')}</h2>

        <div class="toggle-row">
          <span>{t(lang, 'langToggleLabel')}</span>
          <LanguageToggle lang={lang} onChange={(l) => onUpdateSettings({ lang: l })} />
        </div>

        <div class="toggle-row" style={{ flexDirection: 'column', alignItems: 'stretch' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', width: '100%' }}>
            <span>{t(lang, 'difficultyLabel')}</span>
            <strong style={{ color: 'var(--accent-amber)' }}>
              {settings.difficultyOffset >= 0 ? `+${settings.difficultyOffset}` : settings.difficultyOffset} ({effectiveTarget.replace('rank_', '')})
            </strong>
          </div>
          <input
            type="range"
            min={-2}
            max={2}
            step={1}
            value={settings.difficultyOffset}
            onInput={(e) => onUpdateSettings({ difficultyOffset: Number((e.target as HTMLInputElement).value) })}
          />
          <span class="card-sub">{t(lang, 'difficultyHint')}</span>
        </div>

        <div class="toggle-row">
          <span>{t(lang, 'confirmMobileLabel')}</span>
          <button
            class={`switch ${settings.confirmModeMobile ? 'on' : ''}`}
            onClick={() => onUpdateSettings({ confirmModeMobile: !settings.confirmModeMobile })}
            aria-label={t(lang, 'confirmMobileLabel')}
          />
        </div>

        <div class="toggle-row">
          <span>{t(lang, 'confirmTabletLabel')}</span>
          <button
            class={`switch ${settings.confirmModeTablet ? 'on' : ''}`}
            onClick={() => onUpdateSettings({ confirmModeTablet: !settings.confirmModeTablet })}
            aria-label={t(lang, 'confirmTabletLabel')}
          />
        </div>

        <div class="toggle-row">
          <span>{t(lang, 'soundLabel')}</span>
          <button
            class={`switch ${settings.soundEnabled ? 'on' : ''}`}
            onClick={() => onUpdateSettings({ soundEnabled: !settings.soundEnabled })}
            aria-label={t(lang, 'soundLabel')}
          />
        </div>

        <div class="toggle-row">
          <span>{t(lang, 'coordsLabel')}</span>
          <button
            class={`switch ${settings.showCoords ? 'on' : ''}`}
            onClick={() => onUpdateSettings({ showCoords: !settings.showCoords })}
            aria-label={t(lang, 'coordsLabel')}
          />
        </div>
      </div>

      {/* Automatic Cross-Device Sync (Private GitHub) */}
      <div class="card">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginBottom: '10px' }}>
          <h2 class="card-title" style={{ margin: 0 }}>{t(lang, 'settingsSyncSection')}</h2>
          <span class={`pill ${isConnected ? 'pill-jade' : 'pill-muted'}`}>
            {isConnected ? t(lang, 'syncConnected') : t(lang, 'syncDisconnected')}
          </span>
        </div>

        <div class="two-col-cards">
          <div class="field">
            <label>{t(lang, 'syncOwnerLabel')}</label>
            <input
              class="input"
              value={ghCfg.owner}
              onInput={(e) => setGhCfg({ ...ghCfg, owner: (e.target as HTMLInputElement).value.trim() })}
            />
          </div>
          <div class="field">
            <label>{t(lang, 'syncRepoLabel')}</label>
            <input
              class="input"
              value={ghCfg.repo}
              onInput={(e) => setGhCfg({ ...ghCfg, repo: (e.target as HTMLInputElement).value.trim() })}
            />
          </div>
        </div>

        <div class="field">
          <label>{t(lang, 'syncTokenLabel')}</label>
          <input
            class="input"
            type="password"
            placeholder={t(lang, 'syncTokenPlaceholder')}
            value={ghCfg.token}
            onInput={(e) => setGhCfg({ ...ghCfg, token: (e.target as HTMLInputElement).value.trim() })}
          />
        </div>

        {syncError && <div class="feedback-box feedback-err" style={{ marginBottom: '10px' }}>{syncError}</div>}

        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          <button class="btn btn-primary btn-sm" disabled={syncBusy || !ghCfg.token} onClick={handleSaveSync}>
            {t(lang, 'syncSaveBtn')}
          </button>
          {isConnected && (
            <>
              <button class="btn btn-sm" disabled={syncBusy} onClick={onManualSync}>
                {t(lang, 'syncNowBtn')}
              </button>
              <button class="btn btn-sm" onClick={() => setShowQr(!showQr)}>
                {showQr ? t(lang, 'syncHideQr') : t(lang, 'syncShowQr')}
              </button>
              <button class="btn btn-danger btn-sm" onClick={handleDisconnect}>
                {t(lang, 'syncDisconnectBtn')}
              </button>
            </>
          )}
        </div>

        {ghCfg.lastSyncedAt && (
          <div class="card-sub" style={{ marginTop: '8px' }}>
            {t(lang, 'syncLastSynced')}: {formatVancouverDateTime(ghCfg.lastSyncedAt, lang)}
          </div>
        )}

        {showQr && qrDataUrl && (
          <div style={{ marginTop: '14px', padding: '14px', background: 'var(--bg-elevated)', borderRadius: '10px', textAlign: 'center' }}>
            <div style={{ fontWeight: 700, marginBottom: '6px' }}>{t(lang, 'syncQrTitle')}</div>
            <p class="card-sub" style={{ marginBottom: '10px' }}>{t(lang, 'syncQrDesc')}</p>
            <img src={qrDataUrl} alt="Sync Pairing QR" style={{ borderRadius: '8px', background: '#fff', padding: '8px' }} />
          </div>
        )}

        {!isConnected && (
          <div class="field" style={{ marginTop: '12px', marginBottom: 0 }}>
            <label>{t(lang, 'syncQrTitle')}</label>
            <div style={{ display: 'flex', gap: '8px' }}>
              <input
                class="input"
                placeholder="baduk-sync://…"
                value={pairInput}
                onInput={(e) => setPairInput((e.target as HTMLInputElement).value)}
              />
              <button class="btn btn-sm" disabled={!pairInput} onClick={handleApplyPairString}>
                {t(lang, 'syncSaveBtn')}
              </button>
            </div>
          </div>
        )}
      </div>

      {/* In-Browser AI Engine Manager */}
      <div class="card">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px', flexWrap: 'wrap', gap: '6px' }}>
          <h2 class="card-title" style={{ margin: 0 }}>{t(lang, 'settingsEngineSection')}</h2>
          <span class={`pill ${engineStatus.backend === 'fallback' ? 'pill-muted' : 'pill-jade'}`}>
            {t(lang, 'engineBackendLabel')}: {engineStatus.backend.toUpperCase()}
          </span>
        </div>
        <p class="card-sub" style={{ marginBottom: '10px' }}>
          {engineStatus.crashFallbackActive
            ? (lang === 'ko'
                ? '메모리 보호 장치가 작동해 6MB 카타고(Eval b10) 모드로 자동 전환되었습니다. 캐시 삭제 후 다시 27MB 인간형 모델을 시도할 수 있습니다.'
                : 'Auto memory-guard switched to the 6 MB KataGo (Eval b10) model after a low-RAM reload. Clear Cached Models to retry 27 MB HumanSL.')
            : t(lang, 'engineModelSizeNotice')}
        </p>

        <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', marginBottom: '10px' }}>
          <span class={`pill ${engineStatus.hasHumanSL ? 'pill-jade' : 'pill-muted'}`}>
            {engineStatus.hasHumanSL ? t(lang, 'engineHumanReady') : t(lang, 'engineHumanMissing')}
          </span>
          <span class={`pill ${engineStatus.hasEval ? 'pill-jade' : 'pill-muted'}`}>
            {engineStatus.hasEval ? t(lang, 'engineEvalReady') : t(lang, 'engineEvalMissing')}
          </span>
        </div>

        <div class="toggle-row">
          <span>{t(lang, 'engineLiteModeLabel')}</span>
          <button
            class={`switch ${settings.liteMode || engineStatus.effectiveLiteMode ? 'on' : ''}`}
            onClick={() => onUpdateSettings({ liteMode: !settings.liteMode })}
          />
        </div>

        {engineStatus.downloading && (
          <div style={{ margin: '10px 0' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '12px', marginBottom: '4px', color: 'var(--text-secondary)' }}>
              <span>{t(lang, 'downloadingModelLabel')} ({engineStatus.progressLabel})</span>
              <span>{engineStatus.progressPct}%</span>
            </div>
            <div class="progress-track">
              <div class="progress-fill" style={{ width: `${engineStatus.progressPct}%` }} />
            </div>
          </div>
        )}

        {engineStatus.error && (
          <div class="feedback-box feedback-err" style={{ margin: '10px 0', fontSize: '12px' }}>
            {engineStatus.error}
          </div>
        )}

        <div style={{ display: 'flex', gap: '8px', marginTop: '10px', flexWrap: 'wrap' }}>
          <button
            class="btn btn-primary btn-sm"
            disabled={engineStatus.downloading}
            onClick={() => engineClient.downloadModels(settings.liteMode)}
          >
            {t(lang, 'engineDownloadBtn')}
          </button>
          <button class="btn btn-ghost btn-sm" onClick={() => engineClient.clearModelCache()}>
            {t(lang, 'engineClearCacheBtn')}
          </button>
        </div>
      </div>

      {/* Backup & Saved Match Archive */}
      <div class="card">
        <h2 class="card-title">{t(lang, 'settingsBackupSection')}</h2>
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginTop: '10px', marginBottom: '14px' }}>
          <button class="btn btn-sm" onClick={onExportBackup}>{t(lang, 'exportBackupBtn')}</button>
          <label class="btn btn-sm" style={{ cursor: 'pointer' }}>
            {t(lang, 'importBackupBtn')}
            <input
              type="file"
              accept="application/json"
              style={{ display: 'none' }}
              onChange={(e) => {
                const f = (e.target as HTMLInputElement).files?.[0];
                if (f) onImportBackup(f);
              }}
            />
          </label>
          <button class="btn btn-sm" disabled={matches.length === 0} onClick={onExportRecentSgfs}>
            {t(lang, 'exportRecentSgfsBtn')}
          </button>
        </div>

        <div style={{ fontWeight: 700, fontSize: '13px', marginBottom: '8px' }}>
          {t(lang, 'recentMatchesTitle')} ({matches.length})
        </div>
        {matches.length === 0 ? (
          <div class="card-sub">{t(lang, 'noMatchesYet')}</div>
        ) : (
          <div class="section-stack" style={{ gap: '6px' }}>
            {matches.slice(0, 10).map((m) => (
              <div
                key={m.id}
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  background: 'var(--bg-elevated)',
                  padding: '8px 10px',
                  borderRadius: '8px',
                  fontSize: '12.5px',
                }}
              >
                <span>
                  {formatVancouverDateTime(m.date, lang)} · <strong>{m.result}</strong> ({m.moveCount} {t(lang, 'movesUnit')})
                </span>
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <span class={`pill ${m.syncStatus === 'synced' ? 'pill-jade' : 'pill-muted'}`}>
                    {m.syncStatus === 'synced' ? 'GitHub ✓' : m.syncStatus}
                  </span>
                  <button class="btn btn-primary btn-sm" onClick={() => onReviewMatch(m.id)}>
                    {t(lang, 'reviewMatchBtn')}
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
