import { Chess } from 'chess.js';
import { expect, it } from 'vitest';
import { PIECE_CLASSES } from '../../src/shared/contracts';
import { GameTracker, type MoveHighlight } from '../../src/vision/game-tracker';

function reading(board: Chess, flipped: boolean): Float32Array {
  const pieces = board.board().flat().map(piece => piece?.color === 'w' ? piece.type.toUpperCase() : piece?.type ?? null);
  if (flipped) pieces.reverse();
  return Float32Array.from(pieces.flatMap(piece => PIECE_CLASSES.map(candidate => candidate === piece ? 0.988 : 0.001)));
}

function highlight(board: Chess, flipped: boolean): MoveHighlight {
  const last = board.history({ verbose: true }).at(-1)!;
  const index = (square: string) => {
    const normal = (8 - Number(square[1])) * 8 + square.charCodeAt(0) - 97;
    return flipped ? 63 - normal : normal;
  };
  const piece = board.get(last.to);
  return { from: index(last.from), to: index(last.to),
    piece: (piece.color === 'w' ? piece.type.toUpperCase() : piece.type) as MoveHighlight['piece'] };
}

function opening(moves: string[], flipped: boolean) {
  const tracker = new GameTracker();
  const board = new Chess();
  tracker.read(reading(board, flipped), 0, flipped);
  for (const [ply, move] of moves.entries()) {
    board.move(move);
    expect(tracker.read(reading(board, flipped), ply + 1, flipped)).toBe(true);
  }
  return { board, tracker };
}

// Opening scores from the CC0 games rendered by the standard bench.
it.each([
  { name: 'standard-16', prefix: ['e4', 'g6', 'Nf3'], burst: ['Bg7', 'c3', 'd6'], flipped: true },
  { name: 'standard-08', prefix: ['d4', 'Nc6', 'e3'], burst: ['d5', 'Bd3', 'Bf5'], flipped: true },
  { name: 'standard-20', prefix: ['g3', 'c5', 'Bg2'], burst: ['e6', 'd4', 'd5'], flipped: true },
  { name: 'standard-28', prefix: ['d4', 'd5', 'c4'], burst: ['dxc4', 'Nf3', 'Nf6'], flipped: true },
  { name: 'standard-29', prefix: ['e4', 'e6', 'd4'], burst: ['c5', 'Nf3', 'cxd4', 'Nxd4'], flipped: false },
])('keeps the game through the rapid $name sequence', ({ prefix, burst, flipped }) => {
  const { board, tracker } = opening(prefix, flipped);
  for (const move of burst) board.move(move);
  expect(tracker.read(reading(board, flipped), 4.6, flipped, board.turn(), {
    highlights: [highlight(board, flipped)],
  })).toBe(true);
  expect(tracker.games).toHaveLength(1);
  expect(tracker.games[0].moves.map(move => move.san)).toEqual([...prefix, ...burst]);
});

it('holds repeated ambiguous burst readings until the last move is visible', () => {
  const { board, tracker } = opening(['e4', 'g6', 'Nf3'], true);
  for (const move of ['Bg7', 'c3', 'd6']) board.move(move);
  for (const time of [4, 4.125, 4.25]) {
    expect(tracker.read(reading(board, true), time, true)).toBe(false);
    expect(tracker.current).toEqual({ gameId: '1', ply: 3 });
    expect(tracker.games).toHaveLength(1);
  }
  expect(tracker.read(reading(board, true), 4.375, true, 'w', { highlights: [highlight(board, true)] })).toBe(true);
  expect(tracker.games[0].moves.slice(3).map(move => move.san)).toEqual(['Bg7', 'c3', 'd6']);
});

it('does not fork when play continues past a burst whose order is still ambiguous', () => {
  const { board, tracker } = opening(['e4', 'g6', 'Nf3'], true);
  for (const move of ['Bg7', 'c3', 'd6']) board.move(move);
  tracker.read(reading(board, true), 4, true);
  for (const move of ['d4', 'Nf6']) board.move(move);
  for (const time of [5, 5.125]) {
    expect(tracker.read(reading(board, true), time, true, 'w', { highlights: [highlight(board, true)] })).toBe(false);
    expect(tracker.games).toHaveLength(1);
    expect(tracker.games[0].moves).toHaveLength(3);
  }
});

it('marks a mid-game turn provisional until the first observed move', () => {
  const { board } = opening(['e4'], false);
  const tracker = new GameTracker();
  tracker.read(reading(board, false), 0);
  expect(tracker.games[0].startTurnKnown).toBe(false);
  board.move('e5');
  expect(tracker.read(reading(board, false), 1)).toBe(true);
  expect(tracker.games[0].startTurnKnown).toBe(true);
  expect(tracker.games[0].startFen.split(' ')[1]).toBe('b');
});

it('recovers the standard-28 burst when a second knight refills the first source', () => {
  const board = new Chess('r1b2rk1/2p2ppp/Pn1qpn2/4N3/3P4/4P3/1P1NBPPP/R2Q1RK1 b - - 4 13');
  const tracker = new GameTracker();
  tracker.read(reading(board, true), 14, true, 'b');
  for (const [ply, move] of ['Nbd5', 'Ndc4', 'Qe7'].entries()) {
    board.move(move);
    expect(tracker.read(reading(board, true), 15 + ply, true)).toBe(true);
  }
  for (const move of ['Nc6', 'Qd7', 'N4e5']) board.move(move);
  expect(tracker.read(reading(board, true), 23.3, true, 'b', {
    highlights: [highlight(board, true)],
  })).toBe(true);
  expect(tracker.games).toHaveLength(1);
  expect(tracker.games[0].moves.slice(3).map(move => move.san)).toEqual(['Nc6', 'Qd7', 'N4e5']);
});

it('combines the moving knight observation and final queen highlight across four standard-28 plies', () => {
  const board = new Chess('r1b2rk1/2p2ppp/Pn1qpn2/4N3/3P4/4P3/1P1NBPPP/R2Q1RK1 b - - 4 13');
  const tracker = new GameTracker();
  tracker.read(reading(board, true), 14, true, 'b');
  for (const [ply, move] of ['Nbd5', 'Ndc4', 'Qe7'].entries()) {
    board.move(move);
    expect(tracker.read(reading(board, true), 15 + ply, true)).toBe(true);
  }

  board.move('Nc6');
  // The animation flag blocks an immediate update, but the next endpoint can
  // corroborate this exact intermediate position.
  expect(tracker.read(reading(board, true), 22.65, true, undefined, {
    transitionOnly: true, movingSquares: [35, 45],
  })).toBe(false);
  for (const move of ['Qd7', 'N4e5', 'Qd6']) board.move(move);
  // A direct ...Qd6 gives the same piece placement in three plies, but the
  // final pink highlight shows d7–d6 and confirms that Black moved last.
  expect(tracker.read(reading(board, true), 24.7, true, 'w', {
    highlights: [highlight(board, true)],
  })).toBe(true);

  board.move('Qa4');
  expect(tracker.read(reading(board, true), 27.1, true, 'b', {
    highlights: [highlight(board, true)],
  })).toBe(true);
  expect(tracker.games).toHaveLength(1);
  expect(tracker.games[0].moves.slice(3).map(move => move.san))
    .toEqual(['Nc6', 'Qd7', 'N4e5', 'Qd6', 'Qa4']);
  expect(tracker.games[0].moves[3].videoTime).toBe(22.65);
});
