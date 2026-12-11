import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { defineConfig, loadEnv } from 'vite';
import manifest from './manifest.json';

const require = createRequire(import.meta.url);
const stockfishRoot = dirname(require.resolve('stockfish/package.json'));
const stockfishBuilds = ['stockfish-17.1-lite-51f59da', 'stockfish-17.1-lite-single-03e3232'];

const globalWithFile = globalThis as typeof globalThis & { File?: unknown };
if (typeof globalWithFile.File === 'undefined') {
  class NodeFile extends Blob {
    name: string;
    lastModified: number;

    constructor(parts: unknown[], name: string, options: { lastModified?: number; type?: string } = {}) {
      super(parts, options);
      this.name = name;
      this.lastModified = options.lastModified ?? Date.now();
    }
  }

  globalWithFile.File = NodeFile;
}

export default defineConfig(async ({ mode }) => {
  const { crx } = await import('@crxjs/vite-plugin');
  // Bench builds: BENCH=1 (bench runner) or VITE_BENCH=1. CBV_BENCH_ORACLE=1 swaps the
  // vision pipeline on loopback pages for the bench's perfect-answer oracle.
  const bench = process.env.BENCH === '1' ||
    (process.env.VITE_BENCH ?? loadEnv(mode, process.cwd(), 'VITE_').VITE_BENCH) === '1';
  const oracle = bench && process.env.CBV_BENCH_ORACLE === '1';
  const config = structuredClone(manifest) as typeof manifest & {
    content_scripts: { matches: string[]; js: string[]; css?: string[] }[];
  };
  config.web_accessible_resources[0].resources[0] = 'src/vision/frame.html';
  if (bench) {
    const loopback = ['http://127.0.0.1/*', 'http://localhost/*'];
    config.host_permissions.push(...loopback);
    if (!oracle) config.content_scripts[0].matches.push(...loopback);
    config.content_scripts.push({
      matches: loopback,
      js: ['bench/runner/extension-ready.ts', ...(oracle ? ['bench/runner/oracle.ts'] : [])],
      css: [],
    });
    config.web_accessible_resources[0].matches.push(...loopback);
  }

  return {
    define: {
      'import.meta.env.VITE_BENCH': JSON.stringify(bench ? '1' : '0'),
      'import.meta.env.VITE_BENCH_OVERLAY': JSON.stringify(bench && process.env.CBV_BENCH_OVERLAY === '1' ? '1' : '0'),
    },
    plugins: [
      crx({ manifest: config as Parameters<typeof crx>[0]['manifest'] }),
      {
        name: 'cbv-engine-assets',
        apply: 'build',
        async generateBundle() {
          this.emitFile({
            type: 'asset',
            fileName: 'engine/Copying.txt',
            source: await readFile(join(stockfishRoot, 'Copying.txt')),
          });
          this.emitFile({
            type: 'asset',
            fileName: 'LICENSE',
            source: await readFile(new URL('./LICENSE', import.meta.url)),
          });
          // The classic worker starts pthreads from its own URL and locates
          // its sibling WASM by name, so preserve both upstream filenames.
          for (const build of stockfishBuilds) {
            for (const extension of ['js', 'wasm']) {
              const filename = `${build}.${extension}`;
              this.emitFile({
                type: 'asset',
                fileName: `engine/${filename}`,
                source: await readFile(join(stockfishRoot, 'src', filename)),
              });
            }
          }
        },
      },
      {
        name: 'cbv-vision-assets',
        enforce: 'post',
        generateBundle: {
          order: 'post',
          async handler(_options, bundle) {
            const frame = bundle['src/vision/frame.html'];
            if (frame?.type === 'asset') {
              this.emitFile({ type: 'asset', fileName: 'vision.html', source: frame.source });
              delete bundle[frame.fileName];
              const generated = bundle['manifest.json'];
              if (generated?.type === 'asset' && typeof generated.source === 'string') {
                generated.source = generated.source.replace('src/vision/frame.html', 'vision.html');
              }
            }
            for (const file of ['ort-wasm-simd-threaded.mjs', 'ort-wasm-simd-threaded.wasm']) {
              const source = await readFile(new URL(`./node_modules/onnxruntime-web/dist/${file}`, import.meta.url));
              this.emitFile({ type: 'asset', fileName: `ort/${file}`, source });
            }
          },
        },
      },
    ],
    resolve: { conditions: ['onnxruntime-web-use-extern-wasm', 'module', 'browser', 'development|production'] },
    worker: { format: 'es' },
    build: {
      outDir: process.env.CBV_BENCH_DIST ?? 'dist',
      emptyOutDir: true,
      target: 'es2022',
      rollupOptions: { input: { vision: 'src/vision/frame.html', offscreen: 'src/engine/offscreen.html' } },
    },
  };
});
