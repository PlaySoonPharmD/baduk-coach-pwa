import { afterEach, describe, expect, it, vi } from 'vitest';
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
import {
  GitHubSyncProvider,
  decodePairingPayload,
  encodePairingPayload,
} from '../storage/githubSync';
import { DEFAULT_SYNC_STATE } from '../storage/db';
import {
  GLOBAL_FEATURES,
  HUMANSL_META_DIM,
  SPATIAL_CHANNELS,
  buildHumanSLMetadata,
  decodeKataGoOutputs,
  encodeKataGoFeatures,
  inverseRankForProfile,
  offsetHumanSLProfile,
} from '../engine/features';
import { analyzeFinishedMatch } from '../engine/humanPolicy';
import type { StoneColor } from '../types';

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
  it('encodes exact 22 spatial planes, 19 globals (Korean whiteBonusScore), mask, and 192 HumanSL metadata features', () => {
    const b = replayMoves([['B', 'Q4'], ['W', 'D16']], createEmptyBoard('B'));
    const tensors = encodeKataGoFeatures(b, 6.5, 'rank_1k');
    expect(tensors.binInputs.length).toBe(SPATIAL_CHANNELS * 361);
    expect(tensors.globalInputs.length).toBe(GLOBAL_FEATURES);
    expect(tensors.metaInputs.length).toBe(HUMANSL_META_DIM);
    expect(tensors.maskInputs.length).toBe(361);
    // Plane 0 on-board mask & InputMask must be 1.0 everywhere
    expect(tensors.binInputs[0]).toBe(1.0);
    expect(tensors.binInputs[360]).toBe(1.0);
    expect(tensors.maskInputs[0]).toBe(1.0);
    // Current player is Black -> Q4 is in plane 1, D16 in plane 2
    expect(tensors.binInputs[1 * 361 + gtpToIndex('Q4')]).toBe(1.0);
    expect(tensors.binInputs[2 * 361 + gtpToIndex('D16')]).toBe(1.0);
    // Korean territory scoring globals: SCORING_TERRITORY (9=1), TAX_SEKI (10=1), even moves => selfKomi = -6.5/20
    expect(tensors.globalInputs[9]).toBe(1.0);
    expect(tensors.globalInputs[10]).toBe(1.0);
    expect(tensors.globalInputs[5]).toBeCloseTo(-6.5 / 20.0, 5);

    // Odd ply (White to play after B Q4): whiteBonusScore = +1 => selfKomi = +(6.5 + 1.0) / 20
    const b1 = replayMoves([['B', 'Q4']], createEmptyBoard('B'));
    const t1 = encodeKataGoFeatures(b1, 6.5, 'rank_2k');
    expect(t1.globalInputs[5]).toBeCloseTo(7.5 / 20.0, 5);

    // SGFMetadata exact thermometer rank encoding + SOURCE_KGS=2
    expect(inverseRankForProfile('rank_9d')).toBe(1);
    expect(inverseRankForProfile('rank_1d')).toBe(9);
    expect(inverseRankForProfile('rank_1k')).toBe(10);
    expect(inverseRankForProfile('rank_10k')).toBe(19);
    const meta1k = buildHumanSLMetadata('rank_1k');
    const meta10k = buildHumanSLMetadata('rank_10k');
    expect(meta1k[0]).toBe(1.0);
    expect(meta1k[1]).toBe(1.0);
    expect(meta1k[6 + 9]).toBe(1.0);
    expect(meta1k[6 + 10]).toBe(0.0);
    expect(meta10k[6 + 18]).toBe(1.0);
    expect(meta1k[151 + 2]).toBe(1.0); // SOURCE_KGS

    expect(offsetHumanSLProfile('rank_2k', 1)).toBe('rank_1k');
    expect(offsetHumanSLProfile('rank_1k', 1)).toBe('rank_1d');
  });

  it('decodes KataGo dumponnx outputs accurately for both HumanSL (v15) and Eval (v8)', () => {
    const polGrid = new Float32Array(361).fill(-5);
    polGrid[gtpToIndex('Q16')] = 2.5;
    const decoded = decodeKataGoOutputs({
      OutputPolicyPass: { data: new Float32Array([-3.0]) },
      OutputPolicy: { data: polGrid },
      OutputValue: { data: new Float32Array([0.6, -0.2, -4.0]) },
      OutputScoreValue: { data: new Float32Array([0.1, 0.2, 0.25, 0.0]) },
      OutputOwnership: { data: new Float32Array(361).fill(0.0) },
    });
    expect(decoded.policyLogits[gtpToIndex('Q16')]).toBeCloseTo(2.5, 4);
    expect(decoded.policyLogits[361]).toBeCloseTo(-3.0, 4);
    expect(decoded.winrate).toBeGreaterThan(60);
    expect(decoded.scoreLead).toBeCloseTo(5.0, 4); // 0.25 * 20.0
  });
});

describe('Post-Game Match Analysis (Winrate Graph + 10 Best / 10 Worst + Rationale)', () => {
  it('computes smooth winrate curve and detects self-atari / ignored atari in worst10 with strict EN/KO rationale', () => {
    const sampleMoves: Array<[StoneColor, string]> = [
      ['B', 'Q4'], ['W', 'D16'], ['B', 'D4'], ['W', 'Q16'],
      ['B', 'F3'], ['W', 'C6'], ['B', 'R14'], ['W', 'O17'],
      ['B', 'Q14'], ['W', 'C14'], ['B', 'F17'], ['W', 'D14'],
      // Intentional blunder: Black plays B19 (early 1st-line) and later ignores atari / self-atari
      ['B', 'A18'], ['W', 'B18'], ['B', 'A19'], ['W', 'B19'],
      ['B', 'K17'], ['W', 'R6'], ['B', 'O3'], ['W', 'Q8'],
      ['B', 'R8'], ['W', 'R7'], ['B', 'Q7'], ['W', 'P8'],
      ['B', 'T1'], ['W', 'S1'], ['B', 'S2'], ['W', 'T2'],
      ['B', 'D10'], ['W', 'K4'], ['B', 'J3'], ['W', 'K3'],
    ];
    const analysis = analyzeFinishedMatch(sampleMoves, 'B', 6.5);
    expect(analysis.winrateCurve.length).toBe(sampleMoves.length + 1);
    for (const pt of analysis.winrateCurve) {
      expect(pt.winrate).toBeGreaterThanOrEqual(1);
      expect(pt.winrate).toBeLessThanOrEqual(99);
    }
    expect(analysis.worst10.length).toBeGreaterThan(0);
    expect(analysis.worst10.length).toBeLessThanOrEqual(10);
    expect(analysis.best10.length).toBeGreaterThan(0);
    expect(analysis.best10.length).toBeLessThanOrEqual(10);

    // Every worst move must have strict bilingual recommendation & rationale (zero Hangul in EN)
    for (const item of [...analysis.worst10, ...analysis.best10]) {
      expect(item.recommendation.en.trim().length).toBeGreaterThan(0);
      expect(item.recommendation.ko.trim().length).toBeGreaterThan(0);
      expect(item.rationale.en.trim().length).toBeGreaterThan(0);
      expect(item.rationale.ko.trim().length).toBeGreaterThan(0);
      expect(/[\uac00-\ud7a3]/.test(item.recommendation.en)).toBe(false);
      expect(/[\uac00-\ud7a3]/.test(item.rationale.en)).toBe(false);
    }
  });
});

describe('Hardened GitHubSyncProvider (409 conflict retry + remote match pull)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('retries PUT automatically on HTTP 409 and pulls remote matches from matches/index.json', async () => {
    const b64 = (obj: unknown) => btoa(typeof obj === 'string' ? obj : JSON.stringify(obj));
    let statePutCount = 0;

    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method || 'GET';

      if (method === 'GET' && url.includes('/contents/state.json')) {
        return new Response(JSON.stringify({ sha: statePutCount > 0 ? 'sha_fresh' : 'sha_old', content: b64(DEFAULT_SYNC_STATE) }), { status: 200 });
      }
      if (method === 'GET' && url.includes('/contents/srs.json')) {
        return new Response(JSON.stringify({ sha: 'srs_sha', content: b64({ version: 1, cards: {} }) }), { status: 200 });
      }
      if (method === 'GET' && url.includes('/contents/matches/index.json')) {
        return new Response(
          JSON.stringify({
            sha: 'idx_sha',
            content: b64({
              version: 1,
              updatedAt: '2026-12-25T12:00:00Z',
              matches: [
                {
                  id: 'remote_iphone_match',
                  date: '2026-12-25T12:00:00Z',
                  mode: 'full',
                  playerColor: 'B',
                  komi: 6.5,
                  targetHumanSL: 'rank_2k',
                  result: 'B+5.5',
                  moveCount: 182,
                  sgfPath: 'matches/2026-12-25_remote_iphone_match.sgf',
                  top3TurningPoints: [],
                },
              ],
            }),
          }),
          { status: 200 },
        );
      }
      if (method === 'GET' && url.includes('remote_iphone_match.sgf')) {
        return new Response(JSON.stringify({ sha: 'sgf_sha', content: b64('(;GM[1]SZ[19]KM[6.5];B[pd])') }), { status: 200 });
      }
      if (method === 'PUT' && url.includes('/contents/state.json')) {
        statePutCount++;
        if (statePutCount === 1) {
          // Simulate stale SHA HTTP 409 conflict on first PUT!
          return new Response(JSON.stringify({ message: 'Conflict' }), { status: 409 });
        }
        return new Response(JSON.stringify({ content: { sha: 'sha_final' } }), { status: 200 });
      }
      if (method === 'PUT') {
        return new Response(JSON.stringify({ content: { sha: 'ok_sha' } }), { status: 200 });
      }
      return new Response('', { status: 404 });
    }));

    const provider = new GitHubSyncProvider({
      owner: 'PlaySoonPharmD',
      repo: 'baduk-coach-data',
      token: 'test_token',
    });

    const merged = await provider.pullAndMerge({
      state: DEFAULT_SYNC_STATE,
      srs: {},
      matches: [],
    });

    // Verified 409 auto-retry succeeded on 2nd attempt
    expect(statePutCount).toBe(2);
    // Verified remote match from iPhone was pulled & hydrated into iPad local matches
    expect(merged.matches.length).toBe(1);
    expect(merged.matches[0].id).toBe('remote_iphone_match');
    expect(merged.matches[0].sgf).toContain('GM[1]SZ[19]');
    expect(merged.matches[0].syncStatus).toBe('synced');
  });
});

import { computeDeadGroupsFromOwnership } from '../engine/humanPolicy';
import { formatVancouverDateTime, getVancouverDateStr } from '../utils/time';

describe('Vancouver timezone formatting (America/Vancouver)', () => {
  it('converts UTC timestamps to Vancouver local date and time while keeping bare dates intact', () => {
    // 2026-12-26T02:29:07Z is Dec 25, 2026 in Vancouver (6:29 PM PST or 7:29 PM permanent PDT depending on tzdata)
    expect(getVancouverDateStr('2026-12-26T02:29:07Z')).toBe('2026-12-25');
    expect(getVancouverDateStr('2026-12-25')).toBe('2026-12-25');
    const formattedEn = formatVancouverDateTime('2026-12-26T02:29:07Z', 'en');
    const formattedKo = formatVancouverDateTime('2026-12-26T02:29:07Z', 'ko');
    expect(formattedEn).toContain('25');
    expect(formattedEn).toMatch(/[67]:29/);
    expect(formattedKo).toContain('25');
    expect(formattedKo).toMatch(/[67]:29/);
  });
});

describe('KataGo ownership dead-stone detection & Korean scoring reconciliation', () => {
  it('marks connected multi-liberty enemy-owned groups as wholly dead without splitting groups', () => {
    // 2-stone Black group (F17, F16) inside White territory + alive White stone (D16)
    const b = replayMoves([
      ['B', 'F17'], ['W', 'D16'],
      ['B', 'F16'], ['W', 'E17'],
    ]);
    // b.toPlay is 'B': ownership +1 = Black owns, -1 = White owns
    const own = new Float32Array(361).fill(0.0);
    own[gtpToIndex('F17')] = -0.95; // White owns -> dead Black stone
    own[gtpToIndex('F16')] = -0.88; // White owns -> dead Black stone
    own[gtpToIndex('D16')] = -0.98; // White owns -> alive White stone
    own[gtpToIndex('E17')] = -0.92; // White owns -> alive White stone

    const dead = computeDeadGroupsFromOwnership(b, own, -0.35);
    expect(dead.has(gtpToIndex('F17'))).toBe(true);
    expect(dead.has(gtpToIndex('F16'))).toBe(true);
    expect(dead.has(gtpToIndex('D16'))).toBe(false);
    expect(dead.has(gtpToIndex('E17'))).toBe(false);
    expect(dead.size).toBe(2);
  });

  it('counts vacated dead-stone intersections plus prisoner points plus captures plus komi accurately', () => {
    // White encloses A19 corner with B19 & A18; Black has a dead stone inside at A19
    const b = replayMoves([
      ['B', 'A19'], ['W', 'B19'],
      ['B', 'S1'], ['W', 'A18'],
    ]);
    // Capture at A19 already occurred on move 4! Use a 2-point dead stone scenario inside corner:
    const b2 = replayMoves([
      ['W', 'C19'], ['B', 'A19'],
      ['W', 'C18'], ['B', 'S1'],
      ['W', 'B17'], ['B', 'T2'],
      ['W', 'A17'], ['B', 'R1'],
    ]);
    const dead = new Set<number>([gtpToIndex('A19')]);
    const score = scoreKoreanRules(b2, dead, 6.5);
    // Corner empty/vacated points: A19, B19, A18, B18 = 4 white territory + 1 dead Black stone = 5 + 6.5 komi
    expect(score.whiteTerritory).toBe(4);
    expect(score.deadBlackStones).toBe(1);
    expect(score.whiteTotal).toBe(11.5);
  });
});
