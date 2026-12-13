import { readFile } from 'node:fs/promises';
import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { BoardFinder, findBoard, verifyBoard } from '../src/vision/board-finder';
import { rgbaToGray } from '../src/vision/fenshot-tiles';

let browser: Browser;
beforeAll(async () => { browser = await chromium.launch({ args: ['--no-sandbox'] }); });
afterAll(async () => { await browser?.close(); });

const sprites = Object.fromEntries(await Promise.all(
  [...'kqrbnpKQRBNP'].map(async (piece) => {
    const file = (piece === piece.toUpperCase() ? 'w' : 'b') + piece.toUpperCase() + '.svg';
    const bytes = await readFile(new URL(`./fixtures/cburnett/${file}`, import.meta.url));
    return [piece, `data:image/svg+xml;base64,${bytes.toString('base64')}`];
  }),
));

it.each([
  { x: 353, y: 61, width: 93, height: 93 },
  { x: 14, y: 48, width: 300, height: 300 },
  { x: 190, y: 37, width: 211, height: 211 },
  { x: 0, y: 0, width: 220, height: 220 },
])('finds and verifies a rendered board at $x,$y ($width px)', async (rect) => {
  const page = await browser.newPage();
  const bytes = await page.evaluate(async ({ rect, sprites }) => {
    const canvas = new OffscreenCanvas(640, 360);
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#181a23';
    ctx.fillRect(0, 0, 640, 360);
    for (let i = 0; i < 36; i++) {
      ctx.fillStyle = ['#8699a4', '#171824', '#454950'][i % 3];
      ctx.fillRect((i * 43) % 640, (i * 51) % 360, 39 + i, 9 + i / 2);
    }
    ctx.fillStyle = '#c9ac94';
    ctx.beginPath();
    ctx.ellipse(530, 80, 57, 78, 0.1, 0, 2 * Math.PI);
    ctx.fill();
    ctx.font = '23px sans-serif';
    ctx.fillText('World Championship • Analysis', 313, 330);
    ctx.fillStyle = '#eee';
    ctx.fillRect(rect.x + rect.width + 3, rect.y, 6, rect.height * 0.6);
    const tile = rect.width / 8;
    const decoded = Object.fromEntries(await Promise.all(Object.entries(sprites).map(async ([piece, uri]) => {
      const image = new Image();
      image.src = uri;
      await image.decode();
      return [piece, image];
    })));
    const placement = 'rnbqkbnrpppppppp................................PPPPPPPPRNBQKBNR';
    for (let i = 0; i < 64; i++) {
      const row = i >> 3;
      const col = i & 7;
      const x = rect.x + col * tile;
      const y = rect.y + row * tile;
      ctx.fillStyle = i === 36 || i === 52 ? '#abc758' : (row + col) % 2 ? '#94704f' : '#f0d7b3';
      ctx.fillRect(x, y, tile + 0.1, tile + 0.1);
      const sprite = decoded[placement[i]];
      if (sprite) ctx.drawImage(sprite, x, y, tile, tile);
      if (col === 0 || row === 7) {
        ctx.font = `${tile * 0.17}px sans-serif`;
        ctx.fillStyle = (row + col) % 2 ? '#f0d7b3' : '#94704f';
        ctx.fillText(col === 0 ? String(8 - row) : 'abcdefgh'[col], x + 1, y + tile * 0.17);
      }
    }
    ctx.strokeStyle = '#db6d2bB0';
    ctx.lineWidth = Math.max(2, tile * 0.18);
    ctx.beginPath();
    ctx.moveTo(rect.x + 5.5 * tile, rect.y + 6.5 * tile);
    ctx.lineTo(rect.x + 3.5 * tile, rect.y + 3.5 * tile);
    ctx.stroke();
    return new Uint8Array(ctx.getImageData(0, 0, 640, 360).data.buffer).toBase64();
  }, { rect, sprites });
  await page.close();
  const image = rgbaToGray(new Uint8ClampedArray(Buffer.from(bytes, 'base64')), 640, 360);
  const start = performance.now();
  const found = findBoard(image);
  const search = performance.now() - start;
  expect(found).not.toBeNull();
  for (const [actual, expected] of [
    [found!.x, rect.x], [found!.y, rect.y],
    [found!.x + found!.width, rect.x + rect.width], [found!.y + found!.height, rect.y + rect.height],
  ]) expect(Math.abs(actual - expected) / rect.width).toBeLessThanOrEqual(0.015);
  const checkAt = performance.now();
  expect(verifyBoard(image, found!)).toBe(true);
  console.info(`Board ${rect.width}px: search ${search.toFixed(2)} ms, verify ${(performance.now() - checkAt).toFixed(2)} ms`);
}, 20_000);

it('keeps the cached rectangle for one failed check and searches after the second', () => {
  const finder = new BoardFinder();
  const rect = { x: 50, y: 24, width: 160, height: 160 };
  const blank = { width: 640, height: 360, data: new Float32Array(640 * 360) };
  const board = { ...blank, data: blank.data.slice() };
  for (let y = 0; y < rect.height; y++) {
    for (let x = 0; x < rect.width; x++) board.data[(y + rect.y) * 640 + x + rect.x] = ((x / 20) ^ (y / 20)) & 1 ? 80 : 160;
  }
  expect(verifyBoard(blank, rect)).toBe(false);
  expect(finder.search(board, { x: 0, y: 0, width: 640, height: 360 })).toBe(true);
  expect(finder.check(blank, { x: 0, y: 0, width: 640, height: 360 })).toBe(false);
  expect(finder.rect).not.toBeNull();
  expect(finder.check(blank, { x: 0, y: 0, width: 640, height: 360 })).toBe(false);
  expect(finder.rect).toBeNull();
});

it('prefers the large analysis board over a small, higher-contrast game board beside it', async () => {
  // Layout of many commentary videos: a big beige/brown analysis board on the left, and a small
  // green/white live-game board at the top right. The small board has stronger square contrast.
  const big = { x: 8, y: 12, width: 336, height: 336, light: '#f0d9b5', dark: '#c49a6c' };
  const small = { x: 470, y: 8, width: 160, height: 160, light: '#ffffff', dark: '#4f8a3a' };
  const page = await browser.newPage();
  const bytes = await page.evaluate(async ({ boards, sprites }) => {
    const canvas = new OffscreenCanvas(640, 360);
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#101010';
    ctx.fillRect(0, 0, 640, 360);
    ctx.fillStyle = '#d8d8d8';
    ctx.fillRect(360, 180, 280, 180); // presenter camera
    const decoded = Object.fromEntries(await Promise.all(Object.entries(sprites).map(async ([piece, uri]) => {
      const image = new Image();
      image.src = uri;
      await image.decode();
      return [piece, image];
    })));
    const placement = 'r.bqkb.rpp.pppppp..n..n...p.................P.....N..PPPP.PPPRNBQKB.R';
    for (const board of boards) {
      const tile = board.width / 8;
      for (let i = 0; i < 64; i++) {
        const row = i >> 3;
        const col = i & 7;
        ctx.fillStyle = (row + col) % 2 ? board.dark : board.light;
        ctx.fillRect(board.x + col * tile, board.y + row * tile, tile + 0.1, tile + 0.1);
        const sprite = decoded[placement[i]];
        if (sprite) ctx.drawImage(sprite, board.x + col * tile, board.y + row * tile, tile, tile);
      }
    }
    return new Uint8Array(ctx.getImageData(0, 0, 640, 360).data.buffer).toBase64();
  }, { boards: [big, small], sprites });
  await page.close();
  const image = rgbaToGray(new Uint8ClampedArray(Buffer.from(bytes, 'base64')), 640, 360);
  expect(verifyBoard(image, small)).toBe(true);
  const found = findBoard(image);
  expect(found).not.toBeNull();
  expect(Math.abs(found!.x - big.x) / big.width).toBeLessThanOrEqual(0.015);
  expect(Math.abs(found!.width - big.width) / big.width).toBeLessThanOrEqual(0.015);
}, 20_000);
