import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from 'playwright';
import { createServer } from 'vite';

const labels = JSON.parse(await readFile('test/fixtures/youtube/labels.json', 'utf8'));
const model = process.env.CBV_VISION_TEST_MODEL;
const server = await createServer({
  configFile: false,
  logLevel: 'error',
  server: { host: '127.0.0.1', port: 0, watch: null },
  optimizeDeps: { entries: ['test/vision-probe.ts'] },
  plugins: [{
    name: 'serve-ort-for-vision-test',
    configureServer({ middlewares }) {
      if (model) {
        middlewares.use('/models/piece-classifier.onnx', async (_req, res, next) => {
          try {
            res.setHeader('content-type', 'application/octet-stream');
            res.end(await readFile(model));
          } catch (error) {
            next(error);
          }
        });
      }
      middlewares.use('/probe', (_req, res) => {
        res.setHeader('content-type', 'text/html');
        res.end('<!doctype html><title>Vision accuracy</title>');
      });
      middlewares.use('/ort', async (req, res) => {
        const file = req.url?.split('?')[0];
        if (!/^\/ort-wasm-simd-threaded\.(mjs|wasm)$/.test(file)) return res.writeHead(404).end();
        const data = await readFile(resolve('node_modules/onnxruntime-web/dist', file.slice(1)));
        res.setHeader('content-type', file.endsWith('.mjs') ? 'text/javascript' : 'application/wasm');
        res.end(data);
      });
    },
  }],
});
let browser;
try {
  await server.listen();
  browser = await chromium.launch({ args: ['--no-sandbox'] });
  const page = await browser.newPage();
  page.on('console', (m) => { if (m.type() !== 'debug') console.error(m.text()); });
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/probe`);
  const result = await page.evaluate((data) => new Promise((resolve, reject) => {
    const worker = new Worker('/test/vision-probe.ts', { type: 'module' });
    worker.onmessage = ({ data }) => {
      worker.terminate();
      if (data.error) reject(new Error(data.error));
      else resolve(data.result);
    };
    worker.onerror = (error) => { worker.terminate(); reject(error.message); };
    worker.postMessage(data);
  }), labels);
  const hits = result.rows.filter(({ read, expected }) => read === expected).length;
  const knownOrientation = result.rows.filter(({ rawOriented, expected }) => rawOriented === expected).length;
  const rects = result.rows.filter(({ error }) => error !== null && error <= 0.015).length;
  console.log(JSON.stringify({ hits, knownOrientation, rects, total: labels.length, ...result }, null, 2));
} finally {
  await browser?.close();
  await server.close();
}
