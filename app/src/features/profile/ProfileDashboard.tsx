import { BlunderChart } from '../../components/BlunderChart';
import { pickText, t } from '../../i18n';
import type { Lang, ProfileData } from '../../types';

interface ProfileDashboardProps {
  profile: ProfileData;
  lang: Lang;
}

export function ProfileDashboard({ profile, lang }: ProfileDashboardProps) {
  const { player, overall, phases, colorSplit, gameStateSplit, playstyle, repeatedMisses } = profile;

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

  const stateRows = [
    { label: t(lang, 'stateClose'), data: gameStateSplit.close, color: '#5ea882' },
    { label: t(lang, 'stateAhead'), data: gameStateSplit.ahead, color: '#d99b43' },
    { label: t(lang, 'stateBehind'), data: gameStateSplit.behind, color: '#d6655a' },
  ];

  return (
    <div class="section-stack">
      <div class="card">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '10px', flexWrap: 'wrap' }}>
          <div>
            <h1 style={{ margin: '0 0 4px', fontSize: '20px', fontFamily: 'var(--font-serif)' }}>
              {player.tygemId} · {t(lang, 'profileTitle')}
            </h1>
            <div style={{ fontSize: '13px', color: 'var(--text-secondary)' }}>
              {pickText(lang, player.rankLabels.current)}
            </div>
          </div>
          <span class="pill pill-amber">{pickText(lang, player.rankLabels.target)}</span>
        </div>

        <div class="kpi-grid" style={{ marginTop: '14px' }}>
          <div class="kpi-box">
            <div class="kpi-label">{t(lang, 'profileGames')}</div>
            <div class="kpi-value">{player.gamesAnalyzed}</div>
          </div>
          <div class="kpi-box">
            <div class="kpi-label">{t(lang, 'profileRecord')}</div>
            <div class="kpi-value">{player.record.wins}W–{player.record.losses}L</div>
          </div>
          <div class="kpi-box">
            <div class="kpi-label">{t(lang, 'profileAvgLoss')}</div>
            <div class="kpi-value">{overall.player.avgLoss.toFixed(2)}</div>
          </div>
        </div>
      </div>

      <div class="two-col-cards">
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

        <div class="card">
          <h2 class="card-title">{t(lang, 'gameStateTitle')}</h2>
          <div style={{ marginTop: '10px' }}>
            {stateRows.map((row) => (
              <div class="metric-row" key={row.label}>
                <div class="metric-row-head">
                  <span>{row.label}</span>
                  <span style={{ fontWeight: 700 }}>
                    {row.data.avgLoss.toFixed(2)} {t(lang, 'ptsUnit')} · {Math.round(row.data.blunder4Rate * 100)}%
                  </span>
                </div>
                <div class="bar-track">
                  <div class="bar-fill" style={{ width: `${Math.min(100, row.data.avgLoss * 26)}%`, background: row.color }} />
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      <div class="two-col-cards">
        <div class="card">
          <h2 class="card-title">{t(lang, 'colorSplitTitle')}</h2>
          <div class="kpi-grid" style={{ gridTemplateColumns: '1fr 1fr', marginTop: '10px' }}>
            <div class="kpi-box">
              <div class="kpi-label">● {t(lang, 'black')}</div>
              <div class="kpi-value">{colorSplit.black.record.wins}W–{colorSplit.black.record.losses}L</div>
              <div style={{ fontSize: '12px', color: 'var(--text-secondary)', marginTop: '4px' }}>
                {t(lang, 'phaseOpening')}: {colorSplit.black.opening.avgLoss.toFixed(2)} {t(lang, 'ptsUnit')}
              </div>
            </div>
            <div class="kpi-box">
              <div class="kpi-label">○ {t(lang, 'white')}</div>
              <div class="kpi-value">{colorSplit.white.record.wins}W–{colorSplit.white.record.losses}L</div>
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
