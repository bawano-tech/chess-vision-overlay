import { Chess } from 'chess.js';
import { describe, expect, it } from 'vitest';
import { PIECE_CLASSES, type PieceCode } from '../src/shared/contracts';
import { GameTracker } from '../src/vision/game-tracker';

const PGN = '1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Re1 b5 7. Bb3 d6 8. c3 O-O 9. h3 Nb8 10. d4 Nbd7';
const game = new Chess();
game.loadPgn(PGN);
const moves = game.history({ verbose: true });

export function reading(fen: string, flipped = false, seed = 0): Float32Array {
  const tiles = [...fen.split(' ')[0]].flatMap((piece) => {
    if (piece === '/') return [];
    return /[1-8]/.test(piece) ? Array<null>(Number(piece)).fill(null) : [piece as PieceCode];
  });
  const result = new Float32Array(64 * 13).fill(0.001);
  tiles.forEach((piece, i) => {
    const row = (flipped ? 63 - i : i) * 13;
    const correct = PIECE_CLASSES.indexOf(piece);
    seed = seed ? (Math.imul(seed, 1664525) + 1013904223) >>> 0 : 0;
    const error = seed > 0 && seed / 2 ** 32 < 0.02;
    result[row + correct] = error ? 0.29 : 0.988;
    if (error) result[row + (correct + 1 + (seed % 12)) % 13] = 0.699;
  });
  return result;
}

describe('game tracker', () => {
  it.each([false, true])('records legal PGN moves and first-seen times, flipped %s', (flipped) => {
    const tracker = new GameTracker();
    tracker.read(reading(moves[0].before, flipped), 0, flipped);
    moves.forEach((move, i) => {
      expect(tracker.read(reading(move.after, flipped), i + 1, flipped)).toBe(true);
      expect(tracker.games[0].moves[i]).toMatchObject({ san: move.san, fenAfter: move.after, videoTime: i + 1 });
    });
  });

  it('handles 2% random top-class errors over 50 runs', () => {
    let correct = 0;
    const timings: number[] = [];
    for (let seed = 1; seed <= 50; seed++) {
      const tracker = new GameTracker();
      tracker.read(reading(moves[0].before), 0);
      moves.forEach((move, i) => {
        const probabilities = reading(move.after, false, seed * 31 + i);
        const start = performance.now();
        tracker.read(probabilities, i + 1);
        timings.push(performance.now() - start);
        correct += Number(tracker.games[0]?.moves[tracker.current!.ply - 1]?.fenAfter === move.after);
      });
    }
    timings.sort((a, b) => a - b);
    console.info(`Noisy PGN: ${correct}/${50 * moves.length}. Tracker median ${timings[timings.length >> 1].toFixed(3)} ms`);
    expect(correct / (50 * moves.length)).toBeGreaterThanOrEqual(0.995);
  });

  it('records both moves when a sample is missed', () => {
    const tracker = new GameTracker();
    tracker.read(reading(moves[0].before), 0);
    expect(tracker.read(reading(moves[1].after), 2)).toBe(true);
    expect(tracker.games[0].moves.map(({ san, videoTime }) => [san, videoTime])).toEqual([['e4', 2], ['e5', 2]]);
  });

  it.each([
    ['4k3/P7/8/8/8/8/8/4K3 w - - 0 1', 'a8=N'],
    ['4k3/3p4/8/4P3/8/8/8/4K3 b - - 0 1', 'd5', 'exd6'],
    ['r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1', 'O-O-O', 'O-O'],
  ])('tracks special moves from %s', (fen, ...line) => {
    const tracker = new GameTracker();
    const board = new Chess(fen);
    tracker.read(reading(board.fen()), 0);
    line.forEach((san, i) => {
      board.move(san);
      expect(tracker.read(reading(board.fen()), i + 1)).toBe(true);
      expect(tracker.games[0].moves[i].san).toBe(san);
    });
  });

  it('seeks backward and forward in known history without duplicating moves', () => {
    const tracker = new GameTracker();
    tracker.read(reading(moves[0].before), 0);
    moves.forEach((move, i) => tracker.read(reading(move.after), i + 1));
    tracker.seek();
    tracker.read(reading(moves[2].after), 3);
    expect(tracker.current?.ply).toBe(3);
    tracker.seek();
    tracker.read(reading(moves[10].after), 11);
    expect(tracker.current?.ply).toBe(11);
    expect(tracker.games[0].moves).toHaveLength(moves.length);
  });

  it('holds the accepted position through an obstruction and confirms a jump before starting a game', () => {
    const tracker = new GameTracker();
    tracker.read(reading(moves[0].before), 0);
    expect(tracker.read(new Float32Array(64 * 13).fill(1 / 13), 1)).toBe(false);
    expect(tracker.current?.ply).toBe(0);
    expect(tracker.read(reading(moves[17].after), 8)).toBe(false);
    expect(tracker.read(reading(moves[17].after), 8.2)).toBe(true);
    expect(tracker.games).toHaveLength(2);
    expect(tracker.games[1].startVideoTime).toBe(8);
  });

  it('revises the initial turn when Black moves first', () => {
    const tracker = new GameTracker();
    tracker.read(reading(moves[8].after), 10);
    expect(tracker.read(reading(moves[9].after), 11)).toBe(true);
    expect(tracker.games[0].startFen.split(' ')[1]).toBe('b');
    expect(tracker.games[0].moves[0].san).toBe(moves[9].san);
  });
});

it('starts a new game when a short opening cuts back to the standard position', () => {
  const tracker = new GameTracker();
  tracker.read(reading(moves[0].before), 0);
  tracker.read(reading(moves[0].after), 1);
  tracker.read(reading(moves[1].after), 2);
  expect(tracker.read(reading(moves[0].before), 20)).toBe(false);
  expect(tracker.read(reading(moves[0].before), 20.125)).toBe(true);
  expect(tracker.current).toEqual({ gameId: '2', ply: 0 });
  expect(tracker.games[1].startVideoTime).toBe(20);
});

it('reports uncertainty when a piece disappears without a readable destination', () => {
  const tracker = new GameTracker();
  tracker.read(reading(moves[0].before), 0);
  expect(tracker.read(reading('rnbqkbnr/pppppppp/8/8/8/8/PPPP1PPP/RNBQKBNR'), 1)).toBe(false);
  expect(tracker.current?.ply).toBe(0);
  expect(tracker.read(reading(moves[0].after), 1.125)).toBe(true);
  expect(tracker.current?.ply).toBe(1);
});

it.each([false, true])('recovers a unique six-ply opening, flipped %s', flipped => {
  const tracker = new GameTracker();
  const board = new Chess();
  const opening = ['e4', 'a5', 'e5', 'a4', 'e6', 'a3'];
  for (const move of opening) board.move(move);

  expect(tracker.read(reading(board.fen(), flipped), 2, flipped, undefined, { firstBoardTime: 1.8 })).toBe(true);
  expect(tracker.game?.startFen).toBe(moves[0].before);
  expect(tracker.game?.moves.map(move => move.san)).toEqual(opening);
  expect(tracker.current?.ply).toBe(6);
  expect(tracker.read(reading(board.move('exf7+').after, flipped), 3, flipped)).toBe(true);
  expect(tracker.game?.moves.at(-1)?.san).toBe('exf7+');
});

it('uses the last-move highlight to distinguish opening move orders', () => {
  const tracker = new GameTracker();
  const board = new Chess();
  for (const move of ['e4', 'e5', 'Nf3']) board.move(move);

  expect(tracker.read(reading(board.fen()), 2, false, 'b', {
    firstBoardTime: 1.8, highlights: [{ from: 62, to: 45, piece: 'N' }],
  })).toBe(true);
  expect(tracker.game?.moves.map(move => move.san)).toEqual(['e4', 'e5', 'Nf3']);
});

it('publishes the observed placement when opening move orders are ambiguous', () => {
  const tracker = new GameTracker();
  const board = new Chess();
  for (const move of ['e4', 'e5', 'Nf3']) board.move(move);

  expect(tracker.read(reading(board.fen()), 2, false, undefined, { firstBoardTime: 1.8 })).toBe(true);
  expect(tracker.game).toMatchObject({ startTurnKnown: false, moves: [] });
  expect(tracker.game?.startFen.split(' ')[0]).toBe(board.fen().split(' ')[0]);
});

it('rejects a material count that would require promoting a pawn still on the board', () => {
  const tracker = new GameTracker();
  const impossible = 'rnb1kbnr/pppppppp/3q4/8/8/2Q5/PPPPPPPP/R1BQKBNR w KQkq - 0 1';
  expect(tracker.read(reading(impossible), 2)).toBe(false);
  expect(tracker.current).toBeNull();
});

it('restores a known multi-ply position after a boardless gap and flip', () => {
  const tracker = new GameTracker();
  const board = new Chess();
  tracker.read(reading(board.fen()), 0);
  ['e4', 'e5', 'Nf3', 'Nc6'].forEach((move, i) => tracker.read(reading(board.move(move).after), i + 1));
  board.undo();

  expect(tracker.read(reading(board.fen(), true), 10, true, 'b', {
    openingBoundary: 10, highlights: [{ from: 1, to: 18, piece: 'N' }],
  })).toBe(true);
  expect(tracker.current).toEqual({ gameId: '1', ply: 3 });
  expect(tracker.games).toHaveLength(1);
});
