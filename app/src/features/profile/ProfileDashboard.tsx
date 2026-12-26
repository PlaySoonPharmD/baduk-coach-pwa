import { BlunderChart } from '../../components/BlunderChart';
import { pickText, t } from '../../i18n';
import type { Lang, MatchRecord, ProfileData } from '../../types';
import { formatVancouverDateTime } from '../../utils/time';

interface ProfileDashboardProps {
  profile: ProfileData;
  matches?: MatchRecord[];
  lang: Lang;
}

export function ProfileDashboard({ profile, matches = [], lang }: ProfileDashboardProps) {
  const { player, overall, phases, colorSplit, playstyle, repeatedMisses } = profile;

  const profileTs = Date.parse(profile.generatedAt || '');
  const pendingMatches = matches.filter((m) => {
    const tMs = Date.parse(m.date || '');
    if (Number.isNaN(tMs) || Number.isNaN(profileTs)) return false;
    if (m.sgf && m.sgf.toLowerCase().includes('fallback-bot')) return false;
    return tMs > profileTs;
  });

  const styleLabel =
    playstyle.styleKey === 'territorial'
      ? t(lang, 'styleTerritorial')
      : playstyle.styleKey === 'influence'
      ? t(lang, 'styleInfluence')
      : t(lang, 'styleBalanced');

  const phaseRows = [
    { label: t(lang, 'phaseOpening'), data: phases.opening, color: '#5ea882' },
    { label: t(lang, 'phaseMiddlegame'), data: phases.middlegame, color: '#d99b43' },
    { label: t(lang, 'phaseEndgame'), data: phases.endgame, color: '#d6655a' },
  ];

  return (
    <div class="section-stack">
      {pendingMatches.length > 0 && (
        <div class="feedback-box feedback-info" data-testid="profile-pending-banner">
          +{pendingMatches.length} {t(lang, 'profilePendingSync')}
        </div>
      )}

      <div class="card">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '10px', flexWrap: 'wrap' }}>
          <div>
            <h1 style={{ margin: '0 0 4px', fontSize: '20px', fontFamily: 'var(--font-serif)' }}>
              {player.tygemId} · {t(lang, 'profileTitle')}
            </h1>
            <div style={{ fontSize: '13px', color: 'var(--text-secondary)' }}>
              {pickText(lang, player.rankLabels.current)}
            </div>
            {profile.generatedAt && (
              <div style={{ fontSize: '11.5px', color: 'var(--text-muted)', marginTop: '3px' }}>
                {t(lang, 'profileLastUpdated')}: {formatVancouverDateTime(profile.generatedAt, lang)}
              </div>
            )}
          </div>
          <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
            <span class="pill pill-muted">{t(lang, 'recentWindowBadge')}</span>
            <span class="pill pill-amber">{pickText(lang, player.rankLabels.target)}</span>
          </div>
        </div>

        <div class="kpi-grid" style={{ marginTop: '14px' }}>
          <div class="kpi-box">
            <div class="kpi-label">{t(lang, 'profileGames')}</div>
            <div class="kpi-value">{player.gamesAnalyzed}</div>
          </div>
          <div class="kpi-box">
            <div class="kpi-label">{t(lang, 'profileRecord')}</div>
            <div class="kpi-value">
              {lang === 'ko'
                ? `${player.record.wins}승 ${player.record.losses}패`
                : `${player.record.wins}W–${player.record.losses}L`}
            </div>
          </div>
          <div class="kpi-box">
            <div class="kpi-label">{t(lang, 'profileAvgLoss')}</div>
            <div class="kpi-value">{overall.player.avgLoss.toFixed(2)}</div>
          </div>
        </div>
      </div>

      <div class="card">
        <h2 class="card-title">{t(lang, 'profilePhaseTitle')}</h2>
        <div style={{ marginTop: '10px' }}>
          {phaseRows.map((row) => (
            <div class="metric-row" key={row.label}>
              <div class="metric-row-head">
                <span>{row.label}</span>
                <span style={{ fontWeight: 700 }}>
                  {row.data.avgLoss.toFixed(2)} {t(lang, 'ptsUnit')} · {Math.round(row.data.blunder4Rate * 100)}%
                </span>
              </div>
              <div class="bar-track">
                <div class="bar-fill" style={{ width: `${Math.min(100, row.data.avgLoss * 28)}%`, background: row.color }} />
              </div>
            </div>
          ))}
        </div>
      </div>

      <div class="two-col-cards">
        <div class="card">
          <h2 class="card-title">{t(lang, 'colorSplitTitle')}</h2>
          <div class="kpi-grid" style={{ gridTemplateColumns: '1fr 1fr', marginTop: '10px' }}>
            <div class="kpi-box">
              <div class="kpi-label">● {t(lang, 'black')}</div>
              <div class="kpi-value">
                {lang === 'ko'
                  ? `${colorSplit.black.record.wins}승 ${colorSplit.black.record.losses}패`
                  : `${colorSplit.black.record.wins}W–${colorSplit.black.record.losses}L`}
              </div>
              <div style={{ fontSize: '12px', color: 'var(--text-secondary)', marginTop: '4px' }}>
                {t(lang, 'phaseOpening')}: {colorSplit.black.opening.avgLoss.toFixed(2)} {t(lang, 'ptsUnit')}
              </div>
            </div>
            <div class="kpi-box">
              <div class="kpi-label">○ {t(lang, 'white')}</div>
              <div class="kpi-value">
                {lang === 'ko'
                  ? `${colorSplit.white.record.wins}승 ${colorSplit.white.record.losses}패`
                  : `${colorSplit.white.record.wins}W–${colorSplit.white.record.losses}L`}
              </div>
              <div style={{ fontSize: '12px', color: 'var(--text-secondary)', marginTop: '4px' }}>
                {t(lang, 'phaseOpening')}: {colorSplit.white.opening.avgLoss.toFixed(2)} {t(lang, 'ptsUnit')}
              </div>
            </div>
          </div>
        </div>

        <div class="card">
          <h2 class="card-title">{t(lang, 'playstyleTitle')}</h2>
          <div style={{ marginTop: '8px', marginBottom: '10px' }}>
            <span class="pill pill-amber">{styleLabel}</span>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '13px', color: 'var(--text-secondary)' }}>
            <div>{t(lang, 'tenukiRateLabel')}: <strong>{Math.round(playstyle.tenukiRate * 100)}%</strong></div>
            <div>{t(lang, 'localBlunderLabel')}: <strong>{Math.round(playstyle.localBlunderRate * 100)}%</strong></div>
            <div>{t(lang, 'tenukiBlunderLabel')}: <strong>{Math.round(playstyle.tenukiBlunderRate * 100)}%</strong></div>
            <div>{t(lang, 'repeatedMissTitle')}: <strong>{repeatedMisses.totalStreaks}</strong></div>
          </div>
        </div>
      </div>

      <div class="card">
        <h2 class="card-title">{t(lang, 'taxonomyTitle')}</h2>
        <div style={{ marginTop: '12px' }}>
          <BlunderChart
            lang={lang}
            taxonomy={profile.blunderTaxonomy}
            rolling4Week={profile.rolling4WeekTaxonomy}
          />
        </div>
      </div>
    </div>
  );
}
