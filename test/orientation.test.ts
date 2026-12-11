import { expect, it } from 'vitest';
import { PIECE_CLASSES, type PieceCode } from '../src/shared/contracts';
import { inferOrientation, inferTurn } from '../src/vision/orientation';

function probabilities(positions: Record<number, PieceCode>): Float32Array {
  const values = new Float32Array(64 * 13);
  for (let tile = 0; tile < 64; tile++) values[tile * 13 + PIECE_CLASSES.indexOf(positions[tile] ?? null)] = 1;
  return values;
}

it('uses pawn direction for both board orientations', () => {
  expect(inferOrientation(probabilities({ 12: 'p', 51: 'P' }))).toBe(false);
  expect(inferOrientation(probabilities({ 12: 'P', 51: 'p' }))).toBe(true);
});

it('uses the highlighted pawn move in an endgame with advanced pawns', () => {
  const size = 256;
  const data = new Uint8ClampedArray(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const row = y >> 5, col = x >> 5, i = row * 8 + col;
      const color = i === 33 ? [211, 176, 77] : i === 41 ? [245, 221, 104] :
        (row + col) % 2 ? [178, 124, 91] : [235, 205, 172];
      data.set([...color, 255], (y * size + x) * 4);
    }
  }
  const image = { data, width: size, height: size } as ImageData;
  const probs = probabilities({ 1: 'K', 15: 'k', 23: 'p', 41: 'P', 48: 'P' });
  expect(inferOrientation(probs, undefined, undefined, image)).toBe(true);
  expect(inferTurn(image, probs)).toBe('b');
});

it('finds a yellow move pair despite an unrelated red annotation', () => {
  const size = 128;
  const data = new Uint8ClampedArray(size * size * 4);
  const colors: Record<number, number[]> = {
    18: [246, 234, 114], 33: [221, 196, 74], 21: [235, 120, 99],
  };
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const row = y >> 4, col = x >> 4;
      const base = (row + col) % 2 ? [184, 135, 99] : [238, 214, 176];
      data.set([...(colors[row * 8 + col] ?? base), 255], (y * size + x) * 4);
    }
  }
  expect(inferTurn({ data, width: size, height: size } as ImageData, probabilities({ 18: 'N', 21: 'n' }))).toBe('b');
});
