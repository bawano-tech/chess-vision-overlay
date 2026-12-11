import { InteractiveBoard } from '../board/interactive-board';
import { StockfishEngine, type EngineStatus } from '../engine/stockfish-worker';
import type { EngineInfo } from '../engine/uci';
import type { VideoCommand, VisionSnapshot } from '../shared/contracts';
import { DEFAULT_SETTINGS, type ExtensionSettings } from '../shared/settings';
import { readPosition, sanLine } from './chess';
import { EngineView, type RenderedLine } from './engine-view';
import { MovesView } from './moves-view';
import { PanelSession } from './session';
import { bindSettings } from './settings';
import { connectVideoTab } from './tabs';
import './panel.css';

const labels: Record<VisionSnapshot['state'], string> = {
  idle: 'Waiting for a video',
  searching: 'Looking for a board',
  tracking: 'Tracking the video',
  uncertain: 'Checking the position',
  ad: 'Waiting for the ad to finish',
  paused: 'Video paused',
};

function element<T extends HTMLElement = HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

const session = new PanelSession();
const workspace = element('workspace');
const boardHost = element('board');
const picker = element('promotion');
const status = element('vision-status');
const mode = element('mode');
const flip = element<HTMLButtonElement>('flip');
const back = element<HTMLButtonElement>('back');
const previous = element<HTMLButtonElement>('previous');
const next = element<HTMLButtonElement>('next');
const games = element<HTMLSelectElement>('games');
const details = element<HTMLDetailsElement>('details');
const boardRow = element('board-row');
const settingsForm = element<HTMLFormElement>('settings');
const settingsToggle = element('settings-toggle');

let settings = DEFAULT_SETTINGS;
let board: InteractiveBoard | null = null;
let engine: StockfishEngine | null = null;
let engineStatus: EngineStatus | undefined;
let positionKey: string | null = null;
let currentFen = '';
let currentPosition: ReturnType<typeof readPosition>;
let engineLines: RenderedLine[] = [];
let flipOverride: boolean | null = null;
let videoIdentity: string | null = null;
let gameId: string | undefined;
let hasTab = false;
let send: (command: VideoCommand) => void = () => undefined;

const args = new URLSearchParams(location.search);
const mock = args.get('mock') === '1';

function metric(name: string, ms: number): void {
  if (mock) {
    window.dispatchEvent(new CustomEvent('cbv:panel-metric', {
      detail: { name, ms, fen: currentFen, time: performance.now() },
    }));
  }
}

const engineView = new EngineView(uci => board?.previewMove(uci), play);
const movesView = new MovesView(
  element('video'), games, element('video-list'), element('variations'), element('variation-tree'),
  (id, ply) => { session.seek(id, ply, send); render(); },
  node => { session.selectNode(node); render(); },
);

function play(uci: string[]): void {
  const before = session.node;
  session.play(uci);
  if (before === session.node && currentFen) board?.update(currentFen, before?.uci);
  render();
}

function backToVideo(): void {
  session.backToVideo();
  render();
}

function navigate(direction: -1 | 1): void {
  if (board?.cancelPromotion()) return;
  session.navigate(direction);
  render();
}

function orient(): void {
  const flipped = flipOverride ?? session.game?.flipped ?? false;
  board?.orient(flipped);
  flip.setAttribute('aria-pressed', String(flipped));
  element('eval-bar').dataset.flipped = String(flipped);
}

function renderArrows(): void {
  const seen = new Set<string>();
  const arrows: { uci: string; rank: number }[] = [];
  if (settings.showBestMoveArrow) {
    for (const { info, moves } of engineLines) {
      const uci = moves[0]?.uci;
      if (!uci || seen.has(uci.slice(0, 4))) continue;
      seen.add(uci.slice(0, 4));
      arrows.push({ uci, rank: info.multipv });
    }
  }
  board?.setEngineMoves(arrows);
}

function analysisNote(): string {
  if (engineStatus?.state === 'unavailable') return 'Stockfish unavailable';
  if (!engineStatus || engineStatus.state === 'starting') return 'Starting Stockfish';
  return 'Analysing position';
}

function renderEngineStatus(nextStatus: EngineStatus): void {
  engineStatus = nextStatus;
  element('engine-version').textContent = nextStatus.state === 'ready' ? nextStatus.version : analysisNote();
  element('engine-threads').textContent = nextStatus.state === 'ready' ? String(nextStatus.threads) : '—';
  engineView.setNote(analysisNote());
}

function ensureEngine(): StockfishEngine {
  engine ??= new StockfishEngine(
    { threads: settings.engineThreads, hash: settings.engineHash, lines: settings.engineLines },
    renderEngineStatus,
    (lines: EngineInfo[]) => {
      engineLines = lines.map(info => ({ info, moves: sanLine(currentFen, info.pv) }));
      engineView.update(engineLines, currentPosition?.turn === 'black');
      renderArrows();
      if (mock) window.dispatchEvent(new CustomEvent('cbv:panel-depth', { detail: {
        fen: currentFen, depth: lines[0]?.depth, time: performance.now(),
      } }));
    },
    ms => metric('first-engine-info', ms),
    ms => metric('engine-restart', ms),
  );
  return engine;
}

function resetAnalysis(): void {
  engineLines = [];
  renderArrows();
  const position = currentPosition;
  const over = position?.isEnd();
  if (position && over) {
    const mate = position.isCheckmate();
    const whiteWins = position.turn === 'black';
    engineView.reset(mate ? 'Checkmate' : 'Drawn position', {
      text: mate ? (whiteWins ? 'M0' : '-M0') : '0.00',
      whitePercent: mate ? (whiteWins ? 100 : 0) : 50,
    });
  } else {
    engineView.reset(position ? analysisNote() : 'Position unavailable');
  }
  if (position && !over) ensureEngine().setPosition(currentFen);
  else engine?.setPosition(null);
}

function render(receivedAt?: number): void {
  const { snapshot, node, exploring } = session;
  const identity = snapshot ? JSON.stringify([snapshot.tabId, snapshot.videoId]) : null;
  const displayedGame = session.mainGame?.id;
  const contextChanged = videoIdentity !== identity || gameId !== displayedGame;
  if (contextChanged) {
    flipOverride = null;
    board?.clearDrawings();
  }
  videoIdentity = identity;
  gameId = displayedGame;
  const statusLabel = snapshot ? labels[snapshot.state] : hasTab ? 'Waiting for video tracking' : 'No YouTube video tab';
  if (status.textContent !== statusLabel) status.textContent = statusLabel;
  mode.hidden = !node;
  mode.dataset.exploring = String(exploring);
  mode.textContent = exploring ? 'Exploring' : 'Live';
  workspace.hidden = !node;
  element('empty').hidden = Boolean(node);
  element('empty-title').textContent = snapshot ? 'Waiting for a position' : 'Open a YouTube chess video';
  flip.disabled = !node;
  back.disabled = !exploring;
  previous.disabled = !node || (!node.parent && node.ply === 0);
  next.disabled = !node || (!node.continuation && (Boolean(node.parent) || node.ply >= (session.game?.moves.length ?? 0)));

  const key = node ? JSON.stringify([identity, node.gameId, node.ply, node.fen, node.uci]) : null;
  if (key !== positionKey) {
    positionKey = key;
    const changedFen = currentFen !== (node?.fen ?? '');
    currentFen = node?.fen ?? '';
    currentPosition = readPosition(currentFen);
    if (node) {
      board ??= new InteractiveBoard(boardHost, picker, uci => play([uci]));
      board.update(currentFen, node.uci);
      if (receivedAt !== undefined && mock) {
        const fen = currentFen;
        requestAnimationFrame(() => { if (fen === currentFen) metric('snapshot-to-board', performance.now() - receivedAt); });
      }
    } else {
      board?.update('');
    }
    if (changedFen) resetAnalysis();
  }
  const turn = currentPosition?.turn === 'white' ? 'White to move' : 'Black to move';
  element('turn').textContent = currentPosition ? turn + (session.turnIsProvisional ? ' (provisional)' : '') : '';
  orient();
  movesView.update(session);
  if (details.open) renderDetails();
}

function renderDetails(): void {
  const perf = session.snapshot?.perf;
  element('samples').textContent = perf ? `${perf.samplesPerSecond.toFixed(1)}/s` : '—';
  element('latency').textContent = perf ? `${Math.round(perf.latencyMs)} ms` : '—';
}

function receive(snapshot: VisionSnapshot): void {
  const receivedAt = performance.now();
  session.receive(snapshot);
  render(receivedAt);
}

function applySettings(value: ExtensionSettings): void {
  const reconfigureEngine = value.engineThreads !== settings.engineThreads ||
    value.engineHash !== settings.engineHash || value.engineLines !== settings.engineLines;
  settings = value;
  document.documentElement.dataset.theme = value.uiTheme;
  boardHost.dataset.board = value.boardTheme;
  boardHost.dataset.pieces = value.pieceSet;
  boardRow.dataset.eval = String(value.showEvalBar);
  element('eval-bar').hidden = !value.showEvalBar;
  if (reconfigureEngine && engine) {
    engine.destroy();
    engine = null;
    engineStatus = undefined;
    resetAnalysis();
  } else {
    renderArrows();
  }
}

element('isolation').textContent = self.crossOriginIsolated ? 'Yes' : 'No';
details.addEventListener('toggle', renderDetails);
previous.addEventListener('click', () => navigate(-1));
next.addEventListener('click', () => navigate(1));
back.addEventListener('click', backToVideo);
games.addEventListener('change', () => { session.selectGame(games.value); render(); });
flip.addEventListener('click', () => {
  flipOverride = !(flipOverride ?? session.game?.flipped ?? false);
  orient();
});
settingsToggle.addEventListener('click', () => {
  settingsForm.hidden = !settingsForm.hidden;
  settingsToggle.setAttribute('aria-expanded', String(!settingsForm.hidden));
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && board?.cancelPromotion()) return;
  if (event.altKey || event.ctrlKey || event.metaKey ||
      (event.target as HTMLElement).closest('input,select,textarea,[contenteditable="true"]')) return;
  if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
    event.preventDefault();
    navigate(event.key === 'ArrowLeft' ? -1 : 1);
  } else if (event.key.toLowerCase() === 'b' && session.exploring) {
    event.preventDefault();
    backToVideo();
  }
});

applySettings(settings);
void bindSettings(settingsForm, applySettings).catch(error => console.warn('Panel settings', error));

if (mock) {
  void import('./dev/mock-vision').then(({ startMockVision }) => {
    send = startMockVision(receive, {
      tickMs: Math.max(100, Number(args.get('tickMs')) || 1800),
      startPly: Math.floor(Number(args.get('ply')) || 0),
    });
  });
} else {
  void connectVideoTab(tab => {
    hasTab = tab;
    if (tab) ensureEngine().warmup();
    session.reset();
    render();
  }, receive).then(command => { send = command; }).catch(error => console.warn('Video tab', error));
}
