import { useEffect, useState } from 'preact/hooks';
import { loadDailyDraft, saveDailyDraft } from '../../storage/db';
import { isCardDue } from '../../storage/srs';
import { pickText, t } from '../../i18n';
import type { DailyPack, Lang, SrsCard } from '../../types';
import { Stage1Ghost } from './Stage1Ghost';
import { Stage2Blindfold } from './Stage2Blindfold';
import { Stage3SpotMove } from './Stage3SpotMove';
import { Stage4Joseki } from './Stage4Joseki';
import { Stage4Tsumego } from './Stage4Tsumego';

interface DailyCircuitProps {
  pack: DailyPack;
  lang: Lang;
  showCoords: boolean;
  useDragConfirm: boolean;
  soundEnabled: boolean;
  srsCards: Record<string, SrsCard>;
  completedToday: boolean;
  onReviewSrs: (problemId: string, passed: boolean) => void;
  onFinishCircuit: (scorePct: number) => void;
  onGoToMatch: () => void;
}

export function DailyCircuit({
  pack,
  lang,
  showCoords,
  useDragConfirm,
  soundEnabled,
  srsCards,
  completedToday,
  onReviewSrs,
  onFinishCircuit,
  onGoToMatch,
}: DailyCircuitProps) {
  const [stageIdx, setStageIdx] = useState(0);
  const [itemIdx, setItemIdx] = useState(0);
  const [completedStages, setCompletedStages] = useState<number[]>([]);
  const [correctCount, setCorrectCount] = useState(0);
  const [totalAttempts, setTotalAttempts] = useState(0);
  const [finished, setFinished] = useState(false);

  useEffect(() => {
    loadDailyDraft(pack.date).then((draft) => {
      if (draft) {
        setStageIdx(Math.min(4, draft.stageIndex));
        setItemIdx(draft.itemIndex);
        setCompletedStages(draft.completedStages);
        setCorrectCount(draft.correctCount);
        setTotalAttempts(draft.totalAttempts);
      }
    });
  }, [pack.date]);

  const josekiStage = pack.stages.stage4_joseki;
  const tsumegoStage = pack.stages.stage5_tsumego;

  const stages = [
    { key: 's1', short: t(lang, 'stage1Short'), mins: pack.stages.stage1_ghost.targetMinutes, count: pack.stages.stage1_ghost.items.length },
    { key: 's2', short: t(lang, 'stage2Short'), mins: pack.stages.stage2_blindfold.targetMinutes, count: pack.stages.stage2_blindfold.items.length },
    { key: 's3', short: t(lang, 'stage3Short'), mins: pack.stages.stage3_spot_move.targetMinutes, count: pack.stages.stage3_spot_move.items.length },
    { key: 's4', short: t(lang, 'stage4JosekiShort'), mins: josekiStage?.targetMinutes ?? 2, count: josekiStage?.items.length ?? 0 },
    { key: 's5', short: t(lang, 'stage5Short'), mins: tsumegoStage?.targetMinutes ?? 2, count: tsumegoStage?.items.length ?? 0 },
  ];

  // Prioritize SRS due Tsumego cards first inside Stage 5
  const orderedTsumego = [...(tsumegoStage?.items ?? [])].sort((a, b) => {
    const aDue = isCardDue(srsCards[a.id], pack.date) ? 1 : 0;
    const bDue = isCardDue(srsCards[b.id], pack.date) ? 1 : 0;
    return bDue - aDue;
  });

  const totalItems = stages.reduce((acc, s) => acc + Math.max(1, s.count), 0);
  const doneBefore = stages.slice(0, stageIdx).reduce((acc, s) => acc + Math.max(1, s.count), 0);
  const progressPct = finished ? 100 : Math.min(99, Math.round(((doneBefore + itemIdx) / Math.max(1, totalItems)) * 100));

  function persistDraft(nextStage: number, nextItem: number, nextDone: number[], c: number, tot: number) {
    saveDailyDraft({
      date: pack.date,
      stageIndex: nextStage,
      itemIndex: nextItem,
      completedStages: nextDone,
      correctCount: c,
      totalAttempts: tot,
      updatedAt: new Date().toISOString(),
    });
  }

  function advance(problemId: string, passed: boolean, trackSrs: boolean) {
    if (trackSrs) onReviewSrs(problemId, passed);
    const nextC = correctCount + (passed ? 1 : 0);
    const nextTot = totalAttempts + 1;
    setCorrectCount(nextC);
    setTotalAttempts(nextTot);

    const curCount = stages[stageIdx].count;
    if (itemIdx + 1 < curCount) {
      setItemIdx(itemIdx + 1);
      persistDraft(stageIdx, itemIdx + 1, completedStages, nextC, nextTot);
    } else {
      const nextDone = Array.from(new Set([...completedStages, stageIdx]));
      setCompletedStages(nextDone);
      if (stageIdx + 1 < 5) {
        setStageIdx(stageIdx + 1);
        setItemIdx(0);
        persistDraft(stageIdx + 1, 0, nextDone, nextC, nextTot);
      } else {
        setFinished(true);
        const pct = Math.round((nextC / Math.max(1, nextTot)) * 100);
        persistDraft(4, curCount, nextDone, nextC, nextTot);
        onFinishCircuit(pct);
      }
    }
  }

  return (
    <div>
      <div class="circuit-header">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
          <div>
            <h1 style={{ margin: 0, fontSize: '18px', fontFamily: 'var(--font-serif)' }}>
              {t(lang, 'dailyTitle')} · {pack.date}
            </h1>
            <div style={{ fontSize: '12.5px', color: 'var(--text-secondary)' }}>
              {pickText(lang, pack.focusTheme)} · {doneBefore + Math.min(itemIdx + 1, stages[stageIdx]?.count || 1)}/{totalItems}
            </div>
          </div>
          {completedToday && <span class="pill pill-jade">✓ {t(lang, 'dailyCompletedBadge')}</span>}
        </div>

        <div class="stage-pills">
          {stages.map((s, idx) => (
            <button
              key={s.key}
              id={`stage-pill-${idx + 1}`}
              class={`stage-pill ${stageIdx === idx && !finished ? 'active' : ''} ${completedStages.includes(idx) ? 'done' : ''}`}
              onClick={() => {
                setFinished(false);
                setStageIdx(idx);
                setItemIdx(0);
              }}
            >
              <span>{idx + 1}. {s.short}</span>
              <span style={{ fontSize: '10px', opacity: 0.78 }}>{s.count} · ~{s.mins}{lang === 'ko' ? '분' : 'm'}</span>
            </button>
          ))}
        </div>

        <div class="progress-track">
          <div class="progress-fill" style={{ width: `${progressPct}%` }} />
        </div>
      </div>

      {finished ? (
        <div class="card" style={{ textAlign: 'center', padding: '28px 20px' }}>
          <div style={{ fontSize: '32px', marginBottom: '8px' }}>●○</div>
          <h2 class="card-title">{t(lang, 'circuitCompleteTitle')}</h2>
          <p class="card-sub" style={{ marginBottom: '18px' }}>{t(lang, 'circuitCompleteBody')}</p>
          <div style={{ display: 'flex', gap: '10px', justifyContent: 'center', flexWrap: 'wrap' }}>
            <button class="btn btn-primary" onClick={onGoToMatch}>
              {t(lang, 'startMatchCta')}
            </button>
            <button
              class="btn btn-ghost"
              onClick={() => {
                setFinished(false);
                setStageIdx(0);
                setItemIdx(0);
              }}
            >
              {t(lang, 'retry')}
            </button>
          </div>
        </div>
      ) : (
        <>
          {stageIdx === 0 && pack.stages.stage1_ghost.items[itemIdx] && (
            <Stage1Ghost
              item={pack.stages.stage1_ghost.items[itemIdx]}
              lang={lang}
              showCoords={showCoords}
              useDragConfirm={useDragConfirm}
              soundEnabled={soundEnabled}
              onComplete={(ok) => advance(pack.stages.stage1_ghost.items[itemIdx].id, ok, true)}
            />
          )}
          {stageIdx === 1 && pack.stages.stage2_blindfold.items[itemIdx] && (
            <Stage2Blindfold
              item={pack.stages.stage2_blindfold.items[itemIdx]}
              lang={lang}
              showCoords={showCoords}
              useDragConfirm={useDragConfirm}
              soundEnabled={soundEnabled}
              onComplete={(ok) => advance(pack.stages.stage2_blindfold.items[itemIdx].id, ok, false)}
            />
          )}
          {stageIdx === 2 && pack.stages.stage3_spot_move.items[itemIdx] && (
            <Stage3SpotMove
              item={pack.stages.stage3_spot_move.items[itemIdx]}
              lang={lang}
              showCoords={showCoords}
              onComplete={(ok) => advance(pack.stages.stage3_spot_move.items[itemIdx].id, ok, false)}
            />
          )}
          {stageIdx === 3 && josekiStage?.items[itemIdx] && (
            <Stage4Joseki
              item={josekiStage.items[itemIdx]}
              lang={lang}
              showCoords={showCoords}
              useDragConfirm={useDragConfirm}
              soundEnabled={soundEnabled}
              onComplete={(ok) => advance(josekiStage.items[itemIdx].id, ok, false)}
            />
          )}
          {stageIdx === 4 && orderedTsumego[itemIdx] && (
            <Stage4Tsumego
              item={orderedTsumego[itemIdx]}
              lang={lang}
              showCoords={showCoords}
              useDragConfirm={useDragConfirm}
              soundEnabled={soundEnabled}
              srsCard={isCardDue(srsCards[orderedTsumego[itemIdx].id], pack.date) ? srsCards[orderedTsumego[itemIdx].id] : undefined}
              onComplete={(ok) => advance(orderedTsumego[itemIdx].id, ok, true)}
            />
          )}
        </>
      )}
    </div>
  );
}
