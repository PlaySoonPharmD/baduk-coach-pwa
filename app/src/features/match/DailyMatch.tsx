import { useEffect, useState } from 'preact/hooks';
import { Goban, type NumberedStone } from '../../components/Goban';
import { engineClient, type EngineStatus } from '../../engine/engineClient';
import { offsetHumanSLProfile } from '../../engine/features';
import {
  computePostGameTurningPoints,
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
  Quadrant,
  StoneColor,
  TurningPoint,
} from '../../types';

interface DailyMatchProps {
  lang: Lang;
  showCoords: boolean;
  useDragConfirm: boolean;
  soundEnabled: boolean;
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

  // Scoring & Post-Game Review state
  const [deadSet, setDeadSet] = useState<Set<number>>(new Set());
  const [finishedRecord, setFinishedRecord] = useState<MatchRecord | null>(null);
  const [activeTpIdx, setActiveTpIdx] = useState<number | null>(null);

  const effectiveTarget = offsetHumanSLProfile(baseTargetHumanSL, difficultyOffset);

  useEffect(() => {
    loadInProgressMatch().then((draft) => setSavedDraft(draft));
  }, []);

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

  async function triggerBotTurn(curBoard: BoardState, pColor: StoneColor, curKomi: number, curNudges: number, id: string, mMode: 'full' | 'dropin', scen?: string) {
    if (curBoard.toPlay === pColor) return;
    setBotThinking(true);
    try {
      const proposal = await engineClient.generateMove(curBoard, curKomi, effectiveTarget, difficultyOffset);
      const res = playMove(curBoard, proposal.move, curBoard.toPlay);
      if (res.ok && res.next) {
        playStoneSound(soundEnabled, (res.capturedCount ?? 0) > 0);
        setBoard(res.next);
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
    setMatchId(id);
    setMode('full');
    setScenarioId(undefined);
    setPlayerColor(chosenColor);
    setKomi(6.5);
    setBoard(init);
    setNudgesLeft(2);
    setActiveNudge(null);
    setFinishedRecord(null);
    setActiveTpIdx(null);
    setQuadrant('full');
    setPhase('playing');
    persistDraft(init, 2, { id, mode: 'full', scenarioId: undefined, playerColor: chosenColor, komi: 6.5 });
    if (chosenColor === 'W') {
      triggerBotTurn(init, 'W', 6.5, 2, id, 'full', undefined);
    }
  }

  function startScenario(sc: DropInScenario) {
    const id = `s_${Date.now().toString(36)}`;
    const init = replayMoves(sc.movesPrefix);
    setMatchId(id);
    setMode('dropin');
    setScenarioId(sc.id);
    setPlayerColor(sc.playerColor);
    setKomi(sc.komi);
    setBoard(init);
    setNudgesLeft(2);
    setActiveNudge(null);
    setFinishedRecord(null);
    setActiveTpIdx(null);
    setQuadrant('full');
    setPhase('playing');
    persistDraft(init, 2, { id, mode: 'dropin', scenarioId: sc.id, playerColor: sc.playerColor, komi: sc.komi });
    if (init.toPlay !== sc.playerColor) {
      triggerBotTurn(init, sc.playerColor, sc.komi, 2, id, 'dropin', sc.id);
    }
  }

  function resumeDraft() {
    if (!savedDraft) return;
    const restored = replayMoves(savedDraft.moves);
    setMatchId(savedDraft.id);
    setMode(savedDraft.mode);
    setScenarioId(savedDraft.scenarioId);
    setPlayerColor(savedDraft.playerColor);
    setKomi(savedDraft.komi);
    setBoard(restored);
    setNudgesLeft(savedDraft.nudgesRemaining);
    setActiveNudge(null);
    setPhase('playing');
    if (restored.toPlay !== savedDraft.playerColor) {
      triggerBotTurn(restored, savedDraft.playerColor, savedDraft.komi, savedDraft.nudgesRemaining, savedDraft.id, savedDraft.mode, savedDraft.scenarioId);
    }
  }

  function handlePlayerMove(gtp: string) {
    if (phase !== 'playing' || botThinking || board.toPlay !== playerColor) return;
    const res = playMove(board, gtp, playerColor);
    if (!res.ok || !res.next) return;
    playStoneSound(soundEnabled, (res.capturedCount ?? 0) > 0);
    setActiveNudge(null);
    setBoard(res.next);
    persistDraft(res.next, nudgesLeft);
    if (res.next.consecutivePasses >= 2) {
      enterScoring(res.next);
      return;
    }
    triggerBotTurn(res.next, playerColor, komi, nudgesLeft, matchId, mode, scenarioId);
  }

  async function handleSenseiNudge() {
    if (nudgesLeft <= 0 || botThinking || board.toPlay !== playerColor) return;
    const nudge = await engineClient.getSenseiNudge(board, komi);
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
    const tps = computePostGameTurningPoints(board.moveHistory, playerColor);
    const dateIso = new Date().toISOString();
    const sgf = serializeMatchToSgf({
      blackName: playerColor === 'B' ? 'BCStone' : `KataGo-HumanSL-${effectiveTarget}`,
      whiteName: playerColor === 'W' ? 'BCStone' : `KataGo-HumanSL-${effectiveTarget}`,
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
      syncStatus: 'local',
      updatedAt: dateIso,
    };

    await saveInProgressMatch(null);
    setSavedDraft(null);
    const saved = await onFinishMatch(record);
    setFinishedRecord(saved);
    setActiveTpIdx(tps.length > 0 ? 0 : null);
    setPhase('review');
  }

  function downloadSgf(rec: MatchRecord) {
    const blob = new Blob([rec.sgf], { type: 'application/x-go-sgf' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${rec.date.slice(0, 10)}_${rec.id}.sgf`;
    a.click();
    URL.revokeObjectURL(url);
  }

  // --- LOBBY ---
  if (phase === 'lobby') {
    return (
      <div class="section-stack">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
          <h1 style={{ margin: 0, fontSize: '20px', fontFamily: 'var(--font-serif)' }}>{t(lang, 'matchTitle')}</h1>
          <span class="pill pill-amber">HumanSL · {effectiveTarget.replace('rank_', '')}</span>
        </div>

        {!engineStatus.hasHumanSL && (
          <div class="feedback-box feedback-info">{t(lang, 'engineHeuristicNotice')}</div>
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

  // --- POST-GAME REVIEW (TOP 3 TURNING POINTS) ---
  if (phase === 'review' && finishedRecord) {
    const activeTp: TurningPoint | null =
      activeTpIdx !== null ? finishedRecord.top3TurningPoints[activeTpIdx] ?? null : null;
    const reviewBoard = activeTp
      ? replayMoves(board.moveHistory.slice(0, activeTp.moveNum - 1))
      : board;
    const numbered: NumberedStone[] = activeTp
      ? activeTp.variation.map((gtp, i) => ({
          gtp,
          color: i % 2 === 0 ? activeTp.color : oppColor(activeTp.color),
          num: i + 1,
        }))
      : [];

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
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginBottom: '8px' }}>
              <span class="pill pill-amber">{finishedRecord.result}</span>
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
            <h2 class="card-title">{t(lang, 'turningPointsTitle')}</h2>
            <p class="card-sub">
              {finishedRecord.moveCount} {t(lang, 'movesUnit')} · {finishedRecord.targetHumanSL.replace('rank_', '')}
            </p>
          </div>

          {finishedRecord.top3TurningPoints.length === 0 ? (
            <div class="feedback-box feedback-ok">{t(lang, 'turningPointsEmpty')}</div>
          ) : (
            <div class="section-stack">
              {finishedRecord.top3TurningPoints.map((tp, idx) => (
                <button
                  key={tp.moveNum}
                  class={`choice-btn ${activeTpIdx === idx ? 'selected-correct' : ''}`}
                  style={{ flexDirection: 'column', alignItems: 'flex-start' }}
                  onClick={() => setActiveTpIdx(idx)}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', width: '100%', fontWeight: 700 }}>
                    <span>
                      #{idx + 1} · {tp.moveNum}{t(lang, 'movesUnit')} ({tp.played} → {tp.bestMove})
                    </span>
                    <span style={{ color: 'var(--accent-crimson)' }}>-{tp.scoreSwing.toFixed(1)} {t(lang, 'ptsUnit')}</span>
                  </div>
                  <div style={{ fontSize: '12.5px', color: 'var(--text-secondary)', fontWeight: 400 }}>
                    {pickText(lang, tp.note)}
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
        locked={phase === 'playing' && (botThinking || board.toPlay !== playerColor)}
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
            <div style={{ display: 'flex', gap: '8px' }}>
              <button
                class="btn btn-primary"
                style={{ flex: 1 }}
                onClick={() => finalizeMatch(`${scorePreview.winner}+${scorePreview.margin.toFixed(1)}`)}
              >
                {t(lang, 'confirmScore')}
              </button>
              <button class="btn btn-ghost" onClick={() => setPhase('playing')}>
                {t(lang, 'cancelSelection')}
              </button>
            </div>
          </div>
        ) : (
          <>
            <div class="card">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                <span class="pill pill-amber">HumanSL · {effectiveTarget.replace('rank_', '')}</span>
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
                disabled={nudgesLeft <= 0 || botThinking || board.toPlay !== playerColor}
                onClick={handleSenseiNudge}
              >
                {t(lang, 'senseiNudge')} ({nudgesLeft} {t(lang, 'nudgesLeft')})
              </button>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
                <button class="btn btn-sm" disabled={botThinking} onClick={() => handlePlayerMove('pass')}>
                  {t(lang, 'pass')}
                </button>
                <button class="btn btn-sm" disabled={botThinking || board.moveHistory.length < 2} onClick={handleUndo}>
                  {t(lang, 'undo')}
                </button>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
                <button class="btn btn-jade btn-sm" disabled={botThinking} onClick={() => enterScoring(board)}>
                  {t(lang, 'scoreGame')}
                </button>
                <button
                  class="btn btn-danger btn-sm"
                  onClick={() => finalizeMatch(`${oppColor(playerColor)}+R`)}
                >
                  {t(lang, 'resign')}
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
