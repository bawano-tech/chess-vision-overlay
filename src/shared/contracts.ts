/**
 * Shared message contracts for Chess Board Vision.
 *
 *   YouTube tab                      Extension pages
 *   ───────────                      ───────────────
 *   content script  ──frames──▶  vision frame (hidden extension iframe in the tab)
 *        ▲                              │  board finding, piece recognition, game tracking
 *        │ video commands               ▼
 *        └──────────────────────  side panel  (board, evaluation, move list)
 *
 * The background worker routes positions to the offscreen engine and sends
 * analysis to the side panel and video overlay.
 *
 * Every stream builds against these types. Change them only through the orchestrator,
 * because the vision stream and the panel stream are built in parallel.
 */

/** Piece codes in FEN letters. `null` means the square is empty. */
export type PieceCode = 'P' | 'N' | 'B' | 'R' | 'Q' | 'K' | 'p' | 'n' | 'b' | 'r' | 'q' | 'k';

/** Class order used by every piece classifier: index 0 is empty. */
export const PIECE_CLASSES: readonly (PieceCode | null)[] = [
  null, 'P', 'N', 'B', 'R', 'Q', 'K', 'p', 'n', 'b', 'r', 'q', 'k',
] as const;

/** A rectangle in video pixels (the video's intrinsic size, not CSS pixels). */
export interface VideoRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** One move the tracker accepted from the video. */
export interface TrackedMove {
  /** Long algebraic, e.g. "e2e4", "e7e8q". */
  uci: string;
  san: string;
  /** Full FEN after the move. */
  fenAfter: string;
  /** Video time in seconds when the move first appeared on screen. */
  videoTime: number;
}

/** One game seen in the video. A video can contain many. */
export interface TrackedGame {
  id: string;
  /** Full FEN of the first position seen (not always the standard start). */
  startFen: string;
  /** False when the start FEN's side is provisional and can still be revised. */
  startTurnKnown?: boolean;
  startVideoTime: number;
  moves: TrackedMove[];
  /** True when the board is shown from Black's side in the video. */
  flipped: boolean;
  /**
   * Set when this "game" is an analysis line played on screen from a position of an
   * earlier game (commentators trying moves, then going back). The line starts after
   * `ply` of game `gameId`. The panel shows it as a side line, not a new game.
   */
  parent?: { gameId: string; ply: number };
}

export type VisionState =
  | 'live' // live streams are excluded from analysis
  | 'idle' // no video, or the user turned tracking off
  | 'searching' // looking for a board in the frame
  | 'tracking' // board found, following the game
  | 'uncertain' // board found, but the last reading did not match any legal move yet
  | 'ad' // a YouTube ad is playing
  | 'paused'; // video paused; tracking holds the last position

export interface VisionPerf {
  /** Samples processed per second over the last 5 seconds. */
  samplesPerSecond: number;
  /** Median time spent on the YouTube page's main thread per sample, in ms. */
  pageMsPerSample: number;
  /** Median time to find/check the board per sample, in ms. */
  boardMs: number;
  /** Median time to classify the 64 squares, in ms. */
  classifyMs: number;
  /** Median delay from a change appearing on screen to the panel update, in ms. */
  latencyMs: number;
}

/** Vision frame → side panel. Sent on every change, and at most twice a second otherwise. */
export interface VisionSnapshot {
  type: 'cbv:vision-snapshot';
  tabId: number;
  videoId: string;
  state: VisionState;
  boardRect: VideoRect | null;
  /** All games seen in this video so far, oldest first. */
  games: TrackedGame[];
  /** The game and ply currently on screen. ply 0 is the start position. */
  current: { gameId: string; ply: number } | null;
  /** Current video time in seconds. */
  videoTime: number;
  perf: VisionPerf;
}

/** Side panel → content script (relayed by the background worker). */
export type VideoCommand =
  | { type: 'cbv:seek'; tabId: number; videoTime: number }
  | { type: 'cbv:play'; tabId: number }
  | { type: 'cbv:pause'; tabId: number }
  | { type: 'cbv:set-tracking'; tabId: number; enabled: boolean }
  | { type: 'cbv:force-flip'; tabId: number; flipped: boolean | null }
  | { type: 'cbv:rescan'; tabId: number };

/** Side panel → vision frame: ask for the latest snapshot (e.g. when the panel opens). */
export interface SnapshotRequest {
  type: 'cbv:request-snapshot';
  tabId: number;
}

export type ExtensionMessage = VisionSnapshot | VideoCommand | SnapshotRequest | EngineResult | VideoAnalysis;

export interface EngineTarget {
  tabId: number;
  videoId: string;
  fen: string;
  exploring: boolean;
  terminal: boolean;
}

export interface EngineJob {
  channel: string;
  id: string;
  fen: string | null;
  threads: number;
  hash: number;
  lines: number;
  background: boolean;
}

export type EngineResult = {
  type: 'cbv:engine-result';
  channel: string;
  id: string;
} & (
  | { lines: import('../engine/uci').EngineInfo[] }
  | { status: import('../engine/stockfish-worker').EngineStatus }
  | { metric: 'first-engine-info' | 'engine-restart'; ms: number }
);

export interface LinePreview {
  rank: number;
  moves: string[];
}

export type PanelEngineMessage =
  | { type: 'cbv:engine-target'; target: EngineTarget | null }
  | { type: 'cbv:line-preview'; fen: string; preview?: LinePreview };

export interface VideoAnalysis {
  type: 'cbv:video-analysis';
  videoId: string;
  position: { state: VisionState; rect: VideoRect | null; fen: string; flipped: boolean } | null;
  exploring: boolean;
  enabled: boolean;
  arrowCount: number;
  evalBar: boolean;
  result?: { fen: string; moves: Pick<import('../engine/uci').EngineInfo, 'multipv' | 'pv'>[]; whiteShare: number };
  preview?: LinePreview;
}
