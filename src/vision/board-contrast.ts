import { DEFAULT_POSITION } from 'chess.js';
import { PIECE_CLASSES } from '../shared/contracts';

const opening = DEFAULT_POSITION.split(' ')[0].replaceAll('/', '').replace(/[1-8]/g, count => '.'.repeat(Number(count)));
const openingClasses = [...opening].map(piece => PIECE_CLASSES.findIndex(code => (code ?? '.') === piece));
const classes = PIECE_CLASSES.length;
const allSquares = Array.from({ length: 64 }, (_, square) => square);

function openingEvidence(probabilities: Float32Array, flipped: boolean) {
  let confident = 0;
  let weakEmpties = 0;
  const ambiguous: { expected: number; counterpart: number }[] = [];
  const colourSplits: typeof ambiguous = [];
  for (let square = 0; square < 64; square++) {
    const piece = openingClasses[flipped ? 63 - square : square];
    const start = square * classes;
    const expected = start + piece;
    const colour = probabilities[expected];
    if (piece === 0) {
      // A cursor can lower empty confidence without suggesting a different
      // occupation. One such square can still support the opening.
      if (colour < 0.8 && (++weakEmpties > 1 || colour < 0.45 ||
          probabilities.subarray(start + 1, start + classes).some(p => p > colour))) return;
      confident += Number(colour >= 0.65);
      continue;
    }
    const counterpart = start + (piece <= 6 ? piece + 6 : piece - 6);
    const otherColour = probabilities[counterpart];
    if (colour + otherColour < 0.8 || colour < 0.07) return;
    if (otherColour > colour) ambiguous.push({ expected, counterpart });
    if (colour < 0.65 || otherColour > colour) colourSplits.push({ expected, counterpart });
    confident += Number(Math.max(colour, otherColour) >= 0.65);
  }
  if (ambiguous.length <= 4) return { ambiguous, colourSplits, confident };
}

export function openingContrastNeeded(probabilities: Float32Array, flipped: boolean): boolean {
  const opening = openingEvidence(probabilities, flipped);
  return !!opening && (opening.ambiguous.length > 0 || opening.confident < 62);
}

/** Resolve weak colour-only disagreement in the otherwise complete starting
 * arrangement. Keep the model's total evidence for each piece shape. */
export function recoverOpeningColours(probabilities: Float32Array, flipped: boolean): Float32Array | undefined {
  const opening = openingEvidence(probabilities, flipped);
  if (!opening || opening.ambiguous.length > 2 || opening.ambiguous.some(({ expected, counterpart }) =>
    probabilities[expected] < 0.3 || probabilities[expected] < probabilities[counterpart] * 0.45)) return;

  if (opening.colourSplits.length === 0) return probabilities;
  const result = probabilities.slice();
  for (const { expected, counterpart } of opening.colourSplits) {
    result[expected] += result[counterpart];
    result[counterpart] = 0;
  }
  return result;
}

/** Boost the luminance difference between dark and bright piece finishes
 * while leaving the square's background and the input crop intact. */
export function enhancePieceContrast(
  { data, width, height, colorSpace }: ImageData, squares: readonly number[] = allSquares,
): ImageData {
  const adjusted = new Uint8ClampedArray(data);
  const corners = [0.09, 0.14, 0.86, 0.91];
  for (const square of squares) {
    const col = square & 7;
    const row = square >> 3;
    const x0 = Math.floor(col * width / 8);
    const y0 = Math.floor(row * height / 8);
    const x1 = Math.floor((col + 1) * width / 8);
    const y1 = Math.floor((row + 1) * height / 8);
    const samples = corners.flatMap(fy => corners.map(fx =>
      (Math.floor(y0 + fy * (y1 - y0)) * width + Math.floor(x0 + fx * (x1 - x0))) * 4));
    const [red, green, blue] = [0, 1, 2].map(channel =>
      samples.map(pixel => data[pixel + channel]).sort((a, b) => a - b)[samples.length >> 1]);

    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const at = (y * width + x) * 4;
        const r = data[at], g = data[at + 1], b = data[at + 2];
        const distanceSquared = (r - red) ** 2 + (g - green) ** 2 + (b - blue) ** 2;
        if (distanceSquared <= 25 ** 2) continue;
        const foreground = distanceSquared >= 60 ** 2 ? 1 : (Math.sqrt(distanceSquared) - 25) / 35;
        const luminance = 0.299 * r + 0.587 * g + 0.114 * b;
        const contrast = (luminance - 170) * 0.25 * foreground;
        adjusted[at] = r + contrast;
        adjusted[at + 1] = g + contrast;
        adjusted[at + 2] = b + contrast;
      }
    }
  }
  return { data: adjusted, width, height, colorSpace };
}
