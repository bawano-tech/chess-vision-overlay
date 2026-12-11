import { Chess, castlingSide } from 'chessops/chess';
import { parseFen } from 'chessops/fen';
import type { Color, NormalMove, Role } from 'chessops/types';
import { charToRole, kingCastlesTo, makeUci, opposite, rookCastlesTo } from 'chessops/util';
import { PIECE_CLASSES } from '../shared/contracts';

interface ObservedSquare {
  index: number;
  role?: Role;
  color?: Color;
}

// This path is only used after the short move search fails on a settled board.
// Cap the work on a cut or a damaged reading. Exhaustion leaves it uncertain.
const NODE_LIMIT = 3000;
const PROMOTIONS: readonly Role[] = ['queen', 'rook', 'bishop', 'knight'];

function vacancies(position: Chess, required: ObservedSquare[], remaining: number): number {
  let wrong = 0;
  let white = 0;
  let black = 0;
  for (const { index, role, color } of required) {
    if (!role) {
      wrong += Number(position.board.occupied.has(index));
    } else if (!position.board.pieces(color!, role).has(index)) {
      wrong++;
      if (color === 'white') white++;
      else black++;
    }
  }

  const whiteMoves = Math.floor((remaining + Number(position.turn === 'white')) / 2);
  const blackMoves = remaining - whiteMoves;
  // A castle may fill both a king and a rook destination in one turn.
  const canCastle = (color: Color) => Number(remaining > 0 &&
    (position.castles.rook[color].a !== undefined || position.castles.rook[color].h !== undefined));
  if (white > whiteMoves + canCastle('white') || black > blackMoves + canCastle('black')) return Infinity;
  return wrong;
}

export function searchMoveBurst<T>(
  fens: readonly string[],
  tiles: readonly number[],
  changed: readonly number[],
  evaluate: (startFen: string, moves: readonly string[]) => T | undefined,
): { candidates: T[]; exhausted: boolean } {
  const required = changed.map(i => {
    const piece = PIECE_CLASSES[tiles[i]];
    return {
      index: i ^ 56,
      role: piece ? charToRole(piece) : undefined,
      color: piece ? (piece === piece.toUpperCase() ? 'white' : 'black') as Color : undefined,
    };
  });
  const targets = new Set(required.map(square => square.index));
  const starts = fens.flatMap(fen => parseFen(fen).chain(setup => Chess.fromSetup(setup)).unwrap(
    position => [{ fen, position }], () => [],
  ));
  let visited = 0;
  const candidates: T[] = [];
  const path: string[] = [];

  const visit = (position: Chess, fen: string, remaining: number): void => {
    if (++visited > NODE_LIMIT) return;
    const wrong = vacancies(position, required, remaining);
    if (wrong > remaining * 4) return;
    if (remaining === 0) {
      const match = evaluate(fen, path);
      if (match) candidates.push(match);
      return;
    }

    const ctx = position.ctx();
    for (const from of position.board[position.turn]) {
      const role = position.board.getRole(from)!;
      const expected = PIECE_CLASSES[tiles[from ^ 56]];
      const color = expected && expected === expected.toUpperCase() ? 'white' : 'black';
      const fixed = expected && position.turn === color && role === charToRole(expected);
      for (const to of position.dests(from, ctx)) {
        const move = { from, to };
        const castle = castlingSide(position, move);
        const destination = castle ? kingCastlesTo(position.turn, castle) : to;
        const rook = castle ? rookCastlesTo(position.turn, castle) : undefined;
        const capture = role === 'pawn' && to === position.epSquare
          ? to + (position.turn === 'white' ? -8 : 8) : undefined;
        // A temporary square is possible, but each ply must touch a square
        // whose final reading differs from the accepted board.
        if (!targets.has(from) && !targets.has(destination) &&
            (rook === undefined || !targets.has(rook)) && (capture === undefined || !targets.has(capture))) continue;
        const target = PIECE_CLASSES[tiles[destination ^ 56]];
        const targetColor = target && target === target.toUpperCase() ? 'white' : 'black';
        const rank = to >> 3;
        const promotion = role === 'pawn' && (rank === 0 || rank === 7);
        // Two same-colour pieces can trade responsibility for a square. The
        // first one lands on an observed destination and another refills it.
        if (fixed && (remaining < 3 || !targets.has(destination) || target !== expected ||
            ![...position.board.pieces(position.turn, role)].some(square => targets.has(square)))) continue;
        // A piece arriving on a square where it cannot stay needs another
        // turn of its own or a reply of the other colour to capture it.
        const stays = target && position.turn === targetColor && (promotion || role === charToRole(target));
        const canBeTaken = remaining > 1 && (!target || targetColor === opposite(position.turn));
        if (!castle && !stays && remaining < 3 && !canBeTaken) continue;
        const tryMove = (candidate: NormalMove) => {
          const next = position.clone();
          next.play(candidate);
          path.push(makeUci({ ...candidate, to: destination }));
          visit(next, fen, remaining - 1);
          path.pop();
        };
        if (promotion) {
          for (const promotion of PROMOTIONS) tryMove({ ...move, promotion });
        } else {
          tryMove(move);
        }
        if (visited > NODE_LIMIT) return;
      }
    }
  };

  for (const depth of [3, 4]) {
    for (const { position, fen } of starts) visit(position, fen, depth);
    if (candidates.length || visited > NODE_LIMIT) break;
  }
  return { candidates, exhausted: visited > NODE_LIMIT };
}
