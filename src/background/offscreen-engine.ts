import type { EngineJob } from '../shared/contracts';

interface OffscreenApi {
  exists(): Promise<boolean>;
  create(): Promise<void>;
  close(): Promise<void>;
  send(jobs: EngineJob[]): Promise<void>;
  idle(enabled: boolean): Promise<void>;
}

export class OffscreenEngine {
  private queue = Promise.resolve();
  private idle = false;
  private signature: string | undefined;

  constructor(private readonly api: OffscreenApi) {}

  update(jobs: EngineJob[], active: boolean): Promise<void> {
    return this.enqueue(async () => {
      const idle = !active;
      const signature = JSON.stringify(jobs);
      if (signature === this.signature && idle === this.idle) return;
      const open = await this.api.exists();
      const hasSearch = jobs.some(job => job.fen !== null);
      if (hasSearch && !open) await this.api.create();
      if (open || hasSearch) await this.api.send(jobs);
      if (open || !idle) await this.api.idle(idle);
      this.signature = signature;
      this.idle = idle;
    });
  }

  closeIfIdle(): Promise<void> {
    return this.enqueue(async () => {
      if (this.idle && await this.api.exists()) {
        await this.api.close();
        this.signature = undefined;
      }
    });
  }

  private enqueue(operation: () => Promise<void>): Promise<void> {
    const next = this.queue.then(operation);
    this.queue = next.catch(() => undefined);
    return next;
  }
}
