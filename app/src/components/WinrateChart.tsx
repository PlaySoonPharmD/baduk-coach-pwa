import { t } from '../i18n';
import type { Lang } from '../types';

export interface WinratePoint {
  moveNum: number;
  winrate: number; // 0..100 from BCStone's perspective
}

interface WinrateChartProps {
  points: WinratePoint[];
  lang: Lang;
  activeMoveNum?: number | null;
  bestMoves?: number[];
  worstMoves?: number[];
  onSelectMove?: (moveNum: number) => void;
}

export function WinrateChart({
  points,
  lang,
  activeMoveNum = null,
  bestMoves = [],
  worstMoves = [],
  onSelectMove,
}: WinrateChartProps) {
  if (points.length === 0) return null;

  const W = 560;
  const H = 188;
  const PAD_L = 36;
  const PAD_R = 14;
  const PAD_T = 14;
  const PAD_B = 26;
  const plotW = W - PAD_L - PAD_R;
  const plotH = H - PAD_T - PAD_B;

  const maxMove = Math.max(10, points[points.length - 1].moveNum);
  const toX = (m: number) => PAD_L + (m / maxMove) * plotW;
  const toY = (wr: number) => PAD_T + (1 - Math.max(0, Math.min(100, wr)) / 100) * plotH;

  const linePath = points
    .map((p, idx) => `${idx === 0 ? 'M' : 'L'}${toX(p.moveNum).toFixed(1)},${toY(p.winrate).toFixed(1)}`)
    .join(' ');

  const areaPath = `${linePath} L${toX(points[points.length - 1].moveNum).toFixed(1)},${toY(0).toFixed(1)} L${toX(points[0].moveNum).toFixed(1)},${toY(0).toFixed(1)} Z`;

  const bestSet = new Set(bestMoves);
  const worstSet = new Set(worstMoves);
  const yTicks = [100, 75, 50, 25, 0];
  const xStep = maxMove <= 60 ? 15 : maxMove <= 150 ? 30 : 50;
  const xTicks: number[] = [];
  for (let m = 0; m <= maxMove; m += xStep) xTicks.push(m);

  return (
    <div style={{ width: '100%' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px', flexWrap: 'wrap', gap: '6px' }}>
        <span style={{ fontSize: '13px', fontWeight: 700 }}>{t(lang, 'winrateGraphTitle')}</span>
        <div style={{ display: 'flex', gap: '10px', fontSize: '11.5px', color: 'var(--text-secondary)' }}>
          <span style={{ color: 'var(--accent-jade)' }}>● {t(lang, 'bestMovesTab')}</span>
          <span style={{ color: 'var(--accent-crimson)' }}>● {t(lang, 'worstMovesTab')}</span>
        </div>
      </div>

      <svg
        viewBox={`0 0 ${W} ${H}`}
        style={{ width: '100%', height: 'auto', display: 'block', background: 'var(--bg-elevated)', borderRadius: '10px', border: '1px solid var(--border-subtle)' }}
        role="img"
        aria-label={t(lang, 'winrateGraphTitle')}
      >
        <defs>
          <linearGradient id="wrFill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="#d99b43" stop-opacity="0.30" />
            <stop offset="100%" stop-color="#d99b43" stop-opacity="0.02" />
          </linearGradient>
        </defs>

        {/* Horizontal gridlines & labels */}
        {yTicks.map((val) => {
          const y = toY(val);
          return (
            <g key={`y-${val}`}>
              <line
                x1={PAD_L}
                y1={y}
                x2={W - PAD_R}
                y2={y}
                stroke={val === 50 ? 'rgba(244,238,227,0.32)' : 'rgba(244,238,227,0.08)'}
                stroke-dasharray={val === 50 ? '4 4' : undefined}
                stroke-width="1"
              />
              <text x={PAD_L - 6} y={y + 4} text-anchor="end" font-size="10.5" fill="#9a9082">
                {val}%
              </text>
            </g>
          );
        })}

        {/* X axis move ticks */}
        {xTicks.map((m) => (
          <text key={`x-${m}`} x={toX(m)} y={H - 7} text-anchor="middle" font-size="10.5" fill="#9a9082">
            {m}
          </text>
        ))}

        {/* Shaded curve + main winrate line */}
        <path d={areaPath} fill="url(#wrFill)" />
        <path d={linePath} fill="none" stroke="#d99b43" stroke-width="2.2" stroke-linejoin="round" />

        {/* Active selected move vertical marker */}
        {activeMoveNum !== null && (
          <line
            x1={toX(activeMoveNum)}
            y1={PAD_T}
            x2={toX(activeMoveNum)}
            y2={H - PAD_B}
            stroke="#f4eee3"
            stroke-width="1.2"
            stroke-dasharray="3 3"
            opacity="0.7"
          />
        )}

        {/* Clickable markers for Best & Worst moves */}
        {points.map((p) => {
          const isBest = bestSet.has(p.moveNum);
          const isWorst = worstSet.has(p.moveNum);
          const isActive = activeMoveNum === p.moveNum;
          if (!isBest && !isWorst && !isActive) return null;
          const fill = isWorst ? '#d6655a' : isBest ? '#5ea882' : '#f4eee3';
          return (
            <circle
              key={`pt-${p.moveNum}`}
              cx={toX(p.moveNum)}
              cy={toY(p.winrate)}
              r={isActive ? 5.5 : 4}
              fill={fill}
              stroke="#13110f"
              stroke-width="1.5"
              style={{ cursor: onSelectMove ? 'pointer' : 'default' }}
              onClick={() => onSelectMove?.(p.moveNum)}
            />
          );
        })}
      </svg>
    </div>
  );
}
