import { expect, it } from 'vitest';
import { fenshotInput, toContractProbabilities } from '../src/vision/classifier';
import { PIECE_CLASSES } from '../src/shared/contracts';

it('uses fenshot luma, half-pixel bilinear resize, no tile inset, and bottom-first model input', () => {
  const size = 512;
  const data = new Uint8ClampedArray(size * size * 4);
  for (let y = size / 2; y < size; y++) {
    for (let x = 0; x < size; x++) data[(y * size + x) * 4] = 100;
  }
  data[((size - 2) * size + 62) * 4 + 1] = 200;
  const tiles = fenshotInput({ data, width: size, height: size } as ImageData);
  expect(tiles).toHaveLength(65536);
  expect(tiles[0]).toBeCloseTo(29.9 / 255, 6);
  expect(tiles[1023]).toBeCloseTo((29.9 + 200 * 0.587 / 4) / 255, 6);
  expect(tiles[7 * 8 * 1024]).toBe(0);
});

it('reorders all thirteen classes and rows', () => {
  const raw = new Float32Array(64 * 13);
  [...'1KQRBNPkqrbnp'].forEach((piece, i) => { raw[i * 13 + i] = 1; });
  const result = toContractProbabilities(raw, '1KQRBNPkqrbnp', true);
  [...'1KQRBNPkqrbnp'].forEach((piece, i) => {
    const index = (7 - (i >> 3)) * 8 + (i & 7);
    expect(result[index * 13 + PIECE_CLASSES.findIndex((value) => (value ?? '1') === piece)]).toBe(1);
  });
});

it('gathers sparse model input in physical square order, including the bottom rank', async () => {
  const { fenshotInputForSquares } = await import('../src/vision/classifier');
  const data = new Uint8ClampedArray(512 * 512 * 4);
  for (let i = 0; i < data.length; i += 4) data[i] = Math.floor(i / (512 * 4)) % 255;
  const image = { data, width: 512, height: 512 } as ImageData;
  const full = fenshotInput(image);
  const sparse = fenshotInputForSquares(image, [9, 56, 22]);
  expect(sparse).toEqual(Float32Array.from([
    ...full.slice(49 * 1024, 50 * 1024),
    ...full.slice(0, 1024),
    ...full.slice(46 * 1024, 47 * 1024),
  ]));
});

it('samples RGB tiles in channel-first layout with the same physical square and bilinear grid', async () => {
  const { extractRgbTiles } = await import('../src/vision/fenshot-tiles');
  const size = 512;
  const data = new Uint8ClampedArray(size * size * 4);
  for (let y = size / 2; y < size; y++) {
    for (let x = 0; x < size; x++) data[(y * size + x) * 4] = 100;
  }
  data[((size - 2) * size + 62) * 4 + 1] = 200;
  data[2] = 255;
  const rgb = extractRgbTiles({ data, width: size, height: size } as ImageData, [56, 0]);
  expect(rgb).toHaveLength(2 * 3 * 1024);
  expect(rgb[0]).toBeCloseTo(100 / 255, 6);
  expect(rgb[1024 + 1023]).toBeCloseTo(50 / 255, 6);
  expect(rgb[2 * 1024]).toBe(0);
  expect(rgb[5 * 1024]).toBeCloseTo(.25, 6);
});
