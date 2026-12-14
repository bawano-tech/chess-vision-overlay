import type { TrackedGame, TrackedMove, VideoCommand, VisionSnapshot } from '../shared/contracts';
import { playUci, readPosition } from './chess';

export interface PositionNode {
  gameId: string;
  ply: number;
  fen: string;
  san?: string;
  uci?: string;
  parent?: PositionNode;
  children: PositionNode[];
  continuation?: PositionNode;
}

interface VideoMove extends TrackedMove { ply: number }
interface MoveRow { number: number; white?: VideoMove; black?: VideoMove }

const STANDARD_PLACEMENT = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR';

/**
 * The camera reads a board, not a scoresheet: a game first seen mid-way arrives with move counter 1.
 * Its real move numbers are known only from the standard start or a counter above 1.
 */
export function movesAreNumbered(game: Pick<TrackedGame, 'startFen'>): boolean {
  const [placement, , , , , fullmove] = game.startFen.split(' ');
  return placement === STANDARD_PLACEMENT || Number(fullmove || 1) > 1;
}

export function videoRows(game: TrackedGame): MoveRow[] {
  const [, turn, , , , fullmove] = game.startFen.split(' ');
  const start = (Number(fullmove || 1) - 1) * 2 + Number(turn === 'b');
  const rows: MoveRow[] = [];
  game.moves.forEach((move, index) => {
    const ply = start + index;
    const number = Math.floor(ply / 2) + 1;
    let row = rows.at(-1);
    if (!row || row.number !== number) {
      row = { number };
      rows.push(row);
    }
    row[ply % 2 ? 'black' : 'white'] = { ...move, ply: index + 1 };
  });
  return rows;
}

export class PanelSession {
  snapshot: VisionSnapshot | null = null;
  exploring = false;
  node: PositionNode | null = null;
  variationRevision = 0;
  private selectedGame: string | null = null;
  private roots = new Map<string, PositionNode>();
  private pendingSeek: { gameId: string; ply: number; until: number } | null = null;

  get game(): TrackedGame | undefined {
    return this.snapshot?.games.find(game => game.id === this.selectedGame);
  }

  /** False while the shown game began mid-way, so no move number on screen would be true. */
  get movesNumbered(): boolean {
    const main = this.mainGame;
    return !main || movesAreNumbered(main);
  }

  get turnIsProvisional(): boolean {
    return this.node?.ply === 0 && this.game?.startTurnKnown === false;
  }

  get mainGame(): TrackedGame | undefined {
    let game = this.game;
    const visited = new Set<string>();
    while (game?.parent) {
      if (visited.has(game.id)) return undefined;
      visited.add(game.id);
      const { gameId } = game.parent;
      game = this.snapshot?.games.find(candidate => candidate.id === gameId);
    }
    return game;
  }

  get variationRoot(): PositionNode | null {
    let root = this.node;
    while (root?.parent) root = root.parent;
    return root;
  }

  get variationRoots(): PositionNode[] {
    const pinnedRoot = this.exploring ? this.variationRoot : null;
    const game = this.game;
    return [...this.roots.values()].filter(node => {
      if (node.gameId !== this.selectedGame || !node.children.length) return false;
      const videoFen = node.ply === 0 ? game?.startFen : game?.moves[node.ply - 1]?.fenAfter;
      return node === pinnedRoot || videoFen === node.fen;
    });
  }

  receive(snapshot: VisionSnapshot): void {
    if (this.snapshot && (this.snapshot.tabId !== snapshot.tabId || this.snapshot.videoId !== snapshot.videoId)) {
      this.reset();
    }
    this.snapshot = snapshot;
    if (this.pendingSeek) {
      const { gameId, ply, until } = this.pendingSeek;
      const landed = snapshot.current?.gameId === gameId && snapshot.current.ply === ply;
      if (!landed && Date.now() < until) return;
      this.pendingSeek = null;
    }
    if (!this.exploring) this.follow();
  }

  reset(): void {
    this.snapshot = null;
    this.node = null;
    this.selectedGame = null;
    this.exploring = false;
    this.pendingSeek = null;
    this.roots.clear();
    this.variationRevision++;
  }

  backToVideo(): void {
    this.exploring = false;
    this.pendingSeek = null;
    this.follow();
  }

  seek(gameId: string, ply: number, send: (command: VideoCommand) => void): void {
    const game = this.snapshot?.games.find(candidate => candidate.id === gameId);
    if (!game || !this.snapshot || !this.showVideoPosition(gameId, ply)) return;
    this.exploring = false;
    this.pendingSeek = { gameId, ply, until: Date.now() + 2500 };
    send({
      type: 'cbv:seek', tabId: this.snapshot.tabId,
      videoTime: ply === 0 ? game.startVideoTime : game.moves[ply - 1].videoTime,
    });
  }

  selectGame(gameId: string): void {
    const game = this.snapshot?.games.find(candidate => candidate.id === gameId);
    if (game && this.showVideoPosition(gameId, game.moves.length)) {
      this.pendingSeek = null;
      this.exploring = true;
    }
  }

  play(moves: string[]): void {
    let parent = this.node;
    if (!parent || moves.length === 0) return;
    const position = readPosition(parent.fen);
    if (!position) return;
    const played = [];
    for (const move of moves) {
      const next = playUci(position, move);
      if (!next) return;
      played.push(next);
    }
    for (const next of played) {
      let child: PositionNode | undefined = parent.children.find(node => node.uci === next.uci);
      if (!child) {
        child = {
          ...next, parent, gameId: parent.gameId, ply: parent.ply + 1, children: [],
        };
        parent.children.push(child);
        this.variationRevision++;
      }
      parent = child;
    }
    this.selectNode(parent);
  }

  selectNode(node: PositionNode): void {
    this.exploring = true;
    this.pendingSeek = null;
    this.selectedGame = node.gameId;
    this.node = node;
    for (let child = node; child.parent; child = child.parent) {
      if (child.parent.continuation !== child) {
        child.parent.continuation = child;
        this.variationRevision++;
      }
    }
  }

  navigate(direction: -1 | 1): void {
    const node = this.node;
    if (!node) return;
    const next = direction === -1 ? node.parent : node.continuation;
    if (next) this.selectNode(next);
    else if (!node.parent && this.showVideoPosition(node.gameId, node.ply + direction)) {
      this.selectNode(this.node!);
    }
  }

  private follow(): void {
    const current = this.snapshot?.current;
    this.selectedGame = current?.gameId ?? this.snapshot?.games.at(-1)?.id ?? null;
    if (!current || !this.showVideoPosition(current.gameId, current.ply)) this.node = null;
  }

  private showVideoPosition(gameId: string, ply: number): boolean {
    const game = this.snapshot?.games.find(candidate => candidate.id === gameId);
    if (!game || ply < 0 || ply > game.moves.length) return false;
    const move = game.moves[ply - 1];
    const fen = move?.fenAfter ?? game.startFen;
    const key = JSON.stringify([gameId, ply, fen]);
    let node = this.roots.get(key);
    if (!node) {
      node = { gameId, ply, fen, san: move?.san, uci: move?.uci, children: [] };
      this.roots.set(key, node);
      // Video positions can always be reconstructed from their snapshots.
      if (this.roots.size > 256) {
        const disposable = [...this.roots].find(([id, root]) => id !== key && !root.children.length);
        if (disposable) this.roots.delete(disposable[0]);
      }
    }
    this.selectedGame = gameId;
    this.node = node;
    return true;
  }
}
