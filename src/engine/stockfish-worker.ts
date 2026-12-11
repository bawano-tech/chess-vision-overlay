import { UciSearch, type EngineInfo } from './uci';

interface EngineOptions { threads: number; hash: number; lines: number; moveTimeMs?: number }
export interface EngineStatus {
  version: string;
  threads: number;
  build: 'threaded' | 'single';
  isolated: boolean;
  state: 'starting' | 'ready' | 'unavailable';
}

const builds = {
  threaded: 'stockfish-17.1-lite-51f59da.js',
  single: 'stockfish-17.1-lite-single-03e3232.js',
};
const UPDATE_INTERVAL_MS = 100;

export function recommendedThreads(): number {
  return Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 1) - 1));
}

export class StockfishEngine {
  private worker: Worker | null = null;
  private search: UciSearch | null = null;
  private startupTimer = 0;
  private updateTimer = 0;
  private lastUpdate = -Infinity;
  private requestedAt = 0;
  private firstInfo = false;
  private lines = new Map<number, EngineInfo>();
  private fen: string | null = null;
  private ready = false;

  constructor(
    private readonly options: EngineOptions,
    private readonly onStatus: (status: EngineStatus) => void,
    private readonly onUpdate: (lines: EngineInfo[]) => void,
    private readonly onFirstInfo: (ms: number) => void,
    private readonly onSearchStarted: (ms: number) => void,
  ) {}

  warmup(): void {
    if (!this.worker) this.start(self.crossOriginIsolated && typeof SharedArrayBuffer !== 'undefined');
  }

  setPosition(fen: string | null): void {
    if (fen === this.fen) return;
    this.fen = fen;
    this.requestedAt = performance.now();
    this.firstInfo = false;
    this.clearUpdate();
    if (this.ready) this.search?.setPosition(fen);
    else if (fen) this.warmup();
  }

  destroy(): void {
    this.releaseWorker();
    this.clearUpdate();
  }

  private clearUpdate(): void {
    window.clearTimeout(this.updateTimer);
    this.updateTimer = 0;
    this.lastUpdate = -Infinity;
    this.lines.clear();
  }

  private releaseWorker(): void {
    window.clearTimeout(this.startupTimer);
    this.worker?.terminate();
    this.worker = null;
    this.search = null;
    this.ready = false;
  }

  private start(threaded: boolean): void {
    const threads = threaded ? Math.min(this.options.threads || recommendedThreads(), recommendedThreads()) : 1;
    const isolated = self.crossOriginIsolated;
    let version = 'Stockfish';
    const status = (state: EngineStatus['state']) => this.onStatus({ version, threads, build: threaded ? 'threaded' : 'single', isolated, state });
    const fail = () => {
      this.releaseWorker();
      this.clearUpdate();
      if (threaded) this.start(false);
      else status('unavailable');
    };
    status('starting');
    let worker: Worker;
    try {
      worker = new Worker(chrome.runtime.getURL(`engine/${builds[threaded ? 'threaded' : 'single']}`));
    } catch {
      fail();
      return;
    }
    this.worker = worker;
    const send = (command: string) => worker.postMessage(command);
    this.search = new UciSearch(command => {
      send(command);
      if (command.startsWith('go ')) this.onSearchStarted(performance.now() - this.requestedAt);
    }, info => this.acceptInfo(info), this.options.moveTimeMs);
    this.startupTimer = window.setTimeout(fail, 8000);
    worker.addEventListener('error', () => {
      if (worker === this.worker) fail();
    });
    worker.addEventListener('message', (event: MessageEvent<string>) => {
      if (worker !== this.worker) return;
      for (const raw of String(event.data).split('\n')) {
        const line = raw.trim();
        if (line.startsWith('id name ')) version = line.slice(8);
        else if (line === 'uciok') {
          if (threaded) send(`setoption name Threads value ${threads}`);
          send(`setoption name Hash value ${this.options.hash}`);
          send(`setoption name MultiPV value ${this.options.lines}`);
          send('isready');
        } else if (line === 'readyok') {
          window.clearTimeout(this.startupTimer);
          this.ready = true;
          status('ready');
          this.search?.setPosition(this.fen);
        } else {
          this.search?.receive(line);
        }
      }
    });
    send('uci');
  }

  private acceptInfo(info: EngineInfo): void {
    if (!this.firstInfo) {
      this.firstInfo = true;
      this.onFirstInfo(performance.now() - this.requestedAt);
    }
    this.lines.set(info.multipv, info);
    if (this.updateTimer) return;
    this.updateTimer = window.setTimeout(() => {
      this.updateTimer = 0;
      this.lastUpdate = performance.now();
      this.onUpdate([...this.lines.values()].sort((a, b) => a.multipv - b.multipv));
    }, Math.max(0, UPDATE_INTERVAL_MS - (performance.now() - this.lastUpdate)));
  }
}
