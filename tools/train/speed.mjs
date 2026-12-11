/** Benchmark the extension's locked ONNX Runtime Web WASM backend. */
import { readFile, stat } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import * as ort from 'onnxruntime-web/wasm';

ort.env.wasm.numThreads = 1;
ort.env.wasm.simd = true;
const args = process.argv.slice(2);
if (!args.length) throw new Error('Provide one or more ONNX paths');
const sessions = [];
try {
  for (const path of args) {
    const session = await ort.InferenceSession.create(await readFile(path), {
      executionProviders: ['wasm'], graphOptimizationLevel: 'all',
    });
    const shape = [64, ...session.inputMetadata[0].shape.slice(1)];
    const tensor = new ort.Tensor('float32', Float32Array.from(
      { length: shape.reduce((a, b) => a * b, 1) }, (_, i) => ((i * 13 + (i >>> 4)) % 251) / 250,
    ), shape);
    sessions.push({ path, session, tensor, samples: [], cpuSamples: [] });
  }
  // Alternate which model runs first to distribute contention on shared hosts.
  for (let i = 0; i < 80; i++) {
    for (let j = 0; j < sessions.length; j++) {
      const { session, tensor, samples, cpuSamples } = sessions[(i + j) % sessions.length];
      const cpuStart = process.cpuUsage();
      const start = performance.now();
      const out = await session.run({ tiles: tensor });
      const elapsed = performance.now() - start;
      const cpu = process.cpuUsage(cpuStart);
      out.probs.dispose();
      if (i >= 20) {
        samples.push(elapsed);
        cpuSamples.push((cpu.user + cpu.system) / 1000);
      }
    }
  }
  const results = [];
  for (const { path, samples, cpuSamples } of sessions) {
    samples.sort((a, b) => a - b);
    cpuSamples.sort((a, b) => a - b);
    results.push({
      path, bytes: (await stat(path)).size, medianMs: (samples[29] + samples[30]) / 2,
      p95Ms: samples[56], medianCpuMs: (cpuSamples[29] + cpuSamples[30]) / 2,
    });
  }
  console.log(JSON.stringify({ ort: ort.env.versions.web, threads: 1, simd: true, results }, null, 2));
} finally {
  for (const { tensor, session } of sessions) {
    tensor.dispose();
    await session.release();
  }
}
