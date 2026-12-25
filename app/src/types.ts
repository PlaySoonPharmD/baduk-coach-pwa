export type Lang = 'en' | 'ko';
export type StoneColor = 'B' | 'W';
export type Quadrant = 'full' | 'tl' | 'tr' | 'bl' | 'br';

export interface BilingualText {
  en: string;
  ko: string;
}

export interface MetricBlock {
  moves: number;
  avgLoss: number;
  medianLoss: number;
  blunder4Rate: number;
  blunder8Rate: number;
  aiLikeRate: number;
}

export interface ProfileData {
  schemaVersion: number;
  generatedAt: string;
  player: {
    tygemId: string;
    gamesAnalyzed: number;
    record: { wins: number; losses: number };
    tygemRank: string;
    targetTygemRank: string;
    calibratedHumanSL: string;
    targetHumanSL: string;
    sliderBounds: { min: string; default: string; max: string };
    rankLabels: { current: BilingualText; target: BilingualText };
    humanSLFitNLL: Record<string, number>;
  };
  overall: { player: MetricBlock; opponents: MetricBlock };
  phases: { opening: MetricBlock; middlegame: MetricBlock; endgame: MetricBlock };
  colorSplit: {
    black: { record: { wins: number; losses: number }; overall: MetricBlock; opening: MetricBlock; middlegame: MetricBlock; endgame: MetricBlock };
    white: { record: { wins: number; losses: number }; overall: MetricBlock; opening: MetricBlock; middlegame: MetricBlock; endgame: MetricBlock };
  };
  gameStateSplit: { ahead: MetricBlock; close: MetricBlock; behind: MetricBlock };
  playstyle: {
    styleKey: 'territorial' | 'influence' | 'balanced';
    territorialIndex: number;
    openingLineCounts: { line3: number; line4: number; line5Plus: number };
    tenukiRate: number;
    tenukiBlunderRate: number;
    localBlunderRate: number;
  };
  repeatedMisses: {
    totalStreaks: number;
    topExamples: Array<{ game_hash: string; source_file: string; missed_point: string; count: number; move_nums: number[]; max_loss: number }>;
  };
  blunderTaxonomy: Array<{ key: string; label: BilingualText; count: number; share: number }>;
  topBlindSpots: Array<{ key: string; share: number; count: number; title: BilingualText; summary: BilingualText }>;
  rolling4WeekTaxonomy: Array<{ week: string; avgLoss: number; totalBlunders: number; counts: Record<string, number> }>;
}

export interface GhostItem {
  id: string;
  sourceGameHash: string;
  sourceMoveNum: number;
  phase: string;
  taxonomy: string;
  taxonomyLabel: BilingualText;
  scoreLoss: number;
  scoreBefore: number;
  blackStones: string[];
  whiteStones: string[];
  toPlay: StoneColor;
  lastMove: string | null;
  bestMove: string;
  acceptedMoves: string[];
  yourBlunder: string;
  bestPv: string[];
  refutationPv: string[];
  prompt: BilingualText;
  coaching: BilingualText;
  refutationNote: BilingualText;
}

export interface BlindfoldItem {
  id: string;
  lockMode: 'outcome_then_play';
  blackStones: string[];
  whiteStones: string[];
  toPlay: StoneColor;
  lastMove: string | null;
  focusRegion: Quadrant;
  vitalPoint: string;
  solutionPv: string[];
  outcomeOptions: Array<{ id: string; en: string; ko: string }>;
  correctOutcome: string;
  prompt: BilingualText;
  coaching: BilingualText;
}

export interface Stage3Item {
  id: string;
  kind: 'spot_plus2' | 'endgame_value' | 'judgment';
  taxonomy: string;
  blackStones: string[];
  whiteStones: string[];
  toPlay: StoneColor;
  lastMove: string | null;
  candidates?: Array<{ label: string; move: string; role: string; tag: BilingualText }>;
  correctLabel?: string;
  bestMove?: string;
  scoreGap?: number;
  komi?: number;
  scoreLeadMover?: number;
  judgmentOptions?: Array<{ id: string; en: string; ko: string }>;
  correctBucket?: string;
  prompt: BilingualText;
  explanation: BilingualText;
}

export interface TsumegoItem {
  id: string;
  motif: string;
  motifLabel: BilingualText;
  level: string;
  priorityScore: number;
  focusRegion: Quadrant;
  blackStones: string[];
  whiteStones: string[];
  toPlay: StoneColor;
  solutions: string[][];
  refutations: Record<string, string[]>;
  prompt: BilingualText;
  coaching: BilingualText;
}

export interface DailyPack {
  schemaVersion: number;
  date: string;
  targetMinutes: number;
  playerId: string;
  targetHumanSL: string;
  focusTheme: BilingualText;
  stages: {
    stage1_ghost: { targetMinutes: number; title: BilingualText; items: GhostItem[] };
    stage2_blindfold: { targetMinutes: number; title: BilingualText; items: BlindfoldItem[] };
    stage3_spot_move: { targetMinutes: number; title: BilingualText; items: Stage3Item[] };
    stage4_tsumego: { targetMinutes: number; title: BilingualText; items: TsumegoItem[] };
  };
}

export interface DropInScenario {
  id: string;
  presetType: 'even_midgame' | 'close_lead' | 'black_opening';
  title: BilingualText;
  description: BilingualText;
  startMove: number;
  targetSprintMoves: number;
  komi: number;
  playerColor: StoneColor;
  toPlay: StoneColor;
  initialLead: number;
  movesPrefix: Array<[StoneColor, string]>;
  blackStones: string[];
  whiteStones: string[];
}

export interface UserSettings {
  lang: Lang;
  difficultyOffset: number; // -2 to +2
  confirmModeMobile: boolean;
  confirmModeTablet: boolean;
  soundEnabled: boolean;
  showCoords: boolean;
  liteMode: boolean;
}

export interface SrsCard {
  problemId: string;
  intervalDays: number;
  ease: number;
  dueDate: string; // YYYY-MM-DD
  lapses: number;
  reps: number;
  lastResult: 'pass' | 'fail';
  updatedAt: string;
}

export interface TurningPoint {
  moveNum: number;
  color: StoneColor;
  played: string;
  bestMove: string;
  scoreSwing: number;
  variation: string[];
  note: BilingualText;
}

export interface MatchRecord {
  id: string;
  date: string;
  mode: 'full' | 'dropin';
  scenarioId?: string;
  playerColor: StoneColor;
  komi: number;
  targetHumanSL: string;
  result: string;
  moveCount: number;
  sgf: string;
  top3TurningPoints: TurningPoint[];
  syncStatus: 'synced' | 'queued' | 'local';
  updatedAt: string;
}

export interface SyncState {
  version: number;
  updatedAt: string;
  settings: UserSettings;
  streak: {
    current: number;
    longest: number;
    lastCompletedDate: string | null;
    history: string[];
  };
  completedDailies: Record<string, { completedAt: string; stagesDone: number[]; scorePct: number }>;
}
