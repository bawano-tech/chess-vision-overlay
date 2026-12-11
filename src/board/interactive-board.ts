import { Chessground } from 'chessground';
import type { Api } from 'chessground/api';
import type { DrawBrushes, DrawShape } from 'chessground/draw';
import type { Color, Key } from 'chessground/types';
import { chessgroundDests } from 'chessops/compat';
import 'chessground/assets/chessground.base.css';
import 'chessground/assets/chessground.cburnett.css';
import './pieces.css';
import { readPosition } from '../panel/chess';

const engineBrushes = [
  { key: 'p1', color: '#146449', opacity: .94, lineWidth: 13 },
  { key: 'p2', color: '#246b9a', opacity: .78, lineWidth: 9 },
  { key: 'p3', color: '#473b84', opacity: .72, lineWidth: 7 },
];
const previewBrush = { key: 'preview', color: '#aa5014', opacity: .75, lineWidth: 12 };

function arrow(uci: string, brush: string): DrawShape {
  return { orig: uci.slice(0, 2) as Key, dest: uci.slice(2, 4) as Key, brush };
}

export class InteractiveBoard {
  private readonly ground: Api;
  private fen = '';
  private lastMove?: string;
  private position: ReturnType<typeof readPosition>;
  private engineShapes: DrawShape[] = [];
  private preview: DrawShape | null = null;
  private promotion: string | null = null;

  constructor(
    private readonly host: HTMLElement,
    private readonly picker: HTMLElement,
    private readonly onMove: (uci: string) => void,
  ) {
    this.ground = Chessground(host, {
      fen: '8/8/8/8/8/8/8/8',
      coordinates: true,
      disableContextMenu: true,
      animation: { duration: 160, enabled: !matchMedia('(prefers-reduced-motion: reduce)').matches },
      movable: { free: false, events: { after: (from, to) => this.move(from, to) } },
      premovable: { enabled: false },
      drawable: { enabled: true, defaultSnapToValidMove: false, eraseOnClick: false },
    });
    const brushes: DrawBrushes = this.ground.state.drawable.brushes;
    engineBrushes.forEach(brush => { brushes[brush.key] = brush; });
    brushes[previewBrush.key] = previewBrush;

    // Chessground updates a drawing on animation frames. Resolve the release
    // square as well so clicks and short drags ending between frames commit.
    document.addEventListener('mouseup', event => {
      const current = this.ground.state.drawable.current;
      if (!current) return;
      const square = this.ground.getKeyAtDomPos([event.clientX, event.clientY]);
      current.mouseSq = square;
      current.dest = square === current.orig ? undefined : square;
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

  previewMove(uci?: string): void {
    this.preview = uci ? arrow(uci, 'preview') : null;
    this.draw();
  }

  cancelPromotion(): boolean {
    if (!this.promotion) return false;
    this.closePromotion();
    this.update(this.fen, this.lastMove);
    return true;
  }

  private draw(): void {
    this.ground.setAutoShapes(this.preview ? [...this.engineShapes, this.preview] : this.engineShapes);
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
