import { BoardFinder, findBoard, verifyBoard } from '../src/vision/board-finder';
import { ChangeGate } from '../src/vision/change-gate';
import { OnnxSquareClassifier } from '../src/vision/classifier';
import { rgbaToGray } from '../src/vision/fenshot-tiles';
import { inferOrientation, readPieces } from '../src/vision/orientation';
import type { VideoRect } from '../src/shared/contracts';

interface Label { file: string; rect: VideoRect; flipped: boolean; placement: string }

function placement(probabilities: Float32Array, flipped: boolean): string {
  const tiles = readPieces(probabilities);
  if (flipped) tiles.reverse();
  return Array.from({ length: 8 }, (_, row) => tiles.slice(row * 8, row * 8 + 8)
    .map((piece) => piece ?? '1').join('').replace(/1+/g, (empty) => String(empty.length))).join('/');
}

function edgeError(found: VideoRect, expected: VideoRect): number {
  return Math.max(Math.abs(found.x - expected.x), Math.abs(found.y - expected.y),
    Math.abs(found.x + found.width - expected.x - expected.width),
    Math.abs(found.y + found.height - expected.y - expected.height)) / expected.width;
}

const median = (values: number[]) => values.sort((a, b) => a - b)[values.length >> 1];

async function accuracy(labels: Label[]) {
  const classifier = await OnnxSquareClassifier.load();
  const timings = { search: [] as number[], check: [] as number[], gate: [] as number[], classify: [] as number[], classifyTwo: [] as number[] };
  const rows = [];
  for (const label of labels) {
    const source = await createImageBitmap(await fetch(`/test/fixtures/youtube/${label.file}`).then((r) => r.blob()));
    const scale = 640 / source.width;
    const search = await createImageBitmap(source, { resizeWidth: 640, resizeHeight: Math.round(source.height * scale), resizeQuality: 'low' });
    const ctx = new OffscreenCanvas(search.width, search.height).getContext('2d', { willReadFrequently: true })!;
    ctx.drawImage(search, 0, 0);
    const rgba = ctx.getImageData(0, 0, search.width, search.height);
    const gray = rgbaToGray(rgba.data, rgba.width, rgba.height);
    search.close();
    const finder = new BoardFinder();
    const full = { x: 0, y: 0, width: source.width, height: source.height };
    const t0 = performance.now();
    finder.search(gray, full);
    const searchMs = performance.now() - t0;
    timings.search.push(searchMs);
    let read = '', rawOriented = '', error: number | null = null, coarseError: number | null = null;
    let knownRectRead = '', inferred: boolean | null = null;
    const classifyAt = async (rect: VideoRect) => {
      const canvas = new OffscreenCanvas(Math.round(rect.width), Math.round(rect.height));
      const context = canvas.getContext('2d', { willReadFrequently: true })!;
      context.drawImage(source, rect.x, rect.y, rect.width, rect.height, 0, 0, canvas.width, canvas.height);
      const data = context.getImageData(0, 0, canvas.width, canvas.height);
      return placement(await classifier.classify(data), label.flipped);
    };
    if (finder.rect) {
      const approximate = finder.rect;
      coarseError = edgeError(approximate, label.rect);
      const x = Math.max(0, Math.floor(approximate.x - approximate.width * 0.04));
      const y = Math.max(0, Math.floor(approximate.y - approximate.height * 0.04));
      const rect = {
        x, y,
        width: Math.min(source.width, Math.ceil(approximate.x + approximate.width * 1.04)) - x,
        height: Math.min(source.height, Math.ceil(approximate.y + approximate.height * 1.04)) - y,
      };
      const crop = await createImageBitmap(source, rect.x, rect.y, rect.width, rect.height, {
        resizeWidth: 512, resizeHeight: 512, resizeQuality: 'low',
      });
      const work = new OffscreenCanvas(512, 512).getContext('2d', { willReadFrequently: true })!;
      work.drawImage(crop, 0, 0);
      crop.close();
      const larger = work.getImageData(0, 0, 512, 512);
      const largerGray = rgbaToGray(larger.data, 512, 512);
      finder.check(largerGray, rect);
      const local = finder.localRect(largerGray, rect)!;
      error = edgeError(finder.rect!, label.rect);
      const gate = new ChangeGate();
      for (let i = 0; i < 10; i++) {
        const checkAt = performance.now();
        verifyBoard(largerGray, local);
        timings.check.push(performance.now() - checkAt);
        const gateAt = performance.now();
        gate.sample(largerGray, local, i);
        timings.gate.push(performance.now() - gateAt);
      }
      const left = Math.round(local.x), top = Math.round(local.y);
      const board = work.getImageData(left, top, Math.round(local.x + local.width) - left, Math.round(local.y + local.height) - top);
      const classifyAt = performance.now();
      const probs = await classifier.classify(board);
      timings.classify.push(performance.now() - classifyAt);
      const sparseAt = performance.now();
      const sparse = await classifier.classifyChanged(board, [0, 63], probs);
      timings.classifyTwo.push(performance.now() - sparseAt);
      if (sparse.some((value, i) => Math.abs(value - probs[i]) > 0.0001)) {
        throw new Error('Sparse and full fenshot inference diverged on identical pixels');
      }
      inferred = inferOrientation(probs, rgbaToGray(board.data, board.width, board.height), undefined, board);
      read = placement(probs, inferred);
      rawOriented = placement(probs, label.flipped);
    }
    if (rawOriented !== label.placement) knownRectRead = await classifyAt(label.rect);
    rows.push({ file: label.file, error, coarseError, searchMs, read, rawOriented, knownRectRead,
      inferred, flipped: label.flipped, expected: label.placement });
    source.close();
  }
  // Alternate a no-board frame into the same warmed process to time re-search.
  const blank = { width: 640, height: 360, data: new Float32Array(640 * 360) };
  const blankAt = performance.now();
  findBoard(blank);
  return { rows, blankMs: performance.now() - blankAt,
    timings: Object.fromEntries(Object.entries(timings).map(([stage, values]) => [stage, median(values)])) };
}

self.onmessage = ({ data }: MessageEvent<Label[]>) => {
  void accuracy(data).then(
    (result) => self.postMessage({ result }),
    (error: unknown) => self.postMessage({ error: String(error) }),
  );
};
