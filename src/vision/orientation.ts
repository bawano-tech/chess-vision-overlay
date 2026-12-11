import { DEFAULT_POSITION } from 'chess.js';
import { PIECE_CLASSES, type PieceCode } from '../shared/contracts';
import type { GrayImage } from './board-finder';
import type { MoveHighlight } from './game-tracker';

export function readPieces(probabilities: Float32Array): Array<PieceCode | null> {
  const size = PIECE_CLASSES.length;
  return Array.from({ length: 64 }, (_, square) => {
    const row = square * size;
    let best = 0;
    for (let piece = 1; piece < size; piece++) {
      if (probabilities[row + piece] > probabilities[row + best]) best = piece;
    }
    return PIECE_CLASSES[best];
  });
}

const opening = DEFAULT_POSITION.split(' ')[0].replaceAll('/', '').replace(/[1-8]/g, digit => '.'.repeat(Number(digit)));

/** Match the exact opening in either display orientation. */
export function openingOrientation(probabilities: Float32Array): boolean | undefined {
  const pieces = readPieces(probabilities).map(piece => piece ?? '.');
  if (pieces.join('') === opening) return false;
  if (pieces.reverse().join('') === opening) return true;
}

const GLYPH_WIDTH = 6;
const GLYPH_HEIGHT = 8;
type Glyph = { pixels: Float32Array; ratio: number };
let templates: Map<string, Glyph[]> | undefined;

function normalizedGlyph(data: Float32Array, width: number, height: number): Glyph | null {
  let left = width, right = -1, top = height, bottom = -1;
  let ink = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[y * width + x] < 0.39) continue;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
      ink++;
    }
  }
  const w = right - left + 1;
  const h = bottom - top + 1;
  if (ink < 5 || h < 4 || h > height * 0.94 || w > width * 0.94) return null;
  const pixels = new Float32Array(GLYPH_WIDTH * GLYPH_HEIGHT);
  for (let y = 0; y < GLYPH_HEIGHT; y++) {
    for (let x = 0; x < GLYPH_WIDTH; x++) {
      let sum = 0;
      for (const dy of [0.2, 0.5, 0.8]) {
        for (const dx of [0.2, 0.5, 0.8]) {
          sum += data[(top + Math.floor((y + dy) * h / GLYPH_HEIGHT)) * width + left + Math.floor((x + dx) * w / GLYPH_WIDTH)];
        }
      }
      pixels[y * GLYPH_WIDTH + x] = sum / 9;
    }
  }
  return { pixels, ratio: w / h };
}

function glyphTemplates(): Map<string, Glyph[]> {
  if (templates) return templates;
  templates = new Map();
  const canvas = new OffscreenCanvas(32, 32);
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  for (const char of '12345678abcdefgh') {
    const glyphs: Glyph[] = [];
    for (const font of ['bold 15px sans-serif', '13px sans-serif', '10px sans-serif', 'bold 12px monospace']) {
      ctx.clearRect(0, 0, 32, 32);
      ctx.font = font;
      ctx.fillText(char, 4, 20);
      const rgba = ctx.getImageData(0, 0, 32, 32).data;
      const glyph = normalizedGlyph(Float32Array.from({ length: 1024 }, (_, i) => rgba[i * 4 + 3] / 255), 32, 32);
      if (glyph) glyphs.push(glyph);
    }
    templates.set(char, glyphs);
  }
  return templates;
}

function glyphDistance(glyph: Glyph, char: string): number {
  return Math.min(...glyphTemplates().get(char)!.map((template) => {
    let mass = 0;
    for (let i = 0; i < glyph.pixels.length; i++) mass += Math.abs(glyph.pixels[i] - template.pixels[i]);
    return mass / glyph.pixels.length + 0.19 * Math.abs(glyph.ratio - template.ratio);
  }));
}

/** Inspect the small corner labels printed inside the board. A strip must
 * match several expected digits or letters in the same orientation. */
function coordinateOrientation(board: GrayImage): boolean | undefined {
  if (typeof OffscreenCanvas === 'undefined') return;
  const tw = board.width / 8;
  const th = board.height / 8;
  const w = Math.round(tw * 0.27);
  const h = Math.round(th * 0.29);
  if (w < 7 || h < 7) return;
  let total = 0;
  for (const layout of ['left-top', 'right-top', 'left-bottom', 'right-bottom', 'bottom-left', 'bottom-right', 'top-left', 'top-right']) {
    const [strip, corner] = layout.split('-');
    const ranks = strip === 'left' || strip === 'right';
    const normal = ranks ? '87654321' : 'abcdefgh';
    let votes = 0, difference = 0;
    for (let i = 0; i < 8; i++) {
      const row = ranks ? i : strip === 'top' ? 0 : 7;
      const col = ranks ? strip === 'left' ? 0 : 7 : i;
      const x = Math.round(col * tw + (strip === 'right' || corner === 'right' ? tw - w : 0));
      const y = Math.round(row * th + (strip === 'bottom' || corner === 'bottom' ? th - h : 0));
      const crop = new Float32Array(w * h);
      for (let j = 0; j < h; j++) {
        crop.set(board.data.subarray((y + j) * board.width + x, (y + j) * board.width + x + w), j * w);
      }
      const levels = crop.slice().sort();
      const background = levels[Math.floor(levels.length / 2)];
      const dark = background - levels[Math.floor(levels.length * 0.02)];
      const bright = levels[Math.floor(levels.length * 0.98)] - background;
      if (Math.max(dark, bright) < 20) continue;
      const contrast = Math.max(dark, bright);
      const polarity = bright > dark ? 1 : -1;
      const ink = crop.map((value) => Math.min(1, Math.max(0, (value - background) * polarity / contrast)));
      const glyph = normalizedGlyph(ink, w, h);
      if (!glyph) continue;
      const whiteBottom = glyphDistance(glyph, normal[i]);
      const blackBottom = glyphDistance(glyph, normal[7 - i]);
      if (Math.min(whiteBottom, blackBottom) > 0.33 || Math.abs(whiteBottom - blackBottom) < 0.055) continue;
      votes++;
      difference += blackBottom - whiteBottom;
    }
    if (votes >= 3 && Math.abs(difference) >= 0.23) total += difference;
  }
  return Math.abs(total) >= 0.23 ? total < 0 : undefined;
}

/** True when reading the board with `flipped` puts nearly every pawn four or more ranks from its
 * home rank. That happens when the orientation is wrong (for example, a video's next game is shown
 * from the other side on the same board), and almost never in a real game. */
export function mirroredByPawns(pieces: ReadonlyArray<PieceCode | null>, flipped: boolean): boolean {
  let count = 0, advance = 0;
  pieces.forEach((piece, index) => {
    if (piece !== 'P' && piece !== 'p') return;
    const row = flipped ? 7 - (index >> 3) : index >> 3; // 0 is rank 8
    advance += piece === 'P' ? 6 - row : row - 1;
    count++;
  });
  return count >= 6 && advance >= 3.5 * count;
}

/** Pawn-direction fallback adapted from fenshot fen.ts (MIT).
 * Copyright (c) 2026 SORTINO LABS S.R.L. (kibitzo.com).
 * Full license in public/models/FENSHOT-LICENSE.txt.
 */
export function inferOrientation(probabilities: Float32Array, board?: GrayImage, previous?: boolean, image?: ImageData): boolean {
  const fromCoordinates = board && coordinateOrientation(board);
  if (fromCoordinates !== undefined) return fromCoordinates;
  if (previous !== undefined) return mirroredByPawns(readPieces(probabilities), previous) ? !previous : previous;
  const pieces = readPieces(probabilities);
  const highlight = image && highlightedMove(image, pieces);
  if (highlight && (highlight.to >> 3) !== (highlight.from >> 3) && highlight.piece.toLowerCase() === 'p') {
    const down = (highlight.to >> 3) > (highlight.from >> 3);
    return highlight.piece === 'P' ? down : !down;
  }
  const meanRow = (code: PieceCode): number | undefined => {
    const rows = pieces.flatMap((piece, index) => piece === code ? [index >> 3] : []);
    return rows.length ? rows.reduce((a, b) => a + b, 0) / rows.length : undefined;
  };
  const whitePawns = meanRow('P');
  const blackPawns = meanRow('p');
  if (whitePawns !== undefined && blackPawns !== undefined && Math.abs(whitePawns - blackPawns) >= 0.8) {
    return whitePawns < blackPawns;
  }
  const whiteKing = meanRow('K');
  const blackKing = meanRow('k');
  if (whiteKing === 7 && (blackKing ?? 7) <= 2) return false;
  if (whiteKing === 0 && (blackKing ?? 0) >= 5) return true;
  return (whitePawns ?? whiteKing ?? 4) < (blackPawns ?? blackKing ?? 3);
}

function plausibleGeometry(from: number, to: number, piece: PieceCode): boolean {
  const x = Math.abs((from & 7) - (to & 7));
  const y = Math.abs((from >> 3) - (to >> 3));
  switch (piece.toLowerCase()) {
    case 'p': return (x <= 1 && y === 1) || (x === 0 && y === 2);
    case 'n': return x * y === 2 || (x <= 1 && y === 1 && ((to >> 3) % 7 === 0));
    case 'b': return x === y || (x === 0 && y === 1 && ((to >> 3) % 7 === 0));
    case 'r': return x === 0 || y === 0 || (x === 1 && y === 1 && ((to >> 3) % 7 === 0));
    case 'q': return x === 0 || y === 0 || x === y;
    case 'k': return (x <= 1 && y <= 1) || (x === 2 && y === 0);
    default: return false;
  }
}

/** Compare corner colours with unmarked squares of the same parity. The
 * chroma shift distinguishes paired highlights from changes in wood grain,
 * shadows, white captions and red annotations. */
function highlightedMoves(board: ImageData, pieces: Array<PieceCode | null>): MoveHighlight[] {
  const median = (values: number[]) => {
    values.sort((a, b) => a - b);
    return (values[(values.length - 1) >> 1] + values[values.length >> 1]) / 2;
  };
  const parity = (index: number) => ((index >> 3) + index) & 1;
  const backgroundShifts = (offsets: readonly number[]) => {
    const colors: number[][] = [];
    for (let i = 0; i < 64; i++) {
      const row = i >> 3;
      const col = i & 7;
      const redBlue: number[] = [];
      const greenBlue: number[] = [];
      for (const fy of offsets) {
        for (const fx of offsets) {
          const x = Math.floor((col + fx) * board.width / 8);
          const y = Math.floor((row + fy) * board.height / 8);
          const pixel = (y * board.width + x) * 4;
          redBlue.push(board.data[pixel] - board.data[pixel + 2]);
          greenBlue.push(board.data[pixel + 1] - board.data[pixel + 2]);
        }
      }
      colors.push([median(redBlue), median(greenBlue)]);
    }
    const bases = [0, 1].map(p => [0, 1].map(c => median(colors.filter((_, i) => parity(i) === p).map(color => color[c]))));
    return colors.map(([red, green], index) => {
      const x = red - bases[parity(index)][0];
      const y = green - bases[parity(index)][1];
      return { index, x, y, red, green };
    });
  };
  const shifts = backgroundShifts([0.13, 0.20, 0.80, 0.87]);
  const highlights = shifts.filter(({ x, y }) => y >= 13 && (x >= 13 || y >= 22))
    .map(shift => ({ ...shift, magnitude: Math.hypot(shift.x, shift.y) }));
  if (highlights.length > 6) return [];
  const pairs: (MoveHighlight & { score: number })[] = [];
  for (const from of highlights) {
    if (pieces[from.index]) continue;
    for (const to of highlights) {
      const piece = pieces[to.index];
      if (!piece || !plausibleGeometry(from.index, to.index, piece)) continue;
      const similarity = (from.x * to.x + from.y * to.y) / (from.magnitude * to.magnitude);
      if (similarity < 0.85) continue;
      pairs.push({ from: from.index, to: to.index, piece, score: similarity * Math.min(from.magnitude, to.magnitude) });
    }
  }
  pairs.sort((a, b) => b.score - a.score);
  const best = pairs[0];
  if (best) return pairs.filter(pair => pair.score > best.score / 1.18);

  // A pale pink tint may lower green-blue contrast on both square colors.
  // Require just two marked backgrounds with a comparable red-green shift.
  const pinkPair = (backgrounds: typeof shifts, faint = false): MoveHighlight[] => {
    const warm = backgrounds.filter(({ x, y, red, green }) =>
      red >= 42 && green >= 15 && (faint ? y <= -3 && x - y >= 8 : x - y >= 10));
    if (warm.length !== 2) return [];
    const [a, b] = warm;
    const da = a.x - a.y;
    const db = b.x - b.y;
    if (Math.min(da, db) < Math.max(da, db) * (faint ? 0.4 : 0.55) || !!pieces[a.index] === !!pieces[b.index]) return [];
    const [from, to] = pieces[a.index] ? [b.index, a.index] : [a.index, b.index];
    const piece = pieces[to]!;
    return plausibleGeometry(from, to, piece) ? [{ from, to, piece }] : [];
  };
  const pink = pinkPair(shifts);
  // Large pieces and arrows can occupy the inner corners of the square.
  // Take a second look closer to the edges before discarding a faint pair.
  return pink.length ? pink : pinkPair(backgroundShifts([0.10, 0.20, 0.80, 0.90]), true);
}

function highlightedMove(board: ImageData, pieces: Array<PieceCode | null>): MoveHighlight | undefined {
  const candidates = highlightedMoves(board, pieces);
  return candidates.length === 1 ? candidates[0] : undefined;
}

export function inferMoveHighlights(board: ImageData, probabilities: Float32Array): MoveHighlight[] {
  return highlightedMoves(board, readPieces(probabilities));
}

export function turnAfterHighlights(moves: readonly MoveHighlight[]): 'w' | 'b' | undefined {
  const [first] = moves;
  if (!first) return;
  const white = (piece: PieceCode) => piece === piece.toUpperCase();
  if (moves.every(move => white(move.piece) === white(first.piece))) return white(first.piece) ? 'b' : 'w';
}

export function inferTurn(board: ImageData, probabilities: Float32Array): 'w' | 'b' | undefined {
  return turnAfterHighlights(inferMoveHighlights(board, probabilities));
}
