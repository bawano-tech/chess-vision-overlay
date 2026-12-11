import { describe, expect, it } from 'vitest';
import type { VisionSnapshot } from '../../src/shared/contracts';
import { scoreVideo, summarizeVisionPerf, type Truth, type Observation } from './score';

const startFen = '8/8/8/8/8/1k6/8/K7 w - - 0 1';
const first = { uci: 'a1b1', san: 'Kb1', fenAfter: '8/8/8/8/8/1k6/8/1K6 b - - 1 1', time: 2 };
const second = { uci: 'b3c3', san: 'Kc3', fenAfter: '8/8/8/8/8/2k5/8/1K6 w - - 2 2', time: 4 };
const boardRect = { x: 0, y: 0, width: 400, height: 400 };
const game = { startFen, startTime: 0, flipped: true, boardRect, moves: [first, second] };
const truth: Truth = { duration: 8, games: [game], noBoard: [] };
const tracked = {
  id: 'a', startFen, flipped: true, startVideoTime: 0,
  moves: [first, second].map(move => ({ ...move, videoTime: move.time })),
};

function observation(time: number, games = [tracked], ply = games.at(-1)?.moves.length ?? 0): Observation {
  const snapshot: VisionSnapshot = {
    type: 'cbv:vision-snapshot', tabId: 1, videoId: 'fixture', state: 'tracking',
    games, boardRect, current: games.length ? { gameId: games.at(-1)!.id, ply } : null,
    videoTime: time, perf: { samplesPerSecond: 4, pageMsPerSample: 1, boardMs: 1, classifyMs: 1, latencyMs: 200 },
  };
  return { time, snapshot };
}

describe('video scoring', () => {
  it('uses first appearance rather than the move timestamp for latency', () => {
    const score = scoreVideo(truth, [
      observation(0, [{ ...tracked, moves: [] }]),
      observation(2.2, [{ ...tracked, moves: tracked.moves.slice(0, 1) }]),
      observation(4.4), observation(5),
    ]);
    expect(score).toMatchObject({ correct: 2, wrong: 0, missed: 0, extra: 0, wrongPositionSeconds: 0 });
    expect(score.latencyMs).toEqual({ p50: 300, p95: 400, max: 400 });
    expect(score.moves.map(move => move.latencyMs)).toEqual([200, 400]);
  });

  it('retains the first appearance when an earlier false move is removed', () => {
    const earlier = { ...tracked.moves[0], uci: 'a1a2', videoTime: 1 };
    const reported = tracked.moves.slice(0, 1);
    const score = scoreVideo(truth, [
      observation(2.2, [{ ...tracked, moves: [earlier, ...reported] }]),
      observation(2.6, [{ ...tracked, moves: reported }]),
    ]);
    expect(score.moves[0]).toMatchObject({ outcome: 'correct', firstSeen: 2.2, latencyMs: 200 });
  });

  it('scores missed, wrong and extra moves independently', () => {
    const moves = [
      { ...tracked.moves[0], uci: 'a1a2', fenAfter: startFen },
      { ...tracked.moves[1], uci: 'b1c1', videoTime: 7 },
    ];
    expect(scoreVideo(truth, [observation(7, [{ ...tracked, moves }])]))
      .toMatchObject({ correct: 0, wrong: 1, missed: 1, extra: 1 });
  });

  it('preserves correct alignment in a rapid sequence with an insertion', () => {
    const rapid = { ...truth, games: [{ ...game, moves: [first, { ...second, time: 2.3 }] }] };
    const moves = [tracked.moves[0], { ...tracked.moves[0], uci: 'a1a2', videoTime: 2.15 },
      { ...tracked.moves[1], videoTime: 2.3 }];
    expect(scoreVideo(rapid, [observation(2.5, [{ ...tracked, moves }])]))
      .toMatchObject({ correct: 2, wrong: 0, missed: 0, extra: 1 });
  });

  it('scores the settled position only while a board is visible and outside move grace', () => {
    const cut = { ...truth, noBoard: [{ startTime: 6, endTime: 8 }] };
    expect(scoreVideo(cut, [observation(0, [])]).wrongPositionSeconds).toBe(4);
    expect(scoreVideo(cut, [observation(0, [{ ...tracked, moves: [] }])]).wrongPositionSeconds).toBe(2);
  });

  it('measures a continuous mismatch through rapid move grace periods', () => {
    const rapid = { ...truth, duration: 4, games: [{ ...game, moves: [first, { ...second, time: 2.3 }] }] };
    const score = scoreVideo(rapid, [
      observation(0, [{ ...tracked, moves: [] }]),
      observation(3.2),
    ]);
    expect(score).toMatchObject({ wrongPositionSeconds: 0, longestWrongPositionSeconds: 1.2 });
  });

  it('counts startup before board discovery separately without subtracting it from the score', () => {
    const waiting = observation(0, []);
    waiting.snapshot.boardRect = null;
    waiting.snapshot.state = 'searching';
    const score = scoreVideo(truth, [
      waiting, observation(0.5, []),
      observation(1, [{ ...tracked, moves: [] }]),
      observation(2, [{ ...tracked, moves: tracked.moves.slice(0, 1) }]),
      observation(4),
    ]);
    expect(score).toMatchObject({ wrongPositionSeconds: 1, longestWrongPositionSeconds: 1,
      startupBeforeBoardSeconds: 0.5 });
    expect(score.longestWrongPosition).toEqual({
      startTime: 0, endTime: 1, seconds: 1, dominantCause: 'startup-before-board',
      spans: [
        { startTime: 0, endTime: 0.5, cause: 'startup-before-board' },
        { startTime: 0.5, endTime: 1, cause: 'startup-before-position' },
      ],
    });
  });

  it('distinguishes rectangle reacquisition and move latency within one continuous mismatch', () => {
    const resized = { x: 120, y: 120, width: 300, height: 300 };
    const clip = { ...truth, games: [{ ...game, boardRects: [{ ...resized, time: 2.05 }] }] };
    const acquired = observation(2.6, [{ ...tracked, moves: [] }]);
    acquired.snapshot.boardRect = resized;
    const firstMove = observation(3, [{ ...tracked, moves: tracked.moves.slice(0, 1) }]);
    firstMove.snapshot.boardRect = resized;
    const secondMove = observation(4);
    secondMove.snapshot.boardRect = resized;
    const score = scoreVideo(clip, [
      observation(0, [{ ...tracked, moves: [] }]), acquired, firstMove, secondMove,
    ]);
    expect(score).toMatchObject({ wrongPositionSeconds: 0, longestWrongPositionSeconds: 1,
      startupBeforeBoardSeconds: 0 });
    expect(score.longestWrongPosition).toEqual({
      startTime: 2, endTime: 3, seconds: 1, dominantCause: 'resize',
      spans: [
        { startTime: 2, endTime: 2.05, cause: 'move-latency' },
        { startTime: 2.05, endTime: 2.6, cause: 'resize' },
        { startTime: 2.6, endTime: 3, cause: 'move-latency' },
      ],
    });
  });

  it('identifies an unresolved turn when the observed placement is correct', () => {
    const provisional = { ...tracked, moves: [], startTurnKnown: false, startFen: startFen.replace(' w ', ' b ') };
    const score = scoreVideo(truth, [
      observation(0, [provisional]),
      observation(1.3, [{ ...tracked, moves: [] }]),
      observation(2, [{ ...tracked, moves: tracked.moves.slice(0, 1) }]),
      observation(4),
    ]);
    expect(score).toMatchObject({ wrongPositionSeconds: 1.3, longestWrongPositionSeconds: 1.3,
      startupBeforeBoardSeconds: 0 });
    expect(score.longestWrongPosition).toEqual({
      startTime: 0, endTime: 1.3, seconds: 1.3, dominantCause: 'unresolved-turn',
      spans: [{ startTime: 0, endTime: 1.3, cause: 'unresolved-turn' }],
    });
  });

  it('summarizes tracker rolling performance while the board is tracked', () => {
    const samples = [1, 2, 9].map(pageMsPerSample => {
      const reading = observation(0);
      reading.snapshot.perf.pageMsPerSample = pageMsPerSample;
      return reading;
    });
    const waiting = observation(0);
    waiting.snapshot.state = 'searching';
    expect(summarizeVisionPerf([waiting, ...samples])).toMatchObject({ pageMsPerSample: 2, samplesPerSecond: 4 });
    expect(summarizeVisionPerf([waiting])).toBeNull();
  });

  it('treats jumps as position resets and counts new games and flips separately', () => {
    const jump = { ...game, kind: 'jump' as const, startTime: 3, startFen: first.fenAfter, moves: [] };
    const next = { ...game, startTime: 6, flipped: false, moves: [] };
    const cut = { ...truth, games: [{ ...game, moves: [first] }, jump, next], noBoard: [{ startTime: 4, endTime: 6 }] };
    const a = { ...tracked, moves: tracked.moves.slice(0, 1) };
    const b = { ...tracked, id: 'b', startVideoTime: 3, startFen: first.fenAfter, moves: [] };
    const c = { ...tracked, id: 'c', startVideoTime: 6, moves: [] };
    expect(scoreVideo(cut, [
      observation(0, [{ ...a, moves: [] }]), observation(2, [a]), observation(3, [a, b]), observation(6, [a, b, c]),
    ])).toMatchObject({
      correct: 1, wrongPositionSeconds: 0, gamesDetected: 2, gamesTotal: 2, jumpsDetected: 1, jumpsTotal: 1,
      flipsCorrect: 2, flipsTotal: 3,
    });
  });
});
