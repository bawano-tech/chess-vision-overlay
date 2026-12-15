// Record the real extension on the SMJ Dynamics demo video on youtube.com.
// Usage: node tools/capture/record-youtube.mjs [extension dir, default dist]
// Writes bench/out/capture-yt/take-*/ with screencast frames of the video page and the
// panel, five still pairs, and take.json (timeline, player rectangle, checks).
import { chromium } from 'playwright';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

// Légal's Mate on the SMJ Dynamics channel (unlisted). Moves settle every 3 s from 5 s:
// 1.e4 5 · e5 8 · 2.Nf3 11 · d6 14 · 3.Bc4 17 · Bg4 20 · 4.Nc3 23 · g6 26 · 5.Nxe5 29 ·
// Bxd1 32 · 6.Bxf7+ 35 · Ke7 38 · 7.Nd5# 41.
const URL_ = 'https://www.youtube.com/watch?v=SXuWRSiOAhU';
const duration = 45;
const fps = 30;
const scale = 2;
const workspace = resolve('bench/out/capture-yt');
await mkdir(workspace, { recursive: true });
const folder = await mkdtemp(join(workspace, 'take-'));
const profile = join(folder, 'profile');
const dist = resolve(process.argv[2] ?? 'dist');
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
  await client.send('Page.startScreencast', { format: 'jpeg', quality: 92, everyNthFrame: 1 });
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

async function overlayState(client) {
  const { root } = await client.send('DOM.getDocument', { depth: -1, pierce: true });
  function find(node) {
    if (node.localName === 'cbv-video-overlay') return node;
    for (const child of [...(node.children ?? []), ...(node.shadowRoots ?? [])]) {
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
    headless: false,
    channel: 'chromium',
    viewport: { width: 1280, height: 800 },
    deviceScaleFactor: scale,
    colorScheme: 'dark',
    locale: 'en-GB',
    ignoreDefaultArgs: ['--enable-automation'],
    args: [
      '--disable-blink-features=AutomationControlled',
      `--disable-extensions-except=${dist}`, `--load-extension=${dist}`,
      '--autoplay-policy=no-user-gesture-required', '--mute-audio',
      '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
      '--disable-backgrounding-occluded-windows', '--disable-features=CalculateNativeWinOcclusion',
      '--window-position=0,0', '--no-first-run',
    ],
  });
  const worker = context.serviceWorkers()[0] ??
    await context.waitForEvent('serviceworker', { timeout: 15_000 });
  const video = context.pages()[0] ?? await context.newPage();
  await video.goto(URL_, { waitUntil: 'domcontentloaded', timeout: 120_000 });
  for (const selector of ['button[aria-label*="Reject all"]', 'button:has-text("Reject all")']) {
    try { await video.click(selector, { timeout: 3000 }); break; } catch { /* no consent page */ }
  }
  await video.waitForSelector('video', { timeout: 60_000 });
  await video.mouse.move(640, 10);
  // Theatre mode gives the player the full page width.
  await video.evaluate(() => document.querySelector('video').pause());
  await video.keyboard.press('t');
  await video.waitForTimeout(1500);
  await video.evaluate(() => {
    const player = document.querySelector('#movie_player');
    player.setPlaybackQualityRange?.('hd1080', 'hd1080');
    const media = document.querySelector('video');
    media.muted = true;
    media.pause();
    media.currentTime = 0;
    window.scrollTo(0, 0);
  });
  await video.waitForFunction(() => !document.querySelector('.ad-showing'), null, { timeout: 60_000 });
  const player = await video.evaluate(() => {
    const box = document.querySelector('#movie_player').getBoundingClientRect();
    return { x: Math.round(box.x), y: Math.round(box.y), width: Math.round(box.width), height: Math.round(box.height) };
  });
  const tabId = await worker.evaluate(async () =>
    (await chrome.tabs.query({ url: '*://*.youtube.com/*' }))[0]?.id);
  if (!Number.isInteger(tabId)) throw new Error('YouTube tab missing');

  const pendingPanel = context.waitForEvent('page', { timeout: 8_000 });
  await worker.evaluate(height => chrome.windows.create({
    type: 'popup', url: 'about:blank', left: 1100, top: 0, width: 420, height: height + 40,
  }), player.height);
  const panel = await pendingPanel;
  await panel.setViewportSize({ width: 400, height: player.height });
  await panel.addInitScript(tabId => {
    if (!chrome.tabs?.query || location.protocol !== 'chrome-extension:') return;
    const query = chrome.tabs.query.bind(chrome.tabs);
    // The panel sits in its own popup window here; point its active-tab lookup at the video tab.
    chrome.tabs.query = async filter => filter.active ? [await chrome.tabs.get(tabId)] : query(filter);
  }, tabId);
  panel.on('pageerror', error => console.error('Panel error:', error.message));
  await panel.goto(new URL('/src/panel/panel.html', worker.url()).href);
  await panel.evaluate(async () => {
    await document.fonts.ready;
    const value = document.querySelector('#evaluation');
    window.captureScores = [];
    new MutationObserver(() => {
      window.captureScores.push({
        time: Date.now() / 1000,
        score: value.textContent,
        move: document.querySelector('#video-list [aria-current]')?.getAttribute('aria-label'),
      });
    }).observe(value, { childList: true, subtree: true, characterData: true });
  });
  await panel.waitForFunction(() => document.querySelector('#empty-title').textContent !== 'No YouTube video tab',
    null, { timeout: 10_000 });
  await video.bringToFront();
  await video.mouse.move(640, 10);

  const toggle = panel.getByRole('button', { name: 'Arrows on video' });
  const back = panel.locator('#back');
  const line = panel.locator('#lines [data-rank="1"]');
  const mode = panel.locator('#mode');
  const videoCast = await screencast(video, 'video');
  const panelCast = await screencast(panel, 'panel');
  const session = videoCast.client;
  await delay(400);
  const start = await video.evaluate(async () => {
    const media = document.querySelector('video');
    media.currentTime = 0;
    await media.play();
    return Date.now() / 1000;
  });
  const at = seconds => delay(Math.max(0, (start + seconds) * 1000 - Date.now()));

  async function mark(name) {
    const [media, ui, overlay] = await Promise.all([
      video.evaluate(() => ({ media: +document.querySelector('video').currentTime.toFixed(2),
        ad: Boolean(document.querySelector('.ad-showing')) })),
      panel.evaluate(() => ({
        status: document.querySelector('#vision-status').textContent,
        score: document.querySelector('#evaluation').textContent,
        depth: document.querySelector('#engine-stats').textContent,
        current: document.querySelector('#video-list [aria-current]')?.getAttribute('aria-label'),
        exploring: !document.querySelector('#mode').hidden,
        toggled: document.querySelector('#video-arrows').getAttribute('aria-pressed') === 'true',
        line: document.querySelector('#lines [data-rank="1"] .pv-moves')?.textContent,
      })),
      overlayState(session),
    ]);
    const entry = { name, t: +(Date.now() / 1000 - start).toFixed(2), ...media, ...ui, ...overlay };
    console.log(JSON.stringify(entry));
    events.push(entry);
    return entry;
  }
  async function shot(name) {
    await Promise.all([
      video.screenshot({ path: join(folder, name + '-video.png'), timeout: 5000, clip: player }),
      panel.screenshot({ path: join(folder, name + '-panel.png'), timeout: 5000 }),
    ]);
  }

  await at(12.6);
  const following = await mark('following');
  await shot('following');
  await at(15.2);
  await toggle.click({ timeout: 2500 });
  await panel.mouse.move(395, 5);
  await at(18.6);
  const arrows = await mark('best moves on video');
  await shot('arrows');
  await at(20.8);
  await line.hover({ timeout: 2500 });
  await at(22.2);
  const preview = await mark('hover preview');
  await at(22.7);
  await panel.mouse.move(395, 5);
  await at(30.4);
  const before = await mark('before blunder');
  await at(33.0);
  const after = await mark('after blunder');
  await shot('engine');

  // Play the winning reply ourselves on the panel board: Bc4xf7+.
  await at(33.6);
  const board = panel.locator('cg-board');
  const box = await board.boundingBox();
  const square = name => [box.x + ('abcdefgh'.indexOf(name[0]) + .5) * box.width / 8,
    box.y + (8 - Number(name[1]) + .5) * box.height / 8];
  await panel.mouse.move(...square('c4'));
  await panel.mouse.down();
  await panel.mouse.move(...square('f7'), { steps: 16 });
  await panel.mouse.up();
  await panel.mouse.move(395, 5);
  await mode.waitFor({ timeout: 2500 });
  await at(35.8);
  const explore = await mark('explore Bxf7+');
  await shot('explore');
  await at(38.2);
  await back.click({ timeout: 2500 });
  await panel.mouse.move(395, 5);
  await mode.waitFor({ state: 'hidden', timeout: 2500 });
  await at(39.2);
  const returned = await mark('back to video');
  await at(42.6);
  const mate = await mark('mate');
  await at(duration);
  const streams = await Promise.all([makeSequence(videoCast, start), makeSequence(panelCast, start)]);
  // Settings shot over the position after the blunder, not the video's end card.
  await video.evaluate(() => { const media = document.querySelector('video'); media.pause(); media.currentTime = 33.5; });
  await video.waitForTimeout(1500);

  await panel.getByRole('button', { name: 'Settings' }).click({ timeout: 2500 });
  await panel.locator('#settings .credit').waitFor({ timeout: 2500 });
  await panel.mouse.move(395, 5);
  await panel.waitForTimeout(400);
  await shot('settings');

  const scores = await panel.evaluate(() => window.captureScores);
  for (const sample of scores) sample.time = +(sample.time - start).toFixed(2);
  await writeFile(join(folder, 'take.json'), JSON.stringify(
    { url: URL_, duration, fps, scale, player, panel: { width: 400, height: player.height }, events, streams, scores },
    null, 2));

  const problems = [];
  if (events.some(event => event.ad)) problems.push('an advert played');
  if (following.current !== 'Nf3') problems.push(`following shows ${following.current}`);
  if (!arrows.toggled || !arrows.visible || !arrows.arrows) problems.push('no arrows on the video');
  if (before.toggled === false) problems.push('arrows switched off before the blunder');
  if (!preview.preview) problems.push('no hover preview on the video');
  if (before.current !== 'Nxe5' || after.current !== 'Bxd1') problems.push(`blunder moves ${before.current} → ${after.current}`);
  if (!/#|M/.test(after.score)) problems.push(`no mate score after Bxd1: ${after.score}`);
  if (!explore.exploring) problems.push('explore mode did not open');
  if (returned.exploring) problems.push('Back to video did not return');
  if (mate.current !== 'Nd5#') problems.push(`last move ${mate.current}`);
  await writeFile(join(folder, 'problems.json'), JSON.stringify(problems, null, 2));
  console.log(problems.length ? 'Problems: ' + problems.join('; ') : 'Verified take');
  console.log(folder);
}

try {
  await record();
} finally {
  await context?.close();
  await rm(profile, { recursive: true, force: true });
}
