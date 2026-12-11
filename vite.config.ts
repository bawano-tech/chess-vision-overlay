import { readFile } from 'node:fs/promises';
import { defineConfig, loadEnv } from 'vite';
import manifest from './manifest.json';

export default defineConfig(async ({ mode }) => {
  const { crx } = await import('@crxjs/vite-plugin');
  const bench = (process.env.VITE_BENCH ?? loadEnv(mode, process.cwd(), 'VITE_').VITE_BENCH) === '1';
  const config = structuredClone(manifest);
  config.web_accessible_resources[0].resources = ['src/vision/frame.html'];
  if (bench) {
    const matches = ['http://localhost/*', 'http://127.0.0.1/*'];
    config.host_permissions.push(...matches);
    config.content_scripts[0].matches.push(...matches);
    config.web_accessible_resources[0].matches.push(...matches);
  }

  return {
    plugins: [
      crx({ manifest: config as Parameters<typeof crx>[0]['manifest'] }),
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
      outDir: 'dist',
      emptyOutDir: true,
      target: 'es2022',
      rollupOptions: { input: { vision: 'src/vision/frame.html' } },
    },
  };
});
