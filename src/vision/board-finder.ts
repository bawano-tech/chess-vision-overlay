/** Adapted from fenshot detect.ts, MIT.
 * Copyright (c) 2026 SORTINO LABS S.R.L. (kibitzo.com)
 * Full license in public/models/FENSHOT-LICENSE.txt.
 */
import type { VideoRect } from '../shared/contracts';

export interface BoardCorners {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface GrayImage {
  data: Float32Array;
  width: number;
  height: number;
}

function max(arr: ArrayLike<number>, from: number, to: number): number {
  let m = -Infinity;
  for (let i = from; i < to; i++) if (arr[i] > m) m = arr[i];
  return m;
}

/** np.gradient semantics: central differences, one-sided at edges. */
function gradientRows(img: GrayImage): Float32Array {
  const { data, width, height } = img;
  const out = new Float32Array(width * height);
  for (let x = 0; x < width; x++) {
    out[x] = data[width + x] - data[x];
    const last = (height - 1) * width;
    out[last + x] = data[last + x] - data[last - width + x];
  }
  for (let y = 1; y < height - 1; y++) {
    for (let x = 0; x < width; x++) {
      out[y * width + x] = (data[(y + 1) * width + x] - data[(y - 1) * width + x]) / 2;
    }
  }
  return out;
}

function gradientCols(img: GrayImage): Float32Array {
  const { data, width, height } = img;
  const out = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    out[row] = data[row + 1] - data[row];
    out[row + width - 1] = data[row + width - 1] - data[row + width - 2];
    for (let x = 1; x < width - 1; x++) {
      out[row + x] = (data[row + x + 1] - data[row + x - 1]) / 2;
    }
  }
  return out;
}

/** hough[i] = sum(positive part along axis) * sum(negative part along axis). */
function houghResponse(grad: Float32Array, width: number, height: number, axis: "rows" | "cols"): Float64Array {
  const n = axis === "rows" ? height : width;
  const pos = new Float64Array(n);
  const neg = new Float64Array(n);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const g = grad[y * width + x];
      const i = axis === "rows" ? y : x;
      if (g > 0) pos[i] += g;
      else neg[i] -= g;
    }
  }
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) out[i] = pos[i] * neg[i];
  return out;
}

/** Faithful port of nonmax_suppress_1d (including its edge quirks:
 *  strict < against the left window, <= against the right window). */
function nonmaxSuppress(arr: Float64Array, winsize = 3): Float64Array {
  const out = Float64Array.from(arr);
  const n = arr.length;
  for (let i = 0; i < n; i++) {
    const left = i === 0 ? 0 : max(arr, Math.max(0, i - winsize), i);
    const right = i >= n - 2 ? 0 : max(arr, i + 1, Math.min(n - 1, i + winsize));
    if (arr[i] < left || arr[i] <= right) out[i] = 0;
  }
  return out;
}

function median(arr: number[]): number {
  const s = arr.slice().sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

const BACKGROUND_SAMPLES: Array<[number, number]> = [
  [0.16, 0.16],
  [0.84, 0.16],
  [0.16, 0.84],
  [0.84, 0.84],
];

/** Background brightness of one tile: the median of small patches at its
 *  corners. Null when the tile lies mostly outside the image. */
function tileBackground(img: GrayImage, x: number, y: number, tw: number, th: number, patch: number): number | null {
  const vals: number[] = [];
  for (const [fx, fy] of BACKGROUND_SAMPLES) {
    const cx = Math.round(x + fx * tw);
    const cy = Math.round(y + fy * th);
    let sum = 0;
    let n = 0;
    for (let py = Math.max(0, cy - patch); py <= Math.min(img.height - 1, cy + patch); py++) {
      for (let px = Math.max(0, cx - patch); px <= Math.min(img.width - 1, cx + patch); px++) {
        sum += img.data[py * img.width + px];
        n++;
      }
    }
    if (n) vals.push(sum / n);
  }
  return vals.length < 2 ? null : median(vals);
}

/**
 * How much a box looks like a chessboard, whatever stands on it: the
 * Pearson correlation (-1..1) between the 64 tile backgrounds and the
 * chessboard colouring. A box on a real board scores high in any theme;
 * a box that hangs off the board, or sits at the wrong scale, mixes page
 * background into the tiles and scores low. Patches average over a few
 * pixels, so hatched dark squares read as their mean grey.
 */
export function boardness(img: GrayImage, box: BoardCorners): number {
  const tw = (box.x1 - box.x0) / 8;
  const th = (box.y1 - box.y0) / 8;
  if (tw < 6 || th < 6) return -1;
  const patch = Math.max(1, Math.round(tw / 10));
  const backgrounds: number[] = [];
  const colours: number[] = [];
  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      const bg = tileBackground(img, box.x0 + c * tw, box.y0 + r * th, tw, th, patch);
      if (bg === null) continue;
      backgrounds.push(bg);
      colours.push((r + c) % 2 === 0 ? 1 : -1);
    }
  }
  if (backgrounds.length < 48) return -1;
  const meanBg = backgrounds.reduce((a, b) => a + b, 0) / backgrounds.length;
  const meanCol = colours.reduce((a, b) => a + b, 0) / colours.length;
  let cov = 0;
  let varBg = 0;
  let varCol = 0;
  for (let i = 0; i < backgrounds.length; i++) {
    cov += (backgrounds[i] - meanBg) * (colours[i] - meanCol);
    varBg += (backgrounds[i] - meanBg) ** 2;
    varCol += (colours[i] - meanCol) ** 2;
  }
  return varBg > 0 && varCol > 0 ? cov / Math.sqrt(varBg * varCol) : 0;
}


interface AxisGrid { start: number; span: number; strength: number }

/** Vote for a seven-line progression, allowing two obscured interior lines. */
function projectedGrids(response: Float64Array, maxSpan: number): AxisGrid[] {
  const peaks = nonmaxSuppress(response);
  const positions = Array.from(peaks.keys()).filter((i) => peaks[i] > 0)
    .sort((a, b) => peaks[b] - peaks[a]).slice(0, 60).sort((a, b) => a - b);
  const peak = max(peaks, 0, peaks.length);
  const nearby = new Float32Array(peaks.length);
  for (let i = 0; i < nearby.length; i++) {
    nearby[i] = Math.sqrt(max(peaks, Math.max(i - 2, 0), Math.min(i + 3, peaks.length)) / peak);
  }
  const grids: AxisGrid[] = [];
  for (let i = 0; i < positions.length; i++) {
    for (let j = i + 1; j < positions.length; j++) {
      const delta = positions[j] - positions[i];
      for (let steps = 2; steps <= 6; steps++) {
        const tile = delta / steps;
        if (tile < 9 || tile * 8 > maxSpan) continue;
        for (let line = 1; line + steps <= 7; line++) {
          const start = positions[i] - line * tile + 0.5;
          if (start < -3 || start + 8 * tile > peaks.length + 3) continue;
          let strength = 0;
          let votes = 0;
          for (let k = 1; k <= 7; k++) {
            const value = nearby[Math.floor(start + k * tile)];
            strength += Math.min(value, 0.8);
            votes += Number(value > 0.055);
          }
          if (votes >= 5) grids.push({ start, span: 8 * tile, strength });
        }
      }
    }
  }
  grids.sort((a, b) => b.strength - a.strength);
  const selected: AxisGrid[] = [];
  for (const grid of grids) {
    if (selected.some((other) => Math.abs(other.start - grid.start) < 3 &&
      Math.abs(other.start + other.span - grid.start - grid.span) < 4)) continue;
    selected.push(grid);
    if (selected.length >= 24) break;
  }
  return selected;
}

function corners(rect: VideoRect): BoardCorners {
  return { x0: rect.x, y0: rect.y, x1: rect.x + rect.width, y1: rect.y + rect.height };
}

function pixel(image: GrayImage, x: number, y: number): number {
  const px = Math.min(image.width - 1, Math.max(0, Math.round(x)));
  const py = Math.min(image.height - 1, Math.max(0, Math.round(y)));
  return image.data[py * image.width + px];
}

/** Coarse checkerboard correlation for the geometry search. Near-corner probes
 * avoid the piece silhouettes. Reward alternating contrast as well as consistency. */
function gridScore(image: GrayImage, rect: VideoRect): number {
  if (rect.x < -3 || rect.y < -3 || rect.x + rect.width > image.width + 3 ||
    rect.y + rect.height > image.height + 3) return 0;
  let sum = 0;
  let squares = 0;
  let alternating = 0;
  const tw = rect.width / 8;
  const th = rect.height / 8;
  for (let row = 0; row < 8; row++) {
    const top = rect.y + row * th;
    for (let col = 0; col < 8; col++) {
      const left = rect.x + col * tw;
      const v = (pixel(image, left + 0.19 * tw, top + 0.18 * th) +
        pixel(image, left + 0.81 * tw, top + 0.18 * th) +
        pixel(image, left + 0.19 * tw, top + 0.82 * th) +
        pixel(image, left + 0.81 * tw, top + 0.82 * th)) / 4;
      sum += v;
      squares += v * v;
      alternating += (row + col) % 2 ? -v : v;
    }
  }
  const variance = squares - sum * sum / 64;
  return variance > 0 ? Math.max(0, alternating * Math.abs(alternating) / Math.sqrt(64 * variance)) / 32 : 0;
}

/** In a local crop, find each interior edge by signed, alternating differences
 * near intersections. Regress the seven edge measurements to subpixel bounds. */
function refineAxis(image: GrayImage, rect: VideoRect, vertical: boolean): [number, number] {
  const start = vertical ? rect.y : rect.x;
  const tile = (vertical ? rect.height : rect.width) / 8;
  const across = vertical ? rect.x : rect.y;
  const crossTile = (vertical ? rect.width : rect.height) / 8;
  const radius = Math.max(2, Math.round(tile * 0.21));
  const edges: Array<{ line: number; at: number; weight: number }> = [];
  for (let line = 1; line <= 7; line++) {
    const center = Math.round(start + line * tile);
    const scores: number[] = [];
    for (let shift = -radius; shift <= radius; shift++) {
      const position = center + shift;
      let strength = 0;
      for (let cell = 0; cell < 8; cell++) {
        const sign = (cell + line) % 2 ? -1 : 1;
        for (const probe of [0.19, 0.81]) {
          const cross = across + (cell + probe) * crossTile;
          const before = vertical ? pixel(image, cross, position - 1) : pixel(image, position - 1, cross);
          const after = vertical ? pixel(image, cross, position) : pixel(image, position, cross);
          strength += Math.max(-35, Math.min(35, (after - before) * sign));
        }
      }
      scores.push(Math.max(0, strength));
    }
    const peak = Math.max(...scores);
    if (peak < 35) continue;
    const i = scores.indexOf(peak);
    const left = scores[i - 1] ?? 0;
    const right = scores[i + 1] ?? 0;
    const offset = (right - left) / (2 * Math.max(1, 2 * peak - left - right));
    edges.push({ line, at: center - radius + i + offset, weight: peak });
  }
  if (edges.length < 4) return [start, tile * 8];
  // Remove edges that follow a piece or an arrow instead of the grid.
  const offsets = edges.map(({ line, at }) => at - (start + line * tile));
  const typical = median(offsets);
  const inliers = edges.filter((_, i) => Math.abs(offsets[i] - typical) <= Math.max(1.8, tile * 0.12));
  if (inliers.length < 4) return [start, tile * 8];
  let w = 0, x = 0, y = 0, xx = 0, xy = 0;
  for (const { line, at, weight } of inliers) {
    w += weight;
    x += line * weight;
    y += at * weight;
    xx += line * line * weight;
    xy += line * at * weight;
  }
  const spacing = (w * xy - x * y) / (w * xx - x * x);
  return [(y - spacing * x) / w, spacing * 8];
}

function refine(image: GrayImage, rect: VideoRect): VideoRect {
  const [x, width] = refineAxis(image, rect, false);
  const [y, height] = refineAxis(image, { ...rect, x, width }, true);
  return { x, y, width, height };
}

export function verifyBoard(image: GrayImage, rect: VideoRect): boolean {
  return gridScore(image, rect) > 5 && boardness(image, corners(rect)) > 0.55;
}

export function findBoard(image: GrayImage): VideoRect | null {
  const maxSpan = Math.min(image.width, image.height) + 3;
  const x = projectedGrids(houghResponse(gradientCols(image), image.width, image.height, 'cols'), maxSpan);
  const y = projectedGrids(houghResponse(gradientRows(image), image.width, image.height, 'rows'), maxSpan);
  let best: { rect: VideoRect; score: number } | undefined;
  const candidates: { rect: VideoRect; score: number }[] = [];
  const consider = (rect: VideoRect) => {
    const score = gridScore(image, rect);
    if (score <= 5) return;
    candidates.push({ rect, score });
    if (!best || score > best.score) best = { rect, score };
  };
  for (const cols of x) {
    for (const rows of y) {
      if (Math.abs(cols.span - rows.span) > Math.max(5, 0.05 * cols.span)) continue;
      consider({ x: cols.start, y: rows.start, width: cols.span, height: rows.span });
    }
  }
  // Recover a grid when a strong edge outside the board hid one axis.
  if (!best || best.score < 18) {
    for (const axis of ['x', 'y'] as const) {
      const limit = axis === 'x' ? image.height : image.width;
      for (const grid of (axis === 'x' ? x : y).slice(0, 7)) {
        const step = Math.max(2, Math.round(grid.span / 45));
        for (let offset = 0; offset + grid.span <= limit + 3; offset += step) {
          consider({
            x: axis === 'x' ? grid.start : offset,
            y: axis === 'y' ? grid.start : offset,
            width: grid.span, height: grid.span,
          });
        }
      }
    }
  }
  if (!best) return null;
  const chosen = largestBoard(image, candidates, best.score);
  return chosen ? refine(image, chosen) : null;
}

/**
 * Commentary videos often show a small live-game board beside the large analysis board. Square
 * contrast alone favours whichever theme is starker, so among candidates that are clearly boards,
 * take the largest: that is the board the presenter is talking about.
 */
function largestBoard(image: GrayImage, candidates: { rect: VideoRect; score: number }[], top: number): VideoRect | null {
  const strong = candidates.filter(({ score }) => score >= top * LARGEST_BOARD_SCORE_SHARE)
    .sort((a, b) => b.score - a.score).slice(0, 12);
  let chosen: VideoRect | null = null;
  for (const { rect } of strong) {
    if (chosen && rect.width * rect.height <= chosen.width * chosen.height * 1.2) continue;
    if (verifyBoard(image, rect)) chosen = rect;
  }
  return chosen;
}

/** A larger board wins if its grid score is at least this share of the best score. */
const LARGEST_BOARD_SCORE_SHARE = 0.3;

/** Convert between frame-local pixels and the intrinsic video coordinate space. */
function mapRect(rect: VideoRect, source: VideoRect, target: VideoRect): VideoRect {
  const sx = target.width / source.width;
  const sy = target.height / source.height;
  return {
    x: target.x + (rect.x - source.x) * sx,
    y: target.y + (rect.y - source.y) * sy,
    width: rect.width * sx,
    height: rect.height * sy,
  };
}

function imageRect(image: GrayImage): VideoRect {
  return { x: 0, y: 0, width: image.width, height: image.height };
}

export class BoardFinder {
  rect: VideoRect | null = null;
  private failures = 0;
  private refineNext = false;

  reset(): void {
    this.rect = null;
    this.failures = 0;
    this.refineNext = false;
  }

  search(image: GrayImage, sample: VideoRect): boolean {
    const found = findBoard(image);
    this.rect = found && mapRect(found, imageRect(image), sample);
    this.failures = 0;
    this.refineNext = !!found;
    return !!found;
  }

  localRect(image: GrayImage, sample: VideoRect): VideoRect | null {
    return this.rect && mapRect(this.rect, sample, imageRect(image));
  }

  check(image: GrayImage, sample: VideoRect): boolean {
    const local = this.localRect(image, sample);
    if (!local || !verifyBoard(image, local)) {
      if (++this.failures >= 2) this.reset();
      return false;
    }
    this.failures = 0;
    if (this.refineNext) {
      this.rect = mapRect(refine(image, local), imageRect(image), sample);
      this.refineNext = false;
    }
    return true;
  }
}
