import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { PNG } from 'pngjs';
import type { TrackedGame } from '../../src/shared/contracts';
import { GameTracker } from '../../src/vision/game-tracker';
import { inferMoveHighlights, turnAfterHighlights } from '../../src/vision/orientation';

export interface BoardRecord {
  file: string;
  videoTime: number;
  firstSeen: number;
  probabilities: number[];
  orientation: boolean;
  turn?: 'w' | 'b' | null;
}

type Current = {gameId: string; ply: number} | null;
export interface ReplayPosition {
  videoTime: number;
  accepted: boolean;
  current: Current;
  fen: string | null;
}

export function loadRecords(path: string | URL): BoardRecord[] {
  const bytes = readFileSync(path);
  const content = bytes[0] === 0x1f && bytes[1] === 0x8b ? gunzipSync(bytes) : bytes;
  return content.toString('utf8').trim().split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
}

export function replayRecords(records: BoardRecord[], directory?: string, tracker = new GameTracker()):
    { games: TrackedGame[]; positions: ReplayPosition[] } {
  const positions: ReplayPosition[] = [];
  let previousTime = -Infinity;
  for (const record of records) {
    if (record.videoTime < previousTime) tracker.seek();
    previousTime = record.videoTime;
    const probabilities = Float32Array.from(record.probabilities);
    const crop = directory && join(directory, record.file);
    let hint = record.turn ?? undefined;
    let highlights: ReturnType<typeof inferMoveHighlights> = [];
    if (crop && existsSync(crop)) {
      const { width, height, data } = PNG.sync.read(readFileSync(crop));
      highlights = inferMoveHighlights({ width, height, data: Uint8ClampedArray.from(data), colorSpace: 'srgb' }, probabilities);
      hint = turnAfterHighlights(highlights);
    }
    const accepted = tracker.read(probabilities, Math.max(record.firstSeen, record.videoTime - 0.6), record.orientation, hint, { highlights });
    const game = tracker.game;
    const current = tracker.current;
    const fen = game && current ? game.moves[current.ply - 1]?.fenAfter ?? game.startFen : null;
    positions.push({ videoTime: record.videoTime, accepted, current, fen });
  }
  return { games: tracker.games, positions };
}

export function positionKey(fen: string | null | undefined): string | null {
  return fen?.split(' ').slice(0, 2).join(' ') ?? null;
}

export interface EvidencedMove {
  uci: string;
  before: string;
  after: string;
}

export interface MoveEvidence {
  source: string;
  openingPliesBeforeRecording: number;
  moves: EvidencedMove[];
  lines: { parentPly: number; moves: EvidencedMove[] }[];
}

export function auditMoves(games: TrackedGame[], evidence: MoveEvidence) {
  const edges = (moves: EvidencedMove[]) => moves.map(move =>
    JSON.stringify([positionKey(move.before), move.uci, positionKey(move.after)]));
  const truth = evidence.moves.slice(evidence.openingPliesBeforeRecording);
  for (const line of [...evidence.lines].sort((a, b) => b.parentPly - a.parentPly)) {
    truth.splice(line.parentPly - evidence.openingPliesBeforeRecording, 0, ...line.moves);
  }
  const knownEdges = new Set(edges(truth));
  const observed = games.flatMap(game => game.moves.map((move, i) => ({
    ...move, before: game.moves[i - 1]?.fenAfter ?? game.startFen, after: move.fenAfter,
  }))).sort((a, b) => a.videoTime - b.videoTime);

  // The move list can confirm a real move even when the tracker carried an
  // unrelated wrong square. Count those position errors separately.
  const key = (move: EvidencedMove) => `${move.before.split(' ')[1]}:${move.uci}`;
  const expected = truth.map(key);
  let length = new Uint16Array(expected.length + 1);
  for (const move of observed.map(key)) {
    const next = new Uint16Array(expected.length + 1);
    for (let i = 0; i < expected.length; i++) {
      next[i + 1] = move === expected[i] ? length[i] + 1 : Math.max(next[i], length[i + 1]);
    }
    length = next;
  }
  return {
    movesNotPlayed: observed.length - length[expected.length],
    unsupportedPositionEdges: edges(observed).filter(edge => !knownEdges.has(edge)).length,
  };
}
