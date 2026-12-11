import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { defineConfig } from 'vite';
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

export default defineConfig(async () => {
  const { crx } = await import('@crxjs/vite-plugin');

  return {
    plugins: [
      crx({ manifest }),
      {
        name: 'extension-static-assets',
        apply: 'build',
        async generateBundle() {
          for (const script of manifest.content_scripts) {
            for (const filename of script.css ?? []) {
              this.emitFile({ type: 'asset', fileName: filename, source: await readFile(filename) });
            }
          }
          this.emitFile({
            type: 'asset', fileName: 'engine/Copying.txt',
            source: await readFile(join(stockfishRoot, 'Copying.txt')),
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
    ],
    build: {
      outDir: 'dist',
      emptyOutDir: true,
      target: 'es2022',
    },
    publicDir: false,
  };
});
