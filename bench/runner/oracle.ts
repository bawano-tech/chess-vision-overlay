import { emitBenchSnapshot } from '../../src/content/bench-hook';
import type { TrackedGame, TrackedMove } from '../../src/shared/contracts';
import type { Truth } from './score';

async function main() {
  const params = new URLSearchParams(location.search);
  const name = params.get('oracle');
  if (!name || !/^[\w-]+$/.test(name)) return;
  const response = await fetch(`/videos/${name}.truth.json`);
  if (!response.ok) throw new Error(`Oracle truth unavailable for ${name}`);
  const truth: Truth = await response.json();
  const delay = Number(params.get('delay') ?? '0') / 1000;
  const rate = Number(params.get('errors') ?? '0');
  const video = document.querySelector('video')!;
  let seed = 391;
  let errors = 0;
  const results = truth.games.map(game => game.moves.map((move, index): TrackedMove[] => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const correct = { uci: move.uci, san: move.san, fenAfter: move.fenAfter, videoTime: move.time };
    if (seed / 2**32 >= rate) return [correct];
    const wrong = { uci: 'a1h8', san: '?', fenAfter: game.moves[index - 1]?.fenAfter ?? game.startFen,
      videoTime: move.time };
    switch (errors++ % 3) {
      case 0: return [];
      case 1: return [wrong];
      default: return [correct, { ...wrong, videoTime: move.time + 0.001 }];
    }
  }));
  let lastKey = '';
  let lastTime = -1;
  const publish = () => {
    const time = video.currentTime;
    const games: TrackedGame[] = [];
    let current = null;
    let boardRect = null;
    for (const [index, game] of truth.games.entries()) {
      if (game.startTime + delay > time) break;
      const moves = game.moves.flatMap((move, ply) => move.time + delay <= time ? results[index][ply] : []);
      const id = `oracle-${index}`;
      games.push({ id, startFen: game.startFen, startVideoTime: game.startTime, moves, flipped: game.flipped });
      if (time < (game.endTime ?? truth.duration)) {
        current = { gameId: id, ply: moves.length };
        const { x, y, width, height } =
          (game.boardRects ?? []).findLast(rect => rect.time <= time) ?? game.boardRect;
        boardRect = { x, y, width, height };
      }
    }
    const key = JSON.stringify([current, games.map(game => game.moves.length), boardRect]);
    if (key === lastKey && time - lastTime < 0.5) return;
    lastTime = time;
    lastKey = key;
    emitBenchSnapshot({
      type: 'cbv:vision-snapshot', tabId: 0, videoId: name, state: current ? 'tracking' : 'searching',
      current, games, boardRect, videoTime: time,
      perf: { samplesPerSecond: 0, pageMsPerSample: 0, boardMs: 0, classifyMs: 0, latencyMs: delay * 1000 },
    });
  };
  window.setInterval(publish, 20);
  video.addEventListener('ended', publish);
  publish();
  document.documentElement.setAttribute('data-cbv-oracle-ready', 'true');
}

void main().catch(error => {
  document.documentElement.setAttribute('data-cbv-oracle-error', String(error));
});
