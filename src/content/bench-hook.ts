import type { VisionSnapshot } from '../shared/contracts';

/**
 * Test-bench hook. In bench builds (VITE_BENCH=1) every VisionSnapshot the extension
 * produces is re-posted to the page so the Playwright runner can score it.
 * In normal builds this is a no-op and is removed by the bundler.
 */
export function emitBenchSnapshot(snapshot: VisionSnapshot): void {
  if (import.meta.env.VITE_BENCH !== '1') return;
  window.postMessage({ source: 'cbv-bench', snapshot }, '*');
}
