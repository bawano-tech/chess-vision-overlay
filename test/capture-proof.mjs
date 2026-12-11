import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { mkdir, mkdtemp, rm, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { chromium } from 'playwright';

const work = resolve(process.env.CBV_ARTIFACTS ?? '.vision-work');
const extension = resolve('dist');
let videoId = 'VhP0n0OCw3o';
await mkdir(work, { recursive: true });

const media = resolve(work, 'proof.webm');
if (!await stat(media).then((file) => file.size > 0).catch(() => false)) {
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-nostdin', '-loop', '1', '-framerate', '30',
    '-i', 'test/fixtures/youtube/test-agadmator-carlsen-svidler3.webp', '-t', '12',
    '-vf', 'scale=1280:-2', '-an', '-c:v', 'libvpx-vp9', '-b:v', '0', '-crf', '27',
    '-deadline', 'realtime', '-cpu-used', '5', '-threads', '2', media], { timeout: 120_000 });
}
const file = await stat(media);
const server = createServer((req, res) => {
  if (req.url === '/proof.webm') {
    const start = Number(req.headers.range?.match(/bytes=(\d+)-/)?.[1] ?? 0);
    res.writeHead(req.headers.range ? 206 : 200, {
      'Content-Type': 'video/webm', 'Accept-Ranges': 'bytes', 'Content-Length': file.size - start,
      ...(req.headers.range ? { 'Content-Range': `bytes ${start}-${file.size - 1}/${file.size}` } : {}),
    });
    createReadStream(media, { start }).pipe(res);
    return;
  }
  res.setHeader('Content-Security-Policy', "default-src 'self'; frame-src chrome-extension:; media-src 'self'");
  res.end('<!doctype html><title>Local vision proof</title><div id="movie_player"><video src="/proof.webm" autoplay muted playsinline></video></div>');
});
await new Promise((done) => server.listen(0, '127.0.0.1', done));
const localUrl = `http://127.0.0.1:${server.address().port}/?v=capture-proof`;
let context;
const profile = await mkdtemp(resolve(work, 'capture-profile-'));
try {
  context = await chromium.launchPersistentContext(profile, {
    channel: 'chromium', headless: true,
    args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required',
      `--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  });
  const background = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker', { timeout: 12_000 });
  const extensionOrigin = new URL(background.url()).origin.replace(/^null$/, background.url().split('/').slice(0, 3).join('/'));
  await context.addInitScript(() => {
    window.snapshots = [];
    window.addEventListener('message', ({ data }) => {
      if (data?.source === 'cbv-bench') window.snapshots.push(data.snapshot);
    });
  });
  const inspect = async (url, local = false) => {
    const page = await context.newPage();
    const consoleMessages = [];
    const workers = [];
    const network = [];
    page.on('console', (message) => {
      if (message.type() === 'error' || message.type() === 'warning') consoleMessages.push(message.text());
    });
    page.on('pageerror', (error) => consoleMessages.push(String(error)));
    page.on('worker', (worker) => workers.push(worker.url()));
    page.on('requestfailed', (request) => network.push([request.url().split('?')[0], request.failure()?.errorText]));
    page.on('response', (response) => {
      if (/\.(wasm|onnx)$/.test(response.url())) network.push([response.url(), response.status()]);
    });
    let outcome = 'board snapshot received';
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 20_000 });
      if (url.includes('/results?')) {
        const first = await page.locator('a#video-title[href^="/watch"]').first().getAttribute('href', { timeout: 5000 });
        if (first) videoId = new URL(first, url).searchParams.get('v') ?? videoId;
        console.info(JSON.stringify({ url, first }));
        await page.close();
        return;
      }
      if (!local) await page.locator('video').first().evaluate((video) => {
        video.muted = true;
        void video.play().catch(() => {});
      }, { timeout: 6000 });
      await page.waitForFunction(() => window.snapshots.some((snapshot) => snapshot.current), null, { timeout: 12000 });
    } catch (error) {
      outcome = String(error).split('\n')[0];
    }
    if (local && outcome === 'board snapshot received') {
      await page.waitForFunction(() => window.snapshots.at(-1)?.videoTime >= 6, null, { timeout: 10000 });
    }
    const observed = await page.evaluate(() => {
      const video = document.querySelector('video');
      const player = document.querySelector('#movie_player');
      const status = player?.getPlayerResponse?.()?.playabilityStatus;
      return {
        playbackError: status && { status: status.status, reason: status.reason },
        visiblePlayerError: player?.querySelector('.ytp-error-content-wrap')?.innerText,
        video: video && { readyState: video.readyState, currentTime: video.currentTime, decoded: video.getVideoPlaybackQuality().totalVideoFrames, dropped: video.getVideoPlaybackQuality().droppedVideoFrames },
        iframe: document.querySelector('iframe[src$="vision.html"]')?.getAttribute('src'),
        snapshots: window.snapshots?.length ?? 0,
        latest: window.snapshots?.at(-1),
      };
    }).catch(() => ({}));
    const visionFrame = page.frames().find((frame) => frame.url().endsWith('/vision.html'));
    const wasm = visionFrame ? await visionFrame.evaluate(async () => ({
      wasm: typeof WebAssembly === 'object',
      availableWebGpuAdapter: !!await navigator.gpu?.requestAdapter(),
      tabId: (await chrome.tabs.getCurrent())?.id,
    })).catch(() => null) : null;
    console.info(JSON.stringify({ url, outcome, ...observed, workers, wasm, consoleMessages, network }, null, 2));
    if (local) {
      assert.equal(outcome, 'board snapshot received');
      assert.ok(observed.iframe && visionFrame && workers.length);
      assert.ok(observed.latest.boardRect && observed.latest.perf.classifyMs > 0);
      assert.equal(observed.latest.games[0].startFen.split(' ')[0], 'r1bqk2r/1pppbppp/p1n2n2/4p3/B3P3/5N2/PPPP1PPP/RNBQ1RK1');
      const panel = await context.newPage();
      await panel.goto(`${extensionOrigin}/src/panel/panel.html`);
      await page.bringToFront();
      const tabId = observed.latest.tabId;
      const response = await panel.evaluate((tabId) => chrome.runtime.sendMessage({ type: 'cbv:request-snapshot', tabId }), tabId);
      assert.equal(response?.videoId, 'capture-proof');
      const command = async (type, options = {}) => {
        const reply = await panel.evaluate((message) => chrome.runtime.sendMessage(message), { type, tabId, ...options });
        assert.equal(reply, true, `${type} was delivered to the content script`);
      };
      await command('cbv:pause');
      await page.waitForFunction(() => window.snapshots.at(-1)?.state === 'paused' && !document.querySelector('video').ended,
        null, { timeout: 5000 });
      const beforeSeek = await page.evaluate(() => window.snapshots.length);
      await command('cbv:seek', { videoTime: 4 });
      try {
        await page.waitForFunction((from) => {
          const video = document.querySelector('video');
          return !video.seeking && Math.abs(video.currentTime - 4) <= 1 / 30 &&
            window.snapshots.slice(from).some((snapshot) => !snapshot.current) &&
            window.snapshots.slice(from).some((snapshot) => snapshot.current && Math.abs(snapshot.videoTime - 4) <= 1 / 30);
        }, beforeSeek, { timeout: 6000 });
      } catch (error) {
        console.error(await page.evaluate((from) => {
          const video = document.querySelector('video');
          return { time: video.currentTime, seeking: video.seeking, snapshots: window.snapshots.slice(from) };
        }, beforeSeek));
        throw error;
      }
      await command('cbv:set-tracking', { enabled: false });
      await page.waitForFunction(() => window.snapshots.at(-1)?.state === 'idle');
      await command('cbv:set-tracking', { enabled: true });
      await command('cbv:play');
      await page.bringToFront();
      await page.waitForFunction(() => document.querySelector('video').currentTime > 4.5);
      await panel.close();
      console.info('Local snapshot request, pause, seek, track toggle and play passed through Chrome messaging.');
    }
    await page.close();
  };
  if (!process.argv.includes('--local-only')) {
    await inspect('https://www.youtube.com/results?search_query=chess+game+analysis');
    await inspect(`https://www.youtube.com/watch?v=${videoId}`);
    await inspect(`https://www.youtube-nocookie.com/embed/${videoId}?autoplay=1`);
  }
  await inspect(localUrl, true);
  if (process.argv.includes('--baseline')) {
    await context.close();
    context = undefined;
    const baseline = await chromium.launch({
      channel: 'chromium', headless: true,
      args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'],
    });
    try {
      const page = await baseline.newPage();
      await page.goto(localUrl);
      await page.waitForFunction(() => document.querySelector('video').currentTime >= 6, null, { timeout: 12000 });
      const quality = await page.locator('video').evaluate((video) => {
        const { totalVideoFrames, droppedVideoFrames } = video.getVideoPlaybackQuality();
        return { totalVideoFrames, droppedVideoFrames, videoTime: video.currentTime };
      });
      console.info(JSON.stringify({ baseline: quality }));
    } finally {
      await baseline.close();
    }
  }
} finally {
  await context?.close();
  server.close();
  await rm(profile, { recursive: true, force: true });
}
