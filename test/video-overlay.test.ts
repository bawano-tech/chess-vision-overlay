import { describe, expect, it } from 'vitest';
import { mapBoardRect, squareCenter, visibleOverlay, overlayArrows, overlayLayer } from '../src/content/overlay-geometry';

const board = { x: 480, y: 180, width: 720, height: 720 };
const source = { width: 1920, height: 1080 };
const normal = { state: 'tracking' as const, rect: board, fen: 'position', flipped: false };

describe('video overlay', () => {
  it('sits above YouTube\'s video layer and below its controls', () => {
    // YouTube's .html5-video-container is z-index 10; its controls bar is 59.
    expect(overlayLayer('10')).toBe(11);
    expect(overlayLayer('auto')).toBe(11);
    expect(overlayLayer('30')).toBe(31);
    expect(overlayLayer('200')).toBe(58);
  });

  it('maps letterboxing, pillarboxing, offsets and fullscreen sizes', () => {
    expect(mapBoardRect(board, source, { x: 10, y: 20, width: 960, height: 600 }, 'contain'))
      .toEqual({ x: 250, y: 140, width: 360, height: 360 });
    expect(mapBoardRect(board, source, { x: 10, y: 20, width: 1000, height: 540 }, 'contain'))
      .toEqual({ x: 270, y: 110, width: 360, height: 360 });
    expect(mapBoardRect(board, source, { x: 0, y: 0, width: 2560, height: 1440 }, 'contain'))
      .toEqual({ x: 640, y: 240, width: 960, height: 960 });
    expect(squareCenter('a1', false)).toEqual([.5, 7.5]);
    expect(squareCenter('a1', true)).toEqual([7.5, .5]);
  });

  it('only shows matching analysis on a known board while following', () => {
    const visible = (position = normal, result = 'position', exploring = false, enabled = true) =>
      visibleOverlay(enabled, position, result, exploring);
    expect(visible()).toBe(true);
    expect(visibleOverlay(true, { ...normal, state: 'paused' }, 'position', false)).toBe(true);
    for (const state of ['ad', 'uncertain', 'idle', 'searching'] as const) {
      expect(visibleOverlay(true, { ...normal, state }, 'position', false)).toBe(false);
    }
    expect(visibleOverlay(true, { ...normal, rect: null }, 'position', false)).toBe(false);
    expect(visible(normal, 'stale')).toBe(false);
    expect(visible(normal, 'position', true)).toBe(false);
    expect(visible(normal, 'position', false, false)).toBe(false);
  });

  it('replaces top moves with three numbered arrows during preview', () => {
    const lines = [{ multipv: 1, pv: ['e2e4'] }, { multipv: 2, pv: ['d2d4', 'd7d5', 'c2c4', 'e7e6'] }];
    expect(overlayArrows(lines, 1)).toEqual([{ rank: 1, uci: 'e2e4' }]);
    expect(overlayArrows(lines, 1, { rank: 2, moves: lines[1].pv })).toEqual([
      { rank: 2, uci: 'd2d4', number: 1 }, { rank: 2, uci: 'd7d5', number: 2 },
      { rank: 2, uci: 'c2c4', number: 3 },
    ]);
    expect(overlayArrows(lines, 1)).toEqual([{ rank: 1, uci: 'e2e4' }]);
  });
});
