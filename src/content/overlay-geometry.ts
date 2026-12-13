import type { LinePreview, VideoAnalysis, VideoRect } from '../shared/contracts';
import type { EngineInfo } from '../engine/uci';

export function mapBoardRect(
  board: VideoRect,
  source: Pick<VideoRect, 'width' | 'height'>,
  video: VideoRect,
  fit: string,
  alignment: [number, number] = [.5, .5],
): VideoRect {
  let sx = video.width / source.width;
  let sy = video.height / source.height;
  if (fit === 'contain' || fit === 'scale-down') sx = sy = Math.min(sx, sy, fit === 'scale-down' ? 1 : Infinity);
  if (fit === 'cover') sx = sy = Math.max(sx, sy);
  if (fit === 'none') sx = sy = 1;
  return {
    x: video.x + (video.width - source.width * sx) * alignment[0] + board.x * sx,
    y: video.y + (video.height - source.height * sy) * alignment[1] + board.y * sy,
    width: board.width * sx,
    height: board.height * sy,
  };
}

export function squareCenter(square: string, flipped: boolean): [number, number] {
  const file = square.charCodeAt(0) - 97 + .5;
  const rank = Number(square[1]) - .5;
  return flipped ? [8 - file, rank] : [file, 8 - rank];
}

export function visibleOverlay(
  enabled: boolean, position: VideoAnalysis['position'], resultFen: string | undefined, exploring: boolean,
): boolean {
  return Boolean(enabled && position?.rect && position.fen === resultFen && !exploring &&
    (position.state === 'tracking' || position.state === 'paused'));
}

interface OverlayArrow { rank: number; uci: string; number?: number }

export function overlayArrows(
  lines: Pick<EngineInfo, 'multipv' | 'pv'>[], count: number, preview?: LinePreview,
): OverlayArrow[] {
  if (preview) return preview.moves.slice(0, 3).map((uci, i) => ({ rank: preview.rank, uci, number: i + 1 }));
  return lines.slice(0, count).flatMap(({ multipv, pv }) => pv[0] ? [{ rank: multipv, uci: pv[0] }] : []);
}

/** z-index for the overlay: one above the video's layer, below YouTube's controls (59). */
export function overlayLayer(videoLayer: string): number {
  const below = Number.parseInt(videoLayer, 10);
  return Math.min(58, Math.max(11, Number.isFinite(below) ? below + 1 : 11));
}
