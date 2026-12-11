import { Chess, DEFAULT_POSITION, type Color, type Move } from 'chess.js';
import { PIECE_CLASSES, type PieceCode, type TrackedGame, type VisionSnapshot } from '../shared/contracts';

const CLASSES = PIECE_CLASSES.length;
const START = DEFAULT_POSITION.split(' ')[0];
const MIN_JUMP_SQUARES = 6;
const classOf = new Map(PIECE_CLASSES.map((piece, index) => [piece, index]));

function classes(placement: string): number[] {
  const tiles: number[] = [];
  for (const piece of placement.split(' ')[0]) {
    if (piece === '/') continue;
    if (piece >= '1' && piece <= '8') {
      for (let count = Number(piece); count > 0; count--) tiles.push(0);
    } else {
      tiles.push(classOf.get(piece as PieceCode)!);
    }
  }
  return tiles;
}

function placementOf(tiles: number[]): string {
  const rows: string[] = [];
  for (let row = 0; row < 64; row += 8) {
    rows.push(tiles.slice(row, row + 8).map((tile) => PIECE_CLASSES[tile] ?? '1').join('')
      .replace(/1+/g, (empty) => String(empty.length)));
  }
  return rows.join('/');
}

function difference(before: number[], after: number[]): number {
  return before.reduce((count, tile, index) => count + Number(tile !== after[index]), 0);
}

function initialFen(placement: string, turn: Color, inferRights = false): string | null {
  const squares = classes(placement).map((tile) => PIECE_CLASSES[tile]);
  if (squares.filter((tile) => tile === 'K').length !== 1 || squares.filter((tile) => tile === 'k').length !== 1) return null;
  if ([...squares.slice(0, 8), ...squares.slice(56)].some((piece) => piece?.toLowerCase() === 'p')) return null;
  for (const side of ['white', 'black']) {
    const pieces = squares.filter((piece) => piece && (piece === piece.toUpperCase()) === (side === 'white'));
    if (pieces.length > 16 || pieces.filter((piece) => piece?.toLowerCase() === 'p').length > 8) return null;
  }
  const rights = inferRights ? [
    squares[60] === 'K' && squares[63] === 'R' ? 'K' : '',
    squares[60] === 'K' && squares[56] === 'R' ? 'Q' : '',
    squares[4] === 'k' && squares[7] === 'r' ? 'k' : '',
    squares[4] === 'k' && squares[0] === 'r' ? 'q' : '',
  ].join('') || '-' : '-';
  const opposite = turn === 'w' ? 'b' : 'w';
  try {
    if (new Chess(`${placement} ${opposite} ${rights} - 0 1`).isCheck()) return null;
    return `${placement} ${turn} ${rights} - 0 1`;
  } catch {
    return null;
  }
}

interface Candidate {
  line: Move[];
  score: number;
  tiles: number[];
  startFen: string;
}

export class GameTracker {
  readonly games: TrackedGame[] = [];
  current: VisionSnapshot['current'] = null;
  private seeking = false;
  private turnUnknown = new Set<string>();
  private pending: { placement: string; time: number } | null = null;

  seek(): void {
    this.seeking = true;
    this.pending = null;
  }

  get game(): TrackedGame | undefined {
    return this.games.find(({ id }) => id === this.current?.gameId);
  }

  read(probabilities: Float32Array, time: number, flipped = false, turnHint?: Color): boolean {
    const evidence = new Float32Array(64 * CLASSES);
    const top: number[] = [];
    let confident = 0;
    for (let square = 0; square < 64; square++) {
      const row = (flipped ? 63 - square : square) * CLASSES;
      let best = 0;
      for (let piece = 1; piece < CLASSES; piece++) {
        if (probabilities[row + piece] > probabilities[row + best]) best = piece;
      }
      top.push(best);
      confident += Number(probabilities[row + best] >= 0.65);
      const maximum = Math.max(0.001, probabilities[row + best]);
      for (let piece = 0; piece < CLASSES; piece++) {
        evidence[square * CLASSES + piece] = Math.log(Math.max(0.001, probabilities[row + piece]) / maximum);
      }
    }

    const score = (tiles: number[]): number => tiles.reduce((sum, tile, i) => sum + evidence[i * CLASSES + tile], 0);
    const fits = (tiles: number[]): boolean => difference(tiles, top) <= 5 && score(tiles) >= -10;
    const placement = placementOf(top);
    const game = this.game;
    const ply = this.current?.ply ?? 0;
    const previous = game ? (game.moves[ply - 1]?.fenAfter ?? game.startFen) : undefined;

    if (this.seeking && this.restore(placement, time, flipped)) return true;

    if (previous && game) {
      const before = classes(previous);
      const noChange = score(before);
      const changed = difference(before, top);
      if (changed === 0) {
        this.pending = null;
        this.seeking = false;
        game.flipped = flipped;
        return true;
      }
      const positions = [previous];
      if (ply === 0 && this.turnUnknown.has(game.id)) {
        const opposite = previous.split(' ')[1] === 'w' ? 'b' : 'w';
        const fen = initialFen(previous.split(' ')[0], opposite, true);
        if (fen) positions.push(fen);
      }

      if (confident >= 54 && changed >= 2 && changed <= 12) {
        const first: Candidate[] = positions.flatMap((fen) => new Chess(fen).moves({ verbose: true }).map((move) => {
          const tiles = classes(move.after);
          return { line: [move], score: score(tiles), tiles, startFen: fen };
        }));
        const choose = (candidates: Candidate[], margin: number): Candidate | undefined => {
          const [best, second] = candidates.sort((a, b) => b.score - a.score);
          if (!best || !fits(best.tiles) || best.score < noChange + 3.5) return;
          if (second && best.score - second.score < margin) return;
          const changedTiles = best.tiles.filter((tile, i) => tile !== before[i] &&
            evidence[i * CLASSES + tile] >= evidence[i * CLASSES + before[i]] + 0.5).length;
          return changedTiles >= 2 ? best : undefined;
        };
        let best = choose(first, 1.5);
        if (!best && changed >= 3 && noChange < -10) {
          const replies: Candidate[] = [];
          // A missed reply can remove the first mover, so keep several plausible first plies.
          for (const candidate of first.slice(0, 12)) {
            if (candidate.score < noChange - 8) break;
            for (const reply of new Chess(candidate.line[0].after).moves({ verbose: true })) {
              const tiles = classes(reply.after);
              const likelihood = score(tiles);
              if (likelihood >= noChange + 5 && fits(tiles)) {
                replies.push({ line: [...candidate.line, reply], score: likelihood, tiles, startFen: candidate.startFen });
              }
            }
          }
          best = choose(replies, 1.5);
        }
        if (best) {
          if (ply === 0 && game.moves.length === 0) game.startFen = best.startFen;
          let next = ply;
          let destination = game;
          for (const move of best.line) {
            if (destination.moves[next] && destination.moves[next].uci !== move.lan) {
              // Preserve the previously seen line when a video branches after a rewind.
              destination = this.start(move.before, time, flipped, false);
              next = 0;
            }
            if (!destination.moves[next]) {
              destination.moves.push({ uci: move.lan, san: move.san, fenAfter: move.after, videoTime: time });
            }
            next++;
          }
          destination.flipped = flipped;
          this.turnUnknown.delete(game.id);
          this.current = { gameId: destination.id, ply: next };
          this.pending = null;
          this.seeking = false;
          return true;
        }
      }
      const supportsUnchanged = fits(before) && before.every((tile, i) => evidence[i * CLASSES + tile] >= -3);
      if (!this.seeking && supportsUnchanged) {
        this.pending = null;
        return true;
      }
      if (!this.seeking && changed < MIN_JUMP_SQUARES && placement !== START) return false;
      if (this.restore(placement, time, flipped, true)) return true;
    }

    if (confident < 62) return false;
    const firstTurn = turnHint ?? 'w';
    const fen = placement === START ? DEFAULT_POSITION :
      initialFen(placement, firstTurn, true) ?? initialFen(placement, firstTurn === 'w' ? 'b' : 'w', true);
    if (!fen) return false;
    if (previous && this.pending?.placement !== placement) {
      this.pending = { placement, time };
      return false;
    }
    this.start(fen, this.pending?.time ?? time, flipped, placement !== START);
    this.pending = null;
    this.seeking = false;
    return true;
  }

  private restore(placement: string, time: number, flipped: boolean, nearOnly = false): boolean {
    let best: { game: TrackedGame; ply: number; distance: number } | undefined;
    for (const game of this.games) {
      for (let ply = 0; ply <= game.moves.length; ply++) {
        const move = game.moves[ply - 1];
        const fen = move?.fenAfter ?? game.startFen;
        if (fen.split(' ')[0] !== placement) continue;
        const distance = Math.abs(time - (move?.videoTime ?? game.startVideoTime));
        if (nearOnly && distance > 2) continue;
        if (!best || distance < best.distance) best = { game, ply, distance };
      }
    }
    if (!best) return false;
    best.game.flipped = flipped;
    this.current = { gameId: best.game.id, ply: best.ply };
    this.pending = null;
    this.seeking = false;
    return true;
  }

  private start(fen: string, time: number, flipped: boolean, turnUnknown: boolean): TrackedGame {
    const game = { id: String(this.games.length + 1), startFen: fen, startVideoTime: time, flipped, moves: [] };
    this.games.push(game);
    this.current = { gameId: game.id, ply: 0 };
    if (turnUnknown) this.turnUnknown.add(game.id);
    return game;
  }
}
