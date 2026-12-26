import type { Lang } from '../types';

export const VANCOUVER_TZ = 'America/Vancouver';

const BARE_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Return `YYYY-MM-DD` in Vancouver local time (America/Vancouver, auto PST/PDT).
 * Bare `YYYY-MM-DD` strings are returned as-is to avoid shifting date-only values.
 */
export function getVancouverDateStr(input?: Date | string): string {
  if (typeof input === 'string' && BARE_DATE_RE.test(input.trim())) {
    return input.trim();
  }
  const d = input instanceof Date ? input : input ? new Date(input) : new Date();
  if (Number.isNaN(d.getTime())) {
    return typeof input === 'string' ? input.slice(0, 10) : '';
  }
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: VANCOUVER_TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(d);
  const year = parts.find((p) => p.type === 'year')?.value ?? '2026';
  const month = parts.find((p) => p.type === 'month')?.value ?? '01';
  const day = parts.find((p) => p.type === 'day')?.value ?? '01';
  return `${year}-${month}-${day}`;
}

/** Return 1-based day-of-year in Vancouver local time for deterministic offline daily rotation. */
export function getVancouverDayOfYear(input?: Date): number {
  const dateStr = getVancouverDateStr(input);
  const [y, m, d] = dateStr.split('-').map(Number);
  const start = Date.UTC(y, 0, 0);
  const cur = Date.UTC(y, (m || 1) - 1, d || 1);
  return Math.max(1, Math.floor((cur - start) / 86_400_000));
}

/**
 * Format an ISO timestamp or Date in Vancouver time (`America/Vancouver`, auto PST/PDT)
 * localized strictly for EN or KO.
 */
export function formatVancouverDateTime(input: Date | string, lang: Lang): string {
  if (typeof input === 'string' && BARE_DATE_RE.test(input.trim())) {
    return input.trim();
  }
  const d = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(d.getTime())) {
    return String(input);
  }
  const locale = lang === 'ko' ? 'ko-KR' : 'en-CA';
  return new Intl.DateTimeFormat(locale, {
    timeZone: VANCOUVER_TZ,
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
  }).format(d);
}
