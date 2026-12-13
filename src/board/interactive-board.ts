import { Chessground } from 'chessground';
import type { Api } from 'chessground/api';
import type { DrawBrushes, DrawShape } from 'chessground/draw';
import type { Color, Key } from 'chessground/types';
import { chessgroundDests } from 'chessops/compat';
import 'chessground/assets/chessground.base.css';
import 'chessground/assets/chessground.cburnett.css';
import './pieces.css';
import type { LinePreview } from '../shared/contracts';
import { readPosition } from '../panel/chess';

const engineBrushes = [13, 9, 7].map((lineWidth, index) => {
  const rank = index + 1;
  return { key: `p${rank}`, color: `var(--arrow-${rank})`,
    opacity: Number(getComputedStyle(document.documentElement).getPropertyValue(`--arrow-opacity-${rank}`)), lineWidth };
});

function arrow(uci: string, brush: string): DrawShape {
  return { orig: uci.slice(0, 2) as Key, dest: uci.slice(2, 4) as Key, brush };
}

export class InteractiveBoard {
  private readonly ground: Api;
  private fen = '';
  private lastMove?: string;
  private position: ReturnType<typeof readPosition>;
  private engineShapes: DrawShape[] = [];
  private preview?: LinePreview;
  private previewShapes: DrawShape[] = [];
  private promotion: string | null = null;

  constructor(
    private readonly host: HTMLElement,
    private readonly picker: HTMLElement,
    dimensions: HTMLElement,
    onExplore: () => void,
    private readonly onMove: (uci: string) => void,
  ) {
    this.ground = Chessground(host, {
      fen: '8/8/8/8/8/8/8/8',
      addDimensionsCssVarsTo: dimensions,
      coordinates: true,
      disableContextMenu: true,
      animation: { duration: 160, enabled: !matchMedia('(prefers-reduced-motion: reduce)').matches },
      movable: { free: false, events: { after: (from, to) => this.move(from, to) } },
      premovable: { enabled: false },
      drawable: { enabled: true, defaultSnapToValidMove: false, eraseOnClick: false },
    });
    const brushes: DrawBrushes = this.ground.state.drawable.brushes;
    engineBrushes.forEach(brush => { brushes[brush.key] = brush; });

    // Layout changes can move the board without resizing it.
    // Refresh Chessground's cached bounds before it handles the gesture.
    host.addEventListener('pointerdown', event => {
      const { dom, movable } = this.ground.state;
      dom.bounds.clear();
      if (!event.isPrimary || event.button !== 0 || event.shiftKey) return;
      const square = this.ground.getKeyAtDomPos([event.clientX, event.clientY]);
      if (square && movable.dests?.has(square)) onExplore();
    }, true);

    // Chessground processes the drag threshold and drawing destination on
    // animation frames. A quick mouse release can reach the board first.
    document.addEventListener('mouseup', event => {
      const { drawable, draggable } = this.ground.state;
      const drag = draggable.current;
      if (drag && !drag.started &&
          Math.hypot(event.clientX - drag.origPos[0], event.clientY - drag.origPos[1]) >= draggable.distance) {
        drag.started = true;
      }
      const drawing = drawable.current;
      if (!drawing) return;
      const square = this.ground.getKeyAtDomPos([event.clientX, event.clientY]);
      drawing.mouseSq = square;
      drawing.dest = square === drawing.orig ? undefined : square;
    }, true);

    picker.addEventListener('click', event => {
      const button = (event.target as HTMLElement).closest<HTMLButtonElement>('button[data-role]');
      if (!button || !this.promotion) return;
      const move = this.promotion + button.dataset.role;
      this.closePromotion();
      this.onMove(move);
    });
  }

  update(fen: string, uci?: string): void {
    this.closePromotion(false);
    this.fen = fen;
    this.lastMove = uci;
    this.position = fen ? readPosition(fen) : undefined;
    this.ground.selectSquare(null);
    this.ground.set({
      fen: fen || '8/8/8/8/8/8/8/8',
      drawable: { shapes: this.ground.state.drawable.shapes },
      lastMove: uci ? [uci.slice(0, 2) as Key, uci.slice(2, 4) as Key] : [],
      turnColor: this.position?.turn ?? 'white',
      check: this.position?.isCheck() ?? false,
      movable: { color: this.position?.turn, dests: this.position ? chessgroundDests(this.position) : new Map() },
    });
  }

  orient(flipped: boolean): void {
    const color: Color = flipped ? 'black' : 'white';
    if (color !== this.ground.state.orientation) this.ground.set({ orientation: color });
  }

  clearDrawings(): void {
    this.ground.setShapes([]);
  }

  setEngineMoves(moves: { uci: string; rank: number }[]): void {
    this.engineShapes = moves.map(({ uci, rank }) => arrow(uci, `p${rank}`)).reverse();
    this.draw();
  }

  previewLine(line?: LinePreview): void {
    if (line === this.preview) return;
    this.preview = line;
    this.previewShapes = line?.moves.map((uci, index) => ({
      ...arrow(uci, `p${line.rank}`),
      label: { text: String(index + 1), fill: 'var(--preview-label)' },
    })) ?? [];
    this.draw();
  }

  cancelInteraction(): void {
    this.cancelPromotion();
    this.ground.cancelMove();
  }

  cancelPromotion(): boolean {
    if (!this.promotion) return false;
    this.closePromotion();
    this.update(this.fen, this.lastMove);
    return true;
  }

  private draw(): void {
    this.ground.setAutoShapes(this.previewShapes.length ? this.previewShapes : this.engineShapes);
  }

  private closePromotion(restoreFocus = true): void {
    if (!this.promotion) return;
    this.promotion = null;
    this.picker.hidden = true;
    if (restoreFocus) this.host.focus({ preventScroll: true });
  }

  private move(from: Key, to: Key): void {
    const uci = from + to;
    const pawn = this.ground.state.pieces.get(to);
    if (pawn?.role === 'pawn' && (to[1] === '8' || to[1] === '1')) {
      this.update(this.fen, this.lastMove);
      this.ground.stop();
      this.promotion = uci;
      this.picker.hidden = false;
      this.picker.querySelector('button')?.focus();
      return;
    }
    this.onMove(uci);
  }
}
