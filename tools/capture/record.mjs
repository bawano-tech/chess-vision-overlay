import { chromium } from 'playwright';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Chess } from 'chess.js';
import { servePlayer } from '../../bench/runner/server.ts';

const opening = process.argv.includes('--opening');
const workspace = resolve('bench/out/capture');
const duration = 46;
const fps = 30;
const shots = ['following', 'arrows', 'engine', 'explore', 'settings'];
await mkdir(workspace, { recursive: true });
const folder = await mkdtemp(join(workspace, 'take-'));
const profile = join(folder, 'profile');
const dist = resolve(process.env.CBV_CAPTURE_DIST ?? 'dist');
const player = await servePlayer(resolve('bench/out/videos'), resolve('tools/capture/player.html'), false);
const events = [];
let context;

async function screencast(page, name) {
  const client = await context.newCDPSession(page);
  const frames = [];
  client.on('Page.screencastFrame', frame => {
    void client.send('Page.screencastFrameAck', { sessionId: frame.sessionId }).catch(() => undefined);
    const path = join(folder, name + '-' + frames.length + '.jpg');
    writeFileSync(path, Buffer.from(frame.data, 'base64'));
    frames.push({ path, time: frame.metadata.timestamp ?? Date.now() / 1000 });
  });
  await client.send('Page.startScreencast', { format: 'jpeg', quality: 91, everyNthFrame: 1 });
  return { client, frames, name };
}

async function makeSequence({ client, frames, name }, start) {
  await client.send('Page.stopScreencast');
  if (frames.length < 2) throw new Error(`No usable screencast for ${name}`);
  const sequence = join(folder, name);
  await mkdir(sequence);
  let frame = 0;
  for (let index = 0; index < duration * fps; index++) {
    const time = start + index / fps;
    while (frame + 1 < frames.length && frames[frame + 1].time <= time) frame++;
    await symlink(frames[frame].path, join(sequence, String(index).padStart(4, '0') + '.jpg'));
  }
  return { name, count: frames.length, first: frames[0].time - start, last: frames.at(-1).time - start };
}

async function visibleOverlay(client) {
  const { root } = await client.send('DOM.getDocument', { depth: -1, pierce: true });
  function find(node) {
    if (node.localName === 'cbv-video-overlay') return node;
    for (const child of node.children ?? []) {
      const match = find(child);
      if (match) return match;
    }
  }
  const surface = find(root)?.shadowRoots?.[0]?.children?.[0];
  const svg = surface?.children?.find(node => node.localName === 'svg');
  return {
    visible: surface?.attributes?.includes('data-visible') ?? false,
    arrows: svg?.children?.length ?? 0,
    preview: svg?.children?.some(group => group.children?.some(node => node.localName === 'text')) ?? false,
  };
}

async function record() {
  context = await chromium.launchPersistentContext(profile, {
    executablePath: process.env.CBV_CHROMIUM_PATH,
    headless: false,
    viewport: { width: 1520, height: 1080 },
    deviceScaleFactor: 1,
    colorScheme: 'dark',
    args: [
      `--disable-extensions-except=${dist}`, `--load-extension=${dist}`, '--no-sandbox',
      '--disable-gpu', '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
      '--disable-backgrounding-occluded-windows', '--disable-features=CalculateNativeWinOcclusion',
      '--window-size=1920,1080', '--no-first-run',
    ],
  });
  const worker = context.serviceWorkers()[0] ??
    await context.waitForEvent('serviceworker', { timeout: 12_000 });
  const [video] = context.pages();
  if (opening) {
    await video.route('**/videos/demo-replay.mp4', route =>
      route.continue({ url: new URL('/videos/demo-opening.mp4', player.url).href }));
  }
  await video.addInitScript(() => {
    window.addEventListener('message', ({ source, data }) => {
      if (source !== window || data?.source !== 'cbv-bench') return;
      const snapshot = data.snapshot;
      const previous = window.captureSnapshot;
      if (previous?.state !== snapshot.state || previous?.current?.ply !== snapshot.current?.ply ||
          Boolean(previous?.boardRect) !== Boolean(snapshot.boardRect)) {
        (window.captureTransitions ??= []).push({
          media: snapshot.videoTime, received: document.querySelector('video').currentTime,
          board: Boolean(snapshot.boardRect), state: snapshot.state, current: snapshot.current,
        });
      }
      window.captureSnapshot = snapshot;
    });
  });
  await video.goto(player.url);
  await video.waitForFunction(() => document.documentElement.hasAttribute('data-cbv-bench-ready') &&
    document.querySelector('video').readyState >= 2, null, { timeout: 12_000 });
  const tabId = await worker.evaluate(async url => (await chrome.tabs.query({ url: url + '/*' }))[0]?.id,
    player.url);
  if (!Number.isInteger(tabId)) throw new Error('Loopback video tab missing');

  const pendingPanel = context.waitForEvent('page', { timeout: 8_000 });
  await worker.evaluate(() => chrome.windows.create({ type: 'popup', url: 'about:blank', width: 430, height: 1080 }));
  const panel = await pendingPanel;
  await panel.setViewportSize({ width: 400, height: 1080 });
  await panel.addInitScript(({ tabId, origin }) => {
    if (!chrome.tabs?.query || location.protocol !== 'chrome-extension:') return;
    const query = chrome.tabs.query.bind(chrome.tabs);
    // The standalone panel is active in its own window. Project the bench tab
    // into the active-video query and let the normal extension messages use its real ID.
    chrome.tabs.query = async (filter) => {
      if (!filter.active) return query(filter);
      const tab = await chrome.tabs.get(tabId);
      if (!tab.url?.startsWith(origin + '/')) throw new Error('Expected the loopback video tab');
      return [{ ...tab, url: 'https://www.youtube.com/' }];
    };
  }, { tabId, origin: player.url });
  panel.on('pageerror', error => console.error('Panel error:', error.message));
  await panel.goto(new URL('/src/panel/panel.html', worker.url()).href);
  await panel.evaluate(async () => {
    await document.fonts.ready;
    const value = document.querySelector('#evaluation');
    const history = [];
    window.captureScores = history;
    new MutationObserver(() => {
      history.push({
        time: Date.now() / 1000,
        score: value.textContent,
        move: document.querySelector('#video-list [aria-current]')?.getAttribute('aria-label'),
      });
    }).observe(value, { childList: true, subtree: true, characterData: true });
  });
  await panel.waitForFunction(() => document.querySelector('#empty-title').textContent !== 'No YouTube video tab',
    null, { timeout: 8000 });
  const toggle = panel.getByRole('button', { name: 'Arrows on video' });
  const fold = panel.getByRole('button', { name: 'Explore this position' });
  const back = panel.getByRole('button', { name: 'Back to video' });
  const line = panel.locator('#lines [data-rank="1"]');
  const mode = panel.locator('#mode');

  const videoCast = opening ? undefined : await screencast(video, 'video');
  const panelCast = opening ? undefined : await screencast(panel, 'panel');
  const videoSession = videoCast?.client ?? await context.newCDPSession(video);
  await delay(350);
  const start = await video.evaluate(async () => {
    const time = Date.now() / 1000;
    await document.querySelector('video').play();
    return time;
  });
  const at = seconds => delay(Math.max(0, (start + seconds) * 1000 - Date.now()));
  async function mark(name) {
    const [state, ui, overlay] = await Promise.all([
      video.evaluate(() => {
        const snapshot = window.captureSnapshot;
        const game = snapshot?.games.find(game => game.id === snapshot.current?.gameId);
        return {
          media: document.querySelector('video').currentTime,
          state: snapshot?.state,
          moves: game?.moves.slice(0, snapshot.current.ply).map(move => move.san),
          fen: game && (game.moves[snapshot.current.ply - 1]?.fenAfter ?? game.startFen),
          flipped: game?.flipped,
        };
      }),
      panel.evaluate(() => ({
        status: document.querySelector('#vision-status').textContent,
        score: document.querySelector('#evaluation').textContent,
        depth: document.querySelector('#engine-stats').textContent,
        exploration: !document.querySelector('#mode').hidden,
        toggled: document.querySelector('#video-arrows').getAttribute('aria-pressed') === 'true',
      })),
      visibleOverlay(videoSession),
    ]);
    const entry = { name, t: +(Date.now() / 1000 - start).toFixed(3), ...state, ...ui, ...overlay };
    console.log(JSON.stringify(entry));
    events.push(entry);
    return entry;
  }
  async function shot(name) {
    if (!shots.includes(name)) throw new Error('Unknown screenshot name');
    await Promise.all([
      video.screenshot({ path: join(folder, name + '-video.png'), timeout: 5000 }),
      panel.screenshot({ path: join(folder, name + '-panel.png'), timeout: 5000 }),
    ]);
  }

  await at(11.45);
  const openingMove = '#video-list .video-move[data-ply="1"]';
  if (opening) {
    await panel.waitForFunction(selector =>
      document.querySelector(selector)?.getAttribute('aria-label') === 'e4' &&
      document.querySelector('#evaluation').textContent !== '—', openingMove, { timeout: 40_000 });
    await video.evaluate(() => document.querySelector('video').pause());
  }
  const following = await mark('following');
  if (opening) {
    const firstMove = await panel.locator(openingMove).first().getAttribute('aria-label');
    const transitions = await video.evaluate(() => window.captureTransitions);
    const scores = await panel.evaluate(() => window.captureScores);
    const firstScore = scores.findIndex(sample => sample.score !== '—');
    await writeFile(join(folder, 'startup.json'), JSON.stringify({ following, firstMove, transitions, scores }, null, 2));
    if (firstMove !== 'e4' || following.moves?.[0] !== 'e4' ||
        firstScore < 0 || scores.slice(firstScore).some(sample => sample.score === '—')) {
      throw new Error('Opening or evaluation continuity check failed. Inspect ' + folder);
    }
    await panel.bringToFront();
    await panel.screenshot({ path: join(folder, 'following-panel.png'), timeout: 15_000 });
    await video.bringToFront();
    await video.screenshot({ path: join(folder, 'following-video.png'), timeout: 15_000 });
    console.log('Verified opening:', folder);
    return;
  }
  await shot('following');
  await at(22.3);
  const before = await mark('before blunder');
  await at(26.9);
  const after = await mark('after blunder');
  await shot('engine');

  await at(28.7);
  await toggle.click({ timeout: 2500 });
  await panel.mouse.move(390, 125);
  await at(30.3);
  const arrows = await mark('best moves on video');
  await shot('arrows');
  await at(32.0);
  await line.hover({ timeout: 2500 });
  await at(33.5);
  const preview = await mark('hover preview');
  await at(34.85);
  await panel.mouse.move(390, 245);

  await at(35.35);
  await fold.click({ timeout: 2500 });
  const board = panel.locator('cg-board');
  await board.waitFor({ timeout: 2500 });
  const position = new Chess(after.fen);
  // Drag the first move of the top line to demonstrate the board's normal interaction.
  await at(37.0);
  const san = (await line.locator('.pv-moves').textContent()).replace(/^\d+(?:\.|…)\s*/, '').split(' ')[0];
  const move = position.move(san);
  const box = await board.boundingBox();
  function square(name) {
    let file = 'abcdefgh'.indexOf(name[0]);
    let row = 8 - Number(name[1]);
    if (after.flipped) [file, row] = [7 - file, 7 - row];
    return [box.x + (file + .5) * box.width / 8, box.y + (row + .5) * box.height / 8];
  }
  await panel.mouse.move(...square(move.from));
  await panel.mouse.down();
  await panel.mouse.move(...square(move.to), { steps: 14 });
  await panel.mouse.up();
  await mode.waitFor({ timeout: 2500 });
  await at(40.0);
  await mark(`explore ${san}`);
  await shot('explore');
  await at(42.15);
  await back.click({ timeout: 2500 });
  await panel.mouse.move(390, 125);
  await mode.waitFor({ state: 'hidden', timeout: 2500 });
  await at(44);
  await mark('back to video');
  await at(duration);
  const streams = await Promise.all([makeSequence(videoCast, start), makeSequence(panelCast, start)]);

  await panel.getByRole('button', { name: 'Settings' }).click({ timeout: 2500 });
  await panel.locator('#settings .credit').waitFor({ timeout: 2500 });
  await shot('settings');

  const scores = await panel.evaluate(() => window.captureScores);
  for (const sample of scores) sample.time = +(sample.time - start).toFixed(3);
  const number = score => Number(score?.replace('−', '-'));
  const lastScore = move => scores.filter(sample =>
    sample.move === move && Number.isFinite(number(sample.score)) && sample.time < after.t).at(-1);
  const previous = lastScore('Nc6');
  const subsequent = lastScore('Qc3');
  const swing = Math.abs(number(previous?.score) - number(subsequent?.score));
  const transitions = await video.evaluate(() => window.captureTransitions);
  await writeFile(join(folder, 'take.json'), JSON.stringify(
    { duration, fps, events, streams, swing, previous, subsequent, transitions, scores }, null, 2));

  if (after.moves?.at(-1) !== 'Qc3' ||
      !(swing >= 3) || before.visible || before.toggled || !arrows.toggled ||
      !arrows.visible || !arrows.arrows || !preview.preview) {
    throw new Error('Take did not verify the blunder, arrows and preview. Inspect ' + folder);
  }
  console.log('Verified take:', folder);
}

try {
  await record();
} finally {
  await context?.close();
  await player.close();
  await rm(profile, { recursive: true, force: true });
}
