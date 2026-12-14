import { Chess, DEFAULT_POSITION, type Color, type Move, type Square } from 'chess.js';
import { PIECE_CLASSES, type PieceCode, type TrackedGame, type VisionSnapshot } from '../shared/contracts';

import { searchMoveBurst } from './move-burst';
import { recoverOpening } from './opening-recovery';

const CLASSES = PIECE_CLASSES.length;
const START = DEFAULT_POSITION.split(' ')[0];
const MIN_JUMP_SQUARES = 6;
const CANDIDATE_MARGIN = 1.5;
const MAX_DEFERRED_LINES = 16;
// How long after a move a contradicting reading may still replace it.
const CORRECTION_SECONDS = 1.5;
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
    const pieces = squares.filter(piece => piece && (piece === piece.toUpperCase()) === (side === 'white'));
    const count = (role: string) => pieces.filter(piece => piece?.toLowerCase() === role).length;
    const promoted = Math.max(0, count('q') - 1) +
      ['n', 'b', 'r'].reduce((total, role) => total + Math.max(0, count(role) - 2), 0);
    if (pieces.length > 16 || count('p') + promoted > 8) return null;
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
  startFen: string;
  times?: number[];
}

export interface MoveHighlight {
  // Indices in display order, so the same observation works on flipped boards.
  from: number;
  to: number;
  piece: PieceCode;
}

interface ReadingOptions {
  highlights?: readonly MoveHighlight[];
  movingSquares?: readonly number[];
  transitionOnly?: boolean;
  /** First rectangle after a confirmed boardless gap and automatic reorientation. */
  openingBoundary?: number;
  openingOnly?: boolean;
  firstBoardTime?: number;
}

const squareIndex = (square: string) => (8 - Number(square[1])) * 8 + square.charCodeAt(0) - 97;
const squareName = (index: number): Square => `${String.fromCharCode(97 + (index & 7))}${8 - (index >> 3)}` as Square;
const opposite = (turn: Color): Color => turn === 'w' ? 'b' : 'w';
const fenTurn = (fen: string): Color => fen.split(' ')[1] as Color;

export class GameTracker {
  readonly games: TrackedGame[] = [];
  current: VisionSnapshot['current'] = null;
  private seeking = false;
  private turnUnknown = new Set<string>();
  private deferred: Candidate[] = [];
  private observedBurst?: { anchor: VisionSnapshot['current']; positions: Map<string, number> };
  private pending: { placement: string; time: number } | null = null;
  // Moves committed from a quick transition reading that no settled reading
  // has confirmed yet. The next settled reading may still replace them.
  private provisional = new WeakSet<TrackedGame['moves'][number]>();
  private transitionReading = false;

  seek(): void {
    this.seeking = true;
    this.observedBurst = undefined;
    this.deferred = [];
    this.pending = null;
  }

  get game(): TrackedGame | undefined {
    return this.games.find(({ id }) => id === this.current?.gameId);
  }

  read(probabilities: Float32Array, time: number, flipped = false, turnHint?: Color, options: ReadingOptions = {}): boolean {
    const { highlights = [], movingSquares = [], transitionOnly = false } = options;
    this.transitionReading = transitionOnly;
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

    const at = (square: number, tile: number) => evidence[square * CLASSES + tile];
    const score = (tiles: number[]) => tiles.reduce((sum, tile, i) => sum + at(i, tile), 0);
    const matchesHighlight = (uci: string) => highlights.some(highlight =>
      squareIndex(uci.slice(0, 2)) === (flipped ? 63 - highlight.from : highlight.from) &&
      squareIndex(uci.slice(2, 4)) === (flipped ? 63 - highlight.to : highlight.to));
    const unsettled = movingSquares.map(square => flipped ? 63 - square : square);
    // A marked move that shares exactly one square with a candidate move
    // shows a different move from that square, often still in flight.
    const contradicted = (uci: string, previousUci?: string) => {
      const from = squareIndex(uci.slice(0, 2));
      const to = squareIndex(uci.slice(2, 4));
      return highlights.some(highlight => {
        const markFrom = flipped ? 63 - highlight.from : highlight.from;
        const markTo = flipped ? 63 - highlight.to : highlight.to;
        if (previousUci && squareIndex(previousUci.slice(0, 2)) === markFrom &&
            squareIndex(previousUci.slice(2, 4)) === markTo) return false;
        return (markFrom === from) !== (markTo === to);
      });
    };
    const placement = placementOf(top);
    const game = this.game;
    const ply = this.current?.ply ?? 0;
    const previousMove = game?.moves[ply - 1];
    const previous = previousMove?.fenAfter ?? game?.startFen;
    // A held piece can be drawn on a legal destination before it is played.
    // The last committed move is still one of the highlighted pairs.
    const holding = !!previousMove && matchesHighlight(previousMove.uci);

    const boundary = options.openingBoundary;
    const startsNewGame = boundary !== undefined && game && !game.parent && game.moves.length > 1 && game.flipped !== flipped;
    const acquiring = !game && options.firstBoardTime !== undefined;
    if (!this.seeking && (acquiring || startsNewGame) && !transitionOnly && !unsettled.length && confident >= (startsNewGame ? 60 : 62)) {
      const start = classes(START);
      const changed = difference(start, top);
      const canRecover = changed <= 16 && (confident >= 62 || changed === 2) &&
        (!options.openingOnly || highlights.length > 0) && top.every((tile, i) =>
          tile === start[i] || probabilities[(flipped ? 63 - i : i) * CLASSES + tile] >= 0.65);
      // A boardless cut still permits history restore beyond the first move.
      const turn = acquiring ? (turnHint === 'w' ? 'white' : turnHint === 'b' ? 'black' : undefined) : undefined;
      const useHighlight = highlights.length > 0 && (acquiring || options.openingOnly);
      const line = placement === START ? [] : canRecover ?
        recoverOpening(placement, turn, uci => !useHighlight || matchesHighlight(uci), startsNewGame ? 1 : undefined) : undefined;
      if (line) {
        const opening = this.start(DEFAULT_POSITION, boundary ?? options.firstBoardTime ?? time, flipped, false);
        opening.startTurnKnown = true;
        if (line.length) {
          const board = new Chess();
          this.advance(opening, 0, {
            line: line.map(uci => board.move(uci)), startFen: DEFAULT_POSITION, score: 0,
          }, time, flipped);
        }
        this.pending = null;
        return true;
      }
    }
    if (options.openingOnly) return false;

    if (this.seeking && this.restore(placement, time, flipped, turnHint)) return true;

    const observed = this.observedBurst?.anchor === this.current ? this.observedBurst.positions : new Map<string, number>();
    const rememberObserved = (fen: string) => {
      if (observed.has(fen)) return;
      if (observed.size >= 4) observed.delete(observed.keys().next().value!);
      observed.set(fen, time);
      this.observedBurst = { anchor: this.current, positions: observed };
    };

    let reachableBurst = false;
    let markedBurstOnly = false;
    let alternatives: Candidate[] = [];
    const choose = (candidates: Candidate[]): Candidate | undefined => {
      const [best, second] = candidates.sort((a, b) => b.score - a.score);
      if (!best || (second && best.score - second.score < CANDIDATE_MARGIN)) return;
      return best;
    };
    // ...d6 exd6 and ...d5 exd6 en passant can leave the same board. When the
    // close lines all reach one position, take the only one without en passant.
    const plainLine = (candidates: Candidate[]): Candidate | undefined => {
      const close = candidates.filter(candidate => candidates[0].score - candidate.score < CANDIDATE_MARGIN);
      const ends = new Set(close.map(candidate => candidate.line.at(-1)!.after.split(' ')[0]));
      const plain = close.filter(candidate => !candidate.line.some(move => move.flags.includes('e')));
      return close.length > 1 && ends.size === 1 && plain.length === 1 ? plain[0] : undefined;
    };
    const rememberAlternatives = (candidates: Candidate[]) => {
      // Only carry a fully considered set forward. Losing one possibility
      // could make a later continuation look uniquely determined.
      const close = candidates.filter(candidate => candidates[0].score - candidate.score < CANDIDATE_MARGIN);
      if (close.length <= MAX_DEFERRED_LINES) alternatives = close;
      reachableBurst = true;
    };
    const explain = (fen: string, unknownTurn: boolean, allowPair = true, allowBurst = false): Candidate | undefined => {
      const before = classes(fen);
      const changed = difference(before, top);
      if (confident < 54 || changed < 2 || changed > (allowBurst ? 16 : 12)) return;
      const noChange = score(before);
      const positions = [fen];
      if (unknownTurn) {
        const alternative = initialFen(fen.split(' ')[0], opposite(fenTurn(fen)), true);
        if (alternative) positions.push(alternative);
      }

      // Each accepted transition has to explain the reliable changes and
      // improve the evidence on every square it changes. Uncertain top classes
      // elsewhere may be ignored, for example when a cursor overlaps a piece.
      const supported = (i: number, tile: number) => at(i, tile) - at(i, before[i]) >= 0.45;
      const fits = (tiles: number[]) => tiles.every((tile, i) => {
        if (tile === before[i]) return at(i, tile) >= -1.6;
        return supported(i, tile);
      });
      const fromSquares = before.flatMap((tile, index) =>
        tile !== 0 && supported(index, 0) ? [squareName(index)] : []);
      const first = positions.flatMap(startFen => {
        const board = new Chess(startFen);
        return fromSquares.flatMap(square => board.moves({ square, verbose: true }).map(move => ({
          move, startFen, tiles: classes(move.after),
        })));
      });
      const makeCandidate = (line: Move[], startFen: string, tiles: number[]): Candidate[] => {
        if (!fits(tiles)) return [];
        const likelihood = score(tiles);
        if (likelihood < -10 || likelihood < noChange + 3.5) return [];
        const last = line.at(-1)!;
        const confirmed = matchesHighlight(last.lan);
        if (!confirmed && contradicted(last.lan, line.at(-2)?.lan ?? (fen === previous ? previousMove?.uci : undefined))) return [];
        if (!confirmed && ((holding && fen === previous) || unsettled.some(i => before[i] !== tiles[i]))) {
          // A moving frame cannot commit a move by itself. A later settled
          // endpoint can corroborate an otherwise exact legal prefix.
          if (!holding && !this.seeking && fen === previous && transitionOnly &&
              confident >= 62 && difference(tiles, top) === 0) rememberObserved(last.after);
          return [];
        }
        const hintBonus = Number(fenTurn(last.after) === turnHint) * 2 + Number(confirmed) * 3;
        return [{ line, startFen, score: likelihood + hintBonus }];
      };
      const singles = first.flatMap(({ move, startFen, tiles }) => makeCandidate([move], startFen, tiles));
      const single = choose(singles);
      if (single || !allowPair || noChange >= -10) return single;
      if (singles.length) {
        if (allowBurst) rememberAlternatives(singles);
        return;
      }

      const replies: Candidate[] = [];
      for (const { move, startFen, tiles } of first) {
        const destination = squareIndex(move.to);
        // The reply can replace the first mover on its destination. Other false
        // changes made by the first ply cannot be undone by the opposite side.
        if (changed < 3 || tiles.some((tile, i) => tile !== before[i] && i !== destination && !supported(i, tile))) continue;
        const replyBoard = new Chess(move.after);
        for (const square of fromSquares) {
          for (const reply of replyBoard.moves({ square, verbose: true })) {
            const after = classes(reply.after);
            if (after[squareIndex(move.from)] === before[squareIndex(move.from)] ||
                after[squareIndex(reply.from)] === before[squareIndex(reply.from)]) continue;
            replies.push(...makeCandidate([move, reply], startFen, after));
          }
        }
      }
      const pair = choose(replies);
      if (pair || !allowBurst || replies.length) {
        if (allowBurst && replies.length > 0 && !pair) rememberAlternatives(replies);
        return pair;
      }
      const required = before.flatMap((tile, i) => at(i, tile) < -1.6 ? [i] : []);
      if (confident < 58 || required.length < 2) return;
      let incompatibleBurst = false;
      const bursts = searchMoveBurst(positions, top, required, (startFen, uci) => {
        const board = new Chess(startFen);
        try {
          const line = uci.map(move => board.move(move));
          const last = line.at(-1)!;
          const tiles = classes(last.after);
          // On a frame that is still moving, only an exact board whose last
          // move the board itself marks may complete a burst.
          if (markedBurstOnly && (!matchesHighlight(last.lan) || difference(tiles, top) !== 0)) return;
          const candidate = makeCandidate(line, startFen, tiles)[0];
          // A shorter line can produce the same placement with a different
          // final move. Keep searching when the visible mark rules it out.
          if (candidate && highlights.length && !matchesHighlight(last.lan)) {
            incompatibleBurst = true;
            return;
          }
          if (candidate) {
            for (const move of line.slice(0, -1)) {
              if (observed.has(move.after)) candidate.score += 2;
            }
            candidate.times = line.map(move => observed.get(move.after) ?? time);
          }
          return candidate;
        } catch {
          return;
        }
      });
      const best = choose(bursts.candidates) ?? plainLine(bursts.candidates);
      if (bursts.exhausted || (!bursts.candidates.length && incompatibleBurst)) {
        reachableBurst = true;
        return;
      }
      if (bursts.candidates.length && !best) rememberAlternatives(bursts.candidates);
      return best;
    };

    if (previous && game) {
      const before = classes(previous);
      const changed = difference(before, top);
      if (confident >= 54 && changed === 0) {
        if (previousMove && !transitionOnly && !unsettled.length) this.provisional.delete(previousMove);
        this.deferred = [];
        this.observedBurst = undefined;
        if (turnHint && ply === 0 && this.turnUnknown.has(game.id)) {
          game.startFen = initialFen(placement, turnHint, true) ?? game.startFen;
          if (fenTurn(game.startFen) === turnHint && game.startTurnKnown === false) {
            game.startTurnKnown = true;
            this.land(game, ply, flipped);
          } else if (game.startFen !== previous) {
            this.land(game, ply, flipped);
          }
        }
        this.pending = null;
        this.seeking = false;
        game.flipped = flipped;
        return true;
      }

      // The unambiguous standard reset may start a new game during playback.
      // An explicit seek still restores the original starting position.
      const canRestore = (placement !== START || !!game.parent || this.seeking) &&
        unsettled.every(i => before[i] === top[i]);
      if (canRestore && game.parent && this.restore(placement, time, flipped, turnHint, true)) return true;
      const unknownTurn = ply === 0 && this.turnUnknown.has(game.id);
      if (!this.seeking) {
        const single = explain(previous, unknownTurn, false);
        if (single) return this.advance(game, ply, single, time, flipped);
        // A frame caught during a capture can look like a different legal
        // move. When the next reading is one move from the position before the
        // latest move, replace that move instead of opening a side line.
        if (previousMove && ply === game.moves.length && !transitionOnly &&
            (time - previousMove.videoTime <= CORRECTION_SECONDS || this.provisional.has(previousMove)) &&
            !this.games.some(line => line.parent?.gameId === game.id && line.parent.ply >= ply - 1)) {
          const parentFen = game.moves[ply - 2]?.fenAfter ?? game.startFen;
          const correction = explain(parentFen, false, false);
          if (correction && correction.line[0].lan !== previousMove.uci) {
            game.moves.length = ply - 1;
            return this.advance(game, ply - 1, correction, time, flipped);
          }
        }
      }
      if (canRestore && this.restore(placement, time, flipped, turnHint)) return true;
      const back = !transitionOnly && !unsettled.length && !holding && confident >= 62 ?
        this.extendBack(placement, top, time, flipped) : 'no';
      if (back !== 'no') return back === 'extended';
      const settled = !transitionOnly && !unsettled.length && !this.seeking && !holding;
      // A video can cut away before a fast sequence settles. A moving frame
      // may still finish the sequence when the board marks its last move.
      markedBurstOnly = !settled && !this.seeking && !holding && highlights.length > 0;
      const explanation = explain(previous, unknownTurn, true, settled || markedBurstOnly);
      markedBurstOnly = false;
      if (explanation) return this.advance(game, ply, explanation, time, flipped);
      if (!this.seeking && confident >= 54 && score(before) >= -10 && before.every((tile, i) => at(i, tile) >= -1.6)) {
        this.pending = null;
        return true;
      }

      if (settled && !reachableBurst && this.deferred.length) {
        const continued = this.deferred.flatMap(candidate => {
          const tip = candidate.line.at(-1)!.after;
          if (tip.split(' ')[0] === placement) return [candidate];
          const tail = explain(tip, false);
          if (!tail) return [];
          return [{
            line: [...candidate.line, ...tail.line], startFen: candidate.startFen,
            score: candidate.score + tail.score,
            times: [...candidate.times!, ...tail.line.map(() => time)],
          }];
        });
        const best = choose(continued);
        if (best) return this.advance(game, ply, best, time, flipped);
        if (continued.length > 1) rememberAlternatives(continued);
      }
      if (reachableBurst) {
        if (alternatives.length) {
          this.deferred = alternatives.map(candidate => ({
            ...candidate, times: candidate.times ?? candidate.line.map(() => time),
          }));
        }
        this.pending = null;
        return false;
      }
      if (transitionOnly || (holding && !this.seeking)) return false;
      if (canRestore && confident >= 60) {
        const branch = this.explainFromHistory(top, explain);
        if (branch) return this.advance(branch.game, branch.ply, branch.candidate, time, flipped);
      }
      if (!this.seeking && changed < MIN_JUMP_SQUARES && placement !== START && game.moves.length > 0) return false;
    }

    if (transitionOnly || confident < 62) return false;
    const guessedTurn = turnHint ?? 'w';
    const fen = placement === START ? DEFAULT_POSITION :
      initialFen(placement, guessedTurn, true) ?? initialFen(placement, opposite(guessedTurn), true);
    if (!fen) return false;
    // A full starting position is not a plausible misreading, so a cut to a
    // new game starts it at once. Other positions wait for a second reading.
    if (previous && placement !== START && this.pending?.placement !== placement) {
      this.pending = { placement, time };
      return false;
    }
    const unknown = placement !== START &&
      !!initialFen(placement, opposite(fenTurn(fen)), true);
    const turnKnown = !unknown || turnHint === fenTurn(fen);
    if (!this.seeking && game && previous && !game.parent && game.moves.length === 0 &&
        placement !== START && previous.split(' ')[0] !== START && difference(classes(previous), top) < MIN_JUMP_SQUARES) {
      // The first observation may show a held or premoved piece. A clean,
      // repeated board can replace this provisional start before any move.
      game.startFen = fen;
      game.startTurnKnown = turnKnown;
      game.startVideoTime = this.pending?.time ?? time;
      game.flipped = flipped;
      if (unknown) this.turnUnknown.add(game.id);
      else this.turnUnknown.delete(game.id);
    } else {
      this.start(fen, this.pending?.time ?? time, flipped, unknown).startTurnKnown = turnKnown;
    }
    this.pending = null;
    this.seeking = false;
    return true;
  }

  private advance(game: TrackedGame, ply: number, candidate: Candidate, time: number, flipped: boolean): true {
    if (ply === 0 && game.moves.length === 0) {
      game.startFen = candidate.startFen;
      game.startTurnKnown = true;
    }
    this.turnUnknown.delete(game.id);
    let next = ply;
    let destination = game;
    for (const [index, move] of candidate.line.entries()) {
      const moveTime = candidate.times?.[index] ?? time;
      if (destination.moves[next] && destination.moves[next].uci !== move.lan) {
        const parent = { gameId: destination.id, ply: next };
        destination = this.games.find(line => line.parent?.gameId === parent.gameId &&
          line.parent.ply === parent.ply && line.moves[0]?.uci === move.lan) ??
          this.start(move.before, moveTime, flipped, false, parent);
        next = 0;
      }
      if (!destination.moves[next]) {
        const recorded = { uci: move.lan, san: move.san, fenAfter: move.after, videoTime: moveTime };
        destination.moves.push(recorded);
        if (this.transitionReading) this.provisional.add(recorded);
      }
      next++;
    }
    this.land(destination, next, flipped);
    return true;
  }

  private explainFromHistory(top: number[], explain: (fen: string, unknown: boolean, allowPair: boolean) => Candidate | undefined) {
    const game = this.game;
    // A cut between related analysis positions can skip the rewind frame.
    // Compare tight one-move neighbors of the current game's existing line.
    const rootId = game?.parent?.gameId ?? game?.id;
    const options: { game: TrackedGame; ply: number; candidate: Candidate }[] = [];
    for (const section of this.games) {
      if (section.id !== rootId && section.parent?.gameId !== rootId) continue;
      for (let ply = 0; ply <= section.moves.length; ply++) {
        if (section === game && ply === this.current?.ply) continue;
        const fen = section.moves[ply - 1]?.fenAfter ?? section.startFen;
        if (difference(classes(fen), top) > 4) continue;
        const candidate = explain(fen, ply === 0 && this.turnUnknown.has(section.id), false);
        if (candidate) options.push({ game: section, ply, candidate });
      }
    }
    options.sort((a, b) => b.candidate.score - a.candidate.score || Number(!!a.game.parent) - Number(!!b.game.parent));
    const [best, second] = options;
    return best && (!second || best.candidate.score - second.candidate.score >= 1.5 ||
      best.candidate.line[0].lan === second.candidate.line[0].lan) ? best : undefined;
  }

  /**
   * A presenter can step back through a game whose start the video never
   * showed. A position one or two moves before the first position seen
   * extends that game backwards instead of opening a new one.
   */
  private extendBack(placement: string, top: number[], time: number, flipped: boolean): 'no' | 'wait' | 'extended' {
    const game = this.game;
    const root = game?.parent ? this.games.find(({ id }) => id === game.parent!.gameId) : game;
    // Only a game with recorded moves is clearly established enough to grow.
    if (!root || root.parent || !root.moves.length || placement === START) return 'no';
    const [target, targetTurn] = root.startFen.split(' ');
    if (target === START || difference(classes(root.startFen), top) > 8) return 'no';
    const lines: Move[][] = [];
    for (const turn of ['w', 'b'] as const) {
      const fen = initialFen(placement, turn, true);
      if (!fen) continue;
      for (const first of new Chess(fen).moves({ verbose: true })) {
        if (first.after.split(' ')[0] === target) {
          lines.push([first]);
          continue;
        }
        if (difference(classes(first.after), classes(root.startFen)) > 4) continue;
        for (const second of new Chess(first.after).moves({ verbose: true })) {
          if (second.after.split(' ')[0] === target) lines.push([first, second]);
        }
      }
    }
    const fitting = lines.filter(line => root.startTurnKnown === false || fenTurn(line.at(-1)!.after) === targetTurn);
    const shortest = fitting.filter(line => line.length === Math.min(...fitting.map(({ length }) => length)));
    if (shortest.length !== 1) return 'no';
    // A single frame can be a held piece or a cut. Wait for a second reading.
    if (this.pending?.placement !== placement) {
      this.pending = { placement, time };
      return 'wait';
    }
    const [line] = shortest;
    const shift = line.length;
    if (root.moves.length === 0) root.startTurnKnown = true;
    root.startFen = line[0].before;
    root.startVideoTime = time;
    root.moves.unshift(...line.map(move => ({ uci: move.lan, san: move.san, fenAfter: move.after, videoTime: time })));
    for (const section of this.games) {
      if (section.parent?.gameId === root.id) section.parent = { ...section.parent, ply: section.parent.ply + shift };
    }
    this.turnUnknown.delete(root.id);
    this.land(root, 0, flipped);
    return 'extended';
  }

  private restore(placement: string, time: number, flipped: boolean, turnHint?: Color, mainTipOnly = false): boolean {
    const matches: { game: TrackedGame; ply: number; turn: Color; distance: number }[] = [];
    for (const game of this.games) {
      if (mainTipOnly && game.parent) continue;
      for (let ply = mainTipOnly ? game.moves.length : 0; ply <= game.moves.length; ply++) {
        const move = game.moves[ply - 1];
        const fen = move?.fenAfter ?? game.startFen;
        if (fen.split(' ')[0] !== placement) continue;
        matches.push({ game, ply, turn: fenTurn(fen), distance: Math.abs(time - (move?.videoTime ?? game.startVideoTime)) });
      }
    }
    matches.sort((a, b) =>
      Number(b.turn === turnHint) - Number(a.turn === turnHint) ||
      Number(!b.game.parent && b.ply === b.game.moves.length) - Number(!a.game.parent && a.ply === a.game.moves.length) ||
      Number(!!a.game.parent) - Number(!!b.game.parent) || a.distance - b.distance);
    const best = matches[0];
    if (!best) return false;
    this.land(best.game, best.ply, flipped);
    return true;
  }

  private land(game: TrackedGame, ply: number, flipped: boolean): void {
    game.flipped = flipped;
    this.deferred = [];
    this.current = { gameId: game.id, ply };
    this.pending = null;
    this.seeking = false;
  }

  private start(fen: string, time: number, flipped: boolean, turnUnknown: boolean, parent?: TrackedGame['parent']): TrackedGame {
    const game: TrackedGame = {
      id: String(this.games.length + 1), startFen: fen, startVideoTime: time, flipped, moves: [],
      ...(parent ? { parent } : {}),
    };
    this.deferred = [];
    this.games.push(game);
    this.current = { gameId: game.id, ply: 0 };
    if (turnUnknown) this.turnUnknown.add(game.id);
    return game;
  }
}
