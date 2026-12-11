/** Collect production-sized browser crops as fixed-size binary batches. */
import { execFile } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, open, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { chromium } from 'playwright';
import { createServer } from 'vite';

const out = resolve(process.env.CBV_TRAIN_OUT ?? 'tools/train/out');
const bench = resolve(process.env.CBV_BENCH_OUT ?? join(out, 'bench'));
const source = process.argv[2];
const selected = process.argv[3]?.split(',');
if (!['train', 'smoke', 'standard'].includes(source)) throw new Error('Use train, smoke or standard');

const training = source === 'train';
const useVideoElement = process.env.CBV_WORKER_LIVE_SEEK === '1';
const exec = promisify(execFile);
const result = training ? join(out, 'worker-train') : join(out, 'eval-rgb', `worker-${source}`);
const tileBytes = 64 * 3 * 1024 * (training ? 1 : 4);
const baseDir = training ? join(out, 'worker-train-frames') : join(bench, 'videos');
const asUrl = path => '/@fs/' + path.split('/').map(encodeURIComponent).join('/').replace(/^\//, '');
await mkdir(training ? out : join(out, 'eval-rgb'), { recursive: true });
const resume = training && process.env.CBV_WORKER_TRAIN_RESUME;
if (resume) await copyFile(resume, result + '.tmp');
const output = await open(result + '.tmp', resume ? 'a' : 'w');
let batches = Math.floor((await output.stat()).size / tileBytes);
if (resume) await output.truncate(batches * tileBytes);
let decoded;
const server = await createServer({
  configFile: false, logLevel: 'error',
  optimizeDeps: { entries: ['tools/train/worker-crops-page.ts'] },
  server: { host: '127.0.0.1', port: 0, watch: null, fs: { allow: [process.cwd(), out, bench] } },
  plugins: [{
    name: 'worker-crop-output',
    configureServer({ middlewares }) {
      middlewares.use('/crop-probe', (_request, response) => {
        response.setHeader('content-type', 'text/html');
        response.end('<!doctype html><title>Worker crops</title>');
      });
      middlewares.use('/decoded-frame', (request, response) => {
        void (async () => {
          const index = Number(request.url?.slice(1));
          if (!decoded || !/^\/\d+$/.test(request.url) || index >= decoded.count) {
            response.writeHead(404).end();
            return;
          }
          const frame = Buffer.alloc(decoded.bytes);
          const { bytesRead } = await decoded.file.read(frame, 0, frame.length, index * frame.length);
          if (bytesRead !== frame.length) throw new Error(`Truncated decoded frame ${index}`);
          response.end(frame);
        })().catch(error => {
          console.error(error);
          response.writeHead(500).end();
        });
      });
      middlewares.use('/append-tiles', (request, response) => {
        void (async () => {
          const chunks = [];
          for await (const chunk of request) chunks.push(chunk);
          const data = Buffer.concat(chunks);
          const count = data.length / tileBytes;
          if (request.method !== 'POST' || !Number.isInteger(count) || count < 1 || count > (training ? 32 : 1)) {
            response.writeHead(400).end();
            return;
          }
          await output.writeFile(data);
          batches += count;
          response.writeHead(204).end();
        })().catch(error => {
          console.error(error);
          response.writeHead(500).end();
        });
      });
    },
  }],
});

function labels(fen, flipped) {
  const order = '1KQRBNPkqrbnp';
  let screen = [...fen.split(' ')[0].replaceAll('/', '').replace(/[1-8]/g, n => '1'.repeat(Number(n)))];
  if (flipped) screen = screen.reverse();
  return Array.from({ length: 64 }, (_, square) => order.indexOf(screen[(7 - (square >> 3)) * 8 + (square & 7)]));
}

function videoRecords(truth, scenario) {
  const records = [];
  let group = 0;
  for (const game of truth.games) {
    group++;
    let previousRect = game.boardRect;
    for (const move of [{ time: game.startTime, fenAfter: game.startFen }, ...game.moves]) {
      const rect = game.boardRects?.findLast(change => change.time <= move.time) ?? game.boardRect;
      if (rect !== previousRect) group++;
      previousRect = rect;
      const frame = Math.round(move.time * truth.fps);
      records.push({ frame, group, id: `${scenario.name}:${frame}`, rect,
        style: scenario.pieces, theme: scenario.theme, labels: labels(move.fenAfter, game.flipped) });
    }
  }
  return records;
}

let browser;
let finished = false;
try {
  await server.listen();
  browser = await chromium.launch();
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/crop-probe`);
  await page.evaluate(async () => { window.workerCrops = await import('/tools/train/worker-crops-page.ts'); });
  const records = [];
  if (training) {
    const sourceRecords = JSON.parse(await readFile(join(baseDir, 'manifest.json'), 'utf8'));
    if (batches > sourceRecords.length) throw new Error('Resume file is longer than the training manifest');
    records.push(...sourceRecords.slice(0, batches));
    if (batches) console.log(`Resuming from ${batches} training boards`);
    const start = batches;
    for (let i = start; i < sourceRecords.length; i += 32) {
      const batch = sourceRecords.slice(i, i + 32);
      await page.evaluate(({ url, batch }) => window.workerCrops.collectTraining(url, batch),
        { url: asUrl(baseDir), batch });
      records.push(...batch);
      if ((i - start) % 160 === 0) console.log(`Sampled ${records.length}/${sourceRecords.length}`);
    }
  } else {
    const suites = JSON.parse(await readFile('bench/data/scenarios.json', 'utf8'));
    const scenarios = suites[source].filter(scenario => !selected || selected.includes(scenario.name));
    if (selected && scenarios.length !== selected.length) throw new Error('Unknown or repeated clip name');
    for (const scenario of scenarios) {
      const truth = JSON.parse(await readFile(join(baseDir, scenario.name + '.truth.json'), 'utf8'));
      const batch = videoRecords(truth, scenario);
      const video = join(baseDir, scenario.name + '.mp4');
      const temp = await mkdtemp(join(out, 'decode-'));
      try {
        if (!useVideoElement) {
          const path = join(temp, 'moves.i420');
          const frames = batch.map(record => `eq(n,${record.frame})`).join('+');
          await exec('ffmpeg', ['-nostdin', '-loglevel', 'error', '-threads', '1', '-i', video,
            '-filter_threads', '1', '-vf', `select='${frames}'`, '-fps_mode', 'passthrough',
            '-pix_fmt', 'yuv420p', '-threads', '1', '-f', 'rawvideo', path], { timeout: 240000 });
          const file = await open(path, 'r');
          const bytes = scenario.canvas[0] * scenario.canvas[1] * 3 / 2;
          decoded = { file, bytes, count: batch.length };
          if ((await file.stat()).size !== bytes * batch.length) throw new Error(`Unexpected frame count for ${scenario.name}`);
        }
        const scored = await page.evaluate(({ url, fps, batch, decoded }) =>
          window.workerCrops.collectVideo(url, fps, batch, decoded),
        { url: asUrl(video), fps: truth.fps, batch, decoded: !!decoded });
        records.push(...batch.map((record, i) => ({ ...record, ...scored[i] })));
        console.log(`${scenario.name}: ${scored.filter(row => row.found).length}/${scored.length} worker crops`);
      } finally {
        await decoded?.file.close();
        decoded = undefined;
        await rm(temp, { recursive: true, force: true });
      }
    }
  }
  if (records.length !== batches || (await output.stat()).size !== records.length * tileBytes) throw new Error(`Expected ${records.length} batches, received ${batches}`);
  await output.close();
  await rename(result + '.tmp', result + (training ? '.u8' : '.f32'));
  await writeFile(result + '.json', JSON.stringify(records) + '\n');
  finished = true;
} finally {
  await browser?.close();
  await server.close();
  if (!finished) {
    await output.close();
    await rm(result + '.tmp', { force: true });
  }
}
