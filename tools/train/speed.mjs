/** Benchmark the extension's locked ONNX Runtime Web WASM backend. */
import { readFile, stat } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import * as ort from 'onnxruntime-web/wasm';

ort.env.wasm.numThreads = 1;
ort.env.wasm.simd = true;
const args = process.argv.slice(2);
if (!args.length) throw new Error('Provide one or more ONNX paths');
const tensor = new ort.Tensor('float32', Float32Array.from(
  { length: 64 * 1024 }, (_, i) => ((i * 13 + (i >>> 4)) % 251) / 250,
), [64, 1024]);
const sessions = [];
try {
  for (const path of args) {
    const session = await ort.InferenceSession.create(await readFile(path), {
      executionProviders: ['wasm'], graphOptimizationLevel: 'all',
    });
    sessions.push({ path, session, samples: [] });
  }
  // Alternate which model runs first to distribute contention on shared hosts.
  for (let i = 0; i < 80; i++) {
    for (let j = 0; j < sessions.length; j++) {
      const { session, samples } = sessions[(i + j) % sessions.length];
      const start = performance.now();
      const out = await session.run({ tiles: tensor });
      const elapsed = performance.now() - start;
      out.probs.dispose();
      if (i >= 20) samples.push(elapsed);
    }
  }
  const results = [];
  for (const { path, samples } of sessions) {
    samples.sort((a, b) => a - b);
    results.push({ path, bytes: (await stat(path)).size, medianMs: (samples[29] + samples[30]) / 2, p95Ms: samples[56] });
  }
  console.log(JSON.stringify({ ort: ort.env.versions.web, threads: 1, simd: true, results }, null, 2));
} finally {
  await Promise.all(sessions.map(({ session }) => session.release()));
}
