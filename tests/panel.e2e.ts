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
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`, '--no-sandbox', '--remote-debugging-port=0'],
    colorScheme: 'dark',
    viewport: { width: 360, height: 900 },
  });
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker', { timeout: 12_000 });
  // URL.origin is opaque for chrome-extension in Node's WHATWG URL implementation.
  origin = worker.url().split('/').slice(0, 3).join('/');
}

async function panel(width: number, query = '') {
  const page = await context.newPage();
  const height = screenshotDirectory ? (width === 360 ? 1080 : 1200) : (width === 360 ? 875 : 1040);
  await page.setViewportSize({ width, height });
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

async function engineTargets(): Promise<string[]> {
  const [port, path] = (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n');
  const socket = new WebSocket(`ws://127.0.0.1:${port}${path}`);
  const workers: string[] = [];
  let sequence = 0;
  let waiting = 0;

  return new Promise((resolve, reject) => {
    const fail = setTimeout(() => {
      socket.close();
      reject(new Error('Timed out inspecting offscreen workers'));
    }, 3000);
    function done() {
      clearTimeout(fail);
      socket.close();
      resolve(workers);
    }
    function send(method: string, params: object, sessionId?: string) {
      waiting++;
      socket.send(JSON.stringify({ id: ++sequence, method, params, sessionId }));
    }
    socket.onerror = () => { clearTimeout(fail); reject(new Error('Could not inspect offscreen workers')); };
    socket.onopen = () => send('Target.getTargets', { filter: [{ type: 'background_page' }] });
    socket.onmessage = ({ data }) => {
      const event = JSON.parse(String(data));
      if (event.result?.targetInfos) {
        const document = event.result.targetInfos.find((target: { url: string }) => target.url.endsWith('/offscreen.html'));
        if (document) send('Target.attachToTarget', { targetId: document.targetId, flatten: true });
      }
      if (event.method === 'Target.attachedToTarget') {
        const { targetInfo, sessionId } = event.params;
        if (targetInfo.type === 'worker') workers.push(targetInfo.url);
        if (targetInfo.type === 'background_page' || targetInfo.type === 'worker' && !targetInfo.url.endsWith(',worker')) {
          send('Target.setAutoAttach', { autoAttach: true, flatten: true, waitForDebuggerOnStart: false }, sessionId);
        }
      }
      // Chromium reports existing child targets around the setAutoAttach reply.
      if (event.id && --waiting === 0) setTimeout(() => { if (!waiting) done(); }, 100);
    };
  });
}

async function pthreadCount(): Promise<number> {
  return (await engineTargets()).filter(url => url.endsWith(',worker')).length;
}

async function shot(page: Page, width: number, name: string) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  if (!screenshotDirectory) return;
  if (name !== 'empty' && name !== 'settings' && name !== 'live-stream') {
    await expect(page.locator('cg-board piece.anim, cg-board piece.fading')).toHaveCount(0);
    await expect(page.locator('#engine-stats')).toHaveText(/Depth (?:1[1-9]|[2-9][0-9])/);
  }
  await mkdir(screenshotDirectory, { recursive: true });
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBeLessThanOrEqual(page.viewportSize()!.height);
  await page.screenshot({ path: join(screenshotDirectory, `${width}-${name}.png`), animations: 'disabled' });
}

test.afterEach(async () => {
  await context?.close();
  if (profile) await rm(profile, { recursive: true, force: true });
});

for (const width of [360, 480]) {
  test(`packaged panel follows, explores, seeks and resyncs at ${width}px`, async () => {
    await launch();
    // Keep the fixture on Qe7 until the test explicitly seeks. Timed playback is covered separately.
    const { page, errors } = await panel(width, '?mock=1&ply=14&tickMs=60000');
    await expect(page.getByText('Tracking the video', { exact: true })).toBeVisible();
    await expect(page.locator('#engine-version')).toHaveText(/Stockfish 17\.1/, { timeout: 15_000 });
    expect(await page.evaluate(() => self.crossOriginIsolated)).toBe(true);
    const threads = await page.evaluate(() => Math.min(4, Math.max(1, Math.floor(navigator.hardwareConcurrency / 2))));
    await expect(page.locator('#engine-threads')).toHaveText(String(threads));
    await expect(page.locator('#lines .pv')).toHaveCount(3);
    await expect.poll(() => pthreadCount()).toBe(threads);
    await expect(page.locator('#evaluation')).not.toHaveText('—');
    await expect(page.locator('cg-board')).toBeVisible();
    await expect(page.locator('#video-list [aria-current]')).toHaveAccessibleName('Qe7');
    await shot(page, width, 'following');

    await expect(page.locator('#board .cg-shapes')).toBeVisible();
    const first = page.getByRole('button', { name: /^Engine line 1:/ });
    await expect(page.locator('#board .cg-shapes line[marker-end="url(#arrowhead-p1)"]')).toHaveCSS('opacity', '0.9');
    await first.hover();
    await expect(page.locator('#board .cg-shapes line[stroke="var(--arrow-1)"]')).toHaveCount(3);
    const previewNumbers = page.locator('#board .cg-custom-svgs text');
    await expect(previewNumbers).toHaveText(['1', '2', '3']);
    await shot(page, width, 'engine-line-hover');
    await page.getByRole('button', { name: 'Flip board' }).hover();
    await expect(previewNumbers).toHaveCount(0);
    await first.focus();
    await expect(previewNumbers).toHaveText(['1', '2', '3']);
    const move = (await first.locator('.pv-moves').textContent())!.replace(/^\d+(?:\.|…)\s*/, '').split(' ')[0];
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
    await expect(page.getByText('Exploring', { exact: true })).toBeHidden();
    await expect(page.locator('#video-list [aria-current]')).toHaveAccessibleName('Qe7');
    await expect(page.locator('#lines .pv')).toHaveCount(3);

    await page.locator('#video-list').getByRole('button', { name: 'd6', exact: true }).click();
    await expect(page.locator('#video-list [aria-current]')).toHaveAccessibleName('d6');
    await expect(page.locator('#board square.last-move')).toHaveCount(2);
    await page.getByRole('button', { name: 'Flip board' }).click();
    await expect(page.locator('#board')).toHaveClass(/orientation-black/);
    await page.getByRole('button', { name: 'Flip board' }).click();

    // Click-to-move on the white knight (b1) and c3 on the actual Chessground DOM.
    const square = async (file: number, rank: number) => {
      const box = (await page.locator('cg-board').boundingBox())!;
      return { x: box.x + box.width * (file + .5) / 8, y: box.y + box.height * (8 - rank + .5) / 8 };
    };
    const b1 = await square(1, 1);
    await page.mouse.click(b1.x, b1.y);
    await expect(page.getByText('Exploring', { exact: true })).toBeVisible();
    await expect(page.locator('cg-board square.move-dest').first()).toBeVisible();
    const c3 = await square(2, 3);
    await page.mouse.click(c3.x, c3.y);
    await expect(page.locator('#variation-tree [aria-current]').first()).toHaveText('Nc3');
    await page.keyboard.press('b');
    await expect(page.getByText('Tracking the video', { exact: true })).toBeVisible();

    await expect(page.locator('#lines .pv')).toHaveCount(3);
    const settledBoard = (await page.locator('cg-board').boundingBox())!;
    await page.mouse.click(settledBoard.x + settledBoard.width / 16,
      settledBoard.y + settledBoard.height * 11 / 16, { button: 'right' });
    await expect(page.locator('#board .cg-shapes circle')).toHaveCount(1);

    const settings = page.getByRole('button', { name: 'Settings' });
    await settings.click();
    await shot(page, width, 'settings');
    await page.getByLabel('Engine arrows').uncheck();
    await page.getByLabel('Evaluation bar', { exact: true }).uncheck();
    await settings.click();
    await expect(page.locator('#eval-white')).toBeHidden();
    await expect(page.locator('#evaluation')).toBeVisible();
    await expect(page.locator('#board .cg-shapes line')).toHaveCount(0);
    await expect(page.locator('#board .cg-shapes circle')).toHaveCount(1);
    await settings.click();
    await page.getByLabel('Pieces').selectOption('merida');
    await expect(page.locator('#board')).toHaveAttribute('data-pieces', 'merida');
    await expect.poll(() => page.evaluate(async () => (await chrome.storage.sync.get('cvo:settings'))['cvo:settings']))
      .toMatchObject({ pieceSet: 'merida', showBestMoveArrow: false });
    await page.getByRole('combobox', { name: /^Engine lines/ }).selectOption('2');
    await page.getByRole('checkbox', { name: 'Arrows on video', exact: true }).check();
    await expect(page.getByRole('button', { name: 'Arrows on video' })).toHaveAttribute('aria-pressed', 'true');
    await settings.click();
    await expect(page.locator('#lines .pv')).toHaveCount(2);

    const empty = await panel(width);
    await expect(empty.page.getByRole('heading', { name: 'No YouTube video tab' })).toBeVisible();
    await expect(empty.page.locator('cg-board')).toHaveCount(0);
    const emptyArrows = empty.page.getByRole('button', { name: 'Arrows on video' });
    await expect(emptyArrows).toHaveAttribute('aria-pressed', 'true');
    await emptyArrows.click();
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
  const emit = (current: VisionSnapshot['current']) => worker.evaluate(async ({ current, games }) => {
    const [active] = await chrome.tabs.query({ active: true, url: 'https://www.youtube.com/*' });
    const snapshot: VisionSnapshot = {
      type: 'cbv:vision-snapshot', tabId: active.id!, videoId: 'side-lines', games: current ? games : [], current,
      state: 'tracking', boardRect: { x: 0, y: 0, width: 400, height: 400 }, videoTime: 50,
      perf: { boardMs: 1, classifyMs: 2, latencyMs: 100, pageMsPerSample: 1, samplesPerSecond: 4 },
    };
    await chrome.runtime.sendMessage(snapshot).catch(() => undefined);
  }, { current, games: [main, line] });

  await emit(null);
  await expect(page.locator('#vision-status')).toHaveText('Reading the board', { timeout: 5000 });
  await emit({ gameId: line.id, ply: 1 });
  await expect(page.locator('#vision-status')).toHaveText('Tracking the video');
  await expect(list.getByText('Line after 1. e4', { exact: true })).toBeVisible();
  await expect(games.locator('option')).toHaveText(['Game 1']);
  await expect(games).toHaveValue(main.id);
  await expect(list.locator('[aria-current]')).toHaveAccessibleName('1…c5');
  const moves = await list.getByRole('button').allTextContents();
  expect(moves).toEqual(['Start0:00', 'e40:01', '1…c50:11', '2. Nf30:12', 'e50:02', 'Nf30:03']);

  await emit({ gameId: main.id, ply: 3 });
  await expect(list.locator('[aria-current]')).toHaveAccessibleName('Nf3');
  const score = page.locator('#evaluation');
  await expect(score).not.toHaveText('—');
  const pending = await list.getByRole('button', { name: '1…c5', exact: true }).evaluate(button => {
    const evaluation = document.querySelector<HTMLElement>('#evaluation')!;
    const previous = evaluation.textContent;
    (button as HTMLButtonElement).click();
    return { previous, displayed: evaluation.textContent, opacity: getComputedStyle(evaluation).opacity };
  });
  expect(pending.displayed).toBe(pending.previous);
  expect(Number(pending.opacity)).toBeLessThan(1);
  await expect(list.locator('[aria-current]')).toHaveAccessibleName('1…c5');
  await expect(score).toHaveCSS('opacity', '1');
  await expect(score).not.toHaveText('—');
  expect(errors).toEqual([]);
});

test('records board latency, warm engine restart and depth on the server CPU', async () => {
  await launch();
  const { page } = await panel(520, '?mock=1&ply=13&tickMs=6000');
  await expect(page.locator('#lines .pv')).toHaveCount(3);
  await expect(page.locator('#video-list [aria-current]')).toHaveAccessibleName('Qe7', { timeout: 9000 });
  await expect(page.locator('#video-list [aria-current]')).toHaveAccessibleName('Nc3', { timeout: 9000 });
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
  const pthreads = await pthreadCount();
  expect(pthreads).toBe(Number(info.threads));
  expect(info.depths).toHaveLength(2);
  expect(info.depths[1].depth2s).toBeGreaterThan(0);
  expect(Math.max(...info.depths.map(item => item.depth5s))).toBeLessThanOrEqual(22);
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
    expect(await pthreadCount()).toBe(0);
    expect((await engineTargets()).filter(url => url.includes('lite-single'))).toHaveLength(1);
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
          startFen: videoId === 'other'
            ? '8/8/8/8/8/5k2/6q1/7K w - - 0 1'
            : '7k/P7/8/8/8/8/8/7K w - - 0 1',
          moves: videoId === 'other' ? [] : [{ uci: 'a7a8q', san: 'a8=Q+', fenAfter: 'Q6k/8/8/8/8/8/8/7K b - - 0 1', videoTime: 40 }],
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

    await expect(page.locator('#lines .pv')).toHaveCount(3);
    // Drive the board with pointer input and underpromote via the picker.
    const box = (await page.locator('cg-board').boundingBox())!;
    const x = box.x + box.width / 16;
    await page.mouse.click(x, box.y + box.height * 3 / 16);
    await page.mouse.click(x, box.y + box.height / 16);
    await expect(page.getByRole('group', { name: 'Promotion piece' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('group', { name: 'Promotion piece' })).toBeHidden();
    // Changing the status row shifts the board without resizing it.
    await page.locator('#status-row').evaluate(status => { status.style.marginBottom = '45px'; });
    const dragBoard = (await page.locator('cg-board').boundingBox())!;
    const file = dragBoard.x + dragBoard.width / 16;
    await page.mouse.move(file, dragBoard.y + dragBoard.height * 3 / 16);
    await page.mouse.down();
    await page.mouse.move(file, dragBoard.y + dragBoard.height / 16, { steps: 8 });
    await page.mouse.up();
    await expect(page.getByRole('group', { name: 'Promotion piece' })).toBeVisible();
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
    const evaluation = page.locator('#evaluation');
    await expect(evaluation).toHaveText('0-1');
    const bar = (await page.locator('#eval-bar').boundingBox())!;
    const bottomScore = (await evaluation.boundingBox())!;
    expect(bar.y + bar.height - (bottomScore.y + bottomScore.height)).toBeLessThan(12);
    await page.getByRole('button', { name: 'Flip board' }).click();
    expect((await evaluation.boundingBox())!.y - bar.y).toBeLessThan(12);
    await second.reload();
    await expect(second.locator('body')).toHaveAttribute('data-requested', /^\d+$/);
    expect(errors).toEqual([]);
  } finally {
    await context?.close();
    await rm(extension, { recursive: true, force: true });
  }
});

for (const width of [320, 520]) {
  test(`shows the board and oriented evaluation bar at ${width}px`, async () => {
    await launch();
    const { page } = await panel(width, '?mock=1&ply=33&tickMs=60000');
    const board = page.locator('cg-board');
    const bar = page.locator('#eval-bar');
    const evaluation = page.locator('#evaluation');
    const fill = page.locator('#eval-white');
    await expect(board).toBeVisible();
    await expect(evaluation).toHaveText('1-0');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    const boardBox = (await board.boundingBox())!;
    const barBox = (await bar.boundingBox())!;
    expect(Math.abs(boardBox.height - barBox.height)).toBeLessThanOrEqual(2);
    expect(Math.abs(boardBox.height - boardBox.width)).toBeLessThanOrEqual(2);
    expect(Math.abs(boardBox.y - barBox.y)).toBeLessThanOrEqual(2);
    expect(barBox.x + barBox.width).toBeLessThanOrEqual(boardBox.x);
    expect(barBox.width).toBeGreaterThanOrEqual(14);
    expect(barBox.width).toBeLessThanOrEqual(18);
    expect(boardBox.x + boardBox.width).toBeLessThanOrEqual(width);
    expect(boardBox.y + boardBox.height).toBeLessThan((await page.locator('#previous').boundingBox())!.y);
    expect((await page.locator('#previous').boundingBox())!.y).toBeLessThan((await page.locator('#engine-heading').boundingBox())!.y);

    const normal = (await evaluation.boundingBox())!;
    expect(normal.x).toBeGreaterThanOrEqual(barBox.x);
    expect(normal.x + normal.width).toBeLessThanOrEqual(barBox.x + barBox.width);
    expect(barBox.y + barBox.height - (normal.y + normal.height)).toBeLessThan(12);
    await expect(fill).toHaveCSS('transform-origin', `0px ${barBox.height}px`);

    await page.getByRole('button', { name: 'Flip board' }).click();
    await expect(page.locator('#board')).toHaveClass(/orientation-black/);
    const flipped = (await evaluation.boundingBox())!;
    expect(flipped.y - barBox.y).toBeLessThan(12);
    await expect(fill).toHaveCSS('transform-origin', '0px 0px');
  });
}

test('draws video arrows with the panel closed and previews only the live position', async () => {
  await mkdir(artifacts, { recursive: true });
  const extension = await mkdtemp(join(artifacts, 'video-overlay-'));
  try {
    await cp(resolve('dist'), extension, { recursive: true });
    await writeFile(join(extension, 'vision.html'), '<!doctype html><title>Fixture vision</title>');
    await launch(extension);
    await context.route('https://www.youtube.com/**', route => route.fulfill({
      contentType: 'text/html',
      headers: { 'content-security-policy': "style-src 'none'; script-src 'none'" },
      body: '<!doctype html><title>Video fixture</title><div id="movie_player"><video muted></video></div>',
    }));
    await context.route('https://www.youtube.com/fixture.webm', route => route.fulfill({
      contentType: 'video/webm', path: resolve('tests/fixtures/recorded-640x360.webm'),
    }));
    const video = await context.newPage();
    await video.goto('https://www.youtube.com/watch?v=overlay');
    await video.evaluate(async () => {
      const player = document.getElementById('movie_player')!;
      player.style.cssText = 'position:relative;width:320px;height:240px';
      const video = player.querySelector('video')!;
      video.style.cssText = 'width:100%;height:100%;object-fit:contain';
      video.src = '/fixture.webm';
      await video.play();
      video.pause();
    });
    expect(await video.locator('video').evaluate(video => (video as HTMLVideoElement).duration)).toBe(1);
    await expect.poll(() => video.frames().some(frame => frame.url() === `${origin}/vision.html`)).toBe(true);
    const vision = video.frames().find(frame => frame.url() === `${origin}/vision.html`)!;
    const worker = context.serviceWorkers()[0];
    const tabId = await worker.evaluate(async () => (await chrome.tabs.query({ url: '*://*.youtube.com/*' }))[0].id!);
    const startFen = new Chess().fen();
    const snapshot: VisionSnapshot = {
      type: 'cbv:vision-snapshot', tabId, videoId: 'overlay', state: 'paused',
      boardRect: { x: 120, y: 20, width: 320, height: 320 },
      current: { gameId: 'test', ply: 0 },
      games: [{ id: 'test', startFen, startVideoTime: 0, moves: [], flipped: false }],
      videoTime: 0,
      perf: { boardMs: 1, classifyMs: 2, latencyMs: 100, pageMsPerSample: 1, samplesPerSecond: 4 },
    };
    const emit = (state: VisionSnapshot['state'] = 'paused', flipped = false) => vision.evaluate(async (data) => {
      await chrome.runtime.sendMessage(data).catch(() => undefined);
    }, { ...snapshot, state, games: [{ ...snapshot.games[0], flipped }] });
    await emit();
    await expect(video.locator('cbv-video-overlay')).toHaveCount(0);
    await worker.evaluate(async () => chrome.storage.sync.set({
      'cvo:settings': { arrowsOnVideo: true, videoArrowCount: 2, videoEvalBar: true },
    }));
    const cdp = await context.newCDPSession(video);
    async function readOverlay() {
      const { root } = await cdp.send('DOM.getDocument', { depth: -1, pierce: true });
      type Node = typeof root;
      function find(node: Node, name: string): Node | undefined {
        if (node.nodeName.toLowerCase() === name) return node;
        return [...node.children ?? [], ...node.shadowRoots ?? []].map(child => find(child, name)).find(Boolean);
      }
      const host = find(root, 'cbv-video-overlay');
      const shadow = host?.shadowRoots?.[0];
      const surface = shadow && find(shadow, 'div');
      const drawing = shadow && find(shadow, 'svg');
      if (!host || !shadow || !surface || !drawing) return null;
      const style = surface.attributes?.[surface.attributes.indexOf('style') + 1];
      const lines = drawing.children?.flatMap(group => group.children ?? []).filter(node => node.nodeName === 'line');
      return {
        closed: shadow.shadowRootType === 'closed', visible: surface.attributes?.includes('data-visible'),
        style, lines: lines?.length, first: lines?.at(-1)?.attributes?.slice(0, 4),
        numbers: drawing.children?.flatMap(group => group.children ?? []).filter(node => node.nodeName === 'text').length,
      };
    }
    await expect.poll(readOverlay, { timeout: 15_000 }).toMatchObject({
      closed: true, visible: true, style: expect.stringMatching(/left: 60px; top: 40px/), lines: 2, numbers: 0,
    });
    const normal = (await readOverlay())!.first;
    await emit('paused', true);
    await expect.poll(async () => (await readOverlay())?.first).not.toEqual(normal);
    await video.locator('#movie_player').evaluate(player => {
      player.style.width = '640px';
      player.style.height = '480px';
    });
    await expect.poll(readOverlay).toMatchObject({ style: expect.stringMatching(/left: 120px; top: 80px/) });
    await emit('uncertain');
    await expect.poll(async () => (await readOverlay())?.visible).toBe(false);

    const { page: panelPage } = await panel(360);
    await video.bringToFront();
    await expect(panelPage.locator('#vision-status')).toHaveText('Waiting for video tracking');
    await emit('tracking');
    await expect(panelPage.locator('#vision-status')).toHaveText('Tracking the video');
    await expect(panelPage.getByRole('button', { name: /^Engine line 1:/ })).toBeVisible();
    await expect.poll(async () => (await readOverlay())?.visible).toBe(true);
    await panelPage.getByRole('button', { name: /^Engine line 1:/ }).focus();
    await expect.poll(async () => (await readOverlay())?.numbers).toBe(3);
    await expect(panelPage.locator('#board .cg-custom-svgs text')).toHaveText(['1', '2', '3']);
    await expect.poll(() => video.evaluate(() => [...document.fonts].some(font => font.family === 'CBV Nunito')))
      .toBe(true);
    await panelPage.getByRole('button', { name: 'Flip board' }).focus();
    await expect.poll(async () => (await readOverlay())?.numbers).toBe(0);
    await panelPage.getByRole('button', { name: /^Engine line 1:/ }).click();
    await expect.poll(async () => (await readOverlay())?.visible).toBe(false);
    await panelPage.close();
    await expect.poll(async () => (await readOverlay())?.visible, { timeout: 12_000 }).toBe(true);
    await video.locator('#movie_player').evaluate(player => {
      const marker = document.createElement('span');
      marker.className = 'ytp-time-display ytp-live';
      player.append(marker);
      player.querySelector('video')!.dispatchEvent(new Event('durationchange'));
    });
    await expect(video.locator('iframe, cbv-video-overlay')).toHaveCount(0);
    await expect.poll(engineTargets).toHaveLength(0);
    await cdp.detach();
  } finally {
    await context?.close();
    await rm(extension, { recursive: true, force: true });
  }
});

test('shows the live-stream empty state when the panel opens on a live tab', async () => {
  await launch();
  await context.route('https://www.youtube.com/**', route => route.fulfill({
    contentType: 'text/html',
    body: '<!doctype html><div id="movie_player"><video></video><span class="ytp-time-display ytp-live"></span></div>',
  }));
  const video = await context.newPage();
  await video.goto('https://www.youtube.com/watch?v=live');
  const { page, errors } = await panel(480);
  await video.bringToFront();
  const empty = page.locator('#empty');
  await expect(empty.getByRole('heading', { name: 'Live streams are not analysed' })).toBeVisible();
  await expect(empty.getByText('Chess Board Vision works on recorded videos. Open a recorded video to see the evaluation.')).toBeVisible();
  await expect(empty.getByRole('button')).toHaveCount(0);
  await expect(page.locator('#workspace')).toBeHidden();
  await expect(video.locator('iframe, cbv-video-overlay')).toHaveCount(0);
  expect(await engineTargets()).toHaveLength(0);
  for (const width of [360, 480]) {
    await page.setViewportSize({ width, height: width === 360 ? 875 : 1040 });
    await shot(page, width, 'live-stream');
  }
  expect(errors).toEqual([]);
});

test('keeps the first move and current move fully visible in a scrolled history', async () => {
  await launch();
  const { page } = await panel(480, '?mock=1&ply=30&tickMs=9000');
  await expect(page.locator('#video-list [aria-current]')).toBeVisible();
  const bounds = await page.locator('#video-list').evaluate(list => {
    const opening = list.querySelector('.move-row')!.getBoundingClientRect();
    const current = list.querySelector('[aria-current]')!.getBoundingClientRect();
    const viewport = list.getBoundingClientRect();
    return {
      scrolled: list.scrollTop > 0,
      openingFits: opening.top >= viewport.top && opening.bottom <= viewport.bottom,
      currentFits: current.top >= opening.bottom && current.bottom <= viewport.bottom,
      // No gap above the pinned row where scrolled rows could show through.
      pinnedAtTop: opening.top <= viewport.top + list.clientTop + 0.5,
    };
  });
  expect(bounds).toEqual({ scrolled: true, openingFits: true, currentFits: true, pinnedAtTop: true });
});

test('drags a piece to explore after the board moves and returns to the video', async () => {
  await launch();
  const { page } = await panel(480, '?mock=1&ply=4&tickMs=60000');
  await expect(page.locator('cg-board')).toBeVisible();
  await expect(page.locator('#video-list [aria-current]')).toHaveAccessibleName('d6');
  // A change above the board must refresh Chessground's cached coordinates.
  await page.locator('#status-row').evaluate(status => { status.style.marginBottom = '45px'; });
  const box = (await page.locator('cg-board').boundingBox())!;
  await page.mouse.move(box.x + box.width * 1.5 / 8, box.y + box.height * 7.5 / 8); // b1 knight
  await page.mouse.down();
  await expect(page.getByText('Exploring', { exact: true })).toBeVisible();
  await page.mouse.move(box.x + box.width * 2.5 / 8, box.y + box.height * 5.5 / 8, { steps: 8 }); // c3
  await page.mouse.up();
  await expect(page.getByText('Exploring', { exact: true })).toBeVisible();
  await expect(page.locator('#variation-tree [aria-current]').first()).toHaveText('Nc3');
  await page.getByRole('button', { name: 'Back to video' }).click();
  await expect(page.getByText('Exploring', { exact: true })).toBeHidden();
  await expect(page.locator('#video-list [aria-current]')).toHaveAccessibleName('d6');
  await expect(page.locator('cg-board')).toBeVisible();
});

test('waits for a move before evaluating a game first seen mid-way, and invents no move numbers', async () => {
  await launch();
  // The video starts after 10…cxb5 of the Opera Game; the camera sees no move counter.
  const { page, errors } = await panel(360, '?mock=1&midgame=20&tickMs=5000');
  await expect(page.locator('#turn')).toHaveText('Side to move not confirmed yet');
  await expect(page.locator('#engine-note')).toHaveText('Evaluation starts after the next move');
  await page.waitForTimeout(2500);
  await expect(page.locator('#evaluation')).toHaveText('—');
  await expect(page.locator('#eval-bar')).toHaveAttribute('data-hide-fill', '');
  await expect(page.locator('#lines .pv')).toHaveCount(0);
  await expect(page.locator('#engine-stats')).toHaveText('');

  await expect(page.locator('#turn')).toHaveText('Black to move', { timeout: 8000 });
  await expect(page.locator('#video-list').getByRole('button', { name: 'Bxb5+', exact: false })).toBeVisible();
  await expect(page.locator('#video-list .move-number').first()).toHaveText('');
  await expect(page.locator('#engine-stats')).toHaveText(/Depth \d+/, { timeout: 15_000 });
  await expect(page.locator('#evaluation')).not.toHaveText('—');
  await expect(page.locator('#eval-bar')).not.toHaveAttribute('data-hide-fill');
  for (const moves of await page.locator('#lines .pv-moves').allTextContents()) expect(moves).not.toMatch(/\d+\.|…/);
  expect(errors).toEqual([]);
});
