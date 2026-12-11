import type { PanelSession, PositionNode } from './session';
import { videoRows } from './session';

function moveButton(label: string, className: string, action: () => void): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = className;
  button.textContent = label;
  button.addEventListener('click', action);
  return button;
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
    const games = session.snapshot?.games ?? [];
    const key = JSON.stringify(games.map(game => game.id));
    if (key !== this.gamesKey) {
      this.gamesKey = key;
      this.games.replaceChildren(...games.map((game, i) => new Option(`Game ${i + 1}`, game.id)).reverse());
    }
    const game = session.game;
    this.video.hidden = !game;
    if (game) {
      if (this.games.value !== game.id) this.games.value = game.id;
      // Snapshots may revise a move after a seek or a tracker correction.
      const moveKey = JSON.stringify([game.id, game.startFen, game.startVideoTime, game.moves]);
      if (moveKey !== this.movesKey) {
        this.movesKey = moveKey;
        const start = this.videoMove('Start', game.id, 0, game.startVideoTime, ' video-start');
        const rows = videoRows(game).map(row => {
          const element = document.createElement('div');
          element.className = 'move-row';
          const number = document.createElement('span');
          number.className = 'move-number';
          number.textContent = `${row.number}.`;
          element.append(number);
          for (const move of [row.white, row.black]) {
            element.append(move ? this.videoMove(move.san, game.id, move.ply, move.videoTime)
              : document.createElement('span'));
          }
          return element;
        });
        const scroll = this.list.scrollTop;
        this.list.replaceChildren(start, ...rows);
        this.list.scrollTop = scroll;
        this.highlighted = null;
      }
      const node = session.node;
      const selected = node && !node.parent && !session.exploring
        ? this.list.querySelector<HTMLElement>(`[data-ply="${node.ply}"]`) : null;
      if (selected !== this.highlighted) {
        this.highlighted?.removeAttribute('aria-current');
        this.highlighted = selected;
        if (selected) {
          selected.setAttribute('aria-current', 'true');
          if (selected.offsetTop + selected.offsetHeight > this.list.scrollTop + this.list.clientHeight) {
            this.list.scrollTop = selected.offsetTop + selected.offsetHeight - this.list.clientHeight + 4;
          } else if (selected.offsetTop < this.list.scrollTop) {
            this.list.scrollTop = selected.offsetTop - 4;
          }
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

  private videoMove(san: string, gameId: string, ply: number, time: number, extraClass = ''): HTMLButtonElement {
    const button = moveButton(san, 'video-move' + extraClass, () => this.seek(gameId, ply));
    button.dataset.ply = String(ply);
    const seconds = Math.floor(time);
    button.title = `Seek to ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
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
