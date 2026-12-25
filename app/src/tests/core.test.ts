import { describe, expect, it } from 'vitest';
import { en } from '../i18n/en';
import { ko } from '../i18n/ko';
import {
  createEmptyBoard,
  gtpToIndex,
  playMove,
  replayMoves,
  scoreKoreanRules,
} from '../go/rules';
import { parseSimpleSgfMoves, serializeMatchToSgf } from '../go/sgf';
import { reviewSrsCard } from '../storage/srs';
import { mergeSrsMaps, mergeSyncStates } from '../storage/syncProvider';
import { decodePairingPayload, encodePairingPayload } from '../storage/githubSync';
import { DEFAULT_SYNC_STATE } from '../storage/db';
import {
  GLOBAL_FEATURES,
  HUMANSL_META_DIM,
  SPATIAL_CHANNELS,
  encodeKataGoFeatures,
  offsetHumanSLProfile,
} from '../engine/features';

describe('Strict EN / KO i18n parity', () => {
  it('has identical keys and zero Hangul leaked into English', () => {
    const enKeys = Object.keys(en).sort();
    const koKeys = Object.keys(ko).sort();
    expect(koKeys).toEqual(enKeys);
    for (const k of enKeys) {
      const enVal = en[k as keyof typeof en];
      const koVal = ko[k as keyof typeof ko];
      expect(enVal.trim().length).toBeGreaterThan(0);
      expect(koVal.trim().length).toBeGreaterThan(0);
      expect(/[\uac00-\ud7a3]/.test(enVal)).toBe(false);
    }
  });
});

describe('19x19 Go rules, captures, ko, and Korean scoring', () => {
  it('captures surrounded stones and prevents suicide', () => {
    const b = replayMoves([
      ['W', 'A19'],
      ['B', 'B19'],
      ['W', 'Q4'],
      ['B', 'A18'],
    ]);
    expect(b.grid[gtpToIndex('A19')]).toBeNull();
    expect(b.captures.B).toBe(1);
    // White playing back into A19 is suicide
    const sui = playMove(b, 'A19', 'W');
    expect(sui.ok).toBe(false);
    expect(sui.reason).toBe('suicide');
  });

  it('enforces simple ko ban immediately after single-stone capture', () => {
    const setup = replayMoves([
      ['B', 'D5'], ['W', 'E5'],
      ['B', 'C4'], ['W', 'F4'],
      ['B', 'D3'], ['W', 'E3'],
      ['B', 'E4'], ['W', 'D4'], // White captures B E4 -> ko at E4
    ]);
    expect(setup.captures.W).toBe(1);
    expect(setup.koPoint).toBe(gtpToIndex('E4'));
    const illegal = playMove(setup, 'E4', 'B');
    expect(illegal.ok).toBe(false);
    expect(illegal.reason).toBe('ko');
  });

  it('scores Korean territory + captures + komi accurately', () => {
    // Black encloses A19 corner (A19 empty, B19 & A18 Black)
    const b = replayMoves([
      ['B', 'B19'], ['W', 'S1'],
      ['B', 'A18'], ['W', 'T2'],
    ]);
    const res = scoreKoreanRules(b, new Set(), 6.5);
    expect(res.blackTerritory).toBe(1);
    expect(res.whiteTerritory).toBe(1);
    expect(res.whiteTotal - res.blackTotal).toBe(6.5);
    expect(res.winner).toBe('W');
  });
});

describe('SGF serialization & round-trip', () => {
  it('round-trips match moves and embeds Turning Point comments', () => {
    const sgf = serializeMatchToSgf({
      blackName: 'BCStone',
      whiteName: 'KataGo-HumanSL-rank_1k',
      blackRank: '3k',
      whiteRank: '1k',
      komi: 6.5,
      date: '2026-12-25',
      result: 'B+3.5',
      moves: [['B', 'Q4'], ['W', 'D16'], ['B', 'pass'], ['W', 'Q16']],
      turningPoints: [
        {
          moveNum: 2,
          color: 'W',
          played: 'D16',
          bestMove: 'D17',
          scoreSwing: 6.5,
          variation: ['D17'],
          note: { en: 'Key corner response.', ko: '핵심 귀 응수입니다.' },
        },
      ],
    });
    expect(sgf).toContain('RU[Korean]');
    expect(sgf).toContain('KM[6.5]');
    expect(sgf).toContain('Turning Point');
    const parsed = parseSimpleSgfMoves(sgf);
    expect(parsed).toEqual([['B', 'Q4'], ['W', 'D16'], ['B', 'pass'], ['W', 'Q16']]);
  });
});

describe('SM-2 spaced repetition & GitHub sync merge', () => {
  it('resurfaces missed problems in 1 day and expands solved intervals', () => {
    const missed = reviewSrsCard(undefined, 'tsu_1', false, '2026-12-25');
    expect(missed.intervalDays).toBe(1);
    expect(missed.dueDate).toBe('2026-12-26');

    const p1 = reviewSrsCard(undefined, 'tsu_2', true, '2026-12-25');
    expect(p1.intervalDays).toBe(1);
    const p2 = reviewSrsCard(p1, 'tsu_2', true, '2026-12-26');
    expect(p2.intervalDays).toBe(3);
    const p3 = reviewSrsCard(p2, 'tsu_2', true, '2026-12-29');
    expect(p3.intervalDays).toBe(7);
  });

  it('merges streaks and SRS cards safely across iPhone and iPad', () => {
    const local = {
      ...DEFAULT_SYNC_STATE,
      updatedAt: '2026-12-25T10:00:00Z',
      streak: { current: 1, longest: 1, lastCompletedDate: '2026-12-25', history: ['2026-12-25'] },
    };
    const remote = {
      ...DEFAULT_SYNC_STATE,
      updatedAt: '2026-12-26T10:00:00Z',
      settings: { ...DEFAULT_SYNC_STATE.settings, lang: 'ko' as const },
      streak: { current: 1, longest: 1, lastCompletedDate: '2026-12-26', history: ['2026-12-26'] },
    };
    const merged = mergeSyncStates(local, remote);
    expect(merged.settings.lang).toBe('ko');
    expect(merged.streak.current).toBe(2);
    expect(merged.streak.history).toEqual(['2026-12-25', '2026-12-26']);

    const mergedSrs = mergeSrsMaps(
      { a: { problemId: 'a', intervalDays: 3, ease: 2.3, dueDate: '2026-12-28', lapses: 0, reps: 2, lastResult: 'pass', updatedAt: '2026-12-26T00:00:00Z' } },
      { a: { problemId: 'a', intervalDays: 1, ease: 2.1, dueDate: '2026-12-26', lapses: 1, reps: 0, lastResult: 'fail', updatedAt: '2026-12-25T00:00:00Z' } },
    );
    expect(mergedSrs.a.intervalDays).toBe(3);

    const encoded = encodePairingPayload({ owner: 'PlaySoonPharmD', repo: 'baduk-coach-data', token: 'pat_test' });
    expect(decodePairingPayload(encoded)).toEqual({ owner: 'PlaySoonPharmD', repo: 'baduk-coach-data', token: 'pat_test' });
  });
});

describe('KataGo feature encoder & HumanSL ladder', () => {
  it('encodes 22 spatial planes, 19 globals, and 192 HumanSL metadata features', () => {
    const b = replayMoves([['B', 'Q4'], ['W', 'D16']], createEmptyBoard('B'));
    const tensors = encodeKataGoFeatures(b, 6.5, 'rank_1k');
    expect(tensors.binInputs.length).toBe(SPATIAL_CHANNELS * 361);
    expect(tensors.globalInputs.length).toBe(GLOBAL_FEATURES);
    expect(tensors.metaInputs.length).toBe(HUMANSL_META_DIM);
    // Plane 0 on-board mask must be 1.0 everywhere
    expect(tensors.binInputs[0]).toBe(1.0);
    expect(tensors.binInputs[360]).toBe(1.0);
    // Current player is Black -> Q4 is in plane 1, D16 in plane 2
    expect(tensors.binInputs[1 * 361 + gtpToIndex('Q4')]).toBe(1.0);
    expect(tensors.binInputs[2 * 361 + gtpToIndex('D16')]).toBe(1.0);
    // HumanSL active flag
    expect(tensors.metaInputs[0]).toBe(1.0);
    expect(offsetHumanSLProfile('rank_2k', 1)).toBe('rank_1k');
    expect(offsetHumanSLProfile('rank_1k', 1)).toBe('rank_1d');
  });
});
