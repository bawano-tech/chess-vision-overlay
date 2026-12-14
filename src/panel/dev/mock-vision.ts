import { makeFen } from 'chessops/fen';
import { parsePgn, startingPosition } from 'chessops/pgn';
import { parseSan } from 'chessops/san';
import { makeUci } from 'chessops/util';
import { playUci, readPosition } from '../chess';
import type { TrackedGame, VideoCommand, VisionSnapshot } from '../../shared/contracts';

// Public-domain historical game scores. See THIRD_PARTY.md.
const opera = `[Event "Opera Game"]
[Result "1-0"]

1. e4 e5 2. Nf3 d6 3. d4 Bg4 4. dxe5 Bxf3 5. Qxf3 dxe5
6. Bc4 Nf6 7. Qb3 Qe7 8. Nc3 c6 9. Bg5 b5 10. Nxb5 cxb5
11. Bxb5+ Nbd7 12. O-O-O Rd8 13. Rxd7 Rxd7 14. Rd1 Qe6
15. Bxd7+ Nxd7 16. Qb8+ Nxb8 17. Rd8# 1-0`;

const evergreen = `[Event "Evergreen Game"]
[Result "1-0"]

1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. b4 Bxb4 5. c3 Ba5
6. d4 exd4 7. O-O d3 8. Qb3 Qf6 9. e5 Qg6 10. Re1 Nge7
11. Ba3 b5 12. Qxb5 Rb8 13. Qa4 Bb6 14. Nbd2 Bb7 15. Ne4 Qf5
16. Bxd3 Qh5 17. Nf6+ gxf6 18. exf6 Rg8 19. Rad1 Qxf3
20. Rxe7+ Nxe7 21. Qxd7+ Kxd7 22. Bf5+ Ke8 23. Bd7+ Kf8 24. Bxe7# 1-0`;

const secondsPerMove = 2;
function trackedGame(id: string, pgn: string, startVideoTime: number, flipped: boolean): TrackedGame {
  const { headers, moves } = parsePgn(pgn)[0];
  const position = startingPosition(headers).unwrap();
  const startFen = makeFen(position.toSetup());
  const history: TrackedGame['moves'] = [];
  for (const { san } of moves.mainline()) {
    const move = parseSan(position, san);
    if (!move) throw new Error(`Invalid fixture move ${san}`);
    const next = playUci(position, makeUci(move))!;
    history.push({
      san: next.san, uci: next.uci, fenAfter: next.fen,
      videoTime: startVideoTime + (history.length + 1) * secondsPerMove,
    });
  }
  return { id, startFen, startVideoTime, flipped, moves: history };
}

/** The game as the camera sees it when the video starts after `plies` moves: counter 1, side to move unconfirmed. */
function seenMidway(game: TrackedGame, plies: number): TrackedGame {
  const startFen = game.moves[plies - 1].fenAfter.replace(/ \d+ \d+$/, ' 0 1');
  const position = readPosition(startFen)!;
  const moves = game.moves.slice(plies).map(move => {
    const next = playUci(position, makeUci(parseSan(position, move.san)!))!;
    return { ...move, uci: next.uci, fenAfter: next.fen, videoTime: move.videoTime - plies * secondsPerMove };
  });
  return { ...game, startFen, moves };
}

export function startMockVision(
  receive: (snapshot: VisionSnapshot) => void,
  { tickMs = 1800, startPly = 0, midgamePlies = 0 }: { tickMs?: number; startPly?: number; midgamePlies?: number } = {},
): (command: VideoCommand) => void {
  const opening = trackedGame('opera', opera, 0, false);
  const games = [midgamePlies > 0 ? seenMidway(opening, midgamePlies) : opening, trackedGame('evergreen', evergreen, 90, true)];
  const seen = new Map<number, number>();
  let index = 0;
  let ply = Math.max(0, Math.min(games[0].moves.length, startPly));
  let playing = true;
  let timer: number;
  function emit() {
    const game = games[index];
    seen.set(index, Math.max(seen.get(index) ?? 0, ply));
    receive({
      type: 'cbv:vision-snapshot', tabId: -1, videoId: 'mock-pgn',
      state: playing ? 'tracking' : 'paused', boardRect: { x: 52, y: 30, width: 720, height: 720 },
      current: { gameId: game.id, ply },
      videoTime: game.moves[ply - 1]?.videoTime ?? game.startVideoTime,
      games: games.filter((_, n) => seen.has(n)).map(known => ({
        ...known, moves: known.moves.slice(0, seen.get(games.indexOf(known))),
        ...(midgamePlies > 0 && known === games[0] ? { startTurnKnown: (seen.get(0) ?? 0) > 0 } : {}),
      })),
      perf: { samplesPerSecond: 4, pageMsPerSample: 0.6, boardMs: 1.2, classifyMs: 3.4, latencyMs: 146 },
    });
  }
  function schedule() {
    window.clearTimeout(timer);
    if (!playing) return;
    timer = window.setTimeout(() => {
      if (ply < games[index].moves.length) ply++;
      else if (index + 1 < games.length) { index++; ply = 0; }
      else playing = false;
      emit();
      schedule();
    }, tickMs);
  }
  emit();
  schedule();
  return command => {
    if (command.type === 'cbv:seek') {
      index = command.videoTime >= games[1].startVideoTime ? 1 : 0;
      ply = Math.max(0, Math.min(games[index].moves.length,
        Math.floor((command.videoTime - games[index].startVideoTime) / secondsPerMove)));
    } else if (command.type === 'cbv:pause') playing = false;
    else if (command.type === 'cbv:play') playing = true;
    emit();
    schedule();
  };
}
