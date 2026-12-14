import type { EngineInfo } from '../engine/uci';
import type { LinePreview } from '../shared/contracts';
import { whiteScore, whiteShare } from '../shared/evaluation';
import type { sanLine } from './chess';

export interface RenderedLine {
  info: EngineInfo;
  moves: ReturnType<typeof sanLine>;
}

function node(id: string): HTMLElement {
  return document.getElementById(id)!;
}

function formatScore(info: EngineInfo, blackTurn: boolean): string {
  const value = whiteScore(info, blackTurn);
  const bound = info.score.bound;
  const prefix = bound ? ((bound === 'lowerbound') !== blackTurn ? '≥' : '≤') : '';
  const sign = value < 0 ? '−' : '';
  if (info.score.type === 'mate') return prefix + sign + 'M' + Math.abs(value);
  return prefix + (value > 0 ? '+' : sign) + (Math.abs(value) / 100).toFixed(2);
}

export class EngineView {
  private readonly container = node('lines');
  private readonly note = node('engine-note');
  private readonly stats = node('engine-stats');
  private readonly evaluation = node('evaluation');
  private readonly bar = node('eval-bar');
  private readonly fill = node('eval-white');
  private readonly rows = new Map<number, {
    button: HTMLButtonElement; score: HTMLElement; moves: HTMLElement; preview?: LinePreview;
  }>();
  private terminal = false;
  private pointerRank?: number;
  private focusRank?: number;
  private previewKey = '';

  constructor(private readonly preview: (line?: LinePreview) => void, play: (uci: string) => void) {
    const rank = (target: EventTarget | null) => target instanceof Element
      ? Number(target.closest<HTMLButtonElement>('button[data-rank]')?.dataset.rank) || undefined
      : undefined;
    this.container.addEventListener('pointerover', event => { this.pointerRank = rank(event.target); this.updatePreview(); });
    this.container.addEventListener('pointerout', event => { this.pointerRank = rank(event.relatedTarget); this.updatePreview(); });
    // Chrome can skip pointerout when the pointer jumps from a line to another control; the next pointerover still arrives.
    document.addEventListener('pointerover', event => {
      if (this.container.contains(event.target as Node)) return;
      this.pointerRank = undefined;
      this.updatePreview();
    });
    this.container.addEventListener('focusin', event => { this.focusRank = rank(event.target); this.updatePreview(); });
    this.container.addEventListener('focusout', event => { this.focusRank = rank(event.relatedTarget); this.updatePreview(); });
    this.container.addEventListener('click', event => {
      const row = rank(event.target);
      const uci = row ? this.rows.get(row)?.preview?.moves[0] : undefined;
      if (uci) play(uci);
    });
  }

  orient(flipped: boolean): void {
    this.bar.toggleAttribute('data-flipped', flipped);
  }

  showBar(visible: boolean): void {
    this.bar.toggleAttribute('data-hide-fill', !visible);
  }

  reset(note: string, terminal?: { text: string; whitePercent: number }, keepEvaluation = false): void {
    this.terminal = Boolean(terminal);
    this.pointerRank = this.focusRank = undefined;
    this.rows.clear();
    this.updatePreview();
    this.container.replaceChildren();
    this.stats.textContent = '';
    this.note.textContent = note;
    this.note.hidden = false;
    const score = this.evaluation.textContent;
    if (keepEvaluation && !terminal && score && score !== '—') {
      this.evaluation.toggleAttribute('data-pending', true);
      this.bar.toggleAttribute('data-pending', true);
      this.evaluation.setAttribute('aria-label', 'Previous white evaluation');
      this.bar.setAttribute('aria-label', `Previous white evaluation ${score}. Updating`);
    } else {
      this.setEval(terminal?.text ?? '—', (terminal?.whitePercent ?? 50) / 100);
    }
  }

  setNote(text: string): void {
    if (!this.terminal && !this.rows.size && this.note.textContent !== 'Position unavailable') {
      this.note.textContent = text;
    }
  }

  update(lines: RenderedLine[], blackTurn: boolean): void {
    const first = lines[0];
    if (!first) return;
    this.note.hidden = true;
    this.setEval(formatScore(first.info, blackTurn), whiteShare(first.info, blackTurn));
    this.stats.textContent = `Depth ${first.info.depth}`;
    const ranks = new Set(lines.map(({ info }) => info.multipv));
    for (const [rank, row] of this.rows) {
      if (ranks.has(rank)) continue;
      row.button.remove();
      this.rows.delete(rank);
    }
    for (const { info, moves } of lines) {
      const rank = info.multipv;
      let row = this.rows.get(rank);
      if (!row) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'pv';
        button.dataset.rank = String(rank);
        const score = document.createElement('span');
        score.className = 'pv-score';
        const moveList = document.createElement('span');
        moveList.className = 'pv-moves';
        button.append(score, moveList);
        const next = [...this.rows].find(([existing]) => existing > rank)?.[1].button;
        this.container.insertBefore(button, next ?? null);
        row = { score, moves: moveList, button };
        this.rows.set(rank, row);
      }
      const text = moves.map(move => move.label).join(' ');
      row.score.textContent = formatScore(info, blackTurn);
      row.moves.textContent = row.button.title = text;
      row.button.setAttribute('aria-label', `Engine line ${rank}: ${row.score.textContent}, ${text}`);
      row.button.disabled = moves.length === 0;
      row.preview = moves.length ? { rank, moves: moves.slice(0, 3).map(move => move.uci) } : undefined;
    }
    this.updatePreview();
  }

  private updatePreview(): void {
    const line = this.rows.get(this.pointerRank ?? this.focusRank ?? 0)?.preview;
    const key = JSON.stringify(line) ?? '';
    if (key === this.previewKey) return;
    this.previewKey = key;
    this.preview(line);
  }

  private setEval(text: string, share: number): void {
    this.evaluation.removeAttribute('data-pending');
    this.bar.removeAttribute('data-pending');
    this.evaluation.setAttribute('aria-label', 'White evaluation');
    this.evaluation.textContent = text;
    this.bar.setAttribute('aria-label', text === '—' ? 'Evaluation pending' : `White evaluation ${text}`);
    this.bar.toggleAttribute('data-black-ahead', share < .5);
    this.fill.style.setProperty('--white-share', String(share));
  }
}
