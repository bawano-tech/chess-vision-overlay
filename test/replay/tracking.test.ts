import { Chess } from 'chess.js';
import { expect, it } from 'vitest';
import { PIECE_CLASSES } from '../../src/shared/contracts';
import { GameTracker } from '../../src/vision/game-tracker';
import { loadRecords, replayRecords } from './replay';

function probabilitiesFor(fen: string): Float32Array {
  const tiles = fen.split(' ')[0].replaceAll('/', '').replace(/[1-8]/g, count => '.'.repeat(Number(count)));
  return Float32Array.from(tiles.split('').flatMap(tile =>
    PIECE_CLASSES.map(piece => (piece ?? '.') === tile ? 0.988 : 0.001)));
}

function read(tracker: GameTracker, fen: string, time: number, hint?: 'w' | 'b'): boolean {
  return tracker.read(probabilitiesFor(fen), time, false, hint);
}

it('restores a position outside the time window and attaches the played side line', () => {
  const board = new Chess();
  const tracker = new GameTracker();
  read(tracker, board.fen(), 0);
  const e4 = board.move('e4').after;
  read(tracker, e4, 1);
  read(tracker, board.move('e5').after, 2);
  const mainTip = board.move('Nf3').after;
  read(tracker, mainTip, 3);

  expect(read(tracker, e4, 20)).toBe(true);
  expect(tracker.current).toEqual({ gameId: '1', ply: 1 });
  board.load(e4);
  read(tracker, board.move('c5').after, 21);
  expect(tracker.games[1]).toMatchObject({ parent: { gameId: '1', ply: 1 }, moves: [{ san: 'c5' }] });
  expect(read(tracker, mainTip, 40)).toBe(true);
  expect(tracker.current).toEqual({ gameId: '1', ply: 3 });
});

it('does not fill unexplained changes with a move to an unobserved square', () => {
  const tracker = new GameTracker();
  read(tracker, '3qk3/8/8/7r/3Q4/8/P7/4K2R w - - 0 1', 0);
  // Rxh5 alone cannot explain the disappearance of the a2 pawn.
  expect(read(tracker, '3qk3/8/8/7R/3Q4/8/8/4K3 b - - 0 1', 1)).toBe(false);
  expect(tracker.games[0].moves).toHaveLength(0);
});

it('preserves both turns when an unrelated missed pair cannot resolve move order', () => {
  const tracker = new GameTracker();
  read(tracker, '4k3/p7/8/8/8/8/7P/4K3 w - - 0 1', 0);
  expect(read(tracker, '4k3/8/p7/8/8/7P/8/4K3 w - - 0 1', 1)).toBe(false);
  expect(tracker.games[0].moves).toHaveLength(0);
  expect(read(tracker, '4k3/8/p7/8/8/7P/8/4K3 w - - 0 1', 2, 'w')).toBe(true);
  expect(tracker.games[0].moves.map(move => move.san)).toEqual(['h3', 'a6']);
});

it('does not invent queen moves in the first Rosen game', () => {
  const records = loadRecords(new URL('./fixtures/v2-opening.jsonl.gz', import.meta.url));
  const result = replayRecords(records);
  const allowed = ['Rxh5', 'Rxh5', 'Bxb7', 'Qxb7', 'Qxh5', 'Qg2'];
  let next = 0;
  const moves = result.games.flatMap(game => game.moves.map(move => move.san));
  for (const move of moves) {
    const index = allowed.indexOf(move, next);
    expect(index, move).toBeGreaterThanOrEqual(next);
    next = index + 1;
  }
  expect(moves).toContain('Rxh5');
  expect(moves).toContain('Qg2');
});

it('records both agadmator continuations under their known branch points', () => {
  const records = loadRecords(new URL('./fixtures/v3-branches.jsonl.gz', import.meta.url));
  const result = replayRecords(records);
  const [main, first, second] = result.games;
  expect(result.games).toHaveLength(3);
  expect(main.moves.slice(0, 3).map(move => move.san)).toEqual(['Nc6', 'd4', 'd6']);
  expect(first.parent).toEqual({ gameId: main.id, ply: 27 });
  expect(first.moves[0].san).toBe('Qe2');
  expect(second.parent).toEqual({ gameId: first.id, ply: 19 });
  expect(second.moves[0].san).toBe('Qxc8');
});

it('waits for the held queen to land while the previous move is still highlighted', () => {
  const tracker = new GameTracker();
  const board = new Chess('5b1r/1kp1pP2/p1np1nQ1/3P4/1p3N2/4B3/qPP2P2/1NKR4 b - - 0 1');
  read(tracker, board.fen(), 0, 'b');
  const played = board.move('Ne5');
  read(tracker, played.after, 1);
  const held = board.move('Qg2');
  expect(tracker.read(probabilitiesFor(held.after), 2, false, 'w', { highlights: [
    { from: 18, to: 28, piece: 'n' },
    { from: 22, to: 28, piece: 'n' },
  ] })).toBe(false);
  board.undo();
  expect(read(tracker, board.move('Qf5').after, 3)).toBe(true);
  expect(tracker.games[0].moves.map(move => move.san)).toEqual(['Ne5', 'Qf5']);
});

it('waits for changed squares to settle unless their highlight confirms the move', () => {
  const tracker = new GameTracker();
  const board = new Chess();
  read(tracker, board.fen(), 0);

  const intermediate = board.move('e3').after;
  expect(tracker.read(probabilitiesFor(intermediate), 1, false, undefined, {
    movingSquares: [44, 52], transitionOnly: true,
  })).toBe(false);
  board.undo();

  const landed = board.move('e4').after;
  expect(tracker.read(probabilitiesFor(landed), 1.125, false, 'b', {
    movingSquares: [36, 44], transitionOnly: true, highlights: [{ from: 52, to: 36, piece: 'P' }],
  })).toBe(true);
  expect(tracker.games[0].moves.map(move => move.san)).toEqual(['e4']);
});
