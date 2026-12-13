import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

it('blocks live frames and resumes when playback becomes a recording', async () => {
  const origin = 'chrome-extension://capture-test';
  const listeners = new Map<string, () => void>();
  const media = new Map<string, () => void>();
  let receive = (_event: MessageEvent) => {};
  let onFrame: VideoFrameRequestCallback | undefined;
  let liveClass = false;
  let finishedClass = false;
  const frameWindow = { postMessage: vi.fn() };
  const frame = { contentWindow: frameWindow, setAttribute() {}, remove: vi.fn() };
  const player = { querySelector: (selector: string) => selector === '.ytp-live' ? liveClass || null : selector.startsWith('video') ? video : null,
    matches: (selector: string) => finishedClass && selector.includes('.ytp-live-stream-ended') };
  const video = {
    videoWidth: 1280, videoHeight: 720, currentTime: 0, duration: Infinity, ended: false,
    readyState: 2, seeking: false, paused: false,
    addEventListener: (name: string, handler: () => void) => media.set(name, handler),
    requestVideoFrameCallback(callback: VideoFrameRequestCallback) { onFrame = callback; return 1; },
    cancelVideoFrameCallback() { onFrame = undefined; },
  };
  const sendMessage = vi.fn(async () => true);
  const bitmap = vi.fn(async () => ({ close() {} }));
  const append = vi.fn();
  const url = { href: 'https://www.youtube.com/watch?v=live' };
  const scheduled = new Map<number, () => void>();
  vi.stubGlobal('chrome', { runtime: { id: 'test-extension',
    getURL: (path: string) => origin + '/' + path,
    onMessage: { addListener() {} }, sendMessage,
  } });
  vi.stubGlobal('document', {
    createElement: () => frame, documentElement: { append },
    dispatchEvent: () => true,
    addEventListener: (name: string, handler: () => void) => listeners.set(name, handler),
    querySelector: (name: string) => name === '#movie_player' ? player : null,
  });
  vi.stubGlobal('window', {
    addEventListener: (_: string, handler: typeof receive) => { receive = handler; },
    setInterval: (handler: () => void, delay: number) => scheduled.set(delay, handler),
  });
  vi.stubGlobal('MutationObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('location', url);
  vi.stubGlobal('HTMLMediaElement', { HAVE_CURRENT_DATA: 2 });
  vi.stubGlobal('createImageBitmap', bitmap);
  await import('../src/content/index');

  async function bind() {
    receive({ data: { type: 'cbv:vision-ready', challenge: 'test' }, origin, source: frameWindow } as unknown as MessageEvent);
    await Promise.resolve();
  }
  async function tick() {
    onFrame?.(1000, { mediaTime: 1 } as VideoFrameCallbackMetadata);
    scheduled.get(1000)?.();
    await Promise.resolve();
  }
  await bind();
  await tick();
  expect(bitmap).not.toHaveBeenCalled();
  expect(append).not.toHaveBeenCalled();
  expect(sendMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'cbv:vision-snapshot', state: 'live' }));

  video.duration = 900;
  media.get('durationchange')?.();
  await bind();
  await tick();
  expect(bitmap).toHaveBeenCalledTimes(1);

  url.href = 'https://www.youtube.com/watch?v=dvr';
  liveClass = true;
  listeners.get('yt-navigate-finish')?.();
  await tick();
  expect(bitmap).toHaveBeenCalledTimes(1);

  url.href = 'https://www.youtube.com/watch?v=recorded';
  liveClass = false;
  listeners.get('yt-navigate-finish')?.();
  await bind();
  await tick();
  expect(bitmap).toHaveBeenCalledTimes(2);

  video.duration = Infinity;
  media.get('loadedmetadata')?.();
  await tick();
  expect(bitmap).toHaveBeenCalledTimes(2);

  liveClass = true;
  finishedClass = true;
  video.duration = 900;
  media.get('durationchange')?.();
  await bind();
  await tick();
  expect(bitmap).toHaveBeenCalledTimes(3);
});
