import type { TrackedGame } from '../shared/contracts';
import type { PanelSession, PositionNode } from './session';
import { movesAreNumbered, videoRows } from './session';

function moveButton(label: string, className: string, action: () => void): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = className;
  button.textContent = label;
  button.addEventListener('click', action);
  return button;
}

function numberedMove(number: number, side: 'white' | 'black', san: string, numbered: boolean): string {
  if (!numbered) return san;
  return side === 'white' ? `${number}. ${san}` : `${number}…${san}`;
}

export class MovesView {
  private gamesKey = '';
  private movesKey = '';
  private highlighted: HTMLElement | null = null;
  private variationNode: PositionNode | null = null;
  private variationRevision = -1;
  private variationRoots: PositionNode[] = [];

  constructor(
    private readonly video: HTMLElement,
    private readonly games: HTMLSelectElement,
    private readonly list: HTMLElement,
    private readonly variations: HTMLElement,
    private readonly tree: HTMLElement,
    private readonly seek: (gameId: string, ply: number) => void,
    private readonly select: (node: PositionNode) => void,
  ) {}

  update(session: PanelSession): void {
    const trackedGames = session.snapshot?.games ?? [];
    const games = trackedGames.filter(game => !game.parent);
    const key = JSON.stringify(games.map(game => game.id));
    if (key !== this.gamesKey) {
      this.gamesKey = key;
      this.games.replaceChildren(...games.map((game, i) => new Option(`Game ${i + 1}`, game.id)).reverse());
    }
    const game = session.mainGame;
    this.video.hidden = !game;
    if (game) {
      if (this.games.value !== game.id) this.games.value = game.id;
      // Snapshots may revise a move after a seek or a tracker correction.
      const lines = trackedGames.filter(game => game.parent);
      const moveKey = JSON.stringify([game, lines]);
      if (moveKey !== this.movesKey) {
        this.movesKey = moveKey;
        const scroll = this.list.scrollTop;
        this.list.replaceChildren(...this.videoHistory(game, lines));
        this.list.scrollTop = scroll;
        this.highlighted = null;
      }
      const node = session.node;
      const anchor = node?.ply === 0 ? session.game?.parent : undefined;
      const selected = node && !node.parent && !session.exploring
        ? this.list.querySelector<HTMLElement>(
          `[data-game-id="${CSS.escape(anchor?.gameId ?? node.gameId)}"][data-ply="${anchor?.ply ?? node.ply}"]`,
        ) : null;
      if (selected !== this.highlighted) {
        this.highlighted?.removeAttribute('aria-current');
        this.highlighted = selected;
        if (selected) {
          selected.setAttribute('aria-current', 'true');
          this.revealMove(selected);
        }
      }
    }

    const activeVariation = session.exploring ? session.node : null;
    const roots = session.variationRoots;
    if (activeVariation === this.variationNode && session.variationRevision === this.variationRevision &&
        roots.length === this.variationRoots.length && roots.every((root, index) => root === this.variationRoots[index])) return;
    this.variationNode = activeVariation;
    this.variationRevision = session.variationRevision;
    this.variationRoots = roots;
    this.variations.hidden = roots.length === 0;
    this.tree.replaceChildren();
    for (const root of roots) this.branch(root, activeVariation);
  }

  private revealMove(selected: HTMLElement): void {
    const opening = this.list.querySelector('.opening-row');
    if (opening?.contains(selected)) return;
    const viewport = this.list.getBoundingClientRect();
    const top = Math.max(viewport.top + this.list.clientTop, opening?.getBoundingClientRect().bottom ?? 0);
    const bottom = viewport.top + this.list.clientTop + this.list.clientHeight;
    const move = selected.getBoundingClientRect();
    if (move.bottom > bottom) this.list.scrollTop += Math.ceil(move.bottom - bottom);
    else if (move.top < top) this.list.scrollTop -= Math.ceil(top - move.top);
  }

  private videoHistory(main: TrackedGame, lines: TrackedGame[]): HTMLElement[] {
    const numbered = movesAreNumbered(main);
    const branches = new Map<string, TrackedGame[]>();
    for (const line of lines) {
      const { gameId, ply } = line.parent!;
      const key = JSON.stringify([gameId, ply]);
      const siblings = branches.get(key) ?? [];
      siblings.push(line);
      branches.set(key, siblings);
    }

    const appendLines = (container: HTMLElement, gameId: string, ply: number, label: string) => {
      for (const line of branches.get(JSON.stringify([gameId, ply])) ?? []) {
        const element = document.createElement('div');
        element.className = 'video-line';
        const heading = document.createElement('span');
        heading.className = 'video-line-heading';
        heading.textContent = `Line after ${label}`;
        element.append(heading);
        appendLines(element, line.id, 0, label);
        for (const row of videoRows(line)) {
          for (const side of ['white', 'black'] as const) {
            const move = row[side];
            if (!move) continue;
            const notation = numberedMove(row.number, side, move.san, numbered);
            element.append(this.videoMove(notation, line.id, move.ply, move.videoTime));
            appendLines(element, line.id, move.ply, notation);
          }
        }
        container.append(element);
      }
    };

    const start = document.createElement('div');
    start.append(this.videoMove('Start', main.id, 0, main.startVideoTime, ' video-start'));
    appendLines(start, main.id, 0, 'start');
    const rows = videoRows(main).map((row, index) => {
      const element = document.createElement('div');
      element.className = 'move-row';
      const number = document.createElement('span');
      number.className = 'move-number';
      number.textContent = numbered ? `${row.number}.` : '';
      element.append(number);
      for (const side of ['white', 'black'] as const) {
        const move = row[side];
        if (!move) continue;
        const button = this.videoMove(move.san, main.id, move.ply, move.videoTime);
        button.dataset.side = side;
        element.append(button);
        appendLines(element, main.id, move.ply, numberedMove(row.number, side, move.san, numbered));
      }
      if (index === 0 && !element.querySelector('.video-line')) element.classList.add('opening-row');
      return element;
    });
    return [start, ...rows];
  }

  private videoMove(san: string, gameId: string, ply: number, time: number, extraClass = ''): HTMLButtonElement {
    const button = moveButton(san, 'video-move' + extraClass, () => this.seek(gameId, ply));
    button.dataset.gameId = gameId;
    button.dataset.ply = String(ply);
    const seconds = Math.floor(time);
    const timestamp = document.createElement('time');
    timestamp.textContent = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
    timestamp.dateTime = `PT${seconds}S`;
    button.setAttribute('aria-label', san);
    button.title = `Seek to ${timestamp.textContent}`;
    button.setAttribute('aria-description', button.title);
    button.append(timestamp);
    return button;
  }

  private branch(root: PositionNode, current: PositionNode | null): void {
    const rows: { end: PositionNode; prefix: PositionNode[] }[] = [{ end: root, prefix: [] }];
    for (const row of rows) {
      const path = [...row.prefix];
      let next: PositionNode | undefined = row.end;
      while (next) {
        const node: PositionNode = next;
        path.push(node);
        const continuation = node.continuation ?? node.children[0];
        for (const sibling of node.children) {
          if (sibling !== continuation) rows.push({ end: sibling, prefix: [...path] });
        }
        next = continuation;
      }
      const element = document.createElement('div');
      element.className = 'variation-path';
      for (const node of path) {
        const label = node.parent ? node.san! : node.ply === 0 ? 'Start' : `After ${node.san}`;
        const button = moveButton(label, `variation-move${node.parent ? '' : ' root'}`, () => this.select(node));
        if (node === current) button.setAttribute('aria-current', 'true');
        element.append(button);
      }
      this.tree.append(element);
    }
  }
}
