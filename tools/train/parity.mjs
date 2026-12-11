/** Run a tile model for training and deployment parity checks. */
import { readFileSync } from 'node:fs';
import * as ort from 'onnxruntime-web/wasm';

ort.env.wasm.numThreads = 1;
ort.env.wasm.simd = true;
const session = await ort.InferenceSession.create(readFileSync(process.argv[2]), {
  executionProviders: ['wasm'], graphOptimizationLevel: 'all',
});
const raw = readFileSync(0);
const input = new Float32Array(raw.buffer, raw.byteOffset, raw.byteLength / 4);
const dimensions = session.inputMetadata[0].shape.slice(1);
const tileElements = dimensions.reduce((product, dimension) => product * dimension, 1);
const tiles = new ort.Tensor('float32', input, [input.length / tileElements, ...dimensions]);
const { probs } = await session.run({ tiles });
process.stdout.write(Buffer.from(probs.data.buffer, probs.data.byteOffset, probs.data.byteLength));
probs.dispose();
tiles.dispose();
await session.release();
