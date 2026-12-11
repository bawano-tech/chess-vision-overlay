import type { EngineInfo } from '../engine/uci';
import { sanLine } from './chess';

export interface RenderedLine {
  info: EngineInfo;
  moves: ReturnType<typeof sanLine>;
}

function node<T extends HTMLElement = HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

function whiteScore(info: EngineInfo, blackTurn: boolean): number {
  return blackTurn ? -info.score.value : info.score.value;
}

function formatScore(info: EngineInfo, blackTurn: boolean): string {
  const value = whiteScore(info, blackTurn);
  const bound = info.score.bound;
  const prefix = bound ? ((bound === 'lowerbound') !== blackTurn ? '≥' : '≤') : '';
  if (info.score.type === 'mate') return prefix + (value < 0 ? '-M' : 'M') + Math.abs(value);
  return prefix + (value > 0 ? '+' : '') + (value / 100).toFixed(2);
}

const compactNumber = new Intl.NumberFormat(undefined, { notation: 'compact' });

export class EngineView {
  private readonly container = node('lines');
  private readonly note = node('engine-note');
  private readonly stats = node('engine-stats');
  private readonly evaluation = node('evaluation');
  private readonly best = node('best-line');
  private readonly bar = node('eval-bar');
  private readonly fill = node('eval-white');
  private readonly rows = new Map<number, { score: HTMLElement; moves: HTMLElement; signature: string }>();
  private terminal: { text: string; whitePercent: number } | null = null;

  constructor(
    private readonly preview: (uci?: string) => void,
    play: (moves: string[]) => void,
  ) {
    const button = (target: EventTarget | null) => target instanceof Element
      ? target.closest<HTMLButtonElement>('button[data-uci]')
      : null;
    this.container.addEventListener('pointerover', event => this.preview(button(event.target)?.dataset.uci));
    this.container.addEventListener('pointerout', event => this.preview(button(event.relatedTarget)?.dataset.uci));
    this.container.addEventListener('focusin', event => this.preview(button(event.target)?.dataset.uci));
    this.container.addEventListener('focusout', event => this.preview(button(event.relatedTarget)?.dataset.uci));
    this.container.addEventListener('click', event => {
      const moves = button(event.target)?.dataset.path;
      if (moves) play(moves.split(' '));
    });
  }

  reset(note: string, terminal: typeof this.terminal = null): void {
    this.terminal = terminal;
    this.preview();
    this.rows.clear();
    this.container.replaceChildren();
    this.stats.textContent = '';
    this.note.textContent = note;
    this.note.hidden = false;
    this.best.textContent = this.best.title = '';
    this.setEval(terminal?.text ?? '—', terminal?.whitePercent ?? 50);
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
    const value = whiteScore(first.info, blackTurn);
    const percent = first.info.score.type === 'mate'
      ? (value > 0 ? 100 : 0)
      : 100 / (1 + Math.exp(-value / 230));
    this.setEval(formatScore(first.info, blackTurn), percent);
    this.best.textContent = this.best.title = first.moves.slice(0, 5).map(move => move.label).join(' ');
    this.stats.textContent = `Depth ${first.info.depth} · ${compactNumber.format(first.info.nps)} nps`;
    for (const { info, moves } of lines) {
      let row = this.rows.get(info.multipv);
      if (!row) {
        const element = document.createElement('div');
        element.className = 'pv';
        const score = document.createElement('span');
        score.className = 'pv-score';
        const moveList = document.createElement('div');
        moveList.className = 'pv-moves';
        moveList.setAttribute('aria-label', `Engine line ${info.multipv}`);
        element.append(score, moveList);
        const insertBefore = [...this.rows].find(([rank]) => rank > info.multipv)?.[1].score.parentElement;
        this.container.insertBefore(element, insertBefore ?? null);
        row = { score, moves: moveList, signature: '' };
        this.rows.set(info.multipv, row);
      }
      row.score.textContent = formatScore(info, blackTurn);
      const signature = moves.map(move => move.uci).join(' ');
      if (signature === row.signature) continue;
      row.signature = signature;
      let path = '';
      moves.forEach((move, index) => {
        path += (index ? ' ' : '') + move.uci;
        let button = row.moves.children[index] as HTMLButtonElement | undefined;
        if (!button) {
          button = document.createElement('button');
          button.type = 'button';
          row.moves.append(button);
        }
        button.textContent = move.label;
        button.dataset.uci = move.uci;
        button.dataset.path = path;
        if (button === document.activeElement || button.matches(':hover')) this.preview(move.uci);
      });
      while (row.moves.children.length > moves.length) {
        const extra = row.moves.lastElementChild!;
        if (extra === document.activeElement || extra.matches(':hover')) this.preview();
        extra.remove();
      }
    }
  }

  private setEval(text: string, whitePercent: number): void {
    this.evaluation.textContent = text;
    this.bar.setAttribute('aria-label', text === '—' ? 'Evaluation pending' : `White evaluation ${text}`);
    this.fill.style.setProperty('--white-share', String(whitePercent / 100));
  }
}
