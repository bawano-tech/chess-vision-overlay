import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { chromium, type BrowserContext, type Page } from '@playwright/test';
import { aggregateScores, scoreVideo, summarizeVisionPerf, type Observation, type Truth } from './score.ts';
import { servePlayer } from './server.ts';
import { parseCapturePhases } from '../../src/content/bench-phase.ts';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const out = resolve(process.env.CBV_BENCH_OUT ?? join(root, 'bench/out'));
const videos = join(out, 'videos');

interface Scenario {
  name: string;
  canvas: [number, number];
}
interface LongTask {
  startMs: number;
  durationMs: number;
}
interface Playback {
  observations: Observation[];
  longTasks: LongTask[];
  droppedFrames: number;
  totalFrames: number;
  wallSeconds: number;
}
type PageCost = Omit<Playback, 'observations'>;
interface Probe {
  observations: Observation[];
  longTasks: LongTask[];
  ended: boolean;
  error: string | null;
  startedAt: number;
  endedAt: number;
}
declare global {
  interface Window {
    benchProbe: Probe;
  }
}

function installProbe() {
  const probe: Probe = {
    observations: [], longTasks: [], ended: false, error: null, startedAt: 0, endedAt: 0,
  };
  window.benchProbe = probe;
  const record = (entries: PerformanceEntry[]) => {
    for (const entry of entries) probe.longTasks.push({ startMs: entry.startTime, durationMs: entry.duration });
  };
  const observer = new PerformanceObserver(list => record(list.getEntries()));
  observer.observe({ type: 'longtask', buffered: true });
  window.addEventListener('message', event => {
    if (event.source !== window || event.data?.source !== 'cbv-bench' ||
        event.data.snapshot?.type !== 'cbv:vision-snapshot') return;
    const video = document.querySelector('video');
    if (video) probe.observations.push({ time: video.currentTime, snapshot: event.data.snapshot });
  });
  document.addEventListener('DOMContentLoaded', () => {
    const video = document.querySelector('video')!;
    video.addEventListener('playing', () => { probe.startedAt ||= performance.now(); });
    video.addEventListener('ended', () => {
      probe.endedAt = performance.now();
      record(observer.takeRecords());
      probe.ended = true;
    });
    video.addEventListener('error', () => { probe.error = video.error?.message ?? 'Playback error'; });
  });
}

class ExtensionLoadError extends Error {}

async function waitForExtension(page: Page) {
  try {
    await page.waitForFunction(() => document.documentElement.hasAttribute('data-cbv-bench-ready'),
      undefined, { timeout: 8000 });
  } catch (error) {
    throw new ExtensionLoadError('Chromium did not run the bench content script', { cause: error });
  }
}

async function play(page: Page, url: string, scenario: Scenario, truth: Truth, speed: number,
                    extension: boolean, oracle: boolean, delay: number, errors: number, phaseMs: number): Promise<Playback> {
  const params = new URLSearchParams();
  if (phaseMs) params.set('capturePhaseMs', String(phaseMs));
  if (oracle) {
    params.set('oracle', scenario.name);
    params.set('delay', String(delay));
    params.set('errors', String(errors));
  }
  await page.setViewportSize({ width: scenario.canvas[0], height: scenario.canvas[1] });
  await page.goto(`${url}/?${params}`);
  if (extension) await waitForExtension(page);
  if (oracle) {
    await page.waitForFunction(() => document.documentElement.matches('[data-cbv-oracle-ready],[data-cbv-oracle-error]'),
      undefined, { timeout: 10000 });
    const error = await page.locator('html').getAttribute('data-cbv-oracle-error');
    if (error) throw new Error(error);
  }
  await page.evaluate(({ src, speed }) => {
    const video = document.querySelector('video')!;
    video.src = src;
    video.playbackRate = speed;
    void video.play().catch(error => { window.benchProbe.error = String(error); });
  }, { src: `/videos/${scenario.name}.mp4`, speed });
  try {
    await page.waitForFunction(() => {
      const probe = window.benchProbe;
      return probe.ended || probe.error !== null;
    }, undefined, { polling: 100, timeout: (truth.duration / speed + 90) * 1000 });
  } catch (error) {
    const status = await page.evaluate(() => {
      const video = document.querySelector('video')!;
      return {
        time: video.currentTime, duration: video.duration, paused: video.paused, ended: video.ended,
        readyState: video.readyState, networkState: video.networkState, playbackRate: video.playbackRate,
        frames: video.getVideoPlaybackQuality().totalVideoFrames, snapshots: window.benchProbe.observations.length,
      };
    }).catch(() => null);
    throw new Error(`Playback did not finish for ${scenario.name}. Media state ${JSON.stringify(status)}`, { cause: error });
  }
  // Allow the postMessage from an end-of-media update to reach the page listener.
  return page.evaluate(async () => {
    await new Promise(resolve => setTimeout(resolve, 50));
    const probe = window.benchProbe;
    if (probe.error) throw new Error(probe.error);
    const quality = document.querySelector('video')!.getVideoPlaybackQuality();
    return {
      observations: probe.observations, longTasks: probe.longTasks.filter(task => task.startMs <= probe.endedAt),
      droppedFrames: quality.droppedVideoFrames, totalFrames: quality.totalVideoFrames,
      wallSeconds: (probe.endedAt - probe.startedAt) / 1000,
    };
  });
}

function pageCost(playback: Playback): PageCost {
  const { observations: _observations, ...cost } = playback;
  return cost;
}

function compareCost(on: PageCost[], off: PageCost[]) {
  const summarize = (runs: PageCost[]) => {
    const longTasks = runs.flatMap(run => run.longTasks);
    const droppedFrames = runs.reduce((sum, run) => sum + run.droppedFrames, 0);
    const totalFrames = runs.reduce((sum, run) => sum + run.totalFrames, 0);
    return { longTaskCount: longTasks.length, longTaskMs: longTasks.reduce((sum, task) => sum + task.durationMs, 0),
      droppedFrames, totalFrames, droppedPercent: totalFrames ? (droppedFrames / totalFrames) * 100 : null };
  };
  const withExtension = summarize(on);
  const baseline = summarize(off);
  return { withExtension, baseline, longTaskDelta: withExtension.longTaskCount - baseline.longTaskCount,
    longTaskMsDelta: withExtension.longTaskMs - baseline.longTaskMs,
    droppedPercentagePointDelta: withExtension.droppedPercent === null || baseline.droppedPercent === null
      ? null : withExtension.droppedPercent - baseline.droppedPercent };
}

function signed(num: number | null, digits: number): string {
  return num === null ? '—' : `${num >= 0 ? '+' : ''}${num.toFixed(digits)}`;
}

async function run() {
  const { values } = parseArgs({ options: {
    suite: { type: 'string', default: 'smoke' }, videos: { type: 'string' }, speed: { type: 'string', default: '1' },
    'scenario-file': { type: 'string', default: join(root, 'bench/data/scenarios.json') },
    phases: { type: 'string' }, trace: { type: 'boolean' },
    oracle: { type: 'boolean' }, 'oracle-delay-ms': { type: 'string', default: '0' },
    'oracle-error-rate': { type: 'string', default: '0' }, headed: { type: 'boolean' },
  } });
  const suite = values.suite!;
  const speed = Number(values.speed);
  const delay = Number(values['oracle-delay-ms']);
  const errors = Number(values['oracle-error-rate']);
  const oracle = Boolean(values.oracle);
  const phasesMs = parseCapturePhases(values.phases);
  if (!/^[\w-]+$/.test(suite) || ![1, 2].includes(speed) ||
      !Number.isFinite(delay) || delay < 0 || !Number.isFinite(errors) || errors < 0 || errors > 1) {
    throw new Error('Use a named --suite, --speed 1|2, --oracle-delay-ms >=0, and --oracle-error-rate 0–1');
  }
  if (!oracle && (delay || errors)) throw new Error('Oracle delay and errors require --oracle');
  if (oracle && phasesMs.some(phase => phase !== 0)) throw new Error('Capture phases require the vision extension');
  const suites: Record<string, Scenario[]> = JSON.parse(await readFile(values['scenario-file']!, 'utf8'));
  const all = suites[suite];
  if (!Array.isArray(all)) throw new Error(`Unknown suite: ${suite}`);
  const selection = new Set(values.videos?.split(',') ?? all.map(scenario => scenario.name));
  const scenarios = all.filter(scenario => selection.delete(scenario.name));
  if (selection.size) throw new Error(`Unknown videos in ${suite}: ${[...selection].join(', ')}`);
  const inputs = await Promise.all(scenarios.map(async scenario => ({
    scenario, truth: JSON.parse(await readFile(join(videos, `${scenario.name}.truth.json`), 'utf8')) as Truth,
  })));
  if (!existsSync(chromium.executablePath())) {
    throw new Error('Playwright Chromium is missing. Run npx playwright install chromium --no-shell using the same PLAYWRIGHT_BROWSERS_PATH.');
  }
  await mkdir(out, { recursive: true });
  const workspace = await mkdtemp(join(out, 'run-'));
  const extensionDir = join(workspace, 'extension');
  let server: Awaited<ReturnType<typeof servePlayer>> | undefined;
  try {
    const build = spawnSync(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), 'build'], {
      cwd: root, stdio: 'inherit',
      env: { ...process.env, BENCH: '1', CBV_BENCH_ORACLE: oracle ? '1' : '0', CBV_BENCH_DIST: extensionDir },
    });
    if (build.status !== 0) throw build.error ?? new Error(`Bench build exited ${build.status}`);
    server = await servePlayer(videos, join(here, 'player.html'), oracle);
    const url = server.url;
    const mode = values.headed ? 'headed (Xvfb or DISPLAY)' : 'Chromium new headless';
    console.log(`${mode}, ${speed}×${oracle ? ', oracle' : ''}`);
    const timestamp = new Date().toISOString().replaceAll(':', '-');
    const prefix = join(out, `report-${suite}-${timestamp}`);
    if (values.phases !== undefined) console.log(`Phase progress: ${prefix}.progress.jsonl`);
    if (values.trace) console.log(`Observations: ${prefix}.trace.jsonl`);

    async function pass(extension: boolean, phases: number[]) {
      let context: BrowserContext;
      try {
        context = await chromium.launchPersistentContext(join(workspace, extension ? 'profile-on' : 'profile-off'), {
          headless: !values.headed, channel: 'chromium', viewport: null, args: extension ? [
            `--disable-extensions-except=${extensionDir}`, `--load-extension=${extensionDir}`,
          ] : [],
        });
      } catch (error) {
        if (extension && !values.headed) throw new ExtensionLoadError('Could not launch Chromium headless', { cause: error });
        throw error;
      }
      try {
        await context.addInitScript(installProbe);
        const page = context.pages()[0] ?? await context.newPage();
        const results: Playback[][] = [];
        for (const phase of phases) {
          const phaseResults: Playback[] = [];
          for (const { scenario, truth } of inputs) {
            console.log(extension ? `extension ${scenario.name} (phase ${phase}ms)` : `baseline ${scenario.name}`);
            const playback = await play(page, url, scenario, truth, speed, extension, extension && oracle, delay, errors, phase);
            phaseResults.push(playback);
            if (values.phases !== undefined) {
              await appendFile(`${prefix}.progress.jsonl`, JSON.stringify({
                video: scenario.name, phaseMs: phase, extension, pageCost: pageCost(playback),
                score: extension ? scoreVideo(truth, playback.observations) : undefined,
              }) + '\n');
            }
            if (extension && values.trace) {
              await appendFile(`${prefix}.trace.jsonl`, JSON.stringify({
                video: scenario.name, phaseMs: phase, observations: playback.observations,
              }) + '\n');
            }
          }
          results.push(phaseResults);
        }
        return results;
      } finally {
        await context.close();
      }
    }

    const enabled = await pass(true, phasesMs);
    // Capture phase has no effect with the extension off. Use one control
    // playback per clip and compare every phase with that same control.
    const [baseline] = await pass(false, [0]);
    const results = enabled.flatMap((phaseRuns, phaseIndex) => inputs.map(({ scenario, truth }, i) => {
      const finalMove = truth.games.flatMap(game => game.moves).at(-1);
      const playback = phaseRuns[i];
      return {
        video: scenario.name, phaseMs: phasesMs[phaseIndex], duration: truth.duration, snapshots: playback.observations.length,
        finalMoveExposureSeconds: finalMove ? truth.duration - finalMove.time : null,
        score: scoreVideo(truth, playback.observations),
        visionPerf: oracle ? null : summarizeVisionPerf(playback.observations),
        enabled: pageCost(playback), baseline: pageCost(baseline[i]),
        pageCost: compareCost([playback], [baseline[i]]),
      };
    }));
    const total = aggregateScores(results.map(result => result.score));
    const cost = compareCost(results.map(result => result.enabled), baseline.map(pageCost));
    const visionPerf = oracle ? null : summarizeVisionPerf(enabled.flat().flatMap(result => result.observations));
    const phasePasses = inputs.map(({ scenario }) => {
      const runs = results.filter(result => result.video === scenario.name);
      const passedPhasesMs = runs.filter(({ score }) =>
        score.percentCorrect === 100 && score.wrong === 0 && score.extra === 0 && score.longestWrongPositionSeconds <= 1
      ).map(result => result.phaseMs);
      return { video: scenario.name, passedPhasesMs, allPhasesPassed: passedPhasesMs.length === phasesMs.length };
    });
    const phaseSummaries = phasesMs.map((phaseMs, i) => {
      const { moves: _moves, ...score } = aggregateScores(results.filter(result => result.phaseMs === phaseMs).map(result => result.score));
      return { phaseMs, score, pageCost: compareCost(enabled[i].map(pageCost), baseline.map(pageCost)) };
    });
    const report = { suite, timestamp, speed, mode, phasesMs, phasePasses, phaseSummaries, oracle: oracle ? { delayMs: delay, errorRate: errors } : null,
      latencyClock: 'video', total, visionPerf, pageCost: cost, videos: results };
    const percent = (value: number | null) => value === null ? '—' : `${value.toFixed(1)}%`;
    const millis = (value: number | null) => value === null ? '—' : `${value}ms`;
    const row = (name: string, score: typeof total & Partial<Pick<ReturnType<typeof scoreVideo>, 'longestWrongPosition'>>,
                 metrics: typeof cost, perf: typeof visionPerf) =>
      `| ${name} | ${score.correct} / ${score.wrong} / ${score.missed} / ${score.extra} | ${percent(score.percentCorrect)} | ` +
      `${millis(score.latencyMs.p50)} / ${millis(score.latencyMs.p95)} / ${millis(score.latencyMs.max)} | ` +
      `${score.wrongPositionSeconds.toFixed(3)} / ${score.longestWrongPositionSeconds.toFixed(3)} | ` +
      `${score.startupBeforeBoardSeconds?.toFixed(3) ?? '—'} | ${score.longestWrongPosition?.dominantCause ?? '—'} | ` +
      `${score.gamesDetected}/${score.gamesTotal} | ` +
      `${score.jumpsDetected}/${score.jumpsTotal} | ${score.flipsCorrect}/${score.flipsTotal} | ` +
      `${metrics.withExtension.longTaskCount} / ${metrics.baseline.longTaskCount} | ` +
      `${signed(metrics.droppedPercentagePointDelta, 2)} | ${perf?.pageMsPerSample?.toFixed(2) ?? '—'} |`;
    const columns = 'Video | Correct / wrong / missed / extra | Correct | p50 / p95 / max (video ms) | Wrong position / longest (video s) | Startup before board (video s) | Longest cause | New games | Jumps | Flips | Long tasks on / off | Dropped Δ (pp) | Tracker page ms/sample';
    const markdown = [`# ${suite} at ${speed}×`, '', mode + (oracle ? ` with oracle (${delay} ms delay, ${errors} error rate)` : ''),
      '', `| ${columns} |`, `|${' --- |'.repeat(13)}`,
      ...results.map(result => row(values.phases === undefined ? result.video : `${result.video} (${result.phaseMs}ms)`,
        result.score, result.pageCost, result.visionPerf)), row('Overall', total, cost, visionPerf), ''];
    await Promise.all([writeFile(`${prefix}.json`, JSON.stringify(report, null, 2) + '\n'),
      writeFile(`${prefix}.md`, markdown.join('\n'))]);
    console.log(`Reports: ${prefix}.{json,md}`);
    console.log(`${speed}×${oracle ? ' oracle' : ''} | moves ${percent(total.percentCorrect)} | ` +
      `latency p50 ${millis(total.latencyMs.p50)} p95 ${millis(total.latencyMs.p95)} | ` +
      `wrong-pos ${total.wrongPositionSeconds.toFixed(3)}s | longtasks ${cost.withExtension.longTaskCount} ` +
      `(Δ ${signed(cost.longTaskDelta, 0)}) | dropped ${signed(cost.droppedPercentagePointDelta, 2)}pp`);
  } finally {
    await server?.close();
    await rm(workspace, { recursive: true, force: true });
  }
}

try {
  await run();
} catch (error) {
  if (error instanceof ExtensionLoadError && !process.argv.includes('--headed') && process.platform === 'linux') {
    console.error(`${error.message}. Retrying under Xvfb.`);
    const attempt = spawnSync('xvfb-run', ['-a', process.execPath, ...process.execArgv,
      ...process.argv.slice(1), '--headed'], { stdio: 'inherit' });
    if (attempt.error) console.error(attempt.error);
    process.exitCode = attempt.status ?? 1;
  } else {
    console.error(error);
    process.exitCode = 1;
  }
}
