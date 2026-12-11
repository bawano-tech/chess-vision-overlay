import { PIECE_CLASSES, type PieceCode } from '../shared/contracts';
import type { GrayImage } from './board-finder';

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

/** Pawn-direction fallback adapted from fenshot fen.ts (MIT).
 * Copyright (c) 2026 SORTINO LABS S.R.L. (kibitzo.com).
 * Full license in public/models/FENSHOT-LICENSE.txt.
 */
export function inferOrientation(probabilities: Float32Array, board?: GrayImage, previous?: boolean, image?: ImageData): boolean {
  const fromCoordinates = board && coordinateOrientation(board);
  if (fromCoordinates !== undefined) return fromCoordinates;
  if (previous !== undefined) return previous;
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

/** Infer the turn only when there are two same-tint outlier squares and
 * the destination is occupied. Text, the cursor and multi-square arrows
 * should not produce a turn hint. */
function highlightedMove(board: ImageData, pieces: Array<PieceCode | null>): { from: number; to: number; piece: PieceCode } | undefined {
  const colors: number[][] = [];
  for (let i = 0; i < 64; i++) {
    const row = i >> 3;
    const col = i & 7;
    const color: number[] = [];
    for (let channel = 0; channel < 3; channel++) {
      const samples: number[] = [];
      for (const fy of [0.16, 0.84]) {
        for (const fx of [0.16, 0.84]) {
          const x = Math.floor((col + fx) * board.width / 8);
          const y = Math.floor((row + fy) * board.height / 8);
          samples.push(board.data[(y * board.width + x) * 4 + channel]);
        }
      }
      samples.sort((a, b) => a - b);
      color[channel] = (samples[1] + samples[2]) / 2;
    }
    colors.push(color);
  }
  const parity = (index: number) => ((index >> 3) + index) & 1;
  const bases = [0, 1].map((p) => [0, 1, 2].map((c) => colors.filter((_, i) => parity(i) === p)
    .map((color) => color[c]).sort((a, b) => a - b)[16]));
  const shifts = colors.map((color, i) => color.map((value, c) => value - bases[parity(i)][c]));
  const highlights = shifts.flatMap((shift, i) => Math.hypot(...shift) >= 26 ? [i] : []);
  if (highlights.length !== 2) return;
  const [a, b] = highlights;
  const dot = shifts[a].reduce((sum, value, c) => sum + value * shifts[b][c], 0);
  if (dot / (Math.hypot(...shifts[a]) * Math.hypot(...shifts[b])) < 0.45) return;
  if (!!pieces[a] === !!pieces[b]) return;
  return pieces[a] ? { from: b, to: a, piece: pieces[a] } : { from: a, to: b, piece: pieces[b]! };
}

export function inferTurn(board: ImageData, probabilities: Float32Array): 'w' | 'b' | undefined {
  const move = highlightedMove(board, readPieces(probabilities));
  if (move) return move.piece === move.piece.toUpperCase() ? 'b' : 'w';
}
