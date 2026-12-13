import { VideoOverlay } from './video-overlay';
import type { SnapshotRequest, VideoAnalysis, VideoCommand, VideoRect, VisionSnapshot } from '../shared/contracts';
import type { FrameContext, FrameSample, PlaybackState } from '../vision/frame-messages';
import { emitBenchSnapshot } from './bench-hook';
import { captureSlot } from './bench-phase';

const extensionOrigin = chrome.runtime.getURL('').replace(/\/$/, '');
const capturePhase = import.meta.env.VITE_BENCH === '1' &&
  ['localhost', '127.0.0.1'].includes(location.hostname)
  ? Number(new URL(location.href).searchParams.get('capturePhaseMs')) : 0;
const finishedLive = '.ytp-live-stream-ended, .ytp-live-ended';
const events = ['loadedmetadata', 'durationchange', 'loadeddata', 'emptied', 'resize', 'play', 'pause', 'ended', 'seeking', 'seeked'] as const;

function videoIdFromUrl(): string {
  const url = new URL(location.href);
  return url.searchParams.get('v') ?? url.pathname.match(/^\/(?:embed|shorts|live)\/([^/]+)/)?.[1] ??
    (import.meta.env.VITE_BENCH === '1' ? url.pathname + url.search : '');
}

function cropRect(video: HTMLVideoElement, board: VideoRect | null): VideoRect {
  const width = video.videoWidth;
  const height = video.videoHeight;
  if (!board) return { x: 0, y: 0, width, height };
  const x = Math.min(width - 1, Math.max(0, Math.floor(board.x - board.width * 0.04)));
  const y = Math.min(height - 1, Math.max(0, Math.floor(board.y - board.height * 0.04)));
  const right = Math.min(width, Math.max(x + 1, Math.ceil(board.x + board.width * 1.04)));
  const bottom = Math.min(height, Math.max(y + 1, Math.ceil(board.y + board.height * 1.04)));
  return { x, y, width: right - x, height: bottom - y };
}

class Capture {
  private readonly overlay = new VideoOverlay();
  private readonly frame = document.createElement('iframe');
  private readonly token = crypto.randomUUID();
  private player: Element | null = null;
  private live = false;
  private frameMounted = false;
  private video: HTMLVideoElement | null = null;
  private observer: MutationObserver | undefined;
  private frameCallback: number | undefined;
  private enabled = true;
  private bound = false;
  private videoId = '';
  private playback: PlaybackState = 'idle';
  private epoch = 0;
  private sequence = 0;
  private inFlight: number | undefined;
  private lastSampleAt = -Infinity;
  private lastSampleMediaTime = -Infinity;
  private board: VideoRect | null = null;
  private width = 0;
  private height = 0;
  private still = false;
  private burstUntil = 0;
  private flipOverride: boolean | null = null;
  private pageTimes: number[] = [];
  private useVideoPlanes = false;
  private planesUnavailable = false;
  private slowNativeSamples = 0;
  private pausedBurstUntil = 0;
  private readonly timers: number[] = [];

  /** Stops this copy for good: a newer copy of the content script has taken over the tab. */
  stop(): void {
    for (const timer of this.timers) window.clearInterval(timer);
    window.removeEventListener('message', this.onFrameMessage);
    document.removeEventListener('yt-navigate-finish', this.scan);
    document.removeEventListener('fullscreenchange', this.scan);
    try { chrome.runtime.onMessage.removeListener(this.onCommand); } catch { /* old extension context */ }
    if (this.video && this.frameCallback !== undefined) this.video.cancelVideoFrameCallback(this.frameCallback);
    for (const event of events) this.video?.removeEventListener(event, this.onPlayback);
    this.observer?.disconnect();
    this.overlay.bind(null, null);
    this.frame.remove();
    this.video = null;
    this.frameCallback = undefined;
  }

  start(): void {
    this.frame.src = chrome.runtime.getURL('vision.html');
    this.frame.hidden = true;
    this.frame.width = '0';
    this.frame.height = '0';
    this.frame.setAttribute('aria-hidden', 'true');
    this.frame.tabIndex = -1;
    window.addEventListener('message', this.onFrameMessage);
    document.addEventListener('yt-navigate-finish', this.scan);
    document.addEventListener('fullscreenchange', this.scan);
    chrome.runtime.onMessage.addListener(this.onCommand);
    this.timers.push(window.setInterval(this.scan, 500), window.setInterval(this.pausedSample, 1000));
    this.scan();
  }

  private sendContext(reset?: FrameContext['reset'], flipOverride?: boolean | null): void {
    if (!this.bound) return;
    const context: FrameContext = {
      videoId: this.videoId, epoch: this.epoch, playback: this.playback,
      videoTime: this.video?.currentTime ?? 0, reset, flipOverride,
    };
    this.frame.contentWindow?.postMessage({ type: 'cbv:context', context, token: this.token }, extensionOrigin);
  }

  private onFrameMessage = (event: MessageEvent): void => {
    if (!this.frameMounted || event.origin !== extensionOrigin || event.source !== this.frame.contentWindow) return;
    const data = event.data;
    if (data?.type === 'cbv:vision-ready' && typeof data.challenge === 'string') {
      void chrome.runtime.sendMessage({ type: 'cbv:bind-vision', challenge: data.challenge, token: this.token })
        .then((ready) => {
          if (!ready || !this.frameMounted || event.source !== this.frame.contentWindow) return;
          this.bound = true;
          this.inFlight = undefined;
          this.sendContext('geometry', this.flipOverride);
          this.pausedSample();
        }).catch(console.error);
    } else if (data?.type === 'cbv:done' && data.sequence === this.inFlight) {
      this.inFlight = undefined;
      if (this.playback === 'paused' && performance.now() < this.pausedBurstUntil) {
        window.setTimeout(this.pausedSample, 125);
      }
    } else if (data?.type === 'cbv:capture-hint' && data.epoch === this.epoch) {
      const wasSearching = !this.board;
      this.board = data.rect;
      if (!data.rect && !wasSearching) this.overlay.invalidate();
      this.still = data.still;
      // When the capture mode changes, use the next available frame to
      // acquire the new rectangle or refine it at crop resolution.
      if (wasSearching !== !this.board) this.lastSampleAt = -Infinity;
      if (data.burst || (wasSearching && this.board)) {
        this.still = false;
        this.burstUntil = performance.now() + 2000;
      }
    } else if (data?.type === 'cbv:bench-snapshot') {
      emitBenchSnapshot(data.snapshot as VisionSnapshot);
    }
  };

  private scan = (): void => {
    // The extension was reloaded, updated or removed: this copy can no longer reach it.
    if (!chrome.runtime?.id) return this.stop();
    const player = document.querySelector('#movie_player');
    const video = player?.querySelector<HTMLVideoElement>('video.html5-main-video') ??
      player?.querySelector<HTMLVideoElement>('video') ??
      document.querySelector<HTMLVideoElement>('video.html5-main-video') ??
      document.querySelector('video');
    const id = videoIdFromUrl();
    const replace = video !== this.video;
    const playerChanged = this.player !== player;
    this.player = player;
    const idChanged = id !== this.videoId;
    if (replace) {
      if (this.video && this.frameCallback !== undefined) this.video.cancelVideoFrameCallback(this.frameCallback);
      for (const event of events) this.video?.removeEventListener(event, this.onPlayback);
      this.video = video;
      for (const event of events) video?.addEventListener(event, this.onPlayback);
      this.frameCallback = undefined;
    }
    if (playerChanged) {
      this.observer?.disconnect();
      if (player) {
        this.observer = new MutationObserver(this.onPlayback);
        this.observer.observe(player, { attributes: true, attributeFilter: ['class'] });
      }
    }
    this.videoId = id;
    if (idChanged) this.flipOverride = null;
    this.refresh(replace || idChanged ? 'geometry' : undefined, idChanged ? null : undefined);
  };

  private isLive(): boolean {
    const video = this.video;
    if (!this.videoId) return false;
    return video?.duration === Infinity || (!video?.ended &&
      Boolean(this.player && (this.player.matches('.ytp-live') || this.player.querySelector('.ytp-live')) &&
        !this.player.matches(finishedLive) && !this.player.querySelector(finishedLive)));
  }

  private playbackSnapshot(state: 'live' | 'searching', tabId = -1): VisionSnapshot {
    return {
      type: 'cbv:vision-snapshot', tabId, videoId: this.videoId, state,
      boardRect: null, current: null, games: [], videoTime: this.video?.currentTime ?? 0,
      perf: { samplesPerSecond: 0, pageMsPerSample: 0, boardMs: 0, classifyMs: 0, latencyMs: 0 },
    };
  }

  private publishPlayback(state: 'live' | 'searching'): void {
    void chrome.runtime.sendMessage(this.playbackSnapshot(state)).catch(() => undefined);
  }

  private onPlayback = (event?: Event | MutationRecord[]): void => {
    if (event instanceof Event && event.type === 'seeked' && this.video?.paused) {
      this.pausedBurstUntil = performance.now() + 1500;
    }
    this.refresh(event instanceof Event && event.type === 'seeking' ? 'seek' : undefined);
    this.pausedSample();
  };

  private refresh(reset?: FrameContext['reset'], flipOverride?: boolean | null): void {
    const video = this.video;
    const wasLive = this.live;
    this.live = this.isLive();
    if (this.live) {
      this.overlay.bind(null, null);
      if (this.frameCallback !== undefined) video?.cancelVideoFrameCallback(this.frameCallback);
      this.frameCallback = undefined;
      if (this.frameMounted) this.frame.remove();
      this.frameMounted = this.bound = false;
      this.inFlight = undefined;
      this.playback = 'idle';
      if (!wasLive || reset) {
        this.epoch++;
        this.publishPlayback('live');
      }
      return;
    }
    const benchPlayer = import.meta.env.VITE_BENCH_OVERLAY === '1' ? video?.parentElement : null;
    this.overlay.bind(this.player ?? benchPlayer ?? null, video);
    if (wasLive) {
      reset = 'geometry';
      this.publishPlayback('searching');
    }
    if (!this.frameMounted) {
      this.frameMounted = true;
      document.documentElement.append(this.frame);
    }
    if (this.frameCallback === undefined) this.schedule();
    const width = video?.videoWidth ?? 0;
    const height = video?.videoHeight ?? 0;
    const next: PlaybackState = !this.enabled || !video || !this.videoId ? 'idle' :
      document.querySelector('#movie_player.ad-showing') ? 'ad' :
      video.seeking ? 'seeking' : video.paused || video.ended ? 'paused' : 'active';
    if (width !== this.width || height !== this.height) {
      reset ??= 'geometry';
      this.useVideoPlanes = false;
      this.planesUnavailable = false;
      this.slowNativeSamples = 0;
    }
    if (this.playback === 'ad' && next !== 'ad') reset ??= 'geometry';
    const changed = next !== this.playback;
    this.width = width;
    this.height = height;
    this.playback = next;
    if (reset || next === 'ad' || next === 'idle' || next === 'seeking') this.overlay.invalidate();
    if (reset) {
      this.board = null;
      this.still = false;
    }
    if (reset || changed || flipOverride !== undefined) {
      this.epoch++;
      this.lastSampleAt = -Infinity;
      this.lastSampleMediaTime = -Infinity;
      this.sendContext(reset, flipOverride);
    }
  }

  private schedule(): void {
    const video = this.video;
    this.frameCallback = video?.requestVideoFrameCallback((now, metadata) => {
      if (video !== this.video) return;
      this.schedule();
      this.trySample(now, metadata.mediaTime);
    });
  }

  private pausedSample = (): void => {
    if (!chrome.runtime?.id) return this.stop();
    if (this.playback === 'paused' && this.video) this.trySample(performance.now(), this.video.currentTime);
  };

  private trySample(now: number, videoTime: number): void {
    const video = this.video;
    if (!video || !this.bound || this.inFlight !== undefined ||
      (this.playback !== 'active' && this.playback !== 'paused') ||
      video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || !video.videoWidth || !video.videoHeight) return;
    const interval = this.playback === 'paused' ? (now < this.pausedBurstUntil ? 125 : 1000) :
      !this.board ? 500 : now < this.burstUntil ? 125 : this.still ? 1000 : 250;
    if (import.meta.env.VITE_BENCH === '1' && capturePhase > 0 && this.playback === 'active') {
      const slot = captureSlot(videoTime, interval, capturePhase, video.playbackRate);
      if (slot < 0 || slot <= captureSlot(this.lastSampleMediaTime, interval, capturePhase, video.playbackRate)) return;
    } else if (now - this.lastSampleAt < interval - 4) return;

    if (this.isLive()) {
      this.refresh();
      return;
    }
    const started = performance.now();
    const source = cropRect(video, this.board);
    const mode = this.board ? 'crop' : 'search';
    const epoch = this.epoch;
    const sequence = ++this.sequence;
    const resizeWidth = mode === 'search' ? 640 : 512;
    const resizeHeight = mode === 'search' ? Math.max(1, Math.round(640 * source.height / source.width)) : 512;
    this.inFlight = sequence;
    this.lastSampleAt = now;
    if (import.meta.env.VITE_BENCH === '1') this.lastSampleMediaTime = videoTime;
    const info = {
      token: this.token, sequence, epoch, mode, captureRect: source, videoTime,
      sentAt: performance.timeOrigin + started,
    } as const;
    const useVideoPlanes = this.useVideoPlanes;
    let capture: Promise<FrameSample>;
    try {
      capture = useVideoPlanes ? this.capturePlanes(video, info) :
        createImageBitmap(video, source.x, source.y, source.width, source.height, {
          resizeWidth, resizeHeight, resizeQuality: 'low',
        }).then((image) => ({ ...info, type: 'cbv:bitmap', image }));
    } catch (error) {
      this.inFlight = undefined;
      console.error('Chess Board Vision capture:', error);
      return;
    }
    const invocationMs = performance.now() - started;
    void capture.then((message) => {
      const continuation = performance.now();
      if (epoch !== this.epoch || !this.frame.contentWindow) {
        if (message.type === 'cbv:bitmap') message.image.close();
        if (this.inFlight === sequence) this.inFlight = undefined;
        return;
      }
      try {
        this.frame.contentWindow.postMessage(message, extensionOrigin,
          [message.type === 'cbv:bitmap' ? message.image : message.bytes]);
      } catch (error) {
        if (message.type === 'cbv:bitmap') message.image.close();
        throw error;
      }
      const pageMs = invocationMs + performance.now() - continuation;
      this.pageTimes.push(pageMs);
      if (!useVideoPlanes && !this.planesUnavailable && typeof VideoFrame !== 'undefined') {
        // Some decoder surfaces synchronously convert the full frame to
        // RGB on this path. Switch after a large spike or two slow samples.
        this.slowNativeSamples = pageMs > 2 ? this.slowNativeSamples + 1 : 0;
        if (pageMs > 8 || this.slowNativeSamples >= 2) this.useVideoPlanes = true;
      }
      if (this.pageTimes.length > 31) this.pageTimes.shift();
      const ms = [...this.pageTimes].sort((a, b) => a - b)[this.pageTimes.length >> 1];
      this.frame.contentWindow.postMessage({ type: 'cbv:page-perf', token: this.token, ms }, extensionOrigin);
    }).catch((error: unknown) => {
      if (epoch !== this.epoch) return;
      this.inFlight = undefined;
      if (useVideoPlanes) {
        this.useVideoPlanes = false;
        this.planesUnavailable = true;
      }
      console.error('Chess Board Vision capture:', error);
    });
  }

  private async capturePlanes(
    video: HTMLVideoElement,
    info: Omit<Extract<FrameSample, { type: 'cbv:bitmap' }>, 'image' | 'type'>,
  ): Promise<FrameSample> {
    const timestamp = Math.round(info.videoTime * 1_000_000);
    const frame = new VideoFrame(video, { timestamp });
    try {
      const visible = frame.visibleRect;
      if (!visible || !frame.format) throw new Error('Unsupported decoder surface');
      const crop = info.captureRect;
      const sx = visible.width / video.videoWidth;
      const sy = visible.height / video.videoHeight;
      // Preserve whole chroma samples on planar 4:2:0 and 4:2:2 formats.
      const x = Math.max(visible.x, Math.floor((visible.x + crop.x * sx) / 2) * 2);
      const y = Math.max(visible.y, Math.floor((visible.y + crop.y * sy) / 2) * 2);
      const right = Math.min(visible.right, Math.ceil((visible.x + (crop.x + crop.width) * sx) / 2) * 2);
      const bottom = Math.min(visible.bottom, Math.ceil((visible.y + (crop.y + crop.height) * sy) / 2) * 2);
      const rect = { x, y, width: right - x, height: bottom - y };
      const bytes = new ArrayBuffer(frame.allocationSize({ rect }));
      const layout = await frame.copyTo(bytes, { rect });
      return {
        ...info, type: 'cbv:video-planes', bytes,
        captureRect: { x: (x - visible.x) / sx, y: (y - visible.y) / sy, width: rect.width / sx, height: rect.height / sy },
        frame: { format: frame.format, colorSpace: frame.colorSpace.toJSON(), timestamp, layout,
          codedWidth: rect.width, codedHeight: rect.height },
      };
    } finally {
      frame.close();
    }
  }

  private onCommand = (
    command: VideoCommand | VideoAnalysis | SnapshotRequest, sender: chrome.runtime.MessageSender,
    reply: (received: boolean | VisionSnapshot) => void,
  ): void => {
    if (sender.id !== chrome.runtime.id || sender.tab) return;
    if ((command as { type: string }).type === 'cbv:ping') return reply(true);
    switch (command.type) {
      case 'cbv:request-snapshot':
        if (this.isLive()) {
          if (!this.live) this.refresh();
          reply(this.playbackSnapshot('live', command.tabId));
        }
        return;
      case 'cbv:video-analysis':
        if (!this.live && command.videoId === this.videoId && (this.playback === 'active' || this.playback === 'paused')) {
          if (this.isLive()) this.refresh();
          else this.overlay.update(command);
        }
        return;
      case 'cbv:play':
        void this.video?.play().catch(() => {});
        break;
      case 'cbv:pause':
        this.video?.pause();
        break;
      case 'cbv:seek':
        if (this.video && Number.isFinite(command.videoTime)) this.video.currentTime = Math.max(0, command.videoTime);
        break;
      case 'cbv:set-tracking':
        if (this.enabled !== command.enabled) {
          this.enabled = command.enabled;
          if (command.enabled && this.video?.paused) this.pausedBurstUntil = performance.now() + 1500;
          this.refresh(command.enabled ? 'seek' : undefined);
          this.pausedSample();
        }
        break;
      case 'cbv:force-flip':
        this.flipOverride = command.flipped;
        this.refresh(undefined, this.flipOverride);
        this.pausedSample();
        break;
      case 'cbv:rescan':
        this.refresh('geometry');
        this.pausedSample();
        break;
      default:
        return;
    }
    reply(true);
  };
}

// After an install, update or reload the background injects a fresh copy into open tabs.
// Tell any older copy in this tab to stop before this one starts.
document.dispatchEvent(new CustomEvent('cbv:content-replaced'));
const capture = new Capture();
document.addEventListener('cbv:content-replaced', () => capture.stop(), { once: true });
capture.start();
