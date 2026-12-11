import { InteractiveBoard } from '../board/interactive-board';
import type { EngineInfo } from '../engine/uci';
import type { EngineStatus } from '../engine/stockfish-worker';
import { EngineClient } from './engine-client';
import { loadExploreOpen, saveExploreOpen } from './fold';
import type { LinePreview, VideoCommand, VisionSnapshot } from '../shared/contracts';
import { DEFAULT_SETTINGS, saveSettings, type ExtensionSettings } from '../shared/settings';
import { readPosition, sanLine } from './chess';
import { EngineView, type RenderedLine } from './engine-view';
import { MovesView } from './moves-view';
import { PanelSession } from './session';
import { bindSettings } from './settings';
import { connectVideoTab } from './tabs';
import '../shared/brand.css';
import './panel.css';

const labels: Record<VisionSnapshot['state'], string> = {
  live: 'Live streams are not analysed',
  idle: 'Waiting for a video',
  searching: 'Looking for a board',
  tracking: 'Tracking the video',
  uncertain: 'Checking the position',
  ad: 'Ad playing',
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
const exploreToggle = element('explore-toggle');
const exploreBody = element('explore-body');
const arrowsToggle = element('video-arrows');
const settingsForm = element<HTMLFormElement>('settings');
const settingsToggle = element('settings-toggle');

let settings = DEFAULT_SETTINGS;
let board: InteractiveBoard | null = null;
let exploreOpen = false;
let foldChanged = false;
let boardPositionKey: string | null = null;
let preview: LinePreview | undefined;
let engineStatus: EngineStatus | undefined;
let positionKey: string | null = null;
let currentFen = '';
let currentPosition: ReturnType<typeof readPosition>;
let engineLines: RenderedLine[] = [];
let latestLines: EngineInfo[] = [];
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

const engineView = new EngineView(line => {
  preview = line;
  renderPreview();
}, uci => {
  setExploreOpen(true);
  play([uci]);
});
const movesView = new MovesView(
  element('video'), games, element('video-list'), element('variations'), element('variation-tree'),
  (id, ply) => {
    if (session.exploring) setExploreOpen(true);
    session.seek(id, ply, send);
    render();
  },
  node => { session.selectNode(node); render(); },
);

function renderPreview(): void {
  const { snapshot } = session;
  const live = snapshot?.current;
  const game = live && snapshot.games.find(candidate => candidate.id === live.gameId);
  const liveFen = game && live && (live.ply === 0 ? game.startFen : game.moves[live.ply - 1]?.fenAfter);
  const previewOnVideo = settings.arrowsOnVideo && liveFen === currentFen && snapshot?.boardRect &&
    (snapshot.state === 'tracking' || snapshot.state === 'paused') &&
    !(live?.ply === 0 && game?.startTurnKnown === false);
  board?.previewLine(!previewOnVideo && exploreOpen ? preview : undefined);
  engine.preview(currentFen, previewOnVideo ? preview : undefined);
}

function setExploreOpen(open: boolean): void {
  exploreToggle.setAttribute('aria-expanded', String(open));
  exploreBody.hidden = !open;
  if (exploreOpen === open) return;
  exploreOpen = open;
  foldChanged = true;
  if (!open) {
    board?.cancelPromotion();
    session.backToVideo();
  }
  void saveExploreOpen(chrome.storage.local, open).catch(console.warn);
}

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
}

function renderArrows(): void {
  if (!board || !exploreOpen) return;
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
  element('isolation').textContent = nextStatus.isolated ? 'Yes' : 'No';
  element('engine-build').textContent = nextStatus.state === 'ready' ? nextStatus.build : '—';
  element('engine-threads').textContent = nextStatus.state === 'ready' ? String(nextStatus.threads) : '—';
  engineView.setNote(analysisNote());
}

function renderEngineLines(): void {
  engineLines = latestLines.slice(0, settings.engineLines)
    .map(info => ({ info, moves: sanLine(currentFen, info.pv) }));
  engineView.update(engineLines, currentPosition?.turn === 'black');
  renderArrows();
}

const engine = new EngineClient(result => {
  if ('status' in result) renderEngineStatus(result.status);
  if ('metric' in result) metric(result.metric, result.ms);
  if ('lines' in result) {
    latestLines = result.lines;
    renderEngineLines();
    if (mock) window.dispatchEvent(new CustomEvent('cbv:panel-depth', { detail: {
      fen: currentFen, depth: result.lines[0]?.depth, time: performance.now(),
    } }));
  }
});

function resetAnalysis(keepEvaluation: boolean): void {
  engineLines = [];
  latestLines = [];
  renderArrows();
  const position = currentPosition;
  const over = position?.isEnd();
  if (position && over) {
    const mate = position.isCheckmate();
    const whiteWins = position.turn === 'black';
    engineView.reset(mate ? 'Checkmate' : 'Drawn position', {
      text: mate ? (whiteWins ? 'M0' : '−M0') : '0.00',
      whitePercent: mate ? (whiteWins ? 100 : 0) : 50,
    });
  } else {
    engineView.reset(position ? analysisNote() : 'Position unavailable', undefined, keepEvaluation);
  }
}

function render(receivedAt?: number): void {
  const { snapshot, node, exploring } = session;
  const identity = snapshot ? JSON.stringify([snapshot.tabId, snapshot.videoId]) : null;
  const displayedGame = session.mainGame?.id;
  const videoChanged = videoIdentity !== identity;
  const contextChanged = videoChanged || gameId !== displayedGame;
  if (contextChanged) {
    flipOverride = null;
    board?.clearDrawings();
  }
  videoIdentity = identity;
  gameId = displayedGame;
  const liveStream = snapshot?.state === 'live';
  element('status-row').hidden = liveStream || (!snapshot && !hasTab);
  const reading = snapshot?.boardRect && !snapshot.current && !snapshot.games.length &&
    (snapshot.state === 'tracking' || snapshot.state === 'uncertain' || snapshot.state === 'paused');
  const statusLabel = reading ? 'Reading the board' :
    snapshot ? labels[snapshot.state] : hasTab ? 'Waiting for video tracking' : 'No YouTube video tab';
  if (status.textContent !== statusLabel) status.textContent = statusLabel;
  status.dataset.state = snapshot?.state ?? 'idle';
  element('live-dot').hidden = reading || snapshot?.state !== 'tracking';
  mode.hidden = !exploring;
  details.hidden = !snapshot || liveStream;
  workspace.hidden = !node;
  element('empty').hidden = Boolean(node);
  element('empty-title').textContent = liveStream ? labels.live : hasTab || snapshot ? 'Waiting for a position' : 'No YouTube video tab';
  element('empty-copy').textContent = liveStream ?
    'Chess Board Vision works on recorded videos. Open a recorded video to see the evaluation.' :
    hasTab || snapshot ? 'Analysis will appear when a chess position is detected.' :
    'Open a chess video on YouTube, then press the extension icon.';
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
    if (changedFen || videoChanged) resetAnalysis(!videoChanged);
  }
  engine.analyse(snapshot && node && currentPosition ? {
    tabId: mock ? -1 : snapshot.tabId, videoId: snapshot.videoId, fen: currentFen, exploring, terminal: currentPosition.isEnd(),
  } : null);
  if (exploreOpen && node && (boardPositionKey !== key || !board)) {
    board ??= new InteractiveBoard(boardHost, picker, uci => play([uci]));
    boardPositionKey = key;
    board.update(currentFen, node.uci);
    renderArrows();
    if (receivedAt !== undefined && mock) {
      const fen = currentFen;
      requestAnimationFrame(() => { if (fen === currentFen) metric('snapshot-to-board', performance.now() - receivedAt); });
    }
  }
  renderPreview();
  const turn = currentPosition?.turn === 'white' ? 'White to move' : 'Black to move';
  element('turn').textContent = session.turnIsProvisional ? 'Side to move not confirmed yet' :
    currentPosition ? turn : '';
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
  if (snapshot.state === 'live') session.reset();
  session.receive(snapshot);
  render(receivedAt);
}

function applySettings(value: ExtensionSettings): void {
  const linesChanged = value.engineLines !== settings.engineLines;
  settings = value;
  document.documentElement.dataset.theme = value.uiTheme;
  boardHost.dataset.board = value.boardTheme;
  boardHost.dataset.pieces = value.pieceSet;
  element('eval-bar').hidden = !value.showEvalBar;
  arrowsToggle.setAttribute('aria-pressed', String(value.arrowsOnVideo));
  if (linesChanged) renderEngineLines();
  else renderArrows();
  renderPreview();
}

element('extension-version').textContent = `v${chrome.runtime.getManifest().version}`;
arrowsToggle.addEventListener('click', () => {
  const value = { ...settings, arrowsOnVideo: !settings.arrowsOnVideo };
  applySettings(value);
  void saveSettings(value).catch(console.warn);
});
exploreToggle.addEventListener('click', () => {
  setExploreOpen(!exploreOpen);
  if (exploreOpen && session.node) session.selectNode(session.node);
  render();
});
void loadExploreOpen(chrome.storage.local).then(open => {
  if (foldChanged) return;
  exploreOpen = open;
  exploreToggle.setAttribute('aria-expanded', String(open));
  exploreBody.hidden = !open;
  render();
}).catch(console.warn);
details.addEventListener('toggle', renderDetails);
previous.addEventListener('click', () => navigate(-1));
next.addEventListener('click', () => navigate(1));
back.addEventListener('click', backToVideo);
games.addEventListener('change', () => { setExploreOpen(true); session.selectGame(games.value); render(); });
flip.addEventListener('click', () => {
  flipOverride = !(flipOverride ?? session.game?.flipped ?? false);
  orient();
});
settingsToggle.addEventListener('click', () => {
  settingsForm.hidden = !settingsForm.hidden;
  element('panel-content').hidden = !settingsForm.hidden;
  if (!settingsForm.hidden) {
    preview = undefined;
    renderPreview();
  }
  settingsToggle.setAttribute('aria-expanded', String(!settingsForm.hidden));
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !settingsForm.hidden) { settingsToggle.click(); settingsToggle.focus(); return; }
  if (event.key === 'Escape' && board?.cancelPromotion()) return;
  if (event.altKey || event.ctrlKey || event.metaKey ||
      (event.target as HTMLElement).closest('input,select,textarea,[contenteditable="true"]')) return;
  if (exploreOpen && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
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
    session.reset();
    render();
  }, receive).then(command => { send = command; }).catch(error => console.warn('Video tab', error));
}
