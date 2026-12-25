import { useEffect, useState } from 'preact/hooks';
import { Goban, type NumberedStone } from '../../components/Goban';
import { playStoneSound } from '../../go/audio';
import { createBoardFromStones, oppColor, playMove } from '../../go/rules';
import { pickText, t } from '../../i18n';
import type { GhostItem, Lang, Quadrant, StoneColor } from '../../types';

interface Stage1GhostProps {
  item: GhostItem;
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

export function Stage1Ghost({
  item,
  lang,
  showCoords,
  useDragConfirm,
  soundEnabled,
  onComplete,
}: Stage1GhostProps) {
  const [quadrant, setQuadrant] = useState<Quadrant>('full');
  const [status, setStatus] = useState<'playing' | 'correct' | 'wrong' | 'revealed'>('playing');
  const [attemptMove, setAttemptMove] = useState<string | null>(null);
  const [hadWrongAttempt, setHadWrongAttempt] = useState(false);

  useEffect(() => {
    setQuadrant('full');
    setStatus('playing');
    setAttemptMove(null);
    setHadWrongAttempt(false);
  }, [item.id]);

  const baseBoard = createBoardFromStones(item.blackStones, item.whiteStones, item.toPlay, item.lastMove);

  let displayBoard = baseBoard;
  let numbered: NumberedStone[] = [];

  if (status === 'correct' || status === 'revealed') {
    numbered = buildNumberedPv(item.toPlay, item.bestPv.length ? item.bestPv : [item.bestMove]);
  } else if (status === 'wrong' && attemptMove) {
    const res = playMove(baseBoard, attemptMove, item.toPlay);
    if (res.ok && res.next) {
      displayBoard = res.next;
      if (item.refutationPv.length > 0) {
        numbered = buildNumberedPv(oppColor(item.toPlay), item.refutationPv);
      }
    }
  }

  function handleMove(gtp: string) {
    if (status === 'correct' || status === 'revealed') return;
    playStoneSound(soundEnabled);
    setAttemptMove(gtp);
    const isGood = gtp === item.bestMove || item.acceptedMoves.includes(gtp);
    if (isGood) {
      setStatus('correct');
    } else {
      setHadWrongAttempt(true);
      setStatus('wrong');
    }
  }

  return (
    <div class="board-workspace">
      <Goban
        board={displayBoard}
        lang={lang}
        showCoords={showCoords}
        useDragConfirm={useDragConfirm}
        quadrant={quadrant}
        onQuadrantChange={setQuadrant}
        onPlayMove={status === 'playing' || status === 'wrong' ? handleMove : undefined}
        numberedStones={numbered}
      />

      <div class="coach-column">
        <div class="card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', marginBottom: '8px' }}>
            <span class="pill pill-amber">{pickText(lang, item.taxonomyLabel)}</span>
            <span class="pill pill-muted">-{item.scoreLoss.toFixed(1)} {t(lang, 'ghostLossPts')}</span>
          </div>
          <h2 class="card-title">{t(lang, 'stage1Title')}</h2>
          <p class="card-sub">{pickText(lang, item.prompt)}</p>
        </div>

        {status === 'wrong' && (
          <div class="feedback-box feedback-err">
            <div style={{ fontWeight: 700, marginBottom: '4px' }}>{t(lang, 'incorrect')}</div>
            <div>{pickText(lang, item.refutationNote)}</div>
            <div style={{ display: 'flex', gap: '8px', marginTop: '10px' }}>
              <button
                class="btn btn-sm"
                onClick={() => {
                  setStatus('playing');
                  setAttemptMove(null);
                }}
              >
                {t(lang, 'retry')}
              </button>
              <button class="btn btn-ghost btn-sm" onClick={() => setStatus('revealed')}>
                {t(lang, 'showSolution')}
              </button>
            </div>
          </div>
        )}

        {(status === 'correct' || status === 'revealed') && (
          <div class="feedback-box feedback-ok">
            <div style={{ fontWeight: 700, marginBottom: '4px' }}>
              {status === 'correct' ? t(lang, 'correct') : `${t(lang, 'showSolution')}: ${item.bestMove}`}
            </div>
            <div>{pickText(lang, item.coaching)}</div>
            <div style={{ marginTop: '12px' }}>
              <button
                class="btn btn-primary btn-block"
                onClick={() => onComplete(status === 'correct' && !hadWrongAttempt)}
              >
                {t(lang, 'nextItem')}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
