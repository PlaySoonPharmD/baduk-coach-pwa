import { pickText, t } from '../i18n';
import type { Lang, ProfileData } from '../types';

interface BlunderChartProps {
  lang: Lang;
  taxonomy: ProfileData['blunderTaxonomy'];
  rolling4Week: ProfileData['rolling4WeekTaxonomy'];
}

const COLORS = ['#d6655a', '#d99b43', '#c8834f', '#5ea882', '#7d98b3', '#8c8378'];

export function BlunderChart({ lang, taxonomy, rolling4Week }: BlunderChartProps) {
  const maxLoss = Math.max(2.5, ...rolling4Week.map((w) => w.avgLoss));

  return (
    <div class="section-stack">
      <div>
        {taxonomy
          .filter((item) => item.count > 0)
          .map((item, i) => {
            const pct = Math.round(item.share * 100);
            return (
              <div class="metric-row" key={item.key}>
                <div class="metric-row-head">
                  <span>{pickText(lang, item.label)}</span>
                  <span style={{ color: 'var(--text-secondary)', fontWeight: 600 }}>
                    {pct}% ({item.count})
                  </span>
                </div>
                <div class="bar-track">
                  <div
                    class="bar-fill"
                    style={{ width: `${Math.max(4, pct)}%`, background: COLORS[i % COLORS.length] }}
                  />
                </div>
              </div>
            );
          })}
      </div>

      {rolling4Week.length > 0 && (
        <div
          style={{
            paddingTop: '12px',
            borderTop: '1px solid var(--border-subtle)',
          }}
        >
          <div
            style={{
              fontSize: '12px',
              fontWeight: 600,
              color: 'var(--text-secondary)',
              marginBottom: '10px',
            }}
          >
            {t(lang, 'weeklyTrendSubtitle')}
          </div>
          <div
            data-testid="weekly-trend-strip"
            style={{
              display: 'flex',
              gap: '10px',
              overflowX: 'auto',
              paddingBottom: '4px',
              justifyContent: rolling4Week.length <= 4 ? 'space-around' : 'flex-start',
            }}
          >
            {rolling4Week.map((snap) => {
              const hPct = Math.max(16, Math.round((snap.avgLoss / maxLoss) * 100));
              return (
                <div
                  key={snap.week}
                  style={{
                    minWidth: '58px',
                    flex: rolling4Week.length <= 4 ? '1 1 0' : '0 0 auto',
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    gap: '4px',
                  }}
                >
                  <div
                    style={{
                      height: '66px',
                      width: '100%',
                      display: 'flex',
                      alignItems: 'flex-end',
                      justifyContent: 'center',
                    }}
                  >
                    <div
                      style={{
                        width: '26px',
                        height: `${hPct}%`,
                        borderRadius: '6px 6px 2px 2px',
                        background: 'linear-gradient(180deg, #d99b43, #9e6b27)',
                      }}
                    />
                  </div>
                  <div style={{ fontSize: '11.5px', fontWeight: 700, whiteSpace: 'nowrap' }}>
                    {snap.avgLoss.toFixed(2)} {t(lang, 'ptsUnit')}
                  </div>
                  <div style={{ fontSize: '10.5px', color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>
                    {snap.week}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
