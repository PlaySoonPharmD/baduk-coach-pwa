import { useEffect, useState } from 'preact/hooks';
import { Goban, type CandidateMarker } from '../../components/Goban';
import { StoneDot, TurnStoneBadge } from '../../components/TurnStoneBadge';
import { createBoardFromStones } from '../../go/rules';
import { pickText, t } from '../../i18n';
import type { Lang, Quadrant, Stage3Item } from '../../types';

interface Stage3SpotMoveProps {
  item: Stage3Item;
  lang: Lang;
  showCoords: boolean;
  onComplete: (passed: boolean) => void;
}

export function Stage3SpotMove({ item, lang, showCoords, onComplete }: Stage3SpotMoveProps) {
  const [quadrant, setQuadrant] = useState<Quadrant>('full');
  const [picked, setPicked] = useState<string | null>(null);

  useEffect(() => {
    setQuadrant('full');
    setPicked(null);
  }, [item.id]);

  const board = createBoardFromStones(item.blackStones, item.whiteStones, item.toPlay, item.lastMove);

  const isJudgment = item.kind === 'judgment';
  const correctKey = isJudgment ? item.correctBucket : item.correctLabel;
  const isCorrect = picked !== null && picked === correctKey;

  const markers: CandidateMarker[] = (item.candidates ?? []).map((c) => {
    let highlight: CandidateMarker['highlight'] = 'default';
    if (picked !== null) {
      if (c.label === item.correctLabel) highlight = 'correct';
      else if (c.label === picked) highlight = 'wrong';
    }
    return { gtp: c.move, label: c.label, highlight };
  });

  return (
    <div class="board-workspace">
      <Goban
        board={board}
        lang={lang}
        showCoords={showCoords}
        useDragConfirm={false}
        locked={true}
        quadrant={quadrant}
        onQuadrantChange={setQuadrant}
        candidateMarkers={markers}
      />

      <div class="coach-column">
        <div class="card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', marginBottom: '8px', flexWrap: 'wrap' }}>
            <TurnStoneBadge color={item.toPlay} lang={lang} />
            <span class="pill pill-jade">KataGo ✓</span>
          </div>
          <h2 class="card-title">{t(lang, 'stage3Title')}</h2>
          <p class="card-sub">{pickText(lang, item.prompt)}</p>
        </div>

        <div class="card">
          <div style={{ fontWeight: 700, fontSize: '13.5px', marginBottom: '10px', color: 'var(--accent-amber)' }}>
            {isJudgment ? t(lang, 'stage3PickJudgment') : t(lang, 'stage3PickCandidate')}
          </div>

          <div class="choice-list">
            {isJudgment
              ? (item.judgmentOptions ?? []).map((opt) => {
                  const cls =
                    picked === null
                      ? ''
                      : opt.id === item.correctBucket
                      ? 'selected-correct'
                      : opt.id === picked
                      ? 'selected-wrong'
                      : '';
                  return (
                    <button
                      key={opt.id}
                      class={`choice-btn ${cls}`}
                      disabled={picked !== null}
                      onClick={() => setPicked(opt.id)}
                    >
                      <span>{lang === 'ko' ? opt.ko : opt.en}</span>
                    </button>
                  );
                })
              : (item.candidates ?? []).map((c) => {
                  const cls =
                    picked === null
                      ? ''
                      : c.label === item.correctLabel
                      ? 'selected-correct'
                      : c.label === picked
                      ? 'selected-wrong'
                      : '';
                  return (
                    <button
                      key={c.label}
                      class={`choice-btn ${cls}`}
                      disabled={picked !== null}
                      onClick={() => setPicked(c.label)}
                    >
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: '7px' }}>
                        <StoneDot color={item.toPlay} size={13} />
                        <strong>{c.label}</strong> · {c.move}
                      </span>
                      {picked !== null && (
                        <span class="pill pill-muted">{pickText(lang, c.tag)}</span>
                      )}
                    </button>
                  );
                })}
          </div>
        </div>

        {picked !== null && (
          <div class={`feedback-box ${isCorrect ? 'feedback-ok' : 'feedback-info'}`}>
            <div style={{ fontWeight: 700, marginBottom: '4px' }}>
              {isCorrect ? t(lang, 'correct') : t(lang, 'showSolution')}
              {isJudgment && item.scoreLeadMover !== undefined
                ? ` · ${t(lang, 'stage3ScoreReveal')}: ${item.scoreLeadMover >= 0 ? '+' : ''}${item.scoreLeadMover.toFixed(1)} ${t(lang, 'ptsUnit')}`
                : ''}
            </div>
            <div>{pickText(lang, item.explanation)}</div>
            <div style={{ marginTop: '12px' }}>
              <button class="btn btn-primary btn-block" onClick={() => onComplete(isCorrect)}>
                {t(lang, 'nextItem')}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
