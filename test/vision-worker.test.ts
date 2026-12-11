import { Chess, DEFAULT_POSITION } from 'chess.js';
import { afterEach, expect, it, vi } from 'vitest';
import { PIECE_CLASSES, type PieceCode } from '../src/shared/contracts';
import type { FrameContext, FrameSample, WorkerSnapshot } from '../src/vision/frame-messages';

const rect = { x: 0, y: 0, width: 256, height: 256 };
const squares = Array.from({ length: 64 }, (_, square) => square);
const mocks = vi.hoisted(() => ({ classify: vi.fn(), gate: vi.fn(), load: vi.fn(), visible: true }));

vi.mock('../src/vision/board-finder', () => ({
  BoardFinder: class {
    rect: typeof rect | null = null;
    reset() { this.rect = null; }
    search() { this.rect = mocks.visible ? rect : null; return mocks.visible; }
    check() { this.rect = mocks.visible ? rect : null; return mocks.visible; }
    localRect() { return this.rect; }
  },
}));

vi.mock('../src/vision/change-gate', () => ({
  ChangeGate: class {
    sample = mocks.gate;
    reset() {}
    accept() {}
  },
}));

vi.mock('../src/vision/classifier', () => ({
  OnnxSquareClassifier: { load: mocks.load },
}));

function probabilities(fen: string, flipped: boolean): Float32Array {
  const tiles = fen.split(' ')[0].replace(/[1-8]/g, count => '.'.repeat(Number(count))).replaceAll('/', '');
  const result = new Float32Array(64 * PIECE_CLASSES.length);
  for (const [i, tile] of [...tiles].entries()) {
    const square = flipped ? 63 - i : i;
    const piece = PIECE_CLASSES.indexOf(tile === '.' ? null : tile as PieceCode);
    result[square * PIECE_CLASSES.length + piece] = 1;
  }
  return result;
}

async function setup() {
  mocks.load.mockResolvedValue({ classify: mocks.classify });
  vi.resetModules();
  const snapshots: WorkerSnapshot[] = [];
  let done: (() => void) | undefined;
  const worker = {
    onmessage: (_: { data: FrameSample | { type: 'context'; context: FrameContext } }) => {},
    postMessage(data: { type: string; message: WorkerSnapshot }) {
      if (data.type === 'snapshot') snapshots.push(structuredClone(data.message));
      if (data.type === 'done') done?.();
    },
  };
  vi.stubGlobal('self', worker);
  vi.stubGlobal('OffscreenCanvas', class {
    width = 256;
    height = 256;
    getContext() {
      return {
        drawImage() {},
        getImageData: () => ({ width: 256, height: 256, data: new Uint8ClampedArray(256 * 256 * 4) }),
      };
    }
  });
  await import('../src/vision/vision-worker');
  let epoch = 0;
  let sequence = 0;

  const context = (videoTime: number, reset: FrameContext['reset']) => {
    worker.onmessage({ data: {
      type: 'context', context: { epoch: ++epoch, videoId: 'video', videoTime, playback: 'active', reset },
    } });
  };
  const sample = async (time: number, fen: string, flipped = false, classify = true, mode: 'search' | 'crop' = 'crop', visible = true, movingSquares: number[] = [], firstSeen = time) => {
    mocks.visible = visible;
    mocks.classify.mockResolvedValue(probabilities(fen, flipped));
    mocks.gate.mockReturnValue({ classify, tryMove: false, moving: !classify, firstSeen, squares, movingSquares });
    await new Promise<void>(resolve => {
      done = resolve;
      worker.onmessage({ data: {
        type: 'cbv:bitmap', image: { width: 256, height: 256, close() {} } as unknown as ImageBitmap,
        token: '', mode, captureRect: rect, sequence: ++sequence, epoch, videoTime: time,
        sentAt: performance.timeOrigin + performance.now(),
      } });
    });
    return snapshots.at(-1)!.snapshot;
  };
  context(0, 'geometry');
  return { context, sample };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it('starts tracking the exact opening on the first verified crop', async () => {
  const { sample } = await setup();
  await sample(0, DEFAULT_POSITION, false, false, 'search');
  const firstCrop = await sample(0.13, DEFAULT_POSITION, false, false);
  expect(firstCrop.games[0]?.startFen).toBe(DEFAULT_POSITION);
  expect(firstCrop.current).toEqual({ gameId: '1', ply: 0 });
});

it('records a new game after automatic reorientation during playback', async () => {
  const { sample } = await setup();
  const board = new Chess();
  await sample(0, board.fen());
  await sample(1, board.move('e4').after);
  await sample(2, board.move('e5').after);

  await sample(8, DEFAULT_POSITION, true, false, 'search');
  await sample(8.13, DEFAULT_POSITION, true);
  const reopened = await sample(8.26, DEFAULT_POSITION, true);
  expect(reopened.current).toEqual({ gameId: '2', ply: 0 });
  expect(reopened.games.map(game => game.flipped)).toEqual([false, true]);
  expect(reopened.games[1].startFen).toBe(DEFAULT_POSITION);
});

it('restores a known opening after an explicit seek to a flipped view', async () => {
  const { context, sample } = await setup();
  const board = new Chess();
  await sample(0, board.fen());
  await sample(1, board.move('e4').after);
  await sample(2, board.move('e5').after);

  context(0, 'seek');
  await sample(0, DEFAULT_POSITION, true, false, 'search');
  const restored = await sample(0.13, DEFAULT_POSITION, true);
  expect(restored.current).toEqual({ gameId: '1', ply: 0 });
  expect(restored.games).toHaveLength(1);
  expect(restored.games[0].moves).toHaveLength(2);
});

it('retries a colour-ambiguous starting board before declaring tracking unavailable', async () => {
  const { sample } = await setup();
  const original = probabilities(DEFAULT_POSITION, true);
  const queen = 60 * PIECE_CLASSES.length;
  original[queen + PIECE_CLASSES.indexOf('q')] = 0.32;
  original[queen + PIECE_CLASSES.indexOf('Q')] = 0.64;
  mocks.classify.mockResolvedValueOnce(original);
  const firstCrop = await sample(0.13, DEFAULT_POSITION, true, false);
  expect(mocks.classify).toHaveBeenCalledTimes(2);
  expect(firstCrop.games[0]).toMatchObject({ startFen: DEFAULT_POSITION, flipped: true });
  expect(firstCrop.current).toEqual({ gameId: '1', ply: 0 });
});

it.each([true, false])('opens the flipped game after the boardless break, initial board sampled: %s', async initial => {
  const { sample } = await setup();
  const first = new Chess();
  await sample(0, first.fen());
  await sample(3.7, first.move('e4').after);
  await sample(5.2, first.move('e6').after);
  await sample(6.6, first.move('d4').after);
  await sample(15.1, first.fen(), false, false, 'search', false);
  await sample(24.7, first.fen(), false, false, 'search', false);

  const second = new Chess();
  await sample(25.1, second.fen(), true, false, 'search');
  if (initial) await sample(25.2, second.fen(), true, false);
  await sample(26.9, second.move('e4').after, true, false);
  const resumed = await sample(27.1, second.fen(), true);
  expect(resumed.current).toEqual({ gameId: '2', ply: 1 });
  expect(resumed.games[0].flipped).toBe(false);
  expect(resumed.games[1]).toMatchObject({
    startVideoTime: 25.1, startFen: DEFAULT_POSITION, flipped: true,
    moves: [{ uci: 'e2e4' }],
  });
  const reply = await sample(30, second.move('c6').after, true);
  expect(reply.current).toEqual({ gameId: '2', ply: 2 });
});

it('waits for a settled reading instead of recording a pawn crossing e3 after a cut', async () => {
  const { sample } = await setup();
  const first = new Chess();
  await sample(0, first.fen());
  await sample(3.7, first.move('e4').after);
  await sample(5.2, first.move('e6').after);
  await sample(6.6, first.move('d4').after);
  await sample(15.1, first.fen(), false, false, 'search', false);
  await sample(24.7, first.fen(), false, false, 'search', false);

  const crossing = new Chess().move('e3').after;
  await sample(25.1, DEFAULT_POSITION, true, false, 'search');
  const animated = await sample(26.6, crossing, true, false);
  expect(animated.current).toEqual({ gameId: '1', ply: 3 });

  const moved = new Chess().move('e4').after;
  const settled = await sample(26.9, moved, true);
  expect(settled.current).toEqual({ gameId: '2', ply: 1 });
  expect(settled.games[1].moves.map(move => move.uci)).toEqual(['e2e4']);
});

// Reported on real YouTube (11 Dec 2026): a speedrun video plays game 1 from Black's side and
// game 2 from White's side on the same board, with no cut. Game 2 was read mirrored.
it('re-reads orientation when the next game starts from the other side on the same board', async () => {
  const { sample } = await setup();
  const board = new Chess();
  await sample(0, board.fen(), true);
  await sample(1, board.move('e4').after, true);
  await sample(2, board.move('d6').after, true);

  await sample(20, DEFAULT_POSITION, false);
  const next = await sample(20.13, DEFAULT_POSITION, false);
  expect(next.games.at(-1)).toMatchObject({ startFen: DEFAULT_POSITION, flipped: false });
  expect(next.current?.gameId).toBe(next.games.at(-1)!.id);
});

it('corrects a mirrored mid-game reading from where the pawns stand', async () => {
  const { sample } = await setup();
  const board = new Chess();
  await sample(0, board.fen(), true);
  await sample(1, board.move('e4').after, true);
  await sample(2, board.move('d6').after, true);

  const other = new Chess();
  for (const move of ['e4', 'e5', 'Nf3', 'Nc6', 'Nc3', 'f5', 'd4', 'd6']) other.move(move);
  await sample(30, other.fen(), false);
  const read = await sample(30.13, other.fen(), false);
  const game = read.games.find(g => g.id === read.current?.gameId)!;
  expect(game.flipped).toBe(false);
  expect(game.startFen.split(' ')[0]).toBe(other.fen().split(' ')[0]);
});

it('starts classifier loading before a board is found', async () => {
  const { sample } = await setup();
  expect(mocks.load).toHaveBeenCalledTimes(1);
  await sample(0, DEFAULT_POSITION, false, false, 'search', false);
  expect(mocks.load).toHaveBeenCalledTimes(1);
});

it('uses the search frame for stability and publishes a settled midgame crop with a provisional turn', async () => {
  const { sample } = await setup();
  const board = new Chess();
  for (const move of ['e4', 'c5', 'Nf3', 'd6', 'd4', 'cxd4', 'Nxd4', 'Nf6']) board.move(move);
  await sample(2, board.fen(), false, false, 'search');
  expect(mocks.gate).toHaveBeenCalledTimes(1);
  const position = await sample(2.13, board.fen());
  expect(position.games[0]).toMatchObject({ startTurnKnown: false, moves: [] });
  expect(position.games[0].startFen.split(' ').slice(0, 4)).toEqual(board.fen().split(' ').slice(0, 4));
  expect(position.current?.ply).toBe(0);
});

it('ignores a moving opening crop and starts at the legal move once it settles', async () => {
  const { sample } = await setup();
  const board = new Chess();
  await sample(2, board.fen(), false, false, 'search');
  const moving = await sample(2.08, board.fen(), false, false, 'crop', true, [44, 52]);
  expect(moving.current).toBeNull();
  const crossing = await sample(2.13, board.move('e3').after, false, false, 'crop', true, [44, 52]);
  expect(crossing.current).toBeNull();

  const settled = await sample(2.26, new Chess().move('e4').after, false, true, 'crop', true, [], 2);
  expect(settled.games[0].moves).toEqual([expect.objectContaining({ san: 'e4', videoTime: 2.26 })]);
});
