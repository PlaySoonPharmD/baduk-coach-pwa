import { useRef, useState } from 'preact/hooks';
import {
  BOARD_SIZE,
  COLS,
  gtpToIndex,
  indexToGtp,
  indexToXy,
  type BoardState,
} from '../go/rules';
import { t } from '../i18n';
import type { Lang, Quadrant, StoneColor } from '../types';
import type { NudgeRegion } from '../engine/humanPolicy';
import { StoneDot, TurnStoneBadge } from './TurnStoneBadge';

export interface CandidateMarker {
  gtp: string;
  label: string;
  highlight?: 'default' | 'correct' | 'wrong';
}

export interface NumberedStone {
  gtp: string;
  color: StoneColor;
  num: number;
}

interface GobanProps {
  board: BoardState;
  lang: Lang;
  showCoords: boolean;
  useDragConfirm: boolean;
  locked?: boolean;
  lockedBanner?: string;
  quadrant?: Quadrant;
  onQuadrantChange?: (q: Quadrant) => void;
  onPlayMove?: (gtp: string) => void;
  candidateMarkers?: CandidateMarker[];
  numberedStones?: NumberedStone[];
  nudgeRegion?: NudgeRegion | null;
  deadIndices?: Set<number>;
  territoryMap?: Array<'B' | 'W' | 'dame' | null>;
  scoringMode?: boolean;
  onToggleDead?: (idx: number) => void;
}

const STAR_POINTS: Array<[number, number]> = [
  [3, 3], [9, 3], [15, 3],
  [3, 9], [9, 9], [15, 9],
  [3, 15], [9, 15], [15, 15],
];

const PAD = 38;
const STEP = 32;
const FULL_SIZE = PAD * 2 + STEP * (BOARD_SIZE - 1); // 652

function getViewBox(q: Quadrant): [number, number, number, number] {
  if (q === 'full') return [0, 0, FULL_SIZE, FULL_SIZE];
  // 11.5-line quadrant zoom with generous edge margin
  const span = 398;
  const maxStart = FULL_SIZE - span;
  if (q === 'tl') return [0, 0, span, span];
  if (q === 'tr') return [maxStart, 0, span, span];
  if (q === 'bl') return [0, maxStart, span, span];
  return [maxStart, maxStart, span, span];
}

export function Goban({
  board,
  lang,
  showCoords,
  useDragConfirm,
  locked = false,
  lockedBanner,
  quadrant = 'full',
  onQuadrantChange,
  onPlayMove,
  candidateMarkers = [],
  numberedStones = [],
  nudgeRegion = null,
  deadIndices,
  territoryMap,
  scoringMode = false,
  onToggleDead,
}: GobanProps) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [pendingIdx, setPendingIdx] = useState<number | null>(null);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const [vbX, vbY, vbW, vbH] = getViewBox(quadrant);

  function clientToIntersection(clientX: number, clientY: number, applyThumbOffset: boolean): number | null {
    const svg = svgRef.current;
    if (!svg) return null;
    const rect = svg.getBoundingClientRect();
    const yPx = applyThumbOffset ? clientY - 48 : clientY;
    const relX = (clientX - rect.left) / rect.width;
    const relY = (yPx - rect.top) / rect.height;
    const svgX = vbX + relX * vbW;
    const svgY = vbY + relY * vbH;
    const gx = Math.round((svgX - PAD) / STEP);
    const gy = Math.round((svgY - PAD) / STEP);
    if (gx < 0 || gx >= 19 || gy < 0 || gy >= 19) return null;
    return gy * 19 + gx;
  }

  function handlePointerDown(e: PointerEvent) {
    if (locked) return;
    const isTouch = e.pointerType === 'touch';
    if (scoringMode && onToggleDead) {
      const idx = clientToIntersection(e.clientX, e.clientY, false);
      if (idx !== null && board.grid[idx] !== null) {
        onToggleDead(idx);
      }
      return;
    }
    if (!onPlayMove) return;

    if (useDragConfirm && isTouch) {
      (e.currentTarget as Element).setPointerCapture(e.pointerId);
      setIsDragging(true);
      const idx = clientToIntersection(e.clientX, e.clientY, true);
      if (idx !== null && board.grid[idx] === null) setPendingIdx(idx);
    } else if (useDragConfirm) {
      const idx = clientToIntersection(e.clientX, e.clientY, false);
      if (idx !== null && board.grid[idx] === null) setPendingIdx(idx);
    } else {
      const idx = clientToIntersection(e.clientX, e.clientY, false);
      if (idx !== null && board.grid[idx] === null) {
        onPlayMove(indexToGtp(idx));
      }
    }
  }

  function handlePointerMove(e: PointerEvent) {
    if (locked) return;
    if (isDragging) {
      const idx = clientToIntersection(e.clientX, e.clientY, true);
      if (idx !== null && board.grid[idx] === null) {
        setPendingIdx(idx);
      }
      return;
    }
    if (e.pointerType === 'mouse' && onPlayMove && !scoringMode) {
      const idx = clientToIntersection(e.clientX, e.clientY, false);
      setHoverIdx(idx !== null && board.grid[idx] === null ? idx : null);
    }
  }

  function handlePointerLeave() {
    setHoverIdx(null);
  }

  function handlePointerUp() {
    if (isDragging) setIsDragging(false);
  }

  function handleConfirm() {
    if (pendingIdx === null || !onPlayMove || locked) return;
    const gtp = indexToGtp(pendingIdx);
    setPendingIdx(null);
    onPlayMove(gtp);
  }

  // Merge base board + numbered variation overlay
  const numberedByIdx = new Map<number, NumberedStone>();
  for (const ns of numberedStones) {
    const idx = gtpToIndex(ns.gtp);
    if (idx >= 0) numberedByIdx.set(idx, ns);
  }

  const candByIdx = new Map<number, CandidateMarker>();
  for (const cm of candidateMarkers) {
    const idx = gtpToIndex(cm.gtp);
    if (idx >= 0) candByIdx.set(idx, cm);
  }

  const quads: Array<{ id: Quadrant; label: string }> = [
    { id: 'full', label: t(lang, 'zoomFull') },
    { id: 'tl', label: t(lang, 'zoomTL') },
    { id: 'tr', label: t(lang, 'zoomTR') },
    { id: 'bl', label: t(lang, 'zoomBL') },
    { id: 'br', label: t(lang, 'zoomBR') },
  ];

  return (
    <div class="board-column">
      <div class="goban-frame" data-testid="goban-frame">
        <svg
          ref={svgRef}
          class="goban-svg"
          viewBox={`${vbX} ${vbY} ${vbW} ${vbH}`}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerLeave={handlePointerLeave}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          role="img"
          aria-label="19x19 Go Board"
        >
          <defs>
            <linearGradient id="kayaWood" x1="0" y1="0" x2="0.85" y2="1">
              <stop offset="0%" stop-color="#e3b870" />
              <stop offset="48%" stop-color="#d4a357" />
              <stop offset="100%" stop-color="#c38e42" />
            </linearGradient>
            <pattern id="woodGrain" width="60" height="652" patternUnits="userSpaceOnUse">
              <path
                d="M12 0 Q16 160 11 326 T14 652 M38 0 Q34 210 41 420 T37 652"
                stroke="#9c6c2b"
                stroke-width="1.2"
                fill="none"
                opacity="0.16"
              />
            </pattern>
            <radialGradient id="stoneBlack" cx="34%" cy="28%" r="68%">
              <stop offset="0%" stop-color="#565656" />
              <stop offset="42%" stop-color="#202020" />
              <stop offset="100%" stop-color="#0a0a0a" />
            </radialGradient>
            <radialGradient id="stoneWhite" cx="34%" cy="28%" r="68%">
              <stop offset="0%" stop-color="#ffffff" />
              <stop offset="68%" stop-color="#ece7dc" />
              <stop offset="100%" stop-color="#c7bfb0" />
            </radialGradient>
            <filter id="stoneDrop" x="-15%" y="-15%" width="135%" height="135%">
              <feDropShadow dx="1.2" dy="2" stdDeviation="1.5" flood-color="#291a08" flood-opacity="0.45" />
            </filter>
          </defs>

          {/* Kaya wood surface */}
          <rect x="0" y="0" width={FULL_SIZE} height={FULL_SIZE} fill="url(#kayaWood)" />
          <rect x="0" y="0" width={FULL_SIZE} height={FULL_SIZE} fill="url(#woodGrain)" />

          {/* Sensei Nudge 4x4 translucent amber zone */}
          {nudgeRegion && (
            <rect
              x={PAD + nudgeRegion.minX * STEP - STEP * 0.45}
              y={PAD + nudgeRegion.minY * STEP - STEP * 0.45}
              width={(nudgeRegion.maxX - nudgeRegion.minX + 1) * STEP - STEP * 0.1}
              height={(nudgeRegion.maxY - nudgeRegion.minY + 1) * STEP - STEP * 0.1}
              rx="8"
              fill="rgba(217, 155, 67, 0.34)"
              stroke="#8c4e08"
              stroke-width="2.5"
              stroke-dasharray="7 5"
            />
          )}

          {/* Grid lines */}
          <g stroke="#3d2810" stroke-linecap="square">
            {Array.from({ length: BOARD_SIZE }, (_, i) => {
              const pos = PAD + i * STEP;
              const edge = i === 0 || i === 18 ? 1.8 : 1.05;
              return (
                <g key={i}>
                  <line x1={PAD} y1={pos} x2={PAD + 18 * STEP} y2={pos} stroke-width={edge} />
                  <line x1={pos} y1={PAD} x2={pos} y2={PAD + 18 * STEP} stroke-width={edge} />
                </g>
              );
            })}
          </g>

          {/* Star Points (Hoshi) */}
          {STAR_POINTS.map(([sx, sy]) => (
            <circle
              key={`star-${sx}-${sy}`}
              cx={PAD + sx * STEP}
              cy={PAD + sy * STEP}
              r="3.8"
              fill="#33200c"
            />
          ))}

          {/* Optional Coordinates */}
          {showCoords && (
            <g fill="#4f3518" font-size="11" font-weight="600" text-anchor="middle">
              {Array.from({ length: BOARD_SIZE }, (_, i) => {
                const pos = PAD + i * STEP;
                const rowLabel = String(19 - i);
                return (
                  <g key={`coord-${i}`}>
                    <text x={pos} y={PAD - 18}>{COLS[i]}</text>
                    <text x={pos} y={FULL_SIZE - PAD + 25}>{COLS[i]}</text>
                    <text x={PAD - 21} y={pos + 4}>{rowLabel}</text>
                    <text x={FULL_SIZE - PAD + 21} y={pos + 4}>{rowLabel}</text>
                  </g>
                );
              })}
            </g>
          )}

          {/* Territory ownership markers on EMPTY intersections during Scoring Mode */}
          {territoryMap &&
            territoryMap.map((owner, idx) => {
              if ((owner !== 'B' && owner !== 'W') || board.grid[idx] !== null) return null;
              const [x, y] = indexToXy(idx);
              return (
                <rect
                  key={`terr-${idx}`}
                  x={PAD + x * STEP - 5}
                  y={PAD + y * STEP - 5}
                  width="10"
                  height="10"
                  rx="2"
                  fill={owner === 'B' ? '#141414' : '#f8f5ee'}
                  stroke={owner === 'B' ? '#f4eee3' : '#3a2c19'}
                  stroke-width="1"
                  opacity="0.9"
                />
              );
            })}

          {/* Stones */}
          {board.grid.map((cell, idx) => {
            const overlay = numberedByIdx.get(idx);
            const stoneColor = overlay ? overlay.color : cell;
            if (!stoneColor) return null;
            const [x, y] = indexToXy(idx);
            const cx = PAD + x * STEP;
            const cy = PAD + y * STEP;
            const isDead = deadIndices?.has(idx) ?? false;
            const isLast = !overlay && board.lastMove === idx;
            const capturerColor: StoneColor = stoneColor === 'B' ? 'W' : 'B';

            return (
              <g key={`st-${idx}`} data-dead-stone={isDead ? stoneColor : undefined}>
                <circle
                  cx={cx}
                  cy={cy}
                  r={STEP * 0.465}
                  fill={stoneColor === 'B' ? 'url(#stoneBlack)' : 'url(#stoneWhite)'}
                  filter="url(#stoneDrop)"
                  opacity={isDead ? 0.52 : 1}
                />
                {isLast && (
                  <circle
                    cx={cx}
                    cy={cy}
                    r={STEP * 0.21}
                    fill="none"
                    stroke={stoneColor === 'B' ? '#f4d399' : '#262019'}
                    stroke-width="2.4"
                  />
                )}
                {overlay && (
                  <text
                    x={cx}
                    y={cy + 4.5}
                    text-anchor="middle"
                    font-size="13"
                    font-weight="700"
                    fill={stoneColor === 'B' ? '#f7f1e3' : '#181410'}
                  >
                    {overlay.num}
                  </text>
                )}
                {isDead && (
                  <g data-captured-overlay={capturerColor}>
                    <rect
                      x={cx - 6.5}
                      y={cy - 6.5}
                      width="13"
                      height="13"
                      rx="2.5"
                      fill={capturerColor === 'B' ? '#141414' : '#faf6ee'}
                      stroke={capturerColor === 'B' ? '#f4eee3' : '#2f2213'}
                      stroke-width="1.5"
                    />
                    <circle
                      cx={cx}
                      cy={cy}
                      r={STEP * 0.465}
                      fill="none"
                      stroke="#d6655a"
                      stroke-width="1.6"
                      stroke-dasharray="4 3"
                      opacity="0.85"
                    />
                  </g>
                )}
              </g>
            );
          })}

          {/* Numbered variation stones on empty squares */}
          {numberedStones.map((ns) => {
            const idx = gtpToIndex(ns.gtp);
            if (idx < 0 || board.grid[idx] !== null) return null;
            const [x, y] = indexToXy(idx);
            const cx = PAD + x * STEP;
            const cy = PAD + y * STEP;
            return (
              <g key={`num-empty-${ns.gtp}-${ns.num}`}>
                <circle
                  cx={cx}
                  cy={cy}
                  r={STEP * 0.46}
                  fill={ns.color === 'B' ? 'url(#stoneBlack)' : 'url(#stoneWhite)'}
                  filter="url(#stoneDrop)"
                />
                <text
                  x={cx}
                  y={cy + 4.5}
                  text-anchor="middle"
                  font-size="13"
                  font-weight="700"
                  fill={ns.color === 'B' ? '#f7f1e3' : '#181410'}
                >
                  {ns.num}
                </text>
              </g>
            );
          })}

          {/* Stage 3 Candidate Markers (A, B, C) rendered as Black stones on Black's turn and White stones on White's turn */}
          {Array.from(candByIdx.entries()).map(([idx, cm]) => {
            const [x, y] = indexToXy(idx);
            const cx = PAD + x * STEP;
            const cy = PAD + y * STEP;
            const isWhiteTurn = board.toPlay === 'W';
            const fill =
              cm.highlight === 'correct'
                ? '#3c8f65'
                : cm.highlight === 'wrong'
                ? '#c44d43'
                : isWhiteTurn
                ? 'url(#stoneWhite)'
                : 'url(#stoneBlack)';
            const stroke =
              cm.highlight === 'correct'
                ? '#96e6bd'
                : cm.highlight === 'wrong'
                ? '#f8b2aa'
                : isWhiteTurn
                ? '#5c4b37'
                : '#e2a64c';
            const textColor =
              cm.highlight === 'correct' || cm.highlight === 'wrong'
                ? '#faf5eb'
                : isWhiteTurn
                ? '#181410'
                : '#faf5eb';
            return (
              <g
                key={`cand-${cm.label}`}
                data-candidate-label={cm.label}
                data-candidate-stone={board.toPlay}
              >
                <circle
                  cx={cx}
                  cy={cy}
                  r={STEP * 0.44}
                  fill={fill}
                  stroke={stroke}
                  stroke-width="2.4"
                  filter="url(#stoneDrop)"
                />
                <text
                  x={cx}
                  y={cy + 5}
                  text-anchor="middle"
                  font-size="14"
                  font-weight="800"
                  fill={textColor}
                >
                  {cm.label}
                </text>
              </g>
            );
          })}

          {/* Desktop/iPad Mouse Hover Ghost Stone Preview */}
          {hoverIdx !== null && pendingIdx === null && board.grid[hoverIdx] === null && !locked && !scoringMode && (
            (() => {
              const [hx, hy] = indexToXy(hoverIdx);
              const cx = PAD + hx * STEP;
              const cy = PAD + hy * STEP;
              return (
                <circle
                  cx={cx}
                  cy={cy}
                  r={STEP * 0.45}
                  fill={board.toPlay === 'B' ? 'url(#stoneBlack)' : 'url(#stoneWhite)'}
                  opacity="0.46"
                  stroke={board.toPlay === 'B' ? '#d99b43' : '#6c5d49'}
                  stroke-width="1.5"
                  pointer-events="none"
                />
              );
            })()
          )}

          {/* Drag-Offset Ghost Stone Preview */}
          {pendingIdx !== null && board.grid[pendingIdx] === null && !locked && (
            (() => {
              const [px, py] = indexToXy(pendingIdx);
              const cx = PAD + px * STEP;
              const cy = PAD + py * STEP;
              return (
                <g pointer-events="none">
                  <line x1={PAD} y1={cy} x2={PAD + 18 * STEP} y2={cy} stroke="#d99b43" stroke-width="1.5" opacity="0.55" />
                  <line x1={cx} y1={PAD} x2={cx} y2={PAD + 18 * STEP} stroke="#d99b43" stroke-width="1.5" opacity="0.55" />
                  <circle
                    cx={cx}
                    cy={cy}
                    r={STEP * 0.46}
                    fill={board.toPlay === 'B' ? 'url(#stoneBlack)' : 'url(#stoneWhite)'}
                    opacity="0.82"
                    stroke="#d99b43"
                    stroke-width="2.4"
                  />
                </g>
              );
            })()
          )}
        </svg>

        {locked && lockedBanner && <div class="goban-locked-pill">{lockedBanner}</div>}
      </div>

      {/* Confirm Bar (Mobile Drag-Offset Confirm) */}
      {useDragConfirm && !locked && !scoringMode && onPlayMove && (
        <div class="confirm-bar">
          <button
            id="confirm-move-btn"
            class="btn btn-primary"
            style={{ flex: 1, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '8px' }}
            disabled={pendingIdx === null}
            onClick={handleConfirm}
          >
            <StoneDot color={board.toPlay} size={13} />
            <span>
              {pendingIdx !== null
                ? `${t(lang, 'confirmMove')} (${indexToGtp(pendingIdx)})`
                : t(lang, 'dragHint')}
            </span>
          </button>
          {pendingIdx !== null && (
            <button class="btn btn-ghost btn-sm" onClick={() => setPendingIdx(null)}>
              {t(lang, 'cancelSelection')}
            </button>
          )}
        </div>
      )}

      {/* Quadrant Zoom & Turn Strip */}
      {onQuadrantChange && (
        <div class="board-toolbar">
          <div class="zoom-strip" role="group" aria-label="Quadrant Zoom">
            {quads.map((q) => (
              <button
                key={q.id}
                class={`zoom-btn ${quadrant === q.id ? 'active' : ''}`}
                onClick={() => onQuadrantChange(q.id)}
              >
                {q.label}
              </button>
            ))}
          </div>
          <TurnStoneBadge color={board.toPlay} lang={lang} compact />
        </div>
      )}
    </div>
  );
}
