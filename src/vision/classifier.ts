import { env, InferenceSession, Tensor } from 'onnxruntime-web/wasm';
import { PIECE_CLASSES } from '../shared/contracts';
import { extractRgbTiles, extractTiles, rgbaToGray } from './fenshot-tiles';

export interface SquareClassifier {
  readonly tileSize: number;
  classify(board: ImageBitmap | ImageData): Promise<Float32Array>;
}

export interface IncrementalSquareClassifier extends SquareClassifier {
  classifyChanged?(board: ImageData, squares: readonly number[], previous?: Float32Array): Promise<Float32Array>;
}

interface Metadata {
  input: string;
  output: string;
  tileSize: number;
  channels: 1 | 3;
  layout: 'flat' | 'NCHW' | 'NHWC';
  mean: number[];
  std: number[];
  batch: 64;
  classOrder: string;
  bottomFirst?: boolean;
  sampling?: 'bilinear32';
}

const contractOrder = PIECE_CLASSES.map((piece) => piece ?? '1').join('');

export function fenshotInput(board: ImageData): Float32Array {
  return extractTiles(rgbaToGray(board.data, board.width, board.height), {
    x0: 0, y0: 0, x1: board.width, y1: board.height,
  });
}

/** Sample the same half-pixel bilinear luma grid as full-board extraction.
 * Gathering only requested tiles avoids resizing and classifying 64 squares
 * whenever a move changes just two or three. */
export function fenshotInputForSquares(board: ImageData, squares: readonly number[]): Float32Array {
  const { width, height, data } = board;
  const output = new Float32Array(squares.length * 1024);
  const luma = (x: number, y: number) => {
    const at = (Math.min(height - 1, Math.max(0, y)) * width + Math.min(width - 1, Math.max(0, x))) * 4;
    return Math.fround(0.299 * data[at] + 0.587 * data[at + 1] + 0.114 * data[at + 2]);
  };
  squares.forEach((square, i) => {
    const row = (square >> 3) * 32;
    const col = (square & 7) * 32;
    for (let y = 0; y < 32; y++) {
      const sy = (row + y + 0.5) * height / 256 - 0.5;
      const iy = Math.floor(sy);
      const wy = sy - iy;
      for (let x = 0; x < 32; x++) {
        const sx = (col + x + 0.5) * width / 256 - 0.5;
        const ix = Math.floor(sx);
        const wx = sx - ix;
        output[i * 1024 + y * 32 + x] = (
          luma(ix, iy) * (1 - wx) * (1 - wy) + luma(ix + 1, iy) * wx * (1 - wy) +
          luma(ix, iy + 1) * (1 - wx) * wy + luma(ix + 1, iy + 1) * wx * wy
        ) / 255;
      }
    }
  });
  return output;
}

export function toContractProbabilities(raw: Float32Array, classOrder: string, bottomFirst: boolean): Float32Array {
  if (raw.length !== 832) throw new Error('Expected 64 tiles of 13 ONNX probabilities');
  const output = new Float32Array(raw.length);
  const indices = [...contractOrder].map((piece) => classOrder.indexOf(piece));
  for (let tile = 0; tile < 64; tile++) {
    const source = bottomFirst ? (7 - (tile >> 3)) * 8 + (tile & 7) : tile;
    for (let i = 0; i < 13; i++) output[tile * 13 + i] = raw[source * 13 + indices[i]];
  }
  return output;
}

function readBoard(board: ImageBitmap | ImageData): ImageData {
  if ('data' in board) return board;
  const canvas = new OffscreenCanvas(board.width, board.height);
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(board, 0, 0);
  return ctx.getImageData(0, 0, board.width, board.height);
}

function inputShape(meta: Metadata, batch: number): number[] {
  const side = meta.tileSize;
  if (meta.layout === 'flat') return [batch, side * side];
  if (meta.layout === 'NCHW') return [batch, meta.channels, side, side];
  return [batch, side, side, meta.channels];
}

function prepareInput(board: ImageData, meta: Metadata): Float32Array {
  if (meta.layout === 'flat') return fenshotInput(board);
  if (meta.sampling === 'bilinear32') {
    const order = Array.from({ length: 64 }, (_, square) =>
      meta.bottomFirst ? (7 - (square >> 3)) * 8 + (square & 7) : square);
    return extractRgbTiles(board, order);
  }
  const { tileSize: tile, channels, layout, mean, std, bottomFirst } = meta;
  const side = tile * 8;
  const canvas = new OffscreenCanvas(board.width, board.height);
  canvas.getContext('2d')!.putImageData(board, 0, 0);
  const resized = new OffscreenCanvas(side, side).getContext('2d', { willReadFrequently: true })!;
  resized.drawImage(canvas, 0, 0, side, side);
  const rgba = resized.getImageData(0, 0, side, side).data;
  const area = tile * tile;
  const input = new Float32Array(64 * area * channels);
  for (let i = 0; i < 64; i++) {
    const row = bottomFirst ? 7 - (i >> 3) : i >> 3;
    const col = i & 7;
    for (let y = 0; y < tile; y++) {
      for (let x = 0; x < tile; x++) {
        const offset = ((row * tile + y) * side + col * tile + x) * 4;
        const pixel = y * tile + x;
        for (let c = 0; c < channels; c++) {
          const value = channels === 1 ? 0.299 * rgba[offset] + 0.587 * rgba[offset + 1] + 0.114 * rgba[offset + 2] : rgba[offset + c];
          const index = layout === 'NCHW' ? (i * channels + c) * area + pixel : (i * area + pixel) * channels + c;
          input[index] = (value / 255 - mean[c]) / std[c];
        }
      }
    }
  }
  return input;
}

export class OnnxSquareClassifier implements IncrementalSquareClassifier {
  readonly tileSize: number;

  private constructor(private readonly metadata: Metadata, private readonly session: InferenceSession) {
    this.tileSize = metadata.tileSize;
  }

  static async load(root = new URL('/', globalThis.location.href)): Promise<OnnxSquareClassifier> {
    env.wasm.numThreads = 1;
    env.wasm.simd = true;
    env.wasm.proxy = false;
    env.wasm.wasmPaths = new URL('ort/', root).href;
    const response = await fetch(new URL('models/piece-classifier.json', root));
    if (!response.ok) throw new Error(`Classifier metadata HTTP ${response.status}`);
    const meta = await response.json() as Metadata;
    if (meta.batch !== 64 || !Number.isInteger(meta.tileSize) || meta.tileSize < 1 ||
      !['flat', 'NCHW', 'NHWC'].includes(meta.layout) || ![1, 3].includes(meta.channels) ||
      [...meta.classOrder].sort().join('') !== [...contractOrder].sort().join('') ||
      meta.mean.length !== meta.channels || meta.std.length !== meta.channels ||
      (meta.sampling !== undefined && (meta.sampling !== 'bilinear32' || meta.tileSize !== 32 ||
        meta.channels !== 3 || meta.layout !== 'NCHW' || meta.mean.some(value => value !== 0) ||
        meta.std.some(value => value !== 1))) ||
      !meta.mean.every(Number.isFinite) || !meta.std.every((value) => Number.isFinite(value) && value > 0) ||
      (meta.layout === 'flat' && (meta.tileSize !== 32 || meta.channels !== 1 || !meta.bottomFirst ||
        meta.mean[0] !== 0 || meta.std[0] !== 1))) {
      throw new Error('Incompatible square classifier metadata');
    }
    const session = await InferenceSession.create(new URL('models/piece-classifier.onnx', root).href, {
      executionProviders: ['wasm'],
      graphOptimizationLevel: 'all',
    });
    if (!session.inputNames.includes(meta.input) || !session.outputNames.includes(meta.output)) {
      await session.release();
      throw new Error('Classifier model does not match its metadata');
    }
    return new OnnxSquareClassifier(meta, session);
  }

  async classifyChanged(board: ImageData, squares: readonly number[], previous?: Float32Array): Promise<Float32Array> {
    const meta = this.metadata;
    const rgb = meta.sampling === 'bilinear32';
    if (!previous || squares.length > 24 || (meta.layout !== 'flat' && !rgb)) return this.classify(board);
    if (!squares.length) return previous;
    const out = previous.slice();
    const pixels = rgb ? extractRgbTiles(board, squares) : fenshotInputForSquares(board, squares);
    const input = new Tensor('float32', pixels, inputShape(meta, squares.length));
    const raw = await this.infer(input);
    if (raw.length !== squares.length * 13) throw new Error('Invalid sparse classifier output');
    const indices = [...contractOrder].map((piece) => meta.classOrder.indexOf(piece));
    squares.forEach((square, i) => {
      for (let c = 0; c < 13; c++) out[square * 13 + c] = raw[i * 13 + indices[c]];
    });
    return out;
  }

  private async infer(input: Tensor): Promise<Float32Array> {
    const meta = this.metadata;
    try {
      const outputs = await this.session.run({ [meta.input]: input }, [meta.output]);
      const value = outputs[meta.output];
      try {
        return value.data as Float32Array;
      } finally {
        value.dispose();
      }
    } finally {
      input.dispose();
    }
  }

  async classify(board: ImageBitmap | ImageData): Promise<Float32Array> {
    const meta = this.metadata;
    const input = new Tensor('float32', prepareInput(readBoard(board), meta), inputShape(meta, 64));
    return toContractProbabilities(await this.infer(input), meta.classOrder, !!meta.bottomFirst);
  }
}
