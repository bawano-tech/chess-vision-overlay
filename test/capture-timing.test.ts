import { afterEach, expect, it, vi } from 'vitest';
import type { FrameSample } from '../src/vision/frame-messages';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('samples the next video frame when switching between search and crop', async () => {
  const origin = 'chrome-extension://capture-test';
  const samples: FrameSample[] = [];
  let receive: (event: MessageEvent) => void = () => {};
  let onFrame: VideoFrameRequestCallback = () => {};
  const frameWindow = {
    postMessage(data: FrameSample) {
      if (data.type === 'cbv:bitmap') samples.push(data);
    },
  };
  const video = {
    videoWidth: 1280, videoHeight: 720, currentTime: 0,
    readyState: 2, seeking: false, paused: false, ended: false,
    addEventListener() {},
    requestVideoFrameCallback(callback: VideoFrameRequestCallback) { onFrame = callback; return 1; },
  };
  vi.stubGlobal('chrome', { runtime: { id: 'test-extension',
    getURL: (path: string) => origin + '/' + path,
    onMessage: { addListener() {} },
    sendMessage: async () => true,
  } });
  vi.stubGlobal('document', {
    createElement: () => ({ contentWindow: frameWindow, setAttribute() {} }),
    documentElement: { append() {} },
    dispatchEvent: () => true,
    addEventListener() {},
    querySelector: (selector: string) => selector.startsWith('video') ? video : null,
  });
  vi.stubGlobal('window', {
    addEventListener: (_: string, handler: typeof receive) => { receive = handler; },
    setInterval() {},
  });
  vi.stubGlobal('location', { href: 'https://www.youtube.com/watch?v=capture-test' });
  vi.stubGlobal('HTMLMediaElement', { HAVE_CURRENT_DATA: 2 });
  vi.stubGlobal('createImageBitmap', async () => ({ close() {} }));
  const now = vi.spyOn(performance, 'now').mockReturnValue(0);
  await import('../src/content/index');

  function message(data: object) {
    receive({ data, origin, source: frameWindow } as unknown as MessageEvent);
  }
  async function tick(time: number) {
    now.mockReturnValue(time);
    onFrame(time, { mediaTime: time / 1000 } as VideoFrameCallbackMetadata);
    await Promise.resolve();
  }
  function finishCapture(rect?: object | null) {
    const { epoch, sequence } = samples.at(-1)!;
    if (rect !== undefined) message({ type: 'cbv:capture-hint', epoch, rect, burst: false, still: false });
    message({ type: 'cbv:done', sequence });
  }

  message({ type: 'cbv:vision-ready', challenge: 'test' });
  await Promise.resolve();
  await tick(0);
  expect(samples.map(sample => sample.mode)).toEqual(['search']);

  finishCapture({ x: 200, y: 120, width: 400, height: 400 });
  await tick(33);
  expect(samples.map(sample => sample.mode)).toEqual(['search', 'crop']);
  finishCapture();
  await tick(66);
  expect(samples).toHaveLength(2);
  await tick(167);
  expect(samples.map(sample => sample.mode)).toEqual(['search', 'crop', 'crop']);

  finishCapture(null);
  await tick(200);
  expect(samples.map(sample => sample.mode)).toEqual(['search', 'crop', 'crop', 'search']);
  finishCapture();
  await tick(233);
  expect(samples).toHaveLength(4);
});
