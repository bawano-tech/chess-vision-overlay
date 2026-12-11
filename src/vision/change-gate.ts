import type { VideoRect } from '../shared/contracts';
import type { GrayImage } from './board-finder';

const SIDE = 8;
const AREA = SIDE * SIDE;

function thumbnails(image: GrayImage, rect: VideoRect): Float32Array {
  const result = new Float32Array(64 * AREA);
  const tw = rect.width / 8;
  const th = rect.height / 8;
  for (let tile = 0; tile < 64; tile++) {
    const left = rect.x + (tile & 7) * tw;
    const top = rect.y + (tile >> 3) * th;
    const base = tile * AREA;
    for (let y = 0; y < SIDE; y++) {
      for (let x = 0; x < SIDE; x++) {
        let sum = 0;
        for (const dy of [0.28, 0.72]) {
          for (const dx of [0.28, 0.72]) {
            const px = Math.max(0, Math.min(image.width - 1, Math.floor(left + (x + dx) * tw / SIDE)));
            const py = Math.max(0, Math.min(image.height - 1, Math.floor(top + (y + dy) * th / SIDE)));
            sum += image.data[py * image.width + px];
          }
        }
        result[base + y * SIDE + x] = sum * 0.25;
      }
    }
    const background = [0, 7, 56, 63].map((i) => result[base + i]).sort((a, b) => a - b);
    const median = (background[1] + background[2]) / 2;
    for (let i = 0; i < AREA; i++) result[base + i] -= median;
  }
  return result;
}

function tileChanged(a: Float32Array, b: Float32Array, tile: number, threshold: number): boolean {
  const base = tile * AREA;
  let mass = 0;
  for (let y = 1; y < SIDE - 1; y++) {
    for (let x = 1; x < SIDE - 1; x++) {
      const at = base + y * SIDE + x;
      // Limit the influence of a few high-contrast pixels (pointer or labels).
      mass += Math.min(45, Math.max(0, Math.abs(a[at] - b[at]) - 7));
    }
  }
  if (mass <= threshold) return false;
  let dot = 0, powerA = 0, powerB = 0;
  for (let y = 1; y < SIDE - 1; y++) {
    for (let x = 1; x < SIDE - 1; x++) {
      const at = base + y * SIDE + x;
      dot += a[at] * b[at];
      powerA += a[at] ** 2;
      powerB += b[at] ** 2;
    }
  }
  // An affine tint can change contrast while preserving the silhouette.
  return dot <= 0 || dot ** 2 < 0.96 ** 2 * powerA * powerB;
}

const ALL_SQUARES = Array.from({ length: 64 }, (_, square) => square);

export class ChangeGate {
  private stable: Float32Array | undefined;
  private previous: Float32Array | undefined;
  private firstSeen: number | null = null;

  reset(): void {
    this.stable = undefined;
    this.previous = undefined;
    this.firstSeen = null;
  }

  accept(): void {
    this.stable = this.previous;
    this.firstSeen = null;
  }

  sample(image: GrayImage, rect: VideoRect, time: number): { classify: boolean; tryMove: boolean; moving: boolean; firstSeen: number; squares: number[]; movingSquares: number[] } {
    const current = thumbnails(image, rect);
    const stable = this.stable;
    const previous = this.previous;
    const squares = stable ? ALL_SQUARES.filter((tile) => tileChanged(current, stable, tile, 210)) : ALL_SQUARES;
    const differs = squares.length > 0;
    const movingSquares = previous ? ALL_SQUARES.filter(tile => tileChanged(current, previous, tile, 155)) : ALL_SQUARES;
    const still = movingSquares.length === 0;
    this.previous = current;
    if (!differs) this.firstSeen = null;
    else this.firstSeen ??= time;
    return {
      classify: differs && still,
      tryMove: !!stable && !still && squares.length >= 2,
      moving: differs && !still,
      firstSeen: this.firstSeen ?? time,
      squares,
      movingSquares,
    };
  }
}
