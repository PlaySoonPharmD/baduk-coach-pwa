import type { SrsCard } from '../types';

function addDays(isoDate: string, days: number): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** SM-2 spaced repetition: missed problems resurface in 1–3 days; solved problems expand smoothly. */
export function reviewSrsCard(
  existing: SrsCard | undefined,
  problemId: string,
  passed: boolean,
  todayIso: string,
): SrsCard {
  const nowIso = new Date().toISOString();
  const prevEase = existing?.ease ?? 2.3;
  const prevReps = existing?.reps ?? 0;
  const prevLapses = existing?.lapses ?? 0;

  if (!passed) {
    const nextLapses = prevLapses + 1;
    // Missed problems resurface in 1 day (or 2 days if lapsed once before, capped 1-3d)
    const intervalDays = nextLapses === 1 ? 1 : nextLapses === 2 ? 2 : 1;
    return {
      problemId,
      intervalDays,
      ease: Math.max(1.3, Number((prevEase - 0.2).toFixed(2))),
      dueDate: addDays(todayIso, intervalDays),
      lapses: nextLapses,
      reps: 0,
      lastResult: 'fail',
      updatedAt: nowIso,
    };
  }

  const nextReps = prevReps + 1;
  let intervalDays: number;
  if (nextReps === 1) intervalDays = 1;
  else if (nextReps === 2) intervalDays = 3;
  else if (nextReps === 3) intervalDays = 7;
  else intervalDays = Math.min(60, Math.round((existing?.intervalDays ?? 7) * prevEase));

  return {
    problemId,
    intervalDays,
    ease: Math.min(2.8, Number((prevEase + 0.08).toFixed(2))),
    dueDate: addDays(todayIso, intervalDays),
    lapses: prevLapses,
    reps: nextReps,
    lastResult: 'pass',
    updatedAt: nowIso,
  };
}

export function isCardDue(card: SrsCard | undefined, todayIso: string): boolean {
  if (!card) return false;
  return card.dueDate <= todayIso;
}
