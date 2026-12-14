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
  // A full starting position cannot be a misreading, so no second look is needed.
  expect(tracker.read(reading(moves[0].before), 20)).toBe(true);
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

describe('tracker corrections', () => {
  it.each([false, true])('replaces a move misread mid-capture when the next reading contradicts it, flipped %s', (flipped) => {
    const real = new Chess();
    const line = ['e4', 'e5', 'd4', 'd5', 'dxe5', 'dxe4', 'Qxd8+', 'Kxd8', 'Nc3', 'Nc6'];
    const fens = [real.fen(), ...line.map(san => { real.move(san); return real.fen(); })];
    // Halfway through dxe4 the black pawn can sit over d4 while White's e4
    // pawn is still drawn: a legal-looking ...d4.
    const ghost = new Chess(fens[5]);
    ghost.move('d4');
    const tracker = new GameTracker();
    tracker.read(reading(fens[0], flipped), 0, flipped);
    for (let i = 1; i <= 5; i++) tracker.read(reading(fens[i], flipped), i, flipped);
    tracker.read(reading(ghost.fen(), flipped), 5, flipped);
    expect(tracker.read(reading(fens[6], flipped), 5.4, flipped)).toBe(true);
    for (let i = 7; i <= 10; i++) expect(tracker.read(reading(fens[i], flipped), i, flipped)).toBe(true);
    expect(tracker.games).toHaveLength(1);
    expect(tracker.games[0].moves.map(move => move.san)).toEqual(line);
    expect(tracker.current).toEqual({ gameId: '1', ply: 10 });
  });

  it('keeps a side line when the contradicting reading comes later', () => {
    const real = new Chess();
    const line = ['e4', 'e5', 'Nf3'];
    const fens = [real.fen(), ...line.map(san => { real.move(san); return real.fen(); })];
    const side = new Chess(fens[2]);
    side.move('Nc3');
    const tracker = new GameTracker();
    tracker.read(reading(fens[0]), 0);
    for (let i = 1; i <= 3; i++) tracker.read(reading(fens[i]), i);
    expect(tracker.read(reading(side.fen()), 6)).toBe(true);
    expect(tracker.games[0].moves.map(move => move.san)).toEqual(line);
    expect(tracker.games[1]).toMatchObject({ parent: { gameId: '1', ply: 2 } });
    expect(tracker.games[1].moves.map(move => move.san)).toEqual(['Nc3']);
  });

  it.each([false, true])('extends a game seen mid-way when the presenter steps back before it, flipped %s', (flipped) => {
    const fens = [moves[0].before, ...moves.map(move => move.after)];
    const tracker = new GameTracker();
    // First seen after 4...Nf6, played on to 5...Be7, then stepped back to 2. Nf3.
    tracker.read(reading(fens[8], flipped), 10, flipped);
    tracker.read(reading(fens[8], flipped), 10.3, flipped);
    tracker.read(reading(fens[9], flipped), 11, flipped);
    tracker.read(reading(fens[10], flipped), 12, flipped);
    expect(tracker.games[0].moves.map(move => move.san)).toEqual(['O-O', 'Be7']);
    for (const [step, ply] of [9, 8, 7, 6, 5, 4, 3].entries()) {
      // Each position stays on screen for more than one reading.
      tracker.read(reading(fens[ply], flipped), 13 + step, flipped);
      expect(tracker.read(reading(fens[ply], flipped), 13.3 + step, flipped)).toBe(true);
    }
    expect(tracker.current).toEqual({ gameId: '1', ply: 0 });
    // Played forward again: every position is now known.
    for (let ply = 4; ply <= 12; ply++) {
      expect(tracker.read(reading(fens[ply], flipped), 30 + ply, flipped)).toBe(true);
    }
    expect(tracker.games).toHaveLength(1);
    expect(tracker.games[0].startFen.split(' ').slice(0, 2)).toEqual(fens[3].split(' ').slice(0, 2));
    expect(tracker.games[0].moves.map(move => move.san)).toEqual(moves.slice(3, 12).map(move => move.san));
    expect(tracker.current).toEqual({ gameId: '1', ply: 9 });
  });

  it('extends a game backwards by two moves skipped in one step', () => {
    const fens = [moves[0].before, ...moves.map(move => move.after)];
    const tracker = new GameTracker();
    tracker.read(reading(fens[8]), 10);
    tracker.read(reading(fens[8]), 10.3);
    tracker.read(reading(fens[9]), 11);
    expect(tracker.read(reading(fens[6]), 12)).toBe(false);
    expect(tracker.read(reading(fens[6]), 12.3)).toBe(true);
    expect(tracker.games).toHaveLength(1);
    expect(tracker.games[0].moves.map(move => move.san)).toEqual(moves.slice(6, 9).map(move => move.san));
    expect(tracker.current).toEqual({ gameId: '1', ply: 0 });
  });

  it.each([false, true])('rejects a move that a different highlighted move contradicts, flipped %s', (flipped) => {
    const real = new Chess();
    const fens = [real.fen(), ...['e4', 'e5', 'd4', 'd5', 'dxe5'].map(san => { real.move(san); return real.fen(); })];
    const ghost = new Chess(fens[5]);
    ghost.move('d4');
    const tracker = new GameTracker();
    fens.forEach((fen, i) => tracker.read(reading(fen, flipped), i, flipped));
    const display = (index: number) => flipped ? 63 - index : index;
    // The board already marks d5-e4, the capture still in flight.
    expect(tracker.read(reading(ghost.fen(), flipped), 5.1, flipped, 'w', {
      highlights: [{ from: display(27), to: display(36), piece: 'p' }],
    })).toBe(false);
    expect(tracker.games[0].moves.map(move => move.san)).toEqual(['e4', 'e5', 'd4', 'd5', 'dxe5']);
  });

  it('replaces a move taken from a quick reading when the next settled reading comes later', () => {
    const real = new Chess();
    const line = ['e4', 'e5', 'd4', 'd5', 'dxe5', 'dxe4'];
    const fens = [real.fen(), ...line.map(san => { real.move(san); return real.fen(); })];
    const ghost = new Chess(fens[5]);
    ghost.move('d4');
    const tracker = new GameTracker();
    for (let i = 0; i <= 5; i++) tracker.read(reading(fens[i]), i);
    expect(tracker.read(reading(ghost.fen()), 5.1, false, undefined, { transitionOnly: true })).toBe(true);
    expect(tracker.read(reading(fens[6]), 7.5)).toBe(true);
    expect(tracker.games).toHaveLength(1);
    expect(tracker.games[0].moves.map(move => move.san)).toEqual(line);
  });

  it('prefers the line without en passant when two bursts reach the same position', () => {
    const real = new Chess();
    const line = ['d4', 'e5', 'dxe5', 'd6', 'exd6', 'Bxd6'];
    const fens = [real.fen(), ...line.map(san => { real.move(san); return real.fen(); })];
    const tracker = new GameTracker();
    for (let i = 0; i <= 3; i++) tracker.read(reading(fens[i]), i);
    // ...d5 exd6 (en passant) Bxd6 reaches the same board.
    expect(tracker.read(reading(fens[6]), 5, false, 'w', {
      highlights: [{ from: 5, to: 19, piece: 'b' }],
    })).toBe(true);
    expect(tracker.games[0].moves.map(move => move.san)).toEqual(line);
  });

  it('completes a marked burst from a moving frame before the video cuts away', () => {
    const real = new Chess();
    const line = ['d4', 'e5', 'dxe5', 'd6', 'exd6', 'Bxd6'];
    const fens = [real.fen(), ...line.map(san => { real.move(san); return real.fen(); })];
    const tracker = new GameTracker();
    for (let i = 0; i <= 3; i++) tracker.read(reading(fens[i]), i);
    // d6 is still flagged as moving, but the board marks f8-d6.
    expect(tracker.read(reading(fens[6]), 5, false, 'w', {
      transitionOnly: true, movingSquares: [19], highlights: [{ from: 5, to: 19, piece: 'b' }],
    })).toBe(true);
    expect(tracker.games[0].moves.map(move => move.san)).toEqual(line);
  });

  it('does not complete a burst from a moving frame without a matching mark', () => {
    const real = new Chess();
    const line = ['d4', 'e5', 'dxe5', 'd6', 'exd6', 'Bxd6'];
    const fens = [real.fen(), ...line.map(san => { real.move(san); return real.fen(); })];
    const tracker = new GameTracker();
    for (let i = 0; i <= 3; i++) tracker.read(reading(fens[i]), i);
    expect(tracker.read(reading(fens[6]), 5, false, 'w', {
      transitionOnly: true, movingSquares: [19], highlights: [{ from: 12, to: 28, piece: 'P' }],
    })).toBe(false);
    expect(tracker.games[0].moves).toHaveLength(3);
  });
});
