import { useEffect, useState } from 'preact/hooks';
import { Goban, type NumberedStone } from '../../components/Goban';
import { TurnStoneBadge } from '../../components/TurnStoneBadge';
import { playStoneSound } from '../../go/audio';
import { createBoardFromStones, oppColor, playMove, type BoardState } from '../../go/rules';
import { pickText, t } from '../../i18n';
import type { Lang, Quadrant, SrsCard, StoneColor, TsumegoItem } from '../../types';

interface Stage4TsumegoProps {
  item: TsumegoItem;
  lang: Lang;
  showCoords: boolean;
  useDragConfirm: boolean;
  soundEnabled: boolean;
  srsCard?: SrsCard;
  onComplete: (passed: boolean) => void;
}

function buildNumbered(startColor: StoneColor, seq: string[]): NumberedStone[] {
  let c = startColor;
  return seq.map((gtp, i) => {
    const out: NumberedStone = { gtp, color: c, num: i + 1 };
    c = oppColor(c);
    return out;
  });
}

export function Stage4Tsumego({
  item,
  lang,
  showCoords,
  useDragConfirm,
  soundEnabled,
  srsCard,
  onComplete,
}: Stage4TsumegoProps) {
  const [quadrant, setQuadrant] = useState<Quadrant>(item.focusRegion || 'tr');
  const [board, setBoard] = useState<BoardState>(() =>
    createBoardFromStones(item.blackStones, item.whiteStones, item.toPlay),
  );
  const [playedSeq, setPlayedSeq] = useState<string[]>([]);
  const [status, setStatus] = useState<'playing' | 'solved' | 'wrong' | 'revealed'>('playing');
  const [refutStones, setRefutStones] = useState<NumberedStone[]>([]);
  const [hadWrong, setHadWrong] = useState(false);

  useEffect(() => {
    setQuadrant(item.focusRegion || 'tr');
    setBoard(createBoardFromStones(item.blackStones, item.whiteStones, item.toPlay));
    setPlayedSeq([]);
    setStatus('playing');
    setRefutStones([]);
    setHadWrong(false);
  }, [item.id]);

  function resetPuzzle() {
    setBoard(createBoardFromStones(item.blackStones, item.whiteStones, item.toPlay));
    setPlayedSeq([]);
    setStatus('playing');
    setRefutStones([]);
  }

  function handlePlay(gtp: string) {
    if (status === 'solved' || status === 'revealed') return;
    const stepIdx = playedSeq.length;
    const matchingLines = item.solutions.filter((line) => {
      for (let i = 0; i < stepIdx; i++) {
        if (line[i] !== playedSeq[i]) return false;
      }
      return line[stepIdx] === gtp;
    });

    const moveRes = playMove(board, gtp, item.toPlay);
    if (!moveRes.ok || !moveRes.next) return;
    playStoneSound(soundEnabled, (moveRes.capturedCount ?? 0) > 0);

    if (matchingLines.length > 0 || (stepIdx === 0 && Boolean(item.acceptedMoves?.includes(gtp)))) {
      let curBoard = moveRes.next;
      const nextSeq = [...playedSeq, gtp];
      // Prefer a matching line that still has an opponent resistance reply so multi-move puzzles play out cleanly
      const chosenLine =
        matchingLines.find((line) => line.length > nextSeq.length) ??
        matchingLines[0] ??
        [gtp];
      if (nextSeq.length >= chosenLine.length) {
        setBoard(curBoard);
        setPlayedSeq(nextSeq);
        setStatus('solved');
        return;
      }
      // Auto-play opponent's reply in the verified solution tree
      const reply = chosenLine[nextSeq.length];
      const repRes = playMove(curBoard, reply, oppColor(item.toPlay));
      if (repRes.ok && repRes.next) {
        curBoard = repRes.next;
        nextSeq.push(reply);
      }
      setBoard(curBoard);
      setPlayedSeq(nextSeq);
      if (nextSeq.length >= chosenLine.length) {
        setStatus('solved');
      }
    } else {
      // Wrong move: only show refutations matching this exact move path (never show move-1 refutation on move 3!)
      setHadWrong(true);
      setBoard(moveRes.next);
      const pathKey = stepIdx > 0 ? `${playedSeq.join(',')}:${gtp}` : gtp;
      const refut = item.refutations[pathKey] ?? (stepIdx === 0 ? item.refutations[gtp] : undefined);
      if (refut && refut.length > 0) {
        setRefutStones(buildNumbered(oppColor(item.toPlay), refut));
      } else {
        setRefutStones([]);
      }
      setStatus('wrong');
    }
  }

  const numbered: NumberedStone[] =
    status === 'revealed'
      ? buildNumbered(item.toPlay, item.solutions[0] || [])
      : status === 'wrong'
      ? refutStones
      : [];

  return (
    <div class="board-workspace">
      <Goban
        board={board}
        lang={lang}
        showCoords={showCoords}
        useDragConfirm={useDragConfirm}
        quadrant={quadrant}
        onQuadrantChange={setQuadrant}
        onPlayMove={status === 'playing' ? handlePlay : undefined}
        numberedStones={numbered}
      />

      <div class="coach-column">
        <div class="card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', marginBottom: '8px', flexWrap: 'wrap' }}>
            <TurnStoneBadge color={item.toPlay} lang={lang} />
            <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
              <span class="pill pill-amber">{pickText(lang, item.motifLabel)}</span>
              <span class="pill pill-muted">{item.level}</span>
              <span class="pill pill-jade">KataGo ✓</span>
            </div>
          </div>
          {srsCard && (
            <div style={{ marginBottom: '8px' }}>
              <span class="pill pill-jade">{t(lang, 'tsumegoDueReview')}</span>
            </div>
          )}
          <h2 class="card-title">{t(lang, 'stage5Title')}</h2>
          <p class="card-sub">{pickText(lang, item.prompt)}</p>
        </div>

        {status === 'wrong' && (
          <div class="feedback-box feedback-err">
            <div style={{ fontWeight: 700, marginBottom: '4px' }}>{t(lang, 'incorrect')}</div>
            <div style={{ fontSize: '12.5px', opacity: 0.9 }}>{t(lang, 'tsumegoMissedNext')}</div>
            <div style={{ display: 'flex', gap: '8px', marginTop: '10px' }}>
              <button class="btn btn-sm" onClick={resetPuzzle}>
                {t(lang, 'retry')}
              </button>
              <button
                class="btn btn-ghost btn-sm"
                onClick={() => {
                  setBoard(createBoardFromStones(item.blackStones, item.whiteStones, item.toPlay));
                  setStatus('revealed');
                }}
              >
                {t(lang, 'showSolution')}
              </button>
            </div>
          </div>
        )}

        {(status === 'solved' || status === 'revealed') && (
          <div class="feedback-box feedback-ok">
            <div style={{ fontWeight: 700, marginBottom: '4px' }}>
              {status === 'solved' ? t(lang, 'correct') : t(lang, 'showSolution')}
            </div>
            <div>{pickText(lang, item.coaching)}</div>
            <div style={{ marginTop: '12px' }}>
              <button
                class="btn btn-primary btn-block"
                onClick={() => onComplete(status === 'solved' && !hadWrong)}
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
