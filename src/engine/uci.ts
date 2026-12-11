export type Bound = 'lowerbound' | 'upperbound';
export interface EngineInfo {
  depth: number;
  multipv: number;
  nps: number;
  score: { type: 'cp' | 'mate'; value: number; bound: Bound | null };
  pv: string[];
}

interface SearchBudget {
  moveTimeMs: number;
  depth?: number;
}

const PANEL_BUDGET = { depth: 22, moveTimeMs: 5000 } satisfies SearchBudget;
export const OVERLAY_BUDGET = { moveTimeMs: 300 } satisfies SearchBudget;

export function searchThreads(cores: number, userLimit: number, background: boolean): number {
  const available = Math.max(1, cores || 1);
  const automatic = background ? Math.min(2, available) : Math.min(4, Math.max(1, Math.floor(available / 2)));
  return Math.min(automatic, userLimit || automatic);
}

export function parseInfo(line: string): EngineInfo | null {
  if (!line.startsWith('info ') || line.startsWith('info string ')) return null;
  const depth = line.match(/\bdepth (\d+)/)?.[1];
  const score = line.match(/\bscore (cp|mate) (-?\d+)(?: (lowerbound|upperbound))?/);
  const pv = line.match(/\bpv ((?:[a-h][1-8][a-h][1-8][qrbn]? ?)+)$/)?.[1];
  if (!depth || !score || !pv) return null;
  return {
    depth: Number(depth),
    multipv: Number(line.match(/\bmultipv (\d+)/)?.[1] ?? 1),
    nps: Number(line.match(/\bnps (\d+)/)?.[1] ?? 0),
    score: { type: score[1] as 'cp' | 'mate', value: Number(score[2]), bound: (score[3] as Bound) ?? null },
    pv: pv.trim().split(' '),
  };
}

// A stopped UCI search can still send info. Its bestmove marks the end of
// the stream, and ordered Worker messages let us start the successor there.
export class UciSearch {
  private desired: string | null = null;
  private running = false;
  private draining = false;

  constructor(
    private readonly send: (command: string) => void,
    private readonly onInfo: (info: EngineInfo) => void,
    private readonly budget: SearchBudget = PANEL_BUDGET,
  ) {}

  setPosition(fen: string | null): void {
    this.desired = fen;
    if (this.running) {
      if (!this.draining) {
        this.draining = true;
        this.send('stop');
      }
    } else {
      this.start();
    }
  }

  receive(line: string): void {
    if (!this.running) return;
    if (line.startsWith('bestmove ')) {
      this.running = false;
      if (this.draining) {
        this.draining = false;
        this.start();
      }
    } else if (!this.draining) {
      const info = parseInfo(line);
      if (info) this.onInfo(info);
    }
  }

  private start(): void {
    if (!this.desired) return;
    this.running = true;
    this.send(`position fen ${this.desired}`);
    const { depth, moveTimeMs } = this.budget;
    this.send(depth === undefined ? `go movetime ${moveTimeMs}` : `go depth ${depth} movetime ${moveTimeMs}`);
  }
}
