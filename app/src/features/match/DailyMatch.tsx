import { useEffect, useRef, useState } from 'preact/hooks';
import { Goban, type NumberedStone } from '../../components/Goban';
import { WinrateChart } from '../../components/WinrateChart';
import {
  engineClient,
  type CachedTurnEval,
  type EngineStatus,
} from '../../engine/engineClient';
import { offsetHumanSLProfile } from '../../engine/features';
import {
  estimateDeadStones,
  type NudgeRegion,
} from '../../engine/humanPolicy';
import { playStoneSound } from '../../go/audio';
import {
  createEmptyBoard,
  getGroup,
  oppColor,
  playMove,
  replayMoves,
  scoreKoreanRules,
  type BoardState,
} from '../../go/rules';
import { serializeMatchToSgf } from '../../go/sgf';
import { pickText, t } from '../../i18n';
import {
  loadInProgressMatch,
  saveInProgressMatch,
  type InProgressMatch,
} from '../../storage/db';
import type {
  DropInScenario,
  Lang,
  MatchRecord,
  PostGameMoveEval,
  Quadrant,
  StoneColor,
  TurningPoint,
} from '../../types';
import { formatVancouverDateTime, getVancouverDateStr } from '../../utils/time';

interface DailyMatchProps {
  lang: Lang;
  showCoords: boolean;
  useDragConfirm: boolean;
  soundEnabled: boolean;
  liteMode: boolean;
  baseTargetHumanSL: string;
  difficultyOffset: number;
  scenarios: DropInScenario[];
  engineStatus: EngineStatus;
  onFinishMatch: (record: MatchRecord) => Promise<MatchRecord>;
}

export function DailyMatch({
  lang,
  showCoords,
  useDragConfirm,
  soundEnabled,
  liteMode,
  baseTargetHumanSL,
  difficultyOffset,
  scenarios,
  engineStatus,
  onFinishMatch,
}: DailyMatchProps) {
  const [savedDraft, setSavedDraft] = useState<InProgressMatch | null>(null);
  const [phase, setPhase] = useState<'lobby' | 'playing' | 'scoring' | 'review'>('lobby');
  const [chosenColor, setChosenColor] = useState<StoneColor>('B');

  // Active match state
  const [matchId, setMatchId] = useState('');
  const [mode, setMode] = useState<'full' | 'dropin'>('full');
  const [scenarioId, setScenarioId] = useState<string | undefined>(undefined);
  const [playerColor, setPlayerColor] = useState<StoneColor>('B');
  const [komi, setKomi] = useState(6.5);
  const [board, setBoard] = useState<BoardState>(() => createEmptyBoard('B'));
  const [quadrant, setQuadrant] = useState<Quadrant>('full');
  const [botThinking, setBotThinking] = useState(false);
  const [nudgesLeft, setNudgesLeft] = useState(2);
  const [activeNudge, setActiveNudge] = useState<NudgeRegion | null>(null);

  // Per-move quiet KataGo ONNX eval cache + ONNX opponent tracking
  const evalCacheRef = useRef<Record<number, CachedTurnEval>>({});
  const usedOnnxRef = useRef(false);

  // Scoring, Saving lock, & Post-Game Review state
  const [deadSet, setDeadSet] = useState<Set<number>>(new Set());
  const [savingMatch, setSavingMatch] = useState(false);
  const [analyzeProgress, setAnalyzeProgress] = useState<{ done: number; total: number } | null>(null);
  const [finishedRecord, setFinishedRecord] = useState<MatchRecord | null>(null);
  const [reviewTab, setReviewTab] = useState<'worst' | 'best'>('worst');
  const [activeMoveNum, setActiveMoveNum] = useState<number | null>(null);

  const effectiveTarget = offsetHumanSLProfile(baseTargetHumanSL, difficultyOffset);
  const hasRealOnnx = engineStatus.hasHumanSL || engineStatus.hasEval;

  useEffect(() => {
    loadInProgressMatch().then((draft) => setSavedDraft(draft));
    return () => {
      // On iPhones, immediately return 100% of WASM memory to iOS Safari when leaving Match tab
      if (engineClient.getStatus().isMobilePhone) {
        engineClient.unloadSession();
      }
    };
  }, []);

  function queueBackgroundEval(nextBoard: BoardState, curKomi: number) {
    if (!engineStatus.sessionLoaded) return;
    const turn = nextBoard.moveHistory.length;
    if (evalCacheRef.current[turn]) return;
    engineClient
      .evaluatePosition(nextBoard, curKomi)
      .then((ev) => {
        if (ev) evalCacheRef.current[turn] = ev;
      })
      .catch(() => {});
  }

  function persistDraft(nextBoard: BoardState, nextNudges: number, overrides?: Partial<InProgressMatch>) {
    const draft: InProgressMatch = {
      id: overrides?.id ?? matchId,
      mode: overrides?.mode ?? mode,
      scenarioId: overrides?.scenarioId ?? scenarioId,
      playerColor: overrides?.playerColor ?? playerColor,
      komi: overrides?.komi ?? komi,
      targetHumanSL: effectiveTarget,
      moves: nextBoard.moveHistory,
      nudgesRemaining: nextNudges,
      updatedAt: new Date().toISOString(),
    };
    setSavedDraft(draft);
    saveInProgressMatch(draft);
  }

  async function triggerBotTurn(
    curBoard: BoardState,
    pColor: StoneColor,
    curKomi: number,
    curNudges: number,
    id: string,
    mMode: 'full' | 'dropin',
    scen?: string,
  ) {
    if (curBoard.toPlay === pColor) return;
    setBotThinking(true);
    try {
      const proposal = await engineClient.generateMove(curBoard, curKomi, effectiveTarget, difficultyOffset, liteMode);
      if (proposal.source === 'onnx-humansl') {
        usedOnnxRef.current = true;
      }
      const res = playMove(curBoard, proposal.move, curBoard.toPlay);
      if (res.ok && res.next) {
        playStoneSound(soundEnabled, (res.capturedCount ?? 0) > 0);
        setBoard(res.next);
        queueBackgroundEval(res.next, curKomi);
        persistDraft(res.next, curNudges, { id, mode: mMode, scenarioId: scen, playerColor: pColor, komi: curKomi });
        if (res.next.consecutivePasses >= 2) {
          enterScoring(res.next);
        }
      }
    } finally {
      setBotThinking(false);
    }
  }

  function startFullMatch() {
    const id = `m_${Date.now().toString(36)}`;
    const init = createEmptyBoard('B');
    evalCacheRef.current = {};
    usedOnnxRef.current = hasRealOnnx;
    setMatchId(id);
    setMode('full');
    setScenarioId(undefined);
    setPlayerColor(chosenColor);
    setKomi(6.5);
    setBoard(init);
    setNudgesLeft(2);
    setActiveNudge(null);
    setFinishedRecord(null);
    setActiveMoveNum(null);
    setReviewTab('worst');
    setQuadrant('full');
    setPhase('playing');
    queueBackgroundEval(init, 6.5);
    persistDraft(init, 2, { id, mode: 'full', scenarioId: undefined, playerColor: chosenColor, komi: 6.5 });
    if (chosenColor === 'W') {
      triggerBotTurn(init, 'W', 6.5, 2, id, 'full', undefined);
    }
  }

  function startScenario(sc: DropInScenario) {
    const id = `s_${Date.now().toString(36)}`;
    const init = replayMoves(sc.movesPrefix);
    evalCacheRef.current = {};
    usedOnnxRef.current = hasRealOnnx;
    setMatchId(id);
    setMode('dropin');
    setScenarioId(sc.id);
    setPlayerColor(sc.playerColor);
    setKomi(sc.komi);
    setBoard(init);
    setNudgesLeft(2);
    setActiveNudge(null);
    setFinishedRecord(null);
    setActiveMoveNum(null);
    setReviewTab('worst');
    setQuadrant('full');
    setPhase('playing');
    queueBackgroundEval(init, sc.komi);
    persistDraft(init, 2, { id, mode: 'dropin', scenarioId: sc.id, playerColor: sc.playerColor, komi: sc.komi });
    if (init.toPlay !== sc.playerColor) {
      triggerBotTurn(init, sc.playerColor, sc.komi, 2, id, 'dropin', sc.id);
    }
  }

  function resumeDraft() {
    if (!savedDraft) return;
    const restored = replayMoves(savedDraft.moves);
    evalCacheRef.current = {};
    usedOnnxRef.current = hasRealOnnx;
    setMatchId(savedDraft.id);
    setMode(savedDraft.mode);
    setScenarioId(savedDraft.scenarioId);
    setPlayerColor(savedDraft.playerColor);
    setKomi(savedDraft.komi);
    setBoard(restored);
    setNudgesLeft(savedDraft.nudgesRemaining);
    setActiveNudge(null);
    setPhase('playing');
    queueBackgroundEval(restored, savedDraft.komi);
    if (restored.toPlay !== savedDraft.playerColor) {
      triggerBotTurn(
        restored,
        savedDraft.playerColor,
        savedDraft.komi,
        savedDraft.nudgesRemaining,
        savedDraft.id,
        savedDraft.mode,
        savedDraft.scenarioId,
      );
    }
  }

  function handlePlayerMove(gtp: string) {
    if (phase !== 'playing' || botThinking || savingMatch || board.toPlay !== playerColor) return;
    const res = playMove(board, gtp, playerColor);
    if (!res.ok || !res.next) return;
    playStoneSound(soundEnabled, (res.capturedCount ?? 0) > 0);
    setActiveNudge(null);
    setBoard(res.next);
    queueBackgroundEval(res.next, komi);
    persistDraft(res.next, nudgesLeft);
    if (res.next.consecutivePasses >= 2) {
      enterScoring(res.next);
      return;
    }
    triggerBotTurn(res.next, playerColor, komi, nudgesLeft, matchId, mode, scenarioId);
  }

  async function handleSenseiNudge() {
    if (nudgesLeft <= 0 || botThinking || board.toPlay !== playerColor) return;
    const nudge = await engineClient.getSenseiNudge(board, komi, liteMode);
    const nextLeft = nudgesLeft - 1;
    setNudgesLeft(nextLeft);
    setActiveNudge(nudge);
    persistDraft(board, nextLeft);
  }

  function handleUndo() {
    if (botThinking || board.moveHistory.length < 2) return;
    const trimmed = board.moveHistory.slice(0, -2);
    const rebuilt = replayMoves(trimmed);
    setBoard(rebuilt);
    setActiveNudge(null);
    persistDraft(rebuilt, nudgesLeft);
  }

  function enterScoring(curBoard: BoardState) {
    setDeadSet(estimateDeadStones(curBoard));
    setActiveNudge(null);
    setPhase('scoring');
  }

  function toggleDeadGroup(idx: number) {
    const grp = getGroup(board.grid, idx);
    const next = new Set(deadSet);
    const currentlyDead = next.has(idx);
    for (const s of grp.stones) {
      if (currentlyDead) next.delete(s);
      else next.add(s);
    }
    setDeadSet(next);
  }

  async function finalizeMatch(resultStr: string) {
    if (savingMatch) return;
    setSavingMatch(true);
    setAnalyzeProgress(hasRealOnnx ? { done: 0, total: board.moveHistory.length + 1 } : null);
    try {
      const analysis = await engineClient.analyzeFinishedMatchOnnx(
        board.moveHistory,
        playerColor,
        komi,
        evalCacheRef.current,
        (done, total) => setAnalyzeProgress({ done, total }),
        liteMode,
      );
      const tps: TurningPoint[] = analysis.worst10.slice(0, 3).map((w) => ({
        moveNum: w.moveNum,
        color: w.color,
        played: w.played,
        bestMove: w.bestMove,
        scoreSwing: w.scoreSwing,
        variation: w.variation,
        note: w.rationale,
      }));
      const dateIso = new Date().toISOString();
      const oppLabel = usedOnnxRef.current
        ? `KataGo-HumanSL-${effectiveTarget}`
        : 'Fallback-Bot';
      const sgf = serializeMatchToSgf({
        blackName: playerColor === 'B' ? 'BCStone' : oppLabel,
        whiteName: playerColor === 'W' ? 'BCStone' : oppLabel,
        blackRank: playerColor === 'B' ? '3k' : effectiveTarget.replace('rank_', ''),
        whiteRank: playerColor === 'W' ? '3k' : effectiveTarget.replace('rank_', ''),
        komi,
        date: dateIso,
        result: resultStr,
        scenario: scenarioId,
        moves: board.moveHistory,
        turningPoints: tps,
      });

      const record: MatchRecord = {
        id: matchId || `m_${Date.now().toString(36)}`,
        date: dateIso,
        mode,
        scenarioId,
        playerColor,
        komi,
        targetHumanSL: effectiveTarget,
        result: resultStr,
        moveCount: board.moveHistory.length,
        sgf,
        top3TurningPoints: tps,
        winrateCurve: analysis.winrateCurve,
        best10: analysis.best10,
        worst10: analysis.worst10,
        analysisSource: analysis.source || 'heuristic-fallback',
        syncStatus: 'local',
        updatedAt: dateIso,
      };

      await saveInProgressMatch(null);
      setSavedDraft(null);
      const saved = await onFinishMatch(record);
      setFinishedRecord(saved);
      setReviewTab('worst');
      setActiveMoveNum(analysis.worst10[0]?.moveNum ?? analysis.best10[0]?.moveNum ?? null);
      setPhase('review');
    } finally {
      setSavingMatch(false);
      setAnalyzeProgress(null);
    }
  }

  function downloadSgf(rec: MatchRecord) {
    const blob = new Blob([rec.sgf], { type: 'application/x-go-sgf' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${getVancouverDateStr(rec.date)}_${rec.id}.sgf`;
    a.click();
    URL.revokeObjectURL(url);
  }

  // --- LOBBY ---
  if (phase === 'lobby') {
    return (
      <div class="section-stack">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
          <h1 style={{ margin: 0, fontSize: '20px', fontFamily: 'var(--font-serif)' }}>{t(lang, 'matchTitle')}</h1>
          <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
            {engineStatus.hasHumanSL ? (
              <span class="pill pill-jade" data-testid="katago-active-pill">{t(lang, 'katagoActiveBadge')}</span>
            ) : engineStatus.hasEval ? (
              <span class="pill pill-jade" data-testid="katago-active-pill">{t(lang, 'katagoEvalActiveBadge')}</span>
            ) : null}
            <span class="pill pill-amber">HumanSL · {effectiveTarget.replace('rank_', '')}</span>
          </div>
        </div>

        {!hasRealOnnx && (
          <div class="card" style={{ borderColor: 'rgba(217, 155, 67, 0.5)' }} data-testid="katago-download-banner">
            <div style={{ fontWeight: 700, fontSize: '14.5px', marginBottom: '4px' }}>
              {engineStatus.effectiveLiteMode
                ? (lang === 'ko' ? '카타고 실전 AI (~6MB · 아이폰 최적화)' : 'Real KataGo AI (~6 MB · iPhone Optimized)')
                : t(lang, 'downloadKatagoBannerTitle')}
            </div>
            <p class="card-sub" style={{ marginBottom: '10px' }}>
              {t(lang, 'downloadKatagoBannerDesc')}
            </p>
            {engineStatus.downloading && (
              <div style={{ marginBottom: '10px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '12px', marginBottom: '4px', color: 'var(--text-secondary)' }}>
                  <span>{t(lang, 'downloadingModelLabel')} ({engineStatus.progressLabel})</span>
                  <span>{engineStatus.progressPct}%</span>
                </div>
                <div class="progress-track">
                  <div class="progress-fill" style={{ width: `${engineStatus.progressPct}%` }} />
                </div>
              </div>
            )}
            {engineStatus.error && (
              <div class="feedback-box feedback-err" style={{ marginBottom: '10px', fontSize: '12px' }}>
                {engineStatus.error}
              </div>
            )}
            <button
              id="download-katago-btn"
              class="btn btn-primary btn-sm"
              disabled={engineStatus.downloading}
              onClick={() => engineClient.downloadModels(liteMode)}
            >
              {engineStatus.downloading
                ? `${t(lang, 'downloadingModelLabel')} (${engineStatus.progressPct}%)`
                : engineStatus.effectiveLiteMode
                ? (lang === 'ko' ? '카타고 AI 다운로드 (~6MB)' : 'Download Real KataGo AI (~6 MB)')
                : t(lang, 'downloadKatagoCta')}
            </button>
          </div>
        )}

        {savedDraft && (
          <div class="card" style={{ borderColor: 'rgba(217, 155, 67, 0.45)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
              <div>
                <div style={{ fontWeight: 700 }}>{t(lang, 'resumeMatch')}</div>
                <div class="card-sub">
                  {savedDraft.moves.length} {t(lang, 'movesUnit')} · {savedDraft.targetHumanSL.replace('rank_', '')}
                </div>
              </div>
              <div style={{ display: 'flex', gap: '8px' }}>
                <button class="btn btn-primary btn-sm" onClick={resumeDraft}>{t(lang, 'resumeMatch')}</button>
                <button
                  class="btn btn-ghost btn-sm"
                  onClick={() => {
                    saveInProgressMatch(null);
                    setSavedDraft(null);
                  }}
                >
                  {t(lang, 'discardMatch')}
                </button>
              </div>
            </div>
          </div>
        )}

        <div class="card">
          <h2 class="card-title">{t(lang, 'matchFullTitle')}</h2>
          <p class="card-sub" style={{ marginBottom: '12px' }}>{t(lang, 'matchFullDesc')}</p>
          <div style={{ display: 'flex', gap: '8px', marginBottom: '12px' }}>
            <button
              class={`btn btn-sm ${chosenColor === 'B' ? 'btn-primary' : ''}`}
              onClick={() => setChosenColor('B')}
            >
              ● {t(lang, 'playAsBlack')}
            </button>
            <button
              class={`btn btn-sm ${chosenColor === 'W' ? 'btn-primary' : ''}`}
              onClick={() => setChosenColor('W')}
            >
              ○ {t(lang, 'playAsWhite')}
            </button>
          </div>
          <button id="start-full-match-btn" class="btn btn-primary btn-block" onClick={startFullMatch}>
            {t(lang, 'startFullMatch')}
          </button>
        </div>

        <div class="card">
          <h2 class="card-title">{t(lang, 'matchDropInTitle')}</h2>
          <p class="card-sub" style={{ marginBottom: '12px' }}>{t(lang, 'matchDropInDesc')}</p>
          <div class="section-stack">
            {scenarios.map((sc) => (
              <div
                key={sc.id}
                style={{
                  background: 'var(--bg-elevated)',
                  border: '1px solid var(--border-subtle)',
                  borderRadius: '10px',
                  padding: '12px',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: '12px',
                  flexWrap: 'wrap',
                }}
              >
                <div style={{ flex: 1, minWidth: '200px' }}>
                  <div style={{ fontWeight: 700, fontSize: '14px' }}>{pickText(lang, sc.title)}</div>
                  <div style={{ fontSize: '12.5px', color: 'var(--text-secondary)', marginTop: '2px' }}>
                    {pickText(lang, sc.description)}
                  </div>
                </div>
                <button class="btn btn-sm btn-primary" onClick={() => startScenario(sc)}>
                  {t(lang, 'startScenario')}
                </button>
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  }

  // --- POST-GAME REVIEW (WINRATE GRAPH + 10 BEST / 10 WORST + RECOMMENDATIONS & RATIONALE) ---
  if (phase === 'review' && finishedRecord) {
    const worstList: PostGameMoveEval[] = finishedRecord.worst10 ?? [];
    const bestList: PostGameMoveEval[] = finishedRecord.best10 ?? [];
    const winrateCurve = finishedRecord.winrateCurve ?? [];
    const activeList = reviewTab === 'worst' ? worstList : bestList;
    const activeItem =
      activeMoveNum !== null
        ? [...worstList, ...bestList].find((m) => m.moveNum === activeMoveNum) ?? null
        : null;

    const reviewBoard =
      activeMoveNum !== null && activeMoveNum > 0
        ? replayMoves(board.moveHistory.slice(0, activeMoveNum - 1))
        : board;

    const numbered: NumberedStone[] = activeItem
      ? activeItem.variation.map((gtp, i) => ({
          gtp,
          color: i % 2 === 0 ? activeItem.color : oppColor(activeItem.color),
          num: i + 1,
        }))
      : [];

    function handleSelectGraphMove(mv: number) {
      setActiveMoveNum(mv);
      if (worstList.some((w) => w.moveNum === mv)) setReviewTab('worst');
      else if (bestList.some((b) => b.moveNum === mv)) setReviewTab('best');
    }

    return (
      <div class="board-workspace">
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

        <div class="coach-column">
          <div class="card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px', flexWrap: 'wrap', marginBottom: '8px' }}>
              <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                <span class="pill pill-amber">{finishedRecord.result}</span>
                <span class={`pill ${finishedRecord.analysisSource === 'katago-onnx' ? 'pill-jade' : 'pill-muted'}`}>
                  {finishedRecord.analysisSource === 'katago-onnx'
                    ? t(lang, 'katagoReviewBadge')
                    : t(lang, 'heuristicReviewBadge')}
                </span>
              </div>
              <span
                class={`pill ${
                  finishedRecord.syncStatus === 'synced'
                    ? 'pill-jade'
                    : finishedRecord.syncStatus === 'queued'
                    ? 'pill-amber'
                    : 'pill-muted'
                }`}
              >
                {finishedRecord.syncStatus === 'synced'
                  ? t(lang, 'savedToGithub')
                  : finishedRecord.syncStatus === 'queued'
                  ? t(lang, 'queuedOffline')
                  : t(lang, 'savedLocally')}
              </span>
            </div>
            <h2 class="card-title">{t(lang, 'postGameTitle')}</h2>
            <p class="card-sub">
              {finishedRecord.moveCount} {t(lang, 'movesUnit')} · {finishedRecord.targetHumanSL.replace('rank_', '')} · {formatVancouverDateTime(finishedRecord.date, lang)}
            </p>
          </div>

          {winrateCurve.length > 0 && (
            <div class="card">
              <WinrateChart
                points={winrateCurve}
                lang={lang}
                activeMoveNum={activeMoveNum}
                bestMoves={bestList.map((b) => b.moveNum)}
                worstMoves={worstList.map((w) => w.moveNum)}
                onSelectMove={handleSelectGraphMove}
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
                if (worstList[0]) setActiveMoveNum(worstList[0].moveNum);
              }}
            >
              {t(lang, 'worstMovesTab')} ({worstList.length})
            </button>
            <button
              id="review-tab-best"
              class={`btn btn-sm ${reviewTab === 'best' ? 'btn-jade' : ''}`}
              onClick={() => {
                setReviewTab('best');
                if (bestList[0]) setActiveMoveNum(bestList[0].moveNum);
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
            <div class="section-stack" style={{ maxHeight: '320px', overflowY: 'auto', paddingRight: '2px' }}>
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
                  onClick={() => setActiveMoveNum(mv.moveNum)}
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
            <button class="btn btn-sm" style={{ flex: 1 }} onClick={() => downloadSgf(finishedRecord)}>
              {t(lang, 'exportSgf')}
            </button>
            <button class="btn btn-primary btn-sm" style={{ flex: 1 }} onClick={() => setPhase('lobby')}>
              {t(lang, 'newMatch')}
            </button>
          </div>
        </div>
      </div>
    );
  }

  // --- PLAYING / SCORING ---
  const scorePreview = phase === 'scoring' ? scoreKoreanRules(board, deadSet, komi) : null;

  return (
    <div class="board-workspace">
      <Goban
        board={board}
        lang={lang}
        showCoords={showCoords}
        useDragConfirm={useDragConfirm}
        locked={phase === 'playing' && (botThinking || savingMatch || board.toPlay !== playerColor)}
        lockedBanner={botThinking ? t(lang, 'botThinking') : undefined}
        quadrant={quadrant}
        onQuadrantChange={setQuadrant}
        onPlayMove={phase === 'playing' ? handlePlayerMove : undefined}
        nudgeRegion={phase === 'playing' ? activeNudge : null}
        scoringMode={phase === 'scoring'}
        deadIndices={phase === 'scoring' ? deadSet : undefined}
        territoryMap={scorePreview?.territoryMap}
        onToggleDead={toggleDeadGroup}
      />

      <div class="coach-column">
        {phase === 'scoring' && scorePreview ? (
          <div class="card section-stack">
            <div>
              <h2 class="card-title">{t(lang, 'scoringTitle')}</h2>
              <p class="card-sub">{t(lang, 'scoringHelp')}</p>
            </div>
            <div class="kpi-grid" style={{ gridTemplateColumns: '1fr 1fr' }}>
              <div class="kpi-box">
                <div class="kpi-label">● {t(lang, 'blackTerritory')}</div>
                <div class="kpi-value">{scorePreview.blackTotal.toFixed(1)}</div>
              </div>
              <div class="kpi-box">
                <div class="kpi-label">○ {t(lang, 'whiteTerritory')}</div>
                <div class="kpi-value">{scorePreview.whiteTotal.toFixed(1)}</div>
              </div>
            </div>
            <div class="feedback-box feedback-info" style={{ fontWeight: 700, textAlign: 'center' }}>
              {scorePreview.winner === 'B' ? t(lang, 'black') : t(lang, 'white')} +{scorePreview.margin.toFixed(1)} {t(lang, 'ptsUnit')}
            </div>
            {analyzeProgress && (
              <div>
                <div style={{ fontSize: '12px', color: 'var(--text-secondary)', marginBottom: '4px' }}>
                  {t(lang, 'analyzingMatchBtn')} ({analyzeProgress.done}/{analyzeProgress.total})
                </div>
                <div class="progress-track">
                  <div
                    class="progress-fill"
                    style={{ width: `${Math.min(100, Math.round((analyzeProgress.done / Math.max(1, analyzeProgress.total)) * 100))}%` }}
                  />
                </div>
              </div>
            )}
            <div style={{ display: 'flex', gap: '8px' }}>
              <button
                id="confirm-score-btn"
                class="btn btn-primary"
                style={{ flex: 1 }}
                disabled={savingMatch}
                onClick={() => finalizeMatch(`${scorePreview.winner}+${scorePreview.margin.toFixed(1)}`)}
              >
                {savingMatch
                  ? analyzeProgress
                    ? t(lang, 'analyzingMatchBtn')
                    : t(lang, 'savingMatchBtn')
                  : t(lang, 'confirmScore')}
              </button>
              <button class="btn btn-ghost" disabled={savingMatch} onClick={() => setPhase('playing')}>
                {t(lang, 'cancelSelection')}
              </button>
            </div>
          </div>
        ) : (
          <>
            <div class="card">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px', flexWrap: 'wrap', gap: '6px' }}>
                <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                  {hasRealOnnx && (
                    <span class="pill pill-jade">
                      {engineStatus.hasHumanSL ? t(lang, 'katagoActiveBadge') : t(lang, 'katagoEvalActiveBadge')}
                    </span>
                  )}
                  <span class="pill pill-amber">HumanSL · {effectiveTarget.replace('rank_', '')}</span>
                </div>
                <span class="pill pill-muted">
                  {board.moveHistory.length} {t(lang, 'movesUnit')} · {t(lang, 'komiLabel')} {komi}
                </span>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px', color: 'var(--text-secondary)' }}>
                <span>● {t(lang, 'capturesLabel')}: {board.captures.B}</span>
                <span>○ {t(lang, 'capturesLabel')}: {board.captures.W}</span>
              </div>
            </div>

            {activeNudge && (
              <div class="feedback-box feedback-info">
                <div style={{ fontWeight: 700, marginBottom: '3px' }}>{t(lang, 'senseiNudge')}</div>
                <div>{pickText(lang, activeNudge.clue)}</div>
              </div>
            )}

            <div class="card section-stack">
              <button
                id="sensei-nudge-btn"
                class="btn btn-primary btn-block"
                disabled={nudgesLeft <= 0 || botThinking || savingMatch || board.toPlay !== playerColor}
                onClick={handleSenseiNudge}
              >
                {t(lang, 'senseiNudge')} ({nudgesLeft} {t(lang, 'nudgesLeft')})
              </button>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
                <button class="btn btn-sm" disabled={botThinking || savingMatch} onClick={() => handlePlayerMove('pass')}>
                  {t(lang, 'pass')}
                </button>
                <button class="btn btn-sm" disabled={botThinking || savingMatch || board.moveHistory.length < 2} onClick={handleUndo}>
                  {t(lang, 'undo')}
                </button>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
                <button class="btn btn-jade btn-sm" disabled={botThinking || savingMatch} onClick={() => enterScoring(board)}>
                  {t(lang, 'scoreGame')}
                </button>
                <button
                  class="btn btn-danger btn-sm"
                  disabled={savingMatch}
                  onClick={() => finalizeMatch(`${oppColor(playerColor)}+R`)}
                >
                  {savingMatch ? t(lang, 'analyzingMatchBtn') : t(lang, 'resign')}
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
