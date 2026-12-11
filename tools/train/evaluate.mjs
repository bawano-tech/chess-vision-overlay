/** Accuracy on packaged held-out inputs, using the extension's WASM backend. */
import { open, readFile, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import * as ort from 'onnxruntime-web/wasm';

const LABELS = '1KQRBNPkqrbnp';
const dir = resolve(process.env.CBV_TRAIN_OUT ?? 'tools/train/out');
ort.env.wasm.numThreads = 1;
ort.env.wasm.simd = true;

async function infer(session, pixels) {
  const shape = [64, ...session.inputMetadata[0].shape.slice(1)];
  const { probs } = await session.run({ tiles: new ort.Tensor('float32', pixels, shape) });
  const result = Float32Array.from(probs.data);
  probs.dispose();
  return result;
}

function predictions(probs) {
  return Array.from({ length: 64 }, (_, tile) => {
    let best = 0;
    for (let label = 1; label < 13; label++) {
      if (probs[tile * 13 + label] > probs[tile * 13 + best]) best = label;
    }
    return best;
  });
}

function placementTiles(placement) {
  // Upstream placement is in screen order. Convert back to bottom-first.
  return placement.split('/').reverse().flatMap(row => Array.from(
    row.replace(/[1-8]/g, count => '1'.repeat(Number(count))), code => LABELS.indexOf(code),
  ));
}

function tally(rows) {
  let tiles = 0;
  let exact = 0;
  const misses = [];
  for (const { id, labels, pred } of rows) {
    const errors = labels.flatMap((label, index) => pred[index] === label ? [] : [{
      tile: index, expected: LABELS[label], actual: LABELS[pred[index]] ?? null,
    }]);
    tiles += labels.length - errors.length;
    exact += Number(errors.length === 0);
    if (errors.length) misses.push({ id, errors });
  }
  return { tiles, tileTotal: rows.length * 64, exact, boardTotal: rows.length, misses };
}

async function evaluateSource(session, evalDir, source, channels) {
  const records = JSON.parse(await readFile(join(evalDir, source + '.json'), 'utf8'));
  const input = await open(join(evalDir, source + '.f32'), 'r');
  const pixelCount = 64 * 1024 * channels;
  const buffer = Buffer.alloc(pixelCount * 4);
  try {
    for (const record of records) {
      const { bytesRead } = await input.read(buffer);
      if (bytesRead !== buffer.length) throw new Error(`Incomplete board ${record.id}`);
      const pixels = new Float32Array(buffer.buffer, buffer.byteOffset, pixelCount);
      record.pred = predictions(await infer(session, pixels));
    }
  } finally {
    await input.close();
  }
  const styles = new Set(records.map(row => row.style).filter(Boolean));
  const byStyle = Object.fromEntries([...styles].map(style => {
    const { misses, ...numbers } = tally(records.filter(row => row.style === style));
    return [style, numbers];
  }));
  return { ...tally(records), byStyle };
}

async function evaluateFenshot(session, evalDir, channels) {
  const { extractTiles, probsToPlacement, recognizeGray } = await import(join(dir, 'fenshot-eval-bundle.mjs'));
  const root = join(evalDir, 'fenshot');
  const fixtures = JSON.parse(await readFile(join(root, 'manifest.json'), 'utf8'));
  const rows = [];
  let negativeRejected;
  for (const [id, info] of Object.entries(fixtures)) {
    const buffer = await readFile(join(root, id + '.gray'));
    const gray = { width: info.width, height: info.height,
      data: new Float32Array(buffer.buffer, buffer.byteOffset, buffer.byteLength / 4) };
    let tilesAt = corners => extractTiles(gray, corners);
    if (channels === 3) {
      const rgb = await readFile(join(root, id + '.rgb'));
      const planes = [0, 1, 2].map(channel => ({
        width: gray.width, height: gray.height,
        data: Float32Array.from({ length: gray.data.length }, (_, pixel) => rgb[pixel * 3 + channel]),
      }));
      tilesAt = corners => {
        const tiles = new Float32Array(64 * 3 * 1024);
        for (const [channel, plane] of planes.entries()) {
          const samples = extractTiles(plane, corners);
          for (let tile = 0; tile < 64; tile++) {
            tiles.set(samples.subarray(tile * 1024, (tile + 1) * 1024), (tile * 3 + channel) * 1024);
          }
        }
        return tiles;
      };
    }
    const result = await recognizeGray(gray, async corners => (
      probsToPlacement(await infer(session, tilesAt(corners)))
    ));
    if (info.fen) {
      rows.push({ id, labels: info.labels, pred: result ? placementTiles(result.placement) : [] });
    } else {
      negativeRejected = !result;
    }
  }
  return { ...tally(rows), negativeRejected };
}

for (const path of process.argv.slice(2)) {
  const session = await ort.InferenceSession.create(await readFile(path), {
    executionProviders: ['wasm'], graphOptimizationLevel: 'all',
  });
  const channels = session.inputMetadata[0].shape.length === 4 ? 3 : 1;
  const evalDir = join(dir, channels === 3 ? 'eval-rgb' : 'eval');
  const sources = {};
  for (const name of (await readdir(evalDir)).sort()) {
    if (name.endsWith('.json')) {
      const source = name.slice(0, -5);
      sources[source] = await evaluateSource(session, evalDir, source, channels);
    }
    if (name === 'fenshot') sources.fenshot = await evaluateFenshot(session, evalDir, channels);
  }
  await session.release();
  console.log(JSON.stringify({ path, sources }));
}
