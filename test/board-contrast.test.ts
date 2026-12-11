import { DEFAULT_POSITION } from 'chess.js';
import { expect, it } from 'vitest';
import { PIECE_CLASSES } from '../src/shared/contracts';
import { enhancePieceContrast, openingContrastNeeded, recoverOpeningColours } from '../src/vision/board-contrast';

function openingReading(flipped: boolean): Float32Array {
  const tiles = DEFAULT_POSITION.split(' ')[0].replaceAll('/', '').replace(/[1-8]/g, count => '.'.repeat(Number(count)));
  const probabilities = new Float32Array(64 * PIECE_CLASSES.length).fill(0.001);
  [...tiles].forEach((piece, index) => {
    const square = flipped ? 63 - index : index;
    const pieceClass = PIECE_CLASSES.findIndex(code => (code ?? '.') === piece);
    probabilities[square * 13 + pieceClass] = 0.988;
  });
  return probabilities;
}

it('retries a colour-ambiguous opening only when all piece shapes support it', () => {
  const reading = openingReading(true);
  expect(openingContrastNeeded(reading, true)).toBe(false);
  const queen = 60 * 13;
  reading[queen + PIECE_CLASSES.indexOf('q')] = 0.32;
  reading[queen + PIECE_CLASSES.indexOf('Q')] = 0.64;
  expect(openingContrastNeeded(reading, true)).toBe(true);
  expect(openingContrastNeeded(reading, false)).toBe(false);

  // The missing pawn requires a different placement, even with a colour mistake.
  const pawn = 15 * 13;
  reading[pawn + PIECE_CLASSES.indexOf('P')] = 0.01;
  reading[pawn] = 0.98;
  expect(openingContrastNeeded(reading, true)).toBe(false);
});

it('repairs only weak colour disagreements after the contrast pass', () => {
  const reading = openingReading(true);
  const bishop = 2 * 13;
  reading[bishop + PIECE_CLASSES.indexOf('B')] = 0.44;
  reading[bishop + PIECE_CLASSES.indexOf('b')] = 0.52;
  const recovered = recoverOpeningColours(reading, true);
  expect(recovered?.[bishop + PIECE_CLASSES.indexOf('B')]).toBeCloseTo(0.96);
  expect(reading[bishop + PIECE_CLASSES.indexOf('b')]).toBeCloseTo(0.52);

  reading[bishop + PIECE_CLASSES.indexOf('B')] = 0.12;
  reading[bishop + PIECE_CLASSES.indexOf('b')] = 0.84;
  expect(recoverOpeningColours(reading, true)).toBeUndefined();
});

it('boosts foreground contrast without touching the background or other squares', () => {
  const width = 64;
  const data = new Uint8ClampedArray(width * width * 4);
  for (let i = 0; i < width * width; i++) data.set([118, 149, 86, 255], i * 4);
  const darkPiece = (3 * width + 3) * 4;
  const lightPiece = (4 * width + 4) * 4;
  const unselectedSquare = (3 * width + 11) * 4;
  data.set([95, 95, 95, 255], darkPiece);
  data.set([217, 217, 217, 255], lightPiece);
  data.set([95, 95, 95, 255], unselectedSquare);
  const image = { data, width, height: width, colorSpace: 'srgb' } as ImageData;
  const enhanced = enhancePieceContrast(image, [0]);
  expect(enhanced.data[darkPiece]).toBeLessThan(95);
  expect(enhanced.data[lightPiece]).toBeGreaterThan(217);
  expect(enhanced.data[4]).toBe(118);
  expect(enhanced.data[unselectedSquare]).toBe(95);
  expect(image.data[darkPiece]).toBe(95);
});

it('uses strong opening shape evidence when several correct colours are weak', () => {
  const reading = openingReading(false);
  for (const [square, piece, counterpart] of [
    [0, 'r', 'R'], [1, 'n', 'N'], [2, 'b', 'B'], [3, 'q', 'Q'],
  ] as const) {
    reading[square * 13 + PIECE_CLASSES.indexOf(piece)] = 0.6;
    reading[square * 13 + PIECE_CLASSES.indexOf(counterpart)] = 0.37;
  }
  expect(openingContrastNeeded(reading, false)).toBe(true);
  const recovered = recoverOpeningColours(reading, false);
  expect(recovered?.[PIECE_CLASSES.indexOf('r')]).toBeCloseTo(0.97);
});

it('allows one low-confidence empty square and two weak colour splits at the opening', () => {
  const reading = openingReading(true);
  reading[31 * 13] = 0.52;
  reading[31 * 13 + PIECE_CLASSES.indexOf('K')] = 0.3;
  reading[PIECE_CLASSES.indexOf('R')] = 0.35;
  reading[PIECE_CLASSES.indexOf('r')] = 0.64;
  reading[8 * 13 + PIECE_CLASSES.indexOf('P')] = 0.34;
  reading[8 * 13 + PIECE_CLASSES.indexOf('p')] = 0.62;
  expect(openingContrastNeeded(reading, true)).toBe(true);
  const recovered = recoverOpeningColours(reading, true);
  expect(recovered?.[PIECE_CLASSES.indexOf('R')]).toBeCloseTo(0.99);
  expect(recovered?.[31 * 13]).toBeCloseTo(0.52);

  // Two uncertain empty squares are insufficient to establish the opening.
  reading[30 * 13] = 0.52;
  expect(recoverOpeningColours(reading, true)).toBeUndefined();
});
