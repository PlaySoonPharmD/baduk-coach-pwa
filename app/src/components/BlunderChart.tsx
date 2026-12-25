import { pickText } from '../i18n';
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
            display: 'grid',
            gridTemplateColumns: `repeat(${rolling4Week.length}, 1fr)`,
            gap: '8px',
            paddingTop: '10px',
            borderTop: '1px solid var(--border-subtle)',
          }}
        >
          {rolling4Week.map((snap) => {
            const hPct = Math.max(18, Math.round((snap.avgLoss / maxLoss) * 100));
            return (
              <div
                key={snap.week}
                style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '5px' }}
              >
                <div
                  style={{
                    height: '64px',
                    width: '100%',
                    display: 'flex',
                    alignItems: 'flex-end',
                    justifyContent: 'center',
                  }}
                >
                  <div
                    style={{
                      width: '28px',
                      height: `${hPct}%`,
                      borderRadius: '6px 6px 2px 2px',
                      background: 'linear-gradient(180deg, #d99b43, #9e6b27)',
                    }}
                  />
                </div>
                <div style={{ fontSize: '12px', fontWeight: 700 }}>{snap.avgLoss.toFixed(2)}</div>
                <div style={{ fontSize: '11px', color: 'var(--text-muted)' }}>{snap.week}</div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
