import { boardEquals } from 'chessops/board';
import { Chess } from 'chessops/chess';
import { parseBoardFen } from 'chessops/fen';
import { COLORS, ROLES, type Color } from 'chessops/types';
import { makeUci, opposite } from 'chessops/util';

const MAX_PLIES = 6;
const MAX_NODES = 12_000;

/** Find a unique shortest legal opening that explains the complete reading. */
export function recoverOpening(
  placement: string, turn: Color | undefined, lastMove: (uci: string) => boolean, maxPlies = MAX_PLIES,
): string[] | undefined {
  const target = parseBoardFen(placement).unwrap();
  const start = Chess.default();
  const targets = COLORS.map(color => ({
    color,
    roles: ROLES.map(role => target.pieces(color, role)),
    count: target[color].size(),
  }));

  const canReach = (position: Chess, remaining: number): boolean => targets.every(({ color, roles, count }) => {
    const turns = Math.floor((remaining + Number(position.turn === color)) / 2);
    // Neither castling nor promoting is reachable within six plies.
    if (position.board[color].size() < count) return false;
    let missing = 0;
    for (const [index, role] of ROLES.entries()) {
      const current = position.board.pieces(color, role);
      const required = roles[index];
      if (current.size() < required.size()) return false;
      missing += required.diff(current).size();
    }
    if (missing > turns) return false;

    // With no further captures by this colour, a surviving pawn stays on
    // its file. Skip the distance bound if the assignment is ambiguous.
    const enemy = opposite(color);
    if (position.board[enemy].size() !== target[enemy].size()) return true;
    const pawns = [...position.board.pieces(color, 'pawn')];
    const files = new Map(pawns.map(square => [square & 7, square]));
    if (files.size !== pawns.length) return true;
    let pawnTurns = 0;
    for (const to of roles[0]) {
      const from = files.get(to & 7);
      if (from === undefined) return false;
      const rank = from >> 3;
      const forward = ((to >> 3) - rank) * (color === 'white' ? 1 : -1);
      if (forward < 0) return false;
      pawnTurns += forward - Number(forward >= 2 && rank === (color === 'white' ? 1 : 6));
    }
    return pawnTurns <= turns;
  });

  let visited = 0;
  let match: string[] | undefined;
  let ambiguous = false;
  const path: string[] = [];
  const visit = (position: Chess, remaining: number): void => {
    if (++visited > MAX_NODES || !canReach(position, remaining)) return;
    if (remaining === 0) {
      if (boardEquals(position.board, target)) {
        if (match) ambiguous = true;
        else match = [...path];
      }
      return;
    }
    for (const [from, destinations] of position.allDests()) {
      for (const to of destinations) {
        const move = { from, to };
        const uci = makeUci(move);
        if (remaining === 1 && !lastMove(uci)) continue;
        const next = position.clone();
        next.play(move);
        path.push(uci);
        visit(next, remaining - 1);
        path.pop();
        if (ambiguous || visited > MAX_NODES) return;
      }
    }
  };

  for (let depth = 1; depth <= maxPlies; depth++) {
    if (turn && (depth % 2 === 0) !== (turn === 'white')) continue;
    visit(start, depth);
    if (ambiguous || visited > MAX_NODES) return;
    if (match) return match;
  }
}
