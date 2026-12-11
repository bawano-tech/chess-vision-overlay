import type { EngineResult, EngineTarget, LinePreview, PanelEngineMessage } from '../shared/contracts';

type PanelResult = EngineResult & { fen: string };

export class EngineClient {
  private port?: chrome.runtime.Port;
  private target: EngineTarget | null = null;
  private targetKey = '';
  private previewKey = '';
  private currentPreview?: Extract<PanelEngineMessage, { type: 'cbv:line-preview' }>;
  private closing = false;

  constructor(private readonly receive: (result: PanelResult) => void) {
    this.connect();
    window.addEventListener('pagehide', () => {
      this.closing = true;
      this.port?.disconnect();
      this.port = undefined;
    });
  }

  analyse(target: EngineTarget | null): void {
    const key = JSON.stringify(target);
    if (key === this.targetKey) return;
    this.targetKey = key;
    this.target = target;
    if (this.currentPreview?.fen !== target?.fen) {
      this.currentPreview = undefined;
      this.previewKey = '';
    }
    this.send({ type: 'cbv:engine-target', target });
    if (this.currentPreview) this.send(this.currentPreview);
  }

  preview(fen: string, preview?: LinePreview): void {
    const key = JSON.stringify(preview);
    if ((key ?? '') === this.previewKey) return;
    this.previewKey = key ?? '';
    const message = { type: 'cbv:line-preview', fen, preview } as const;
    this.currentPreview = preview ? message : undefined;
    this.send(message);
  }

  private send(message: PanelEngineMessage): void {
    try {
      this.port?.postMessage(message);
    } catch {
      // The disconnect listener will reconnect and restore the current target.
    }
  }

  private connect(): void {
    if (this.closing) return;
    const port = chrome.runtime.connect({ name: 'cbv:panel-engine' });
    this.port = port;
    port.onMessage.addListener((message: PanelResult) => {
      if (message.fen === this.target?.fen) this.receive(message);
    });
    port.onDisconnect.addListener(() => {
      this.port = undefined;
      window.setTimeout(() => this.connect(), 250);
    });
    if (this.target) this.send({ type: 'cbv:engine-target', target: this.target });
    if (this.currentPreview) this.send(this.currentPreview);
  }
}
