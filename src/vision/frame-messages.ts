import type { VideoRect, VisionSnapshot } from '../shared/contracts';

export type PlaybackState = 'idle' | 'active' | 'paused' | 'ad' | 'seeking';

export interface FrameContext {
  epoch: number;
  videoId: string;
  videoTime: number;
  playback: PlaybackState;
  reset?: 'seek' | 'geometry';
  flipOverride?: boolean | null;
}

interface SampleInfo {
  token: string;
  sequence: number;
  epoch: number;
  mode: 'search' | 'crop';
  captureRect: VideoRect;
  videoTime: number;
  sentAt: number;
}

export type FrameSample = SampleInfo & (
  | { type: 'cbv:bitmap'; image: ImageBitmap }
  | { type: 'cbv:video-planes'; bytes: ArrayBuffer; frame: VideoFrameBufferInit }
);

export interface WorkerSnapshot {
  epoch: number;
  snapshot: Omit<VisionSnapshot, 'tabId'>;
  burst: boolean;
  still: boolean;
  changed: boolean;
}

export function acceptsParent(url: URL, bench: boolean): boolean {
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return false;
  if (url.hostname === 'youtube.com' || url.hostname.endsWith('.youtube.com') ||
    url.hostname === 'youtube-nocookie.com' || url.hostname.endsWith('.youtube-nocookie.com')) return true;
  return bench && (url.hostname === '127.0.0.1' || url.hostname === 'localhost');
}
