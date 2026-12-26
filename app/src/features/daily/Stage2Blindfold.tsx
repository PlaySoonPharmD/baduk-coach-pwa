import { useEffect, useState } from 'preact/hooks';
import { Goban, type NumberedStone } from '../../components/Goban';
import { TurnStoneBadge } from '../../components/TurnStoneBadge';
import { playStoneSound } from '../../go/audio';
import { createBoardFromStones, oppColor } from '../../go/rules';
import { pickText, t } from '../../i18n';
import type { BlindfoldItem, Lang, Quadrant, StoneColor } from '../../types';

interface Stage2BlindfoldProps {
  item: BlindfoldItem;
  lang: Lang;
  showCoords: boolean;
  useDragConfirm: boolean;
  soundEnabled: boolean;
  onComplete: (passed: boolean) => void;
}

function buildNumberedPv(startColor: StoneColor, moves: string[]): NumberedStone[] {
  let c = startColor;
  return moves.map((gtp, i) => {
    const entry: NumberedStone = { gtp, color: c, num: i + 1 };
    c = oppColor(c);
    return entry;
  });
}

export function Stage2Blindfold({
  item,
  lang,
  showCoords,
  useDragConfirm,
  soundEnabled,
  onComplete,
}: Stage2BlindfoldProps) {
  const [quadrant, setQuadrant] = useState<Quadrant>(item.focusRegion || 'full');
  const [unlocked, setUnlocked] = useState(false);
  const [wrongOutcome, setWrongOutcome] = useState<string | null>(null);
  const [boardStatus, setBoardStatus] = useState<'playing' | 'solved' | 'wrong' | 'revealed'>('playing');
  const [mistakes, setMistakes] = useState(0);

  useEffect(() => {
    setQuadrant(item.focusRegion || 'full');
    setUnlocked(false);
    setWrongOutcome(null);
    setBoardStatus('playing');
    setMistakes(0);
  }, [item.id]);

  const board = createBoardFromStones(item.blackStones, item.whiteStones, item.toPlay, item.lastMove);
  const numbered =
    boardStatus === 'solved' || boardStatus === 'revealed'
      ? buildNumberedPv(item.toPlay, item.solutionPv)
      : [];

  function handleOutcomeChoice(optId: string) {
    if (unlocked) return;
    if (optId === item.correctOutcome) {
      setWrongOutcome(null);
      setUnlocked(true);
    } else {
      setMistakes((m) => m + 1);
      setWrongOutcome(optId);
    }
  }

  function handleBoardPlay(gtp: string) {
    if (!unlocked || boardStatus === 'solved' || boardStatus === 'revealed') return;
    playStoneSound(soundEnabled);
    const ok = gtp === item.vitalPoint || Boolean(item.acceptedMoves?.includes(gtp));
    if (ok) {
      setBoardStatus('solved');
    } else {
      setMistakes((m) => m + 1);
      setBoardStatus('wrong');
    }
  }

  return (
    <div class="board-workspace">
      <Goban
        board={board}
        lang={lang}
        showCoords={showCoords}
        useDragConfirm={useDragConfirm}
        locked={!unlocked}
        lockedBanner={!unlocked ? t(lang, 'blindfoldLockedBanner') : undefined}
        quadrant={quadrant}
        onQuadrantChange={setQuadrant}
        onPlayMove={unlocked && boardStatus !== 'solved' && boardStatus !== 'revealed' ? handleBoardPlay : undefined}
        numberedStones={numbered}
      />

      <div class="coach-column">
        <div class="card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', marginBottom: '8px', flexWrap: 'wrap' }}>
            <TurnStoneBadge color={item.toPlay} lang={lang} />
            <span class="pill pill-jade">KataGo ✓</span>
          </div>
          <h2 class="card-title">{t(lang, 'stage2Title')}</h2>
          <p class="card-sub">{pickText(lang, item.prompt)}</p>
        </div>

        {!unlocked ? (
          <div class="card">
            <div style={{ fontWeight: 700, fontSize: '13.5px', marginBottom: '10px', color: 'var(--accent-amber)' }}>
              {t(lang, 'blindfoldStep1')}
            </div>
            <div class="choice-list">
              {item.outcomeOptions.map((opt) => (
                <button
                  key={opt.id}
                  class={`choice-btn ${wrongOutcome === opt.id ? 'selected-wrong' : ''}`}
                  onClick={() => handleOutcomeChoice(opt.id)}
                >
                  <span>{lang === 'ko' ? opt.ko : opt.en}</span>
                </button>
              ))}
            </div>
            {wrongOutcome && (
              <div class="feedback-box feedback-err" style={{ marginTop: '10px' }}>
                {t(lang, 'blindfoldWrongOutcome')}
              </div>
            )}
          </div>
        ) : (
          <div class="section-stack">
            {boardStatus === 'playing' && (
              <div class="feedback-box feedback-info">
                <div style={{ fontWeight: 700 }}>{t(lang, 'blindfoldUnlockedOk')}</div>
                <div style={{ marginTop: '4px' }}>{t(lang, 'blindfoldStep2')}</div>
              </div>
            )}
            {boardStatus === 'wrong' && (
              <div class="feedback-box feedback-err">
                <div style={{ fontWeight: 700, marginBottom: '6px' }}>{t(lang, 'incorrect')}</div>
                <div style={{ display: 'flex', gap: '8px' }}>
                  <button class="btn btn-sm" onClick={() => setBoardStatus('playing')}>
                    {t(lang, 'retry')}
                  </button>
                  <button class="btn btn-ghost btn-sm" onClick={() => setBoardStatus('revealed')}>
                    {t(lang, 'showSolution')}
                  </button>
                </div>
              </div>
            )}
            {(boardStatus === 'solved' || boardStatus === 'revealed') && (
              <div class="feedback-box feedback-ok">
                <div style={{ fontWeight: 700, marginBottom: '4px' }}>
                  {boardStatus === 'solved' ? t(lang, 'correct') : `${t(lang, 'showSolution')}: ${item.vitalPoint}`}
                </div>
                <div>{pickText(lang, item.coaching)}</div>
                <div style={{ marginTop: '12px' }}>
                  <button
                    class="btn btn-primary btn-block"
                    onClick={() => onComplete(boardStatus === 'solved' && mistakes === 0)}
                  >
                    {t(lang, 'nextItem')}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
