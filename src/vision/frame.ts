import type { SnapshotRequest, VisionSnapshot } from '../shared/contracts';
import { acceptsParent, type FrameContext, type FrameSample, type WorkerSnapshot } from './frame-messages';
import { legacyUpdate } from './pipeline';

// YouTube's privacy-enhanced embed can suppress document.referrer.
const ancestor = location.ancestorOrigins?.[0] || document.referrer;
const parentUrl = ancestor ? new URL(ancestor) : undefined;
if (window.parent === window || !parentUrl || !acceptsParent(parentUrl, import.meta.env.VITE_BENCH === '1')) {
  throw new Error('Unexpected parent for the vision frame');
}

const parentOrigin = parentUrl.origin;
const challenge = crypto.randomUUID();
const tab = chrome.tabs.getCurrent().catch(() => undefined);
const worker = new Worker(new URL('./vision-worker.ts', import.meta.url), { type: 'module', name: 'cbv-vision' });
let tabId: number | undefined;
let token: string | undefined;
let context: FrameContext | undefined;
let latest: VisionSnapshot | undefined;
let pending: number | undefined;
let publishedAt = -Infinity;
let lastLegacy = '';

function tellParent(message: object): void {
  window.parent.postMessage(message, parentOrigin);
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id) return;
  if (message.type === 'cbv:bind-vision' && message.challenge === challenge && sender.tab?.id !== undefined && sender.url) {
    if (new URL(sender.url).origin !== parentOrigin || typeof message.token !== 'string') return;
    void tab.then((current) => {
      if (current?.id !== undefined && current.id !== sender.tab!.id) return reply(false);
      tabId = current?.id ?? sender.tab!.id;
      token = message.token;
      reply(true);
    });
    return true;
  }
  const request = message as SnapshotRequest;
  if (request.type === 'cbv:request-snapshot' && request.tabId === tabId && latest) reply(latest);
});

window.addEventListener('message', (event) => {
  const data = event.data;
  if (event.source !== window.parent || event.origin !== parentOrigin || !token || data?.token !== token) return;
  if (data.type === 'cbv:context') {
    context = data.context as FrameContext;
    worker.postMessage({ type: 'context', context });
  } else if ((data.type === 'cbv:bitmap' && data.image instanceof ImageBitmap) ||
    (data.type === 'cbv:video-planes' && data.bytes instanceof ArrayBuffer)) {
    const sample = data as FrameSample;
    if (pending !== undefined || sample.epoch !== context?.epoch) {
      if (sample.type === 'cbv:bitmap') sample.image.close();
      tellParent({ type: 'cbv:done', sequence: sample.sequence });
      return;
    }
    pending = sample.sequence;
    worker.postMessage(sample, [sample.type === 'cbv:bitmap' ? sample.image : sample.bytes]);
  } else if (data.type === 'cbv:page-perf' && latest && typeof data.ms === 'number') {
    latest.perf.pageMsPerSample = data.ms;
  }
});

worker.onmessage = ({ data }: MessageEvent<
  { type: 'snapshot'; message: WorkerSnapshot } |
  { type: 'done'; sequence: number } |
  { type: 'error'; message: string }
>) => {
  if (data.type === 'done') {
    if (pending === data.sequence) pending = undefined;
    tellParent({ type: 'cbv:done', sequence: data.sequence });
    return;
  }
  if (data.type === 'error') {
    console.error('Chess Board Vision:', data.message);
    return;
  }
  const { epoch, snapshot, burst, still, changed } = data.message;
  if (epoch !== context?.epoch || tabId === undefined) return;
  tellParent({ type: 'cbv:capture-hint', epoch, rect: snapshot.boardRect, burst, still });
  snapshot.perf.pageMsPerSample = latest?.perf.pageMsPerSample ?? 0;
  latest = { ...snapshot, tabId };
  const now = performance.now();
  if (!changed && now - publishedAt < 500) return;
  publishedAt = now;
  const legacy = legacyUpdate(latest);
  const legacyKey = legacy && JSON.stringify([snapshot.videoId, snapshot.current, legacy.fen, legacy.wasFlipped]);
  if (legacy && legacyKey && legacyKey !== lastLegacy) {
    lastLegacy = legacyKey;
    void chrome.runtime.sendMessage({ type: 'cvo:vision-update', payload: legacy }).catch(() => {});
    void chrome.storage.local.set({ 'cvo:lastVisionUpdate': legacy }).catch(() => {});
  }
  void chrome.runtime.sendMessage(latest).catch(() => {});
  if (import.meta.env.VITE_BENCH === '1') tellParent({ type: 'cbv:bench-snapshot', snapshot: latest });
};

worker.onerror = (error) => {
  console.error('Chess Board Vision worker:', error.message);
  if (pending !== undefined) tellParent({ type: 'cbv:done', sequence: pending });
  pending = undefined;
};

tellParent({ type: 'cbv:vision-ready', challenge });
