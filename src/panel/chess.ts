import { Chess, castlingSide } from 'chessops/chess';
import { makeFen, parseFen } from 'chessops/fen';
import { makeSanAndPlay } from 'chessops/san';
import { isNormal } from 'chessops/types';
import { kingCastlesTo, makeUci, parseUci } from 'chessops/util';

export function readPosition(fen: string): Chess | undefined {
  return parseFen(fen).chain(setup => Chess.fromSetup(setup)).unwrap(
    position => position,
    () => undefined,
  );
}

export function playUci(position: Chess, uci: string) {
  const move = parseUci(uci);
  if (!move || !isNormal(move) || !position.isLegal(move)) return;
  const side = castlingSide(position, move);
  const displayUci = side ? makeUci({ ...move, to: kingCastlesTo(position.turn, side) }) : uci;
  const san = makeSanAndPlay(position, move);
  return { san, uci: displayUci, fen: makeFen(position.toSetup()) };
}

export function sanLine(fen: string, moves: string[], numbered = true) {
  const position = readPosition(fen);
  if (!position) return [];
  let ply = (position.fullmoves - 1) * 2 + Number(position.turn === 'black');
  const line: (NonNullable<ReturnType<typeof playUci>> & { label: string })[] = [];
  for (const move of moves.slice(0, 10)) {
    const next = playUci(position, move);
    if (!next) break;
    const number = Math.floor(ply / 2) + 1;
    const prefix = !numbered ? '' : ply % 2 === 0 ? `${number}. ` : line.length === 0 ? `${number}… ` : '';
    line.push({ ...next, label: prefix + next.san });
    ply++;
  }
  return line;
}
