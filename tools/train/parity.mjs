/** Run the original ONNX for the PyTorch conversion regression test. */
import { readFileSync } from 'node:fs';
import * as ort from 'onnxruntime-web/wasm';

ort.env.wasm.numThreads = 1;
ort.env.wasm.simd = true;
const session = await ort.InferenceSession.create(readFileSync(process.argv[2]), {
  executionProviders: ['wasm'], graphOptimizationLevel: 'all',
});
const raw = readFileSync(0);
const input = new Float32Array(raw.buffer, raw.byteOffset, raw.byteLength / 4);
const { probs } = await session.run({ tiles: new ort.Tensor('float32', input, [input.length / 1024, 1024]) });
process.stdout.write(Buffer.from(probs.data.buffer, probs.data.byteOffset, probs.data.byteLength));
await session.release();
