import { t } from '../i18n';
import type { Lang, StoneColor } from '../types';

interface TurnStoneBadgeProps {
  color: StoneColor;
  lang: Lang;
  compact?: boolean;
}

/** Crisp shaded miniature Black or White Go stone icon + turn label. */
export function StoneDot({ color, size = 14 }: { color: StoneColor; size?: number }) {
  const isBlack = color === 'B';
  return (
    <span
      aria-hidden="true"
      data-stone-color={color}
      style={{
        display: 'inline-block',
        width: `${size}px`,
        height: `${size}px`,
        borderRadius: '50%',
        flexShrink: 0,
        background: isBlack
          ? 'radial-gradient(circle at 34% 30%, #646464 0%, #1d1d1d 48%, #090909 100%)'
          : 'radial-gradient(circle at 34% 30%, #ffffff 0%, #f0ebe0 68%, #c9c0b0 100%)',
        border: isBlack ? '1px solid #595248' : '1.4px solid #7f7465',
        boxShadow: isBlack
          ? '0 1px 2px rgba(0,0,0,0.65)'
          : '0 1px 2px rgba(0,0,0,0.35), inset 0 -1px 1px rgba(0,0,0,0.12)',
      }}
    />
  );
}

export function TurnStoneBadge({ color, lang, compact = false }: TurnStoneBadgeProps) {
  const isBlack = color === 'B';
  return (
    <span
      class="turn-stone-badge"
      data-turn-color={color}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: compact ? '5px' : '7px',
        padding: compact ? '3px 9px' : '4px 11px',
        borderRadius: '999px',
        fontSize: compact ? '12px' : '12.5px',
        fontWeight: 700,
        letterSpacing: '0.01em',
        background: isBlack ? 'rgba(20, 18, 15, 0.92)' : 'rgba(248, 244, 236, 0.95)',
        color: isBlack ? '#f5efe4' : '#1b1713',
        border: isBlack ? '1px solid rgba(217, 155, 67, 0.45)' : '1.5px solid #a89984',
        boxShadow: '0 1px 3px rgba(0,0,0,0.22)',
      }}
    >
      <StoneDot color={color} size={compact ? 12 : 14} />
      <span>{isBlack ? t(lang, 'blackToPlay') : t(lang, 'whiteToPlay')}</span>
    </span>
  );
}
