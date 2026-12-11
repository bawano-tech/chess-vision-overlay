/** Chromium counterparts of the production content capture and worker crop. */
import type { VideoRect } from '../../src/shared/contracts';
import { enhancePieceContrast } from '../../src/vision/board-contrast';
import { BoardFinder } from '../../src/vision/board-finder';
import { extractRgbTiles, rgbaToGray } from '../../src/vision/fenshot-tiles';

const side = 512;
const bottomFirst = Array.from({ length: 64 }, (_, square) => (7 - (square >> 3)) * 8 + (square & 7));

interface TrainingRecord { file: string; rect: VideoRect; native: boolean; contrast: boolean }
interface VideoRecord { frame: number; group: number; rect: VideoRect }
interface CropResult { found: boolean; edgeError: number | null }

export function captureRect(width: number, height: number, board: VideoRect): VideoRect {
  const x = Math.min(width - 1, Math.max(0, Math.floor(board.x - board.width * .04)));
  const y = Math.min(height - 1, Math.max(0, Math.floor(board.y - board.height * .04)));
  const right = Math.min(width, Math.max(x + 1, Math.ceil(board.x + board.width * 1.04)));
  const bottom = Math.min(height, Math.max(y + 1, Math.ceil(board.y + board.height * 1.04)));
  return { x, y, width: right - x, height: bottom - y };
}

function roundedRect(rect: VideoRect): VideoRect {
  const x = Math.round(rect.x), y = Math.round(rect.y);
  return { x, y, width: Math.round(rect.x + rect.width) - x, height: Math.round(rect.y + rect.height) - y };
}

export function workerRect(board: VideoRect, capture: VideoRect): VideoRect {
  return roundedRect({
    x: (board.x - capture.x) * side / capture.width,
    y: (board.y - capture.y) * side / capture.height,
    width: board.width * side / capture.width,
    height: board.height * side / capture.height,
  });
}

function draw(bitmap: ImageBitmap): OffscreenCanvasRenderingContext2D {
  try {
    const context = new OffscreenCanvas(bitmap.width, bitmap.height)
      .getContext('2d', { willReadFrequently: true })!;
    context.drawImage(bitmap, 0, 0);
    return context;
  } finally {
    bitmap.close();
  }
}

function area(context: OffscreenCanvasRenderingContext2D, { x, y, width, height }: VideoRect): ImageData {
  return context.getImageData(x, y, width, height);
}

async function crop(source: ImageBitmapSource, rect: VideoRect) {
  return draw(await createImageBitmap(source, rect.x, rect.y, rect.width, rect.height, {
    resizeWidth: side, resizeHeight: side, resizeQuality: 'low',
  }));
}

async function write(bytes: ArrayBuffer): Promise<void> {
  const response = await fetch('/append-tiles', { method: 'POST', body: bytes });
  if (!response.ok) throw new Error(`Could not write tiles (${response.status})`);
}

async function sampleTraining(prefix: string, record: TrainingRecord): Promise<Float32Array> {
  const response = await fetch(`${prefix}/${record.file}`);
  if (!response.ok) throw new Error(`Missing training render ${record.file}`);
  const source = await createImageBitmap(await response.blob());
  try {
    const capture = captureRect(source.width, source.height, record.rect);
    let image: ImageData;
    if (record.native) {
      const rect = roundedRect(record.rect);
      const bitmap = await createImageBitmap(source, rect.x, rect.y, rect.width, rect.height);
      image = area(draw(bitmap), { x: 0, y: 0, width: rect.width, height: rect.height });
    } else {
      image = area(await crop(source, capture), workerRect(record.rect, capture));
    }
    return extractRgbTiles(record.contrast ? enhancePieceContrast(image) : image, bottomFirst);
  } finally {
    source.close();
  }
}

export async function collectTraining(prefix: string, records: TrainingRecord[]): Promise<void> {
  const pixelsPerBoard = 64 * 3 * 1024;
  const bytes = new Uint8Array(records.length * pixelsPerBoard);
  for (let offset = 0; offset < records.length; offset += 4) {
    const buffers = await Promise.all(records.slice(offset, offset + 4).map(record => sampleTraining(prefix, record)));
    for (const [index, pixels] of buffers.entries()) {
      bytes.set(Uint8Array.from(pixels, value => Math.round(value * 255)), (offset + index) * pixelsPerBoard);
    }
  }
  await write(bytes.buffer);
}

function loaded(video: HTMLVideoElement, event: 'loadeddata' | 'seeked'): Promise<void> {
  return new Promise((resolve, reject) => {
    const clean = () => {
      clearTimeout(timer);
      video.removeEventListener(event, done);
      video.removeEventListener('error', fail);
    };
    const done = () => { clean(); resolve(); };
    const fail = () => { clean(); reject(new Error(`Video ${event} failed: ${video.error?.message ?? 'timeout'}`)); };
    const timer = setTimeout(fail, 60000);
    video.addEventListener(event, done, { once: true });
    video.addEventListener('error', fail, { once: true });
  });
}

function edgeError(found: VideoRect, truth: VideoRect): number {
  return Math.max(Math.abs(found.x - truth.x), Math.abs(found.y - truth.y),
    Math.abs(found.x + found.width - truth.x - truth.width), Math.abs(found.y + found.height - truth.y - truth.height));
}

export async function collectVideo(
  url: string, fps: number, records: VideoRecord[], decoded: boolean,
): Promise<CropResult[]> {
  const video = document.createElement('video');
  video.muted = true;
  video.preload = 'auto';
  const ready = loaded(video, 'loadeddata');
  video.src = url;
  try {
    await ready;
    const finder = new BoardFinder();
    const results: CropResult[] = [];
    let group: number | undefined;
    const full = { x: 0, y: 0, width: video.videoWidth, height: video.videoHeight };
    const first = new VideoFrame(video, { timestamp: 0 });
    const colorSpace = first.colorSpace.toJSON();
    first.close();

    async function search(source: HTMLVideoElement | VideoFrame) {
      const height = Math.round(640 * full.height / full.width);
      const canvas = draw(await createImageBitmap(source, { resizeWidth: 640, resizeHeight: height, resizeQuality: 'low' }));
      const image = canvas.getImageData(0, 0, 640, height);
      return finder.search(rgbaToGray(image.data, 640, height), full);
    }

    async function checkedCrop(source: HTMLVideoElement | VideoFrame) {
      if (!finder.rect) return null;
      const capture = captureRect(full.width, full.height, finder.rect);
      const canvas = await crop(source, capture);
      const rgba = canvas.getImageData(0, 0, side, side);
      const gray = rgbaToGray(rgba.data, side, side);
      if (!finder.check(gray, capture) || !finder.rect) return null;
      return area(canvas, workerRect(finder.rect, capture));
    }

    for (const [index, record] of records.entries()) {
      // Seek just inside the labelled frame if Chromium is the decoder.
      const time = (record.frame + .15) / fps;
      let frame: VideoFrame | undefined;
      if (decoded) {
        const response = await fetch(`/decoded-frame/${index}`);
        if (!response.ok) throw new Error(`Missing decoded frame ${index}`);
        frame = new VideoFrame(await response.arrayBuffer(), {
          format: 'I420', codedWidth: full.width, codedHeight: full.height,
          timestamp: Math.round(time * 1_000_000), colorSpace,
        });
      } else if (Math.abs(video.currentTime - time) > 1e-4) {
        const seek = loaded(video, 'seeked');
        video.currentTime = time;
        await seek;
      }
      const source = frame ?? video;
      try {
        if (group !== record.group || !finder.rect) {
          group = record.group;
          await search(source);
        }
        let image = await checkedCrop(source);
        if (!image && await search(source)) image = await checkedCrop(source);
        results.push({ found: !!image, edgeError: image && finder.rect ? edgeError(finder.rect, record.rect) : null });
        const tiles = image ? extractRgbTiles(image, bottomFirst) : new Float32Array(64 * 3 * 1024);
        await write(tiles.buffer as ArrayBuffer);
      } finally {
        frame?.close();
      }
    }
    return results;
  } finally {
    video.removeAttribute('src');
    video.load();
  }
}
