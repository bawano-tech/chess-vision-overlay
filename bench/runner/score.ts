import type { TrackedGame, TrackedMove, VideoRect, VisionPerf, VisionSnapshot } from '../../src/shared/contracts';

export interface TruthMove {
  uci: string;
  san: string;
  fenAfter: string;
  time: number;
}

export interface TruthGame {
  startFen: string;
  startTime: number;
  endTime?: number;
  kind?: 'jump';
  flipped: boolean;
  boardRect: VideoRect;
  boardRects?: (VideoRect & { time: number })[];
  moves: TruthMove[];
}

export interface Truth {
  duration: number;
  games: TruthGame[];
  noBoard: { startTime: number; endTime: number }[];
}

export interface Observation {
  time: number;
  snapshot: VisionSnapshot;
}

type Outcome = 'correct' | 'wrong' | 'missed' | 'extra';
interface MoveResult {
  game: number | null;
  outcome: Outcome;
  truth?: TruthMove;
  tracked?: TrackedMove;
  firstSeen?: number;
  latencyMs?: number;
}

const moveWindow = 2;
const startWindow = 4;
const positionKey = (fen: string) => fen.trim().split(/\s+/).slice(0, 4).join(' ');
const samePosition = (a: string, b: string) => positionKey(a) === positionKey(b);
const moveKey = (move: TrackedMove) => JSON.stringify([move.videoTime, move.uci, positionKey(move.fenAfter)]);

interface GameHistory {
  latest: TrackedGame;
  firstSeen: Map<string, number>;
}

function collectGames(observations: Observation[]) {
  const games = new Map<string, GameHistory>();
  for (const { time, snapshot } of observations) {
    for (const game of snapshot.games) {
      const history = games.get(game.id) ?? { latest: game, firstSeen: new Map<string, number>() };
      history.latest = game;
      for (const move of game.moves) {
        const key = moveKey(move);
        if (!history.firstSeen.has(key)) history.firstSeen.set(key, time);
      }
      games.set(game.id, history);
    }
  }
  return [...games.values()].sort((a, b) => a.latest.startVideoTime - b.latest.startVideoTime);
}

interface Alignment {
  left?: number;
  right?: number;
}

// Weighted monotonic alignment. Empty pair weights leave an insertion or deletion.
function align(left: number, right: number, weight: (i: number, j: number) => number): Alignment[] {
  const matrix = Array.from({ length: left + 1 }, () => new Float64Array(right + 1));
  for (let i = left - 1; i >= 0; i--) {
    for (let j = right - 1; j >= 0; j--) {
      matrix[i][j] = Math.max(matrix[i + 1][j], matrix[i][j + 1], weight(i, j) + matrix[i + 1][j + 1]);
    }
  }
  const pairs: Alignment[] = [];
  let i = 0;
  let j = 0;
  while (i < left || j < right) {
    const pair = i < left && j < right ? weight(i, j) : -Infinity;
    if (pair > 0 && matrix[i][j] === pair + matrix[i + 1][j + 1]) {
      pairs.push({ left: i++, right: j++ });
    } else if (i < left && (j === right || matrix[i][j] === matrix[i + 1][j])) {
      pairs.push({ left: i++ });
    } else {
      pairs.push({ right: j++ });
    }
  }
  return pairs;
}

function alignMoves(expected: TruthMove[], history: GameHistory | undefined, game: number | null): MoveResult[] {
  const reported = history?.latest.moves ?? [];
  const exact = (a: TruthMove, b: TrackedMove) => a.uci === b.uci && samePosition(a.fenAfter, b.fenAfter);
  const pairs = align(expected.length, reported.length, (i, j) => {
    const move = expected[i];
    const error = Math.abs(move.time - reported[j].videoTime);
    if (error <= moveWindow && exact(move, reported[j])) return 2 * expected.length + 2 - error / 4;
    const before = expected[i - 1]?.time ?? -Infinity;
    const after = expected[i + 1]?.time ?? Infinity;
    const window = Math.min(0.65, (move.time - before) / 2, (after - move.time) / 2);
    return error <= window ? 1 - error / 2 : -Infinity;
  });
  return pairs.map(pair => {
    const truth = pair.left === undefined ? undefined : expected[pair.left];
    const tracked = pair.right === undefined ? undefined : reported[pair.right];
    if (!tracked) return { game, outcome: 'missed', truth };
    const firstSeen = history?.firstSeen.get(moveKey(tracked));
    if (!truth) return { game, outcome: 'extra', tracked, firstSeen };
    if (!exact(truth, tracked)) return { game, outcome: 'wrong', truth, tracked, firstSeen };
    return { game, outcome: 'correct', truth, tracked, firstSeen,
      latencyMs: firstSeen === undefined ? undefined : Math.round((firstSeen - truth.time) * 1000) };
  });
}

function currentPosition(snapshot?: VisionSnapshot) {
  if (!snapshot?.current) return undefined;
  const { gameId, ply } = snapshot.current;
  const game = snapshot.games.find(candidate => candidate.id === gameId);
  const fen = ply === 0 ? game?.startFen : game?.moves[ply - 1]?.fenAfter;
  return fen ? { fen, provisionalTurn: ply === 0 && game?.startTurnKnown === false } : undefined;
}

type MismatchCause = 'startup-before-board' | 'startup-before-position' | 'resize' |
  'board-reacquisition' | 'unresolved-turn' | 'wrong-turn' | 'position-metadata' |
  'opening-mismatch' | 'jump-mismatch' | 'missed-move' | 'wrong-move' | 'move-latency';

interface MismatchSpan {
  startTime: number;
  endTime: number;
  cause: MismatchCause;
}

function mismatchCause({ position, expectedFen, rect, resize, boardFound, move, outcome, jump }: {
  position: ReturnType<typeof currentPosition>;
  expectedFen: string;
  rect: VideoRect | null | undefined;
  resize: VideoRect | undefined;
  boardFound: boolean;
  move: TruthMove | undefined;
  outcome: Outcome | undefined;
  jump: boolean;
}): MismatchCause {
  if (!position && !boardFound) return 'startup-before-board';
  if (resize) {
    const tolerance = Math.max(3, Math.min(resize.width, resize.height) / 32);
    if (!rect || (['x', 'y', 'width', 'height'] as const).some(key => Math.abs(rect[key] - resize[key]) > tolerance)) {
      return 'resize';
    }
  }
  if (!rect) return 'board-reacquisition';
  if (!position) return 'startup-before-position';

  const [placement, turn] = position.fen.trim().split(/\s+/);
  const [expectedPlacement, expectedTurn] = expectedFen.trim().split(/\s+/);
  if (placement === expectedPlacement) {
    if (turn !== expectedTurn) return position.provisionalTurn ? 'unresolved-turn' : 'wrong-turn';
    return 'position-metadata';
  }
  if (!move) return jump ? 'jump-mismatch' : 'opening-mismatch';
  if (outcome === 'correct') return 'move-latency';
  return outcome === 'wrong' ? 'wrong-move' : 'missed-move';
}

const roundSeconds = (seconds: number) => Math.round(seconds * 1000) / 1000;

function summarizeMismatch(spans: MismatchSpan[], seconds: number) {
  const first = spans[0];
  if (!first) return null;
  const durationByCause = new Map<MismatchCause, number>();
  for (const { cause, endTime, startTime } of spans) {
    durationByCause.set(cause, (durationByCause.get(cause) ?? 0) + (endTime - startTime));
  }
  const [dominantCause] = [...durationByCause.entries()].sort((a, b) => b[1] - a[1])[0];
  return {
    startTime: roundSeconds(first.startTime),
    endTime: roundSeconds(spans.at(-1)!.endTime),
    seconds: roundSeconds(seconds),
    dominantCause,
    spans: spans.map(({ startTime, endTime, cause }) =>
      ({ startTime: roundSeconds(startTime), endTime: roundSeconds(endTime), cause })),
  };
}

function positionErrors(truth: Truth, observations: Observation[], moves: MoveResult[]) {
  const outcomes = new Map(moves.flatMap(move => move.truth ? [[move.truth, move.outcome] as const] : []));
  const boundaries = [0, truth.duration, ...observations.map(entry => entry.time)];
  for (const game of truth.games) {
    boundaries.push(game.startTime, game.endTime ?? truth.duration);
    game.moves.forEach(move => boundaries.push(move.time, move.time + 1));
  }
  truth.noBoard.forEach(({ startTime, endTime }) => boundaries.push(startTime, endTime));
  const times = [...new Set(boundaries.filter(time => time >= 0 && time <= truth.duration))].sort((a, b) => a - b);
  let snapshot, observationIndex = 0, gameIndex = -1, moveIndex = -1;
  let seconds = 0, streak = 0, longest = 0;
  let boardFound = false, startupBeforeBoardSeconds = 0;
  let spans: MismatchSpan[] = [], longestSpans: MismatchSpan[] = [];
  for (let i = 0; i < times.length - 1; i++) {
    const time = times[i];
    while (observations[observationIndex]?.time <= time) snapshot = observations[observationIndex++].snapshot;
    while (truth.games[gameIndex + 1]?.startTime <= time) {
      gameIndex++;
      moveIndex = -1;
      boardFound = false;
    }
    const game = truth.games[gameIndex];
    if (!game || time >= (game.endTime ?? truth.duration) ||
        truth.noBoard.some(gap => time >= gap.startTime && time < gap.endTime)) {
      streak = 0;
      spans = [];
      continue;
    }
    while (game.moves[moveIndex + 1]?.time <= time) moveIndex++;
    const move = game.moves[moveIndex];
    const expectedFen = move?.fenAfter ?? game.startFen;
    const position = currentPosition(snapshot);
    const rect = snapshot?.boardRect;
    boardFound ||= !!rect;
    if (position && samePosition(position.fen, expectedFen)) {
      streak = 0;
      spans = [];
      continue;
    }

    const endTime = times[i + 1];
    const interval = endTime - time;
    const resize = game.boardRects?.findLast(candidate => candidate.time <= time);
    const layoutChanges = game.boardRects?.filter(candidate => candidate.time > time && candidate.time < endTime) ?? [];
    // Split the diagnosis at layout changes and leave the metric boundaries intact.
    const spanTimes = [time, ...layoutChanges.map(candidate => candidate.time), endTime];
    for (let j = 0; j < spanTimes.length - 1; j++) {
      const cause = mismatchCause({
        position, expectedFen, rect, boardFound, move, outcome: move && outcomes.get(move),
        resize: layoutChanges[j - 1] ?? resize, jump: game.kind === 'jump',
      });
      const previous = spans.at(-1);
      if (previous?.cause === cause) previous.endTime = spanTimes[j + 1];
      else spans.push({ startTime: spanTimes[j], endTime: spanTimes[j + 1], cause });
    }

    streak += interval;
    if (streak > longest) {
      longest = streak;
      longestSpans = spans;
    }
    if (!move || time >= move.time + 1) {
      seconds += interval;
      if (!position && !boardFound) startupBeforeBoardSeconds += interval;
    }
  }
  return {
    wrongPositionSeconds: roundSeconds(seconds),
    longestWrongPositionSeconds: roundSeconds(longest),
    longestWrongPosition: summarizeMismatch(longestSpans, longest),
    startupBeforeBoardSeconds: roundSeconds(startupBeforeBoardSeconds),
  };
}

function median(sorted: number[]) {
  return (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2;
}

export function summarizeVisionPerf(observations: Observation[]) {
  const values = observations.filter(({ snapshot }) => snapshot.state === 'tracking')
    .map(({ snapshot }) => snapshot.perf);
  if (!values.length) return null;
  const fields: (keyof VisionPerf)[] = [
    'samplesPerSecond', 'pageMsPerSample', 'boardMs', 'classifyMs', 'latencyMs',
  ];
  return Object.fromEntries(fields.map(field => {
    const readings = values.map(perf => perf[field]).filter(Number.isFinite).sort((a, b) => a - b);
    return [field, readings.length ? median(readings) : null];
  })) as Record<keyof VisionPerf, number | null>;
}

function latencySummary(moves: MoveResult[]) {
  const values = moves.flatMap(move => move.latencyMs === undefined ? [] : [move.latencyMs]).sort((a, b) => a - b);
  if (!values.length) return { p50: null, p95: null, max: null };
  return { p50: Math.round(median(values)), p95: values[Math.ceil(values.length * 0.95) - 1],
    max: values[values.length - 1] };
}

function moveSummary(moves: MoveResult[]) {
  const counts = { correct: 0, wrong: 0, missed: 0, extra: 0 };
  for (const move of moves) counts[move.outcome]++;
  const total = counts.correct + counts.wrong + counts.missed;
  return { ...counts, percentCorrect: total ? 100 * counts.correct / total : null, latencyMs: latencySummary(moves) };
}

export function scoreVideo(truth: Truth, observations: Observation[]) {
  const timeline = [...observations].sort((a, b) => a.time - b.time);
  const trackedGames = collectGames(timeline);
  const pairs = align(truth.games.length, trackedGames.length, (i, j) => {
    const a = truth.games[i];
    const b = trackedGames[j].latest;
    const error = Math.abs(a.startTime - b.startVideoTime);
    if (error > startWindow || (a.endTime !== undefined && b.startVideoTime >= a.endTime)) return -Infinity;
    return samePosition(a.startFen, b.startFen) ? truth.games.length + 2 - error / 8 : 1 - error / 8;
  });
  const moves: MoveResult[] = [];
  let gamesDetected = 0;
  let jumpsDetected = 0;
  let flipsCorrect = 0;
  for (const pair of pairs) {
    const game = pair.left === undefined ? undefined : truth.games[pair.left];
    const tracked = pair.right === undefined ? undefined : trackedGames[pair.right];
    moves.push(...alignMoves(game?.moves ?? [], tracked, pair.left ?? null));
    if (game && tracked && samePosition(game.startFen, tracked.latest.startFen)) {
      if (game.kind === 'jump') jumpsDetected++;
      else gamesDetected++;
      if (game.flipped === tracked.latest.flipped) flipsCorrect++;
    }
  }
  const jumpsTotal = truth.games.filter(game => game.kind === 'jump').length;
  return { ...moveSummary(moves), moves, ...positionErrors(truth, timeline, moves),
    gamesDetected, gamesTotal: truth.games.length - jumpsTotal, jumpsDetected, jumpsTotal,
    flipsCorrect, flipsTotal: truth.games.length };
}

export function aggregateScores(scores: ReturnType<typeof scoreVideo>[]) {
  const sum = (key: 'wrongPositionSeconds' | 'startupBeforeBoardSeconds' | 'gamesDetected' | 'gamesTotal' | 'jumpsDetected' | 'jumpsTotal' |
    'flipsCorrect' | 'flipsTotal') => scores.reduce((total, score) => total + score[key], 0);
  return {
    ...moveSummary(scores.flatMap(score => score.moves)),
    wrongPositionSeconds: roundSeconds(sum('wrongPositionSeconds')),
    startupBeforeBoardSeconds: roundSeconds(sum('startupBeforeBoardSeconds')),
    longestWrongPositionSeconds: Math.max(0, ...scores.map(score => score.longestWrongPositionSeconds)),
    gamesDetected: sum('gamesDetected'), gamesTotal: sum('gamesTotal'),
    jumpsDetected: sum('jumpsDetected'), jumpsTotal: sum('jumpsTotal'),
    flipsCorrect: sum('flipsCorrect'), flipsTotal: sum('flipsTotal'),
  };
}
