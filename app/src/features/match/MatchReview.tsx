import { useEffect, useMemo, useState } from 'preact/hooks';
import { Goban, type NumberedStone } from '../../components/Goban';
import { WinrateChart } from '../../components/WinrateChart';
import { engineClient, type EngineStatus } from '../../engine/engineClient';
import { oppColor, replayMoves } from '../../go/rules';
import { parseSimpleSgfMoves } from '../../go/sgf';
import { pickText, t } from '../../i18n';
import type {
  Lang,
  MatchRecord,
  PostGameMoveEval,
  Quadrant,
  StoneColor,
} from '../../types';
import { formatVancouverDateTime, getVancouverDateStr } from '../../utils/time';

interface MatchReviewProps {
  record: MatchRecord;
  movesOverride?: Array<[StoneColor, string]>;
  lang: Lang;
  showCoords: boolean;
  liteMode: boolean;
  engineStatus: EngineStatus;
  onUpdateRecord?: (updated: MatchRecord) => Promise<void>;
  onBackToLobby: () => void;
}

export function MatchReview({
  record,
  movesOverride,
  lang,
  showCoords,
  liteMode,
  engineStatus,
  onUpdateRecord,
  onBackToLobby,
}: MatchReviewProps) {
  const moves = useMemo<Array<[StoneColor, string]>>(() => {
    if (movesOverride && movesOverride.length > 0) return movesOverride;
    if (record.sgf) return parseSimpleSgfMoves(record.sgf);
    return [];
  }, [record.id, record.sgf, movesOverride]);

  const totalMoves = moves.length;
  const [quadrant, setQuadrant] = useState<Quadrant>('full');
  const [reviewTab, setReviewTab] = useState<'worst' | 'best'>('worst');
  const [viewMove, setViewMove] = useState<number>(totalMoves);
  const [activeMoveNum, setActiveMoveNum] = useState<number | null>(
    record.worst10?.[0]?.moveNum ?? record.best10?.[0]?.moveNum ?? null,
  );
  const [analyzing, setAnalyzing] = useState(false);
  const [analyzeProgress, setAnalyzeProgress] = useState<{ done: number; total: number } | null>(null);

  useEffect(() => {
    const firstWorst = record.worst10?.[0]?.moveNum ?? record.best10?.[0]?.moveNum ?? null;
    setActiveMoveNum(firstWorst);
    setViewMove(firstWorst !== null ? Math.max(0, firstWorst - 1) : totalMoves);
    setReviewTab('worst');
    setQuadrant('full');
  }, [record.id]);

  // Convert legacy/synced top3TurningPoints into PostGameMoveEval items if full worst10 isn't cached yet
  const fallbackTurningPoints: PostGameMoveEval[] = useMemo(
    () =>
      (record.top3TurningPoints ?? []).map((tp) => ({
        moveNum: tp.moveNum,
        color: tp.color,
        played: tp.played,
        bestMove: tp.bestMove,
        winrateBefore: 50,
        winrateAfter: Math.max(5, 50 - tp.scoreSwing * 2),
        winrateDelta: Number((-tp.scoreSwing * 2).toFixed(1)),
        scoreSwing: tp.scoreSwing,
        variation: tp.variation,
        recommendation: {
          en: `Recommended ${tp.bestMove} instead of ${tp.played}`,
          ko: `${tp.played} 대신 ${tp.bestMove} 추천`,
        },
        rationale: tp.note,
      })),
    [record.top3TurningPoints],
  );

  const hasFullAnalysis = Boolean(record.winrateCurve && record.winrateCurve.length > 0);
  const worstList: PostGameMoveEval[] =
    record.worst10 && record.worst10.length > 0 ? record.worst10 : fallbackTurningPoints;
  const bestList: PostGameMoveEval[] = record.best10 ?? [];
  const winrateCurve = record.winrateCurve ?? [];
  const activeList = reviewTab === 'worst' ? worstList : bestList;

  const activeItem =
    activeMoveNum !== null
      ? [...worstList, ...bestList].find((m) => m.moveNum === activeMoveNum) ?? null
      : null;

  const clampedViewMove = Math.max(0, Math.min(totalMoves, viewMove));
  const reviewBoard = useMemo(
    () => replayMoves(moves.slice(0, clampedViewMove)),
    [moves, clampedViewMove],
  );

  // Only show numbered variation overlay when positioned right before the active move
  const numbered: NumberedStone[] =
    activeItem && clampedViewMove === Math.max(0, activeItem.moveNum - 1)
      ? activeItem.variation.map((gtp, i) => ({
          gtp,
          color: i % 2 === 0 ? activeItem.color : oppColor(activeItem.color),
          num: i + 1,
        }))
      : [];

  function stepTo(nextMove: number) {
    const clamped = Math.max(0, Math.min(totalMoves, nextMove));
    setViewMove(clamped);
    setActiveMoveNum(null);
  }

  function focusEvalMove(mv: number, tabHint?: 'worst' | 'best') {
    setActiveMoveNum(mv);
    setViewMove(Math.max(0, Math.min(totalMoves, mv - 1)));
    if (tabHint) {
      setReviewTab(tabHint);
    } else if (worstList.some((w) => w.moveNum === mv)) {
      setReviewTab('worst');
    } else if (bestList.some((b) => b.moveNum === mv)) {
      setReviewTab('best');
    }
  }

  async function handleRunFullKatagoReview() {
    if (analyzing || moves.length === 0) return;
    setAnalyzing(true);
    setAnalyzeProgress({ done: 0, total: moves.length + 1 });
    try {
      const analysis = await engineClient.analyzeFinishedMatchOnnx(
        moves,
        record.playerColor,
        record.komi,
        {},
        (done, total) => setAnalyzeProgress({ done, total }),
        liteMode,
      );
      const updated: MatchRecord = {
        ...record,
        winrateCurve: analysis.winrateCurve,
        best10: analysis.best10,
        worst10: analysis.worst10,
        analysisSource: analysis.source || 'katago-onnx',
        updatedAt: new Date().toISOString(),
      };
      if (onUpdateRecord) {
        await onUpdateRecord(updated);
      }
      const firstMv = analysis.worst10[0]?.moveNum ?? analysis.best10[0]?.moveNum ?? null;
      setReviewTab('worst');
      if (firstMv !== null) {
        focusEvalMove(firstMv, 'worst');
      }
    } finally {
      setAnalyzing(false);
      setAnalyzeProgress(null);
    }
  }

  function downloadSgf() {
    const blob = new Blob([record.sgf], { type: 'application/x-go-sgf' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${getVancouverDateStr(record.date)}_${record.id}.sgf`;
    a.click();
    URL.revokeObjectURL(url);
  }

  const hasOnnxReady = engineStatus.hasHumanSL || engineStatus.hasEval;

  return (
    <div class="board-workspace" data-testid="match-review-view">
      <div>
        <Goban
          board={reviewBoard}
          lang={lang}
          showCoords={showCoords}
          useDragConfirm={false}
          locked={true}
          quadrant={quadrant}
          onQuadrantChange={setQuadrant}
          numberedStones={numbered}
        />

        {/* Move-by-Move Replay Scrubber & Navigation Bar */}
        <div class="card" style={{ marginTop: '10px', padding: '10px 12px' }} data-testid="replay-controls">
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              fontSize: '12.5px',
              marginBottom: '6px',
              color: 'var(--text-secondary)',
            }}
          >
            <strong style={{ color: 'var(--text-primary)' }} data-testid="replay-move-counter">
              {t(lang, 'replayMoveLabel')}: {clampedViewMove} / {totalMoves}
            </strong>
            <span>
              ● {t(lang, 'capturesLabel')}: {reviewBoard.captures.B} · ○ {t(lang, 'capturesLabel')}: {reviewBoard.captures.W}
            </span>
          </div>

          <input
            type="range"
            min={0}
            max={totalMoves}
            value={clampedViewMove}
            aria-label="Replay Move Scrubber"
            style={{ width: '100%', marginBottom: '8px' }}
            onInput={(e) => stepTo(Number((e.target as HTMLInputElement).value))}
          />

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(6, 1fr)', gap: '6px' }}>
            <button class="btn btn-sm" disabled={clampedViewMove <= 0} onClick={() => stepTo(0)} aria-label="First move">
              |&lt;
            </button>
            <button class="btn btn-sm" disabled={clampedViewMove <= 0} onClick={() => stepTo(clampedViewMove - 10)}>
              -10
            </button>
            <button
              id="replay-prev-btn"
              class="btn btn-sm"
              disabled={clampedViewMove <= 0}
              onClick={() => stepTo(clampedViewMove - 1)}
              aria-label="Previous move"
            >
              &lt;
            </button>
            <button
              id="replay-next-btn"
              class="btn btn-sm"
              disabled={clampedViewMove >= totalMoves}
              onClick={() => stepTo(clampedViewMove + 1)}
              aria-label="Next move"
            >
              &gt;
            </button>
            <button class="btn btn-sm" disabled={clampedViewMove >= totalMoves} onClick={() => stepTo(clampedViewMove + 10)}>
              +10
            </button>
            <button class="btn btn-sm" disabled={clampedViewMove >= totalMoves} onClick={() => stepTo(totalMoves)} aria-label="Last move">
              &gt;|
            </button>
          </div>
        </div>
      </div>

      <div class="coach-column">
        <div class="card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px', flexWrap: 'wrap', marginBottom: '8px' }}>
            <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
              <span class="pill pill-amber">{record.result}</span>
              <span class={`pill ${record.analysisSource === 'katago-onnx' ? 'pill-jade' : 'pill-muted'}`}>
                {record.analysisSource === 'katago-onnx'
                  ? t(lang, 'katagoReviewBadge')
                  : t(lang, 'heuristicReviewBadge')}
              </span>
            </div>
            <span
              class={`pill ${
                record.syncStatus === 'synced'
                  ? 'pill-jade'
                  : record.syncStatus === 'queued'
                  ? 'pill-amber'
                  : 'pill-muted'
              }`}
            >
              {record.syncStatus === 'synced'
                ? t(lang, 'savedToGithub')
                : record.syncStatus === 'queued'
                ? t(lang, 'queuedOffline')
                : t(lang, 'savedLocally')}
            </span>
          </div>
          <h2 class="card-title">{t(lang, 'postGameTitle')}</h2>
          <p class="card-sub">
            {record.moveCount} {t(lang, 'movesUnit')} · {record.targetHumanSL.replace('rank_', '')} · {formatVancouverDateTime(record.date, lang)}
          </p>

          {moves.length > 0 && (
            <div style={{ marginTop: '10px' }}>
              {analyzeProgress && (
                <div style={{ marginBottom: '6px' }}>
                  <div style={{ fontSize: '12px', color: 'var(--text-secondary)', marginBottom: '4px' }}>
                    {t(lang, 'analyzingMatchBtn')} ({analyzeProgress.done}/{analyzeProgress.total})
                  </div>
                  <div class="progress-track">
                    <div
                      class="progress-fill"
                      style={{
                        width: `${Math.min(100, Math.round((analyzeProgress.done / Math.max(1, analyzeProgress.total)) * 100))}%`,
                      }}
                    />
                  </div>
                </div>
              )}
              <button
                id="run-full-katago-review-btn"
                class={`btn btn-sm btn-block ${!hasFullAnalysis || record.analysisSource !== 'katago-onnx' ? 'btn-primary' : 'btn-ghost'}`}
                disabled={analyzing}
                onClick={handleRunFullKatagoReview}
              >
                {analyzing
                  ? t(lang, 'analyzingMatchBtn')
                  : hasOnnxReady || !hasFullAnalysis
                  ? t(lang, 'runFullKatagoReview')
                  : t(lang, 'runFullKatagoReview')}
              </button>
            </div>
          )}
        </div>

        {winrateCurve.length > 0 && (
          <div class="card">
            <WinrateChart
              points={winrateCurve}
              lang={lang}
              activeMoveNum={activeMoveNum ?? clampedViewMove}
              bestMoves={bestList.map((b) => b.moveNum)}
              worstMoves={worstList.map((w) => w.moveNum)}
              onSelectMove={(mv) => focusEvalMove(mv)}
            />
          </div>
        )}

        {activeItem && (
          <div class={`feedback-box ${reviewTab === 'worst' ? 'feedback-err' : 'feedback-ok'}`}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', marginBottom: '6px', flexWrap: 'wrap' }}>
              <strong>
                {lang === 'ko' ? `${activeItem.moveNum}수` : `Move ${activeItem.moveNum}`} · {t(lang, 'yourMoveLabel')}: {activeItem.played} → {activeItem.bestMove}
              </strong>
              <span style={{ fontSize: '12px', fontWeight: 700 }}>
                {t(lang, 'winrateDeltaLabel')}: {activeItem.winrateBefore.toFixed(0)}% → {activeItem.winrateAfter.toFixed(0)}%
              </span>
            </div>
            <div style={{ fontSize: '13px', marginBottom: '4px' }}>
              <strong>{t(lang, 'recommendationLabel')}:</strong> {pickText(lang, activeItem.recommendation)}
            </div>
            <div style={{ fontSize: '12.5px', opacity: 0.95 }}>
              <strong>{t(lang, 'rationaleLabel')}:</strong> {pickText(lang, activeItem.rationale)}
            </div>
          </div>
        )}

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
          <button
            id="review-tab-worst"
            class={`btn btn-sm ${reviewTab === 'worst' ? 'btn-primary' : ''}`}
            onClick={() => {
              setReviewTab('worst');
              if (worstList[0]) focusEvalMove(worstList[0].moveNum, 'worst');
            }}
          >
            {t(lang, 'worstMovesTab')} ({worstList.length})
          </button>
          <button
            id="review-tab-best"
            class={`btn btn-sm ${reviewTab === 'best' ? 'btn-jade' : ''}`}
            onClick={() => {
              setReviewTab('best');
              if (bestList[0]) focusEvalMove(bestList[0].moveNum, 'best');
            }}
          >
            {t(lang, 'bestMovesTab')} ({bestList.length})
          </button>
        </div>

        {activeList.length === 0 ? (
          <div class="feedback-box feedback-ok">
            {reviewTab === 'worst' ? t(lang, 'noWorstMoves') : t(lang, 'noBestMoves')}
          </div>
        ) : (
          <div class="section-stack" style={{ maxHeight: '300px', overflowY: 'auto', paddingRight: '2px' }}>
            {activeList.map((mv, idx) => (
              <button
                key={`${reviewTab}-${mv.moveNum}`}
                class={`choice-btn ${
                  activeMoveNum === mv.moveNum
                    ? reviewTab === 'worst'
                      ? 'selected-wrong'
                      : 'selected-correct'
                    : ''
                }`}
                style={{ flexDirection: 'column', alignItems: 'flex-start', gap: '4px' }}
                onClick={() => focusEvalMove(mv.moveNum, reviewTab)}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', width: '100%', fontWeight: 700, fontSize: '13px' }}>
                  <span>
                    #{idx + 1} · {lang === 'ko' ? `${mv.moveNum}수` : `Move ${mv.moveNum}`} ({mv.played}
                    {reviewTab === 'worst' && mv.bestMove !== mv.played ? ` → ${mv.bestMove}` : ''})
                  </span>
                  <span
                    style={{
                      color: reviewTab === 'worst' ? 'var(--accent-crimson)' : 'var(--accent-jade)',
                    }}
                  >
                    {reviewTab === 'worst'
                      ? `-${mv.scoreSwing.toFixed(1)} ${t(lang, 'ptsUnit')}`
                      : `${mv.winrateDelta >= 0 ? '+' : ''}${mv.winrateDelta.toFixed(1)}%`}
                  </span>
                </div>
                <div style={{ fontSize: '12px', color: 'var(--text-secondary)', fontWeight: 400 }}>
                  {pickText(lang, mv.recommendation)}
                </div>
              </button>
            ))}
          </div>
        )}

        <div style={{ display: 'flex', gap: '8px' }}>
          <button class="btn btn-sm" style={{ flex: 1 }} onClick={downloadSgf} disabled={!record.sgf}>
            {t(lang, 'exportSgf')}
          </button>
          <button class="btn btn-primary btn-sm" style={{ flex: 1 }} onClick={onBackToLobby}>
            {t(lang, 'backToLobby')}
          </button>
        </div>
      </div>
    </div>
  );
}
