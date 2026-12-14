import { describe, expect, it } from 'vitest';
import { OVERLAY_BUDGET, parseInfo, searchThreads, UciSearch } from '../src/engine/uci';
import { sanLine } from '../src/panel/chess';
import { movesAreNumbered, PanelSession, videoRows } from '../src/panel/session';
import type { VisionSnapshot } from '../src/shared/contracts';

const startFen = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const afterE4 = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';
const afterE5 = 'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2';
function snapshot(ply = 1): VisionSnapshot {
  return {
    type: 'cbv:vision-snapshot', tabId: 7, videoId: 'film', state: 'tracking',
    current: { gameId: 'first', ply }, boardRect: null, videoTime: 50 + ply,
    perf: { boardMs: 1, classifyMs: 2, latencyMs: 100, pageMsPerSample: 1, samplesPerSecond: 4 },
    games: [{
      id: 'first', startFen, startVideoTime: 50, flipped: false,
      moves: [
        { san: 'e4', uci: 'e2e4', fenAfter: afterE4, videoTime: 51 },
        { san: 'e5', uci: 'e7e5', fenAfter: afterE5, videoTime: 52 },
      ].slice(0, ply),
    }],
  };
}

describe('UCI analysis', () => {
  it.each([
    ['score cp -34', { type: 'cp', value: -34, bound: null }],
    ['score mate 3 lowerbound', { type: 'mate', value: 3, bound: 'lowerbound' }],
    ['score cp 150 upperbound', { type: 'cp', value: 150, bound: 'upperbound' }],
  ])('parses %s with rank, depth, nps and PV', (score, expected) => {
    expect(parseInfo(`info depth 17 multipv 2 ${score} nodes 100 nps 313 pv e2e4 e7e5`))
      .toEqual({ depth: 17, multipv: 2, score: expected, nps: 313, pv: ['e2e4', 'e7e5'] });
  });

  it('ignores status and diagnostic lines', () => {
    expect(parseInfo('info string depth 12 score cp 2 pv e2e4')).toBeNull();
    expect(parseInfo('info depth 17 currmove e2e4')).toBeNull();
  });

  it('caps side-panel searches at depth 22 or five seconds and does not restart after bestmove', () => {
    const commands: string[] = [];
    const search = new UciSearch(command => commands.push(command), () => {});
    search.setPosition(startFen);
    search.receive('bestmove e2e4');
    expect(commands).toEqual([`position fen ${startFen}`, 'go depth 22 movetime 5000']);
  });

  it('bounds an overlay-only search to 300 milliseconds', () => {
    const commands: string[] = [];
    const search = new UciSearch(command => commands.push(command), () => {}, OVERLAY_BUDGET);
    search.setPosition(startFen);
    expect(commands).toEqual([`position fen ${startFen}`, 'go movetime 300']);
  });

  it('limits thread allocation by mode, hardware and the user’s setting', () => {
    expect(searchThreads(1, 0, false)).toBe(1);
    expect(searchThreads(3, 0, false)).toBe(1);
    expect(searchThreads(6, 0, false)).toBe(3);
    expect(searchThreads(16, 0, false)).toBe(4);
    expect(searchThreads(6, 2, false)).toBe(2);
    expect(searchThreads(4, 4, false)).toBe(2);
    expect(searchThreads(2, 0, true)).toBe(2);
    expect(searchThreads(8, 1, true)).toBe(1);
    expect(searchThreads(1, 0, true)).toBe(1);
  });

  it('drops old info while draining and starts only the latest requested position', () => {
    const commands: string[] = [];
    const seen: number[] = [];
    const search = new UciSearch(command => commands.push(command), info => seen.push(info.score.value));
    search.setPosition(startFen);
    search.receive('info depth 4 score cp 21 pv e2e4');
    search.setPosition(afterE4);
    search.setPosition(afterE5);
    search.receive('info depth 20 score cp 999 pv e2e4');
    expect(seen).toEqual([21]);
    expect(commands.slice(-1)).toEqual(['stop']);
    search.receive('bestmove e2e4');
    expect(commands.slice(-2)).toEqual([`position fen ${afterE5}`, 'go depth 22 movetime 5000']);
    search.receive('info depth 4 score cp 32 pv g1f3');
    expect(seen).toEqual([21, 32]);
  });
});

describe('Video session', () => {
  it('keeps branches and navigates to the selected continuation', () => {
    const session = new PanelSession();
    session.receive(snapshot());
    session.play(['c7c5', 'g1f3']);
    const branchEnd = session.node;
    session.navigate(-1);
    expect(session.node?.san).toBe('c5');
    session.navigate(-1);
    session.play(['e7e6']);
    expect(session.node?.san).toBe('e6');
    session.selectNode(branchEnd!);
    session.navigate(-1);
    session.navigate(1);
    expect(session.node).toBe(branchEnd);
  });

  it('keeps the board in place as video moves arrive and resyncs to the latest move', () => {
    const session = new PanelSession();
    session.receive(snapshot());
    session.play(['c7c5']);
    session.receive(snapshot(2));
    expect(session.node?.san).toBe('c5');
    expect(session.game?.moves).toHaveLength(2);
    session.backToVideo();
    expect(session.node?.fen).toBe(afterE5);
    expect(session.exploring).toBe(false);
  });

  it('maps a black-to-move video start to its actual fullmove numbers', () => {
    const game = snapshot(2).games[0];
    game.startFen = afterE4.replace(/ 1$/, ' 22');
    game.moves = [game.moves[1], { san: 'Nf3', uci: 'g1f3', fenAfter: '', videoTime: 53 }];
    expect(videoRows(game).map(row => [row.number, row.white?.san, row.black?.san]))
      .toEqual([[22, undefined, 'e5'], [23, 'Nf3', undefined]]);
  });

  it('opens the clicked video position and sends its exact seek command', () => {
    const messages: unknown[] = [];
    const session = new PanelSession();
    session.receive(snapshot(2));
    session.seek('first', 1, command => messages.push(command));
    expect(messages).toEqual([{ type: 'cbv:seek', tabId: 7, videoTime: 51 }]);
    expect(session.node?.fen).toBe(afterE4);
    session.receive(snapshot(2));
    expect(session.node?.fen).toBe(afterE4);
    const landed = snapshot(2);
    landed.current!.ply = 1;
    session.receive(landed);
    session.receive(snapshot(2));
    expect(session.node?.fen).toBe(afterE5);
  });
});

it('shows turn uncertainty on the unresolved video start until it is confirmed', () => {
  const session = new PanelSession();
  const provisional = snapshot(0);
  provisional.games[0].startTurnKnown = false;
  session.receive(provisional);
  expect(session.turnIsProvisional).toBe(true);
  session.receive(snapshot(0));
  expect(session.turnIsProvisional).toBe(false);
  session.receive(snapshot(1));
  expect(session.turnIsProvisional).toBe(false);
});

describe('move numbers for a game first seen mid-way', () => {
  // The camera reads a board, not a scoresheet, so a game first seen at move 15 arrives as "move 1".
  const midGame = 'r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 0 1';

  it('knows the numbers only from the standard start or a real move counter', () => {
    expect(movesAreNumbered({ startFen })).toBe(true);
    expect(movesAreNumbered({ startFen: afterE4.replace(/ 1$/, ' 22') })).toBe(true);
    expect(movesAreNumbered({ startFen: midGame })).toBe(false);
  });

  it('reports unknown numbers for the whole session, including exploration', () => {
    const session = new PanelSession();
    const film = snapshot(0);
    film.games[0].startFen = midGame;
    session.receive(film);
    expect(session.movesNumbered).toBe(false);
    session.receive(snapshot(1));
    expect(session.movesNumbered).toBe(true);
  });

  it('writes engine lines without invented numbers', () => {
    expect(sanLine(midGame, ['d2d3', 'f8c5', 'c2c3'], false).map(move => move.label))
      .toEqual(['d3', 'Bc5', 'c3']);
    expect(sanLine(afterE4, ['e7e5', 'g1f3'], true).map(move => move.label))
      .toEqual(['1… e5', '2. Nf3']);
  });
});
