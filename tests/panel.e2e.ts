import { chromium, expect, test, type BrowserContext, type Page } from '@playwright/test';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { Chess } from 'chess.js';
import type { TrackedGame, VisionSnapshot } from '../src/shared/contracts';

const artifacts = resolve(process.env.CBV_PANEL_ARTIFACTS ?? '.panel-artifacts/playwright');
const screenshotDirectory = process.env.CBV_PANEL_SCREENSHOTS;
let context: BrowserContext;
let origin: string;
let profile: string;

type Metric = { name: string; ms: number; fen: string; time: number };
type Depth = { fen: string; depth?: number; time: number };

async function launch(extension = resolve('dist')) {
  await mkdir(artifacts, { recursive: true });
  profile = await mkdtemp(join(artifacts, 'profile-'));
  context = await chromium.launchPersistentContext(profile, {
    channel: 'chromium',
    executablePath: process.env.CBV_CHROMIUM_PATH,
    env: { ...process.env, XDG_CONFIG_HOME: join(profile, 'config') },
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`, '--no-sandbox'],
    colorScheme: 'dark',
    viewport: { width: 360, height: 900 },
  });
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker', { timeout: 12_000 });
  // URL.origin is opaque for chrome-extension in Node's WHATWG URL implementation.
  origin = worker.url().split('/').slice(0, 3).join('/');
}

async function panel(width: number, query = '') {
  const page = await context.newPage();
  await page.setViewportSize({ width, height: width === 360 ? 875 : 1040 });
  // Recording starts before the first snapshot and includes worker startup.
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    const data: { metrics: Metric[]; depths: Depth[] } = { metrics: [], depths: [] };
    Object.assign(window, { cbvTest: data });
    window.addEventListener('cbv:panel-metric', event => data.metrics.push((event as CustomEvent<Metric>).detail));
    window.addEventListener('cbv:panel-depth', event => data.depths.push((event as CustomEvent<Depth>).detail));
  });
  await page.goto(`${origin}/src/panel/panel.html${query}`);
  return { page, errors };
}

function pthreadCount(page: Page): number {
  return page.workers().filter(worker => worker.url().endsWith(',worker')).length;
}

async function shot(page: Page, width: number, name: string) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  if (!screenshotDirectory) return;
  if (name !== 'empty') {
    await expect(page.locator('cg-board piece.anim, cg-board piece.fading')).toHaveCount(0);
    await expect(page.locator('#engine-stats')).toHaveText(/Depth (?:1[1-9]|[2-9][0-9]) ·/);
  }
  await mkdir(screenshotDirectory, { recursive: true });
  await page.screenshot({ path: join(screenshotDirectory, `${width}-${name}.png`), fullPage: true, animations: 'disabled' });
}

test.afterEach(async () => {
  await context?.close();
  if (profile) await rm(profile, { recursive: true, force: true });
});

for (const width of [360, 520]) {
  test(`packaged panel follows, explores, seeks and resyncs at ${width}px`, async () => {
    await launch();
    const { page, errors } = await panel(width, '?mock=1&ply=14&tickMs=9000');
    await expect(page.getByText('Live', { exact: true })).toBeVisible();
    await expect(page.locator('#engine-version')).toHaveText(/Stockfish 17\.1/, { timeout: 15_000 });
    expect(await page.evaluate(() => self.crossOriginIsolated)).toBe(true);
    const threads = await page.evaluate(() => Math.min(4, Math.max(1, navigator.hardwareConcurrency - 1)));
    await expect(page.locator('#engine-threads')).toHaveText(String(threads));
    await expect(page.locator('#lines .pv')).toHaveCount(3);
    await expect.poll(() => pthreadCount(page)).toBe(threads);
    await expect(page.locator('#evaluation')).not.toHaveText('—');
    await expect(page.locator('#board .cg-shapes')).toBeVisible();
    await expect(page.locator('#board .cg-shapes line[marker-end="url(#arrowhead-p1)"]')).toHaveCSS('opacity', '0.94');
    await expect(page.locator('#video-list [aria-current]')).toHaveText('Qe7');
    await shot(page, width, 'live');

    const line = page.getByLabel('Engine line 1', { exact: true });
    const first = line.getByRole('button').first();
    await first.hover();
    await expect(page.locator('#board .cg-shapes line[stroke="#aa5014"]')).toHaveCSS('opacity', '0.75');
    await shot(page, width, 'engine-lines');
    const move = (await first.textContent())!.replace(/^\d+\.\s*/, '');
    await first.click();
    await page.mouse.move(1, 1);
    await expect(page.getByText('Exploring', { exact: true })).toBeVisible();
    await expect(page.locator('#variation-tree [aria-current]').first()).toHaveText(move);
    await page.keyboard.press('ArrowLeft');
    await expect(page.locator('#variation-tree [aria-current]').first()).toHaveText('After Qe7');
    await page.keyboard.press('ArrowRight');
    await expect(page.locator('#variation-tree [aria-current]').first()).toHaveText(move);
    await expect(page.locator('#lines .pv')).toHaveCount(3);
    await shot(page, width, 'exploring');

    await page.getByRole('button', { name: 'Back to video' }).click();
    await expect(page.getByText('Live', { exact: true })).toBeVisible();
    await expect(page.locator('#video-list [aria-current]')).toHaveText('Qe7');
    await expect(page.locator('#lines .pv')).toHaveCount(3);
    await shot(page, width, 'back-to-video');

    await page.locator('#video-list').getByRole('button', { name: 'd6', exact: true }).click();
    await expect(page.locator('#video-list [aria-current]')).toHaveText('d6');
    await expect(page.locator('#board square.last-move')).toHaveCount(2);
    await page.getByRole('button', { name: 'Flip board' }).click();
    await expect(page.locator('#board')).toHaveClass(/orientation-black/);
    await expect(page.locator('#eval-bar')).toHaveAttribute('data-flipped', 'true');
    await page.getByRole('button', { name: 'Flip board' }).click();

    // Click-to-move on the white knight (b1) and c3 on the actual chessground DOM.
    const box = (await page.locator('cg-board').boundingBox())!;
    const square = (file: number, rank: number) => ({
      x: box.x + box.width * (file + .5) / 8,
      y: box.y + box.height * (8 - rank + .5) / 8,
    });
    const b1 = square(1, 1);
    const c3 = square(2, 3);
    await page.mouse.click(b1.x, b1.y);
    await expect(page.locator('cg-board square.move-dest').first()).toBeVisible();
    await page.mouse.click(c3.x, c3.y);
    await expect(page.locator('#variation-tree [aria-current]').first()).toHaveText('Nc3');
    await page.keyboard.press('b');
    await expect(page.getByText('Live', { exact: true })).toBeVisible();

    const a3 = square(0, 3);
    await page.mouse.click(a3.x, a3.y, { button: 'right' });
    await expect(page.locator('#board .cg-shapes circle')).toHaveCount(1);

    await page.getByRole('button', { name: 'Settings' }).click();
    await page.getByLabel('Engine arrows').uncheck();
    await expect(page.locator('#board .cg-shapes line')).toHaveCount(0);
    await expect(page.locator('#board .cg-shapes circle')).toHaveCount(1);
    await page.getByLabel('Pieces').selectOption('merida');
    await expect(page.locator('#board')).toHaveAttribute('data-pieces', 'merida');
    await expect.poll(() => page.evaluate(async () => (await chrome.storage.sync.get('cvo:settings'))['cvo:settings']))
      .toMatchObject({ pieceSet: 'merida', showBestMoveArrow: false });
    await page.getByRole('combobox', { name: /^Engine lines/ }).selectOption('2');
    await expect(page.locator('#lines .pv')).toHaveCount(2);

    const empty = await panel(width);
    await expect(empty.page.getByRole('heading', { name: 'Open a YouTube chess video' })).toBeVisible();
    await expect(empty.page.locator('cg-board')).toHaveCount(0);
    await shot(empty.page, width, 'empty');
    expect([...errors, ...empty.errors]).toEqual([]);
  });
}

test('replays a new game with its orientation and keeps growing during exploration', async () => {
  await launch();
  const { page, errors } = await panel(320, '?mock=1&ply=32&tickMs=650');
  await expect(page.getByLabel('Video game')).toHaveValue('opera');
  await expect(page.getByLabel('Video game')).toHaveValue('evergreen', { timeout: 6000 });
  await expect(page.locator('#board')).toHaveClass(/orientation-black/);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  await page.getByRole('button', { name: 'Previous position' }).click({ timeout: 5000 });
  await expect(page.getByText('Exploring', { exact: true })).toBeVisible();
  const oldCount = await page.locator('#video-list .video-move').count();
  const oldTurn = await page.locator('#turn').textContent();
  await expect.poll(() => page.locator('#video-list .video-move').count()).toBeGreaterThan(oldCount);
  await expect(page.locator('#turn')).toHaveText(oldTurn!);
  await page.getByRole('button', { name: 'Back to video' }).click();
  await expect(page.locator('#video-list [aria-current]')).toHaveCount(1);
  await page.setViewportSize({ width: 600, height: 1050 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(600);
  expect(errors).toEqual([]);
});

test('shows tracked analysis lines under their branch moves and follows returns to the main game', async () => {
  await launch();
  await context.route('https://www.youtube.com/**', route =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Fixture video</title>' }));
  const video = await context.newPage();
  await video.goto('https://www.youtube.com/watch?v=side-lines');
  const { page, errors } = await panel(360);
  await video.bringToFront();
  await expect(page.locator('#vision-status')).toHaveText(/^Waiting for (?:video tracking|a video)$/);

  function game(id: string, startFen: string, startVideoTime: number, sans: string[]): TrackedGame {
    const board = new Chess(startFen);
    return {
      id, startFen, startVideoTime, flipped: false,
      moves: sans.map((san, index) => {
        const move = board.move(san);
        return { san: move.san, uci: move.lan, fenAfter: move.after, videoTime: startVideoTime + index + 1 };
      }),
    };
  }
  const main = game('main', new Chess().fen(), 0, ['e4', 'e5', 'Nf3']);
  const line = {
    ...game('line', main.moves[0].fenAfter, 10, ['c5', 'Nf3']),
    parent: { gameId: main.id, ply: 1 },
  };
  const games = page.getByLabel('Video game');
  const list = page.locator('#video-list');
  const worker = context.serviceWorkers()[0];
  const emit = (current: NonNullable<VisionSnapshot['current']>) => worker.evaluate(async ({ current, games }) => {
    const [active] = await chrome.tabs.query({ active: true, url: 'https://www.youtube.com/*' });
    const snapshot: VisionSnapshot = {
      type: 'cbv:vision-snapshot', tabId: active.id!, videoId: 'side-lines', games, current,
      state: 'paused', boardRect: null, videoTime: 50,
      perf: { boardMs: 1, classifyMs: 2, latencyMs: 100, pageMsPerSample: 1, samplesPerSecond: 4 },
    };
    await chrome.runtime.sendMessage(snapshot).catch(() => undefined);
  }, { current, games: [main, line] });

  await emit({ gameId: line.id, ply: 1 });
  await expect(list.getByText('Line after 1. e4', { exact: true })).toBeVisible();
  await expect(games.locator('option')).toHaveText(['Game 1']);
  await expect(games).toHaveValue(main.id);
  await expect(list.locator('[aria-current]')).toHaveText('1…c5');
  const moves = await list.getByRole('button').allTextContents();
  expect(moves).toEqual(['Start', 'e4', '1…c5', '2. Nf3', 'e5', 'Nf3']);

  await emit({ gameId: main.id, ply: 3 });
  await expect(list.locator('[aria-current]')).toHaveText('Nf3');
  await list.getByRole('button', { name: '1…c5', exact: true }).evaluate(button =>
    (button as HTMLButtonElement).click());
  await expect(list.locator('[aria-current]')).toHaveText('1…c5');
  expect(errors).toEqual([]);
});

test('records board latency, warm engine restart and depth on the server CPU', async () => {
  await launch();
  const { page } = await panel(520, '?mock=1&ply=13&tickMs=6000');
  await expect(page.locator('#lines .pv')).toHaveCount(3);
  await expect(page.locator('#video-list [aria-current]')).toHaveText('Qe7', { timeout: 9000 });
  await expect(page.locator('#video-list [aria-current]')).toHaveText('Nc3', { timeout: 9000 });
  await page.locator('#details summary').click();
  const info = await page.evaluate(() => {
    const { metrics, depths } = (window as unknown as { cbvTest: { metrics: Metric[]; depths: Depth[] } }).cbvTest;
    const restarts = metrics.filter(m => m.name === 'engine-restart').slice(0, 2);
    return {
      isolated: self.crossOriginIsolated,
      hardwareConcurrency: navigator.hardwareConcurrency,
      version: document.getElementById('engine-version')!.textContent,
      threads: document.getElementById('engine-threads')!.textContent,
      metrics,
      depths: restarts.map(m => {
        const requestedAt = m.time - m.ms;
        const maxDepth = (ms: number) => Math.max(0, ...depths.filter(d =>
          d.fen === m.fen && d.time >= requestedAt && d.time <= requestedAt + ms,
        ).map(d => d.depth ?? 0));
        return { fen: m.fen, depth2s: maxDepth(2000), depth5s: maxDepth(5000) };
      }),
    };
  });
  expect(info.isolated).toBe(true);
  const pthreads = pthreadCount(page);
  expect(pthreads).toBe(Number(info.threads));
  expect(info.depths).toHaveLength(2);
  expect(info.depths[1].depth2s).toBeGreaterThan(0);
  expect(info.depths[1].depth5s).toBeGreaterThanOrEqual(info.depths[1].depth2s);
  await writeFile(join(artifacts, 'panel-metrics.json'), JSON.stringify({ ...info, pthreads }, null, 2) + '\n');
});

test('runs the single-thread engine on a non-isolated extension page', async () => {
  await mkdir(artifacts, { recursive: true });
  const extension = await mkdtemp(join(artifacts, 'nonisolated-'));
  try {
    await cp(resolve('dist'), extension, { recursive: true });
    const manifestFile = join(extension, 'manifest.json');
    const manifest = JSON.parse(await readFile(manifestFile, 'utf8'));
    delete manifest.cross_origin_embedder_policy;
    delete manifest.cross_origin_opener_policy;
    await writeFile(manifestFile, JSON.stringify(manifest));
    await launch(extension);
    const { page, errors } = await panel(360, '?mock=1&ply=14');
    expect(await page.evaluate(() => self.crossOriginIsolated)).toBe(false);
    await expect(page.locator('#engine-version')).toHaveText(/Stockfish 17\.1/, { timeout: 15_000 });
    await expect(page.locator('#engine-threads')).toHaveText('1');
    await expect(page.locator('#lines .pv')).toHaveCount(3);
    expect(pthreadCount(page)).toBe(0);
    expect(page.workers().filter(worker => worker.url().includes('lite-single'))).toHaveLength(1);
    expect(errors).toEqual([]);
  } finally {
    await context?.close();
    await rm(extension, { recursive: true, force: true });
  }
});

test('requests the active tab snapshot and relays seek to its top frame', async () => {
  await mkdir(artifacts, { recursive: true });
  const extension = await mkdtemp(join(artifacts, 'routing-'));
  const manifestFile = join(extension, 'manifest.json');
  try {
    await cp(resolve('dist'), extension, { recursive: true });
    const manifest = JSON.parse(await readFile(manifestFile, 'utf8'));
    manifest.content_scripts = [{ matches: ['https://www.youtube.com/*'], js: ['test-content.js'] }];
    manifest.web_accessible_resources = [{
      resources: ['test-vision.html', 'test-vision.js'], matches: ['https://www.youtube.com/*'],
    }];
    await writeFile(manifestFile, JSON.stringify(manifest));
    await writeFile(join(extension, 'test-content.js'), `
      chrome.runtime.onMessage.addListener((message) => {
        if (message.type === 'cbv:request-snapshot') {
          const frame = document.querySelector('iframe');
          frame.contentWindow.postMessage(message, chrome.runtime.getURL('').slice(0, -1));
          document.body.dataset.requested = String(message.tabId);
        } else if (message.type === 'cbv:seek') {
          document.body.dataset.seek = String(message.videoTime);
        }
      });
      const frame = document.createElement('iframe');
      frame.src = chrome.runtime.getURL('test-vision.html') + location.search;
      document.body.append(frame);
    `);
    await writeFile(join(extension, 'test-vision.html'), '<script src="test-vision.js"></script>');
    await writeFile(join(extension, 'test-vision.js'), `
      document.documentElement.dataset.ready = 'true';
      window.addEventListener('message', ({ data }) => {
        if (data.type !== 'cbv:request-snapshot') return;
        const videoId = new URLSearchParams(location.search).get('v');
        const game = {
          id: videoId, flipped: videoId === 'other', startVideoTime: 30,
          startFen: '7k/P7/8/8/8/8/8/7K w - - 0 1',
          moves: [{ uci: 'a7a8q', san: 'a8=Q+', fenAfter: 'Q6k/8/8/8/8/8/8/7K b - - 0 1', videoTime: 40 }],
        };
        const snapshot = {
          type: 'cbv:vision-snapshot', tabId: data.tabId, videoId,
          state: 'paused', boardRect: null, games: [game],
          current: { gameId: game.id, ply: 0 }, videoTime: 30,
          perf: { samplesPerSecond: 4, pageMsPerSample: 1, boardMs: 1, classifyMs: 1, latencyMs: 200 },
        };
        chrome.runtime.sendMessage(snapshot).catch(() => undefined).then(async () => {
          if (videoId !== 'other') return;
          await chrome.runtime.sendMessage({
            ...snapshot, videoId: 'first', state: 'idle', games: [], current: null,
          }).catch(() => undefined);
          document.documentElement.dataset.deliveredOldSnapshot = 'true';
        });
      });
    `);
    await launch(extension);
    await context.route('https://www.youtube.com/**', route =>
      route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Fixture video</title><body>Fixture</body>' }));
    const first = await context.newPage();
    await first.goto('https://www.youtube.com/watch?v=first');
    await expect(first.frameLocator('iframe').locator('html')).toHaveAttribute('data-ready', 'true');
    const { page, errors } = await panel(360);
    await first.bringToFront();
    await expect(page.locator('#vision-status')).toHaveText('Video paused');
    await expect(first.locator('body')).toHaveAttribute('data-requested', /^\d+$/);

    // Drive the board with pointer input and underpromote via the picker.
    const box = (await page.locator('cg-board').boundingBox())!;
    const x = box.x + box.width / 16;
    await page.mouse.click(x, box.y + box.height * 3 / 16);
    await page.mouse.click(x, box.y + box.height / 16);
    await expect(page.getByRole('group', { name: 'Promotion piece' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('group', { name: 'Promotion piece' })).toBeHidden();
    await page.mouse.move(x, box.y + box.height * 3 / 16);
    await page.mouse.down();
    await page.mouse.move(x, box.y + box.height / 16, { steps: 8 });
    await page.mouse.up();
    await page.getByRole('button', { name: 'Promote to rook' }).click();
    await expect(page.locator('#variation-tree [aria-current]')).toHaveText('a8=R+');
    await expect(page.locator('cg-board square.check')).toHaveCount(1);

    // Opening the panel document as a separate test tab can affect activation.
    await first.bringToFront();
    await page.locator('#video-list .video-move[data-ply="1"]').evaluate(button => (button as HTMLButtonElement).click());
    await expect(first.locator('body')).toHaveAttribute('data-seek', '40');
    const second = await context.newPage();
    await second.goto('https://www.youtube.com/watch?v=other');
    const visionFrame = second.frameLocator('iframe').locator('html');
    await expect(visionFrame).toHaveAttribute('data-ready', 'true');
    await second.bringToFront();
    await expect(visionFrame).toHaveAttribute('data-delivered-old-snapshot', 'true');
    await expect(page.getByLabel('Video game')).toHaveValue('other');
    await expect(page.locator('#board')).toHaveClass(/orientation-black/);
    await expect(page.locator('#variation-tree [aria-current]')).toHaveCount(0);
    await second.reload();
    await expect(second.locator('body')).toHaveAttribute('data-requested', /^\d+$/);
    expect(errors).toEqual([]);
  } finally {
    await context?.close();
    await rm(extension, { recursive: true, force: true });
  }
});
