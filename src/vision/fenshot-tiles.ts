/** Adapted from fenshot tiles.ts, MIT.
 * Copyright (c) 2026 SORTINO LABS S.R.L. (kibitzo.com)
 * Full license in public/models/FENSHOT-LICENSE.txt.
 */
/**
 * Tile extraction for the chess-tiles CNN. Port of getChessTilesGray
 * from Elucidation/tensorflow_chessbot (MIT).
 *
 * Crops the board (edge-padding out-of-bounds corners), bilinear
 * resizes to 256x256, normalizes to [0,1], and emits the 64 tiles in
 * the model's input order: tile k = rank*8 + file with A1 at the
 * image's bottom-left, each tile a row-major 32x32 block. Output is
 * a Float32Array of shape [64, 1024].
 */

import type { BoardCorners, GrayImage } from "./board-finder";

const BOARD_PX = 256;
const TILE_PX = 32;
export const TILE_INPUT_SIZE = TILE_PX * TILE_PX;

/** Sample with edge clamping (np.pad mode="edge" equivalent). */
function sampleClamped(img: GrayImage, x: number, y: number): number {
  const cx = Math.min(img.width - 1, Math.max(0, x));
  const cy = Math.min(img.height - 1, Math.max(0, y));
  return img.data[cy * img.width + cx];
}

/** Bilinear resize of the corners crop to 256x256, values in [0,1]. */
export function extractBoardImage(img: GrayImage, corners: BoardCorners): Float32Array {
  const { x0, y0, x1, y1 } = corners;
  const cw = x1 - x0;
  const ch = y1 - y0;
  const out = new Float32Array(BOARD_PX * BOARD_PX);
  for (let ty = 0; ty < BOARD_PX; ty++) {
    const sy = y0 + ((ty + 0.5) * ch) / BOARD_PX - 0.5;
    const fy = Math.floor(sy);
    const wy = sy - fy;
    for (let tx = 0; tx < BOARD_PX; tx++) {
      const sx = x0 + ((tx + 0.5) * cw) / BOARD_PX - 0.5;
      const fx = Math.floor(sx);
      const wx = sx - fx;
      const v =
        sampleClamped(img, fx, fy) * (1 - wx) * (1 - wy) +
        sampleClamped(img, fx + 1, fy) * wx * (1 - wy) +
        sampleClamped(img, fx, fy + 1) * (1 - wx) * wy +
        sampleClamped(img, fx + 1, fy + 1) * wx * wy;
      out[ty * BOARD_PX + tx] = v / 255;
    }
  }
  return out;
}

/** Slice the 256x256 board into the [64, 1024] model input. */
export function boardToTiles(board: Float32Array): Float32Array {
  const out = new Float32Array(64 * TILE_INPUT_SIZE);
  for (let rank = 0; rank < 8; rank++) {
    for (let file = 0; file < 8; file++) {
      const tile = rank * 8 + file;
      const srcY0 = (7 - rank) * TILE_PX;
      const srcX0 = file * TILE_PX;
      for (let y = 0; y < TILE_PX; y++) {
        const srcRow = (srcY0 + y) * BOARD_PX + srcX0;
        const dstRow = tile * TILE_INPUT_SIZE + y * TILE_PX;
        for (let x = 0; x < TILE_PX; x++) {
          out[dstRow + x] = board[srcRow + x];
        }
      }
    }
  }
  return out;
}

export function extractTiles(img: GrayImage, corners: BoardCorners): Float32Array {
  return boardToTiles(extractBoardImage(img, corners));
}

/** RGBA ImageData bytes to 0-255 grayscale (ITU-R 601 luma). */
export function rgbaToGray(rgba: Uint8ClampedArray, width: number, height: number): GrayImage {
  const data = new Float32Array(width * height);
  for (let i = 0; i < width * height; i++) {
    const off = i * 4;
    data[i] = 0.299 * rgba[off] + 0.587 * rgba[off + 1] + 0.114 * rgba[off + 2];
  }
  return { data, width, height };
}

/** Extract channel-first RGB tiles in the supplied physical square order. */
export function extractRgbTiles(
  { data, width, height }: ImageData, squares: readonly number[],
): Float32Array {
  const axis = (length: number) => Array.from({ length: BOARD_PX }, (_, index) => {
    const source = ((index + 0.5) * length) / BOARD_PX - 0.5;
    const floor = Math.floor(source);
    return {
      low: Math.max(0, floor),
      high: Math.min(length - 1, floor + 1),
      fraction: source - floor,
    };
  });
  const xs = axis(width);
  const ys = axis(height);
  const output = new Float32Array(squares.length * 3 * TILE_INPUT_SIZE);
  squares.forEach((square, tile) => {
    const firstX = (square & 7) * TILE_PX;
    const firstY = (square >> 3) * TILE_PX;
    const offset = tile * 3 * TILE_INPUT_SIZE;
    for (let y = 0; y < TILE_PX; y++) {
      const row = ys[firstY + y];
      for (let x = 0; x < TILE_PX; x++) {
        const col = xs[firstX + x];
        const leftTop = (row.low * width + col.low) * 4;
        const rightTop = (row.low * width + col.high) * 4;
        const leftBottom = (row.high * width + col.low) * 4;
        const rightBottom = (row.high * width + col.high) * 4;
        for (let channel = 0; channel < 3; channel++) {
          const top = data[leftTop + channel] * (1 - col.fraction) + data[rightTop + channel] * col.fraction;
          const bottom = data[leftBottom + channel] * (1 - col.fraction) + data[rightBottom + channel] * col.fraction;
          output[offset + channel * TILE_INPUT_SIZE + y * TILE_PX + x] =
            (top * (1 - row.fraction) + bottom * row.fraction) / 255;
        }
      }
    }
  });
  return output;
}
