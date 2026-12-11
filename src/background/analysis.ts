import type {
  EngineJob, EngineResult, EngineTarget, PanelEngineMessage, VideoAnalysis, VisionSnapshot,
} from '../shared/contracts';
import { whiteShare } from '../shared/evaluation';
import { DEFAULT_SETTINGS, loadSettings, sanitizeSettings, SETTINGS_STORAGE_KEY } from '../shared/settings';
import { OffscreenEngine } from './offscreen-engine';

const enginePage = 'src/engine/offscreen.html';
const engineUrl = chrome.runtime.getURL(enginePage);
const idleAlarm = 'cbv:engine-idle';
const panelUrl = chrome.runtime.getURL('src/panel/panel.html');
const extensionOrigin = chrome.runtime.getURL('');
const engine = new OffscreenEngine({
  async exists() {
    return (await chrome.runtime.getContexts({
      contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT], documentUrls: [engineUrl],
    })).length > 0;
  },
  create: () => chrome.offscreen.createDocument({
    url: enginePage, reasons: [chrome.offscreen.Reason.WORKERS],
    justification: 'Analyse chess positions with Stockfish while the side panel is closed.',
  }),
  close: () => chrome.offscreen.closeDocument(),
  async send(jobs) {
    await chrome.runtime.sendMessage({ type: 'cbv:engine-jobs', jobs });
  },
  async idle(enabled) {
    if (enabled) {
      if (!await chrome.alarms.get(idleAlarm)) await chrome.alarms.create(idleAlarm, { delayInMinutes: 1 });
    } else await chrome.alarms.clear(idleAlarm);
  },
});

interface TabAnalysis {
  videoId: string;
  live: boolean;
  position: VideoAnalysis['position'];
  bench: boolean;
  uncertainFen?: string;
  holdSearch: boolean;
  sent?: string;
}

interface PanelAnalysis {
  port: chrome.runtime.Port;
  target: EngineTarget | null;
  preview?: Extract<PanelEngineMessage, { type: 'cbv:line-preview' }>;
  channel: string;
}

interface RoutedSearch {
  job: EngineJob;
  lines?: Extract<EngineResult, { lines: unknown }>['lines'];
  status?: Extract<EngineResult, { status: unknown }>['status'];
}

const tabs = new Map<number, TabAnalysis>();
const panels = new Set<PanelAnalysis>();
let searches = new Map<string, RoutedSearch>();
let settings = DEFAULT_SETTINGS;
const settingsReady = loadSettings().then(value => { settings = value; }, console.warn);

function tabChannel(tabId: number) {
  return `tab:${tabId}`;
}

function panelChannel(panel: PanelAnalysis) {
  const tabId = panel.target?.tabId;
  return tabId !== undefined && tabId >= 0 ? tabChannel(tabId) : panel.channel;
}

function overlayEnabled(tab: TabAnalysis) {
  return settings.arrowsOnVideo || tab.bench;
}

function sendOverlay(tabId: number, tab: TabAnalysis, panel?: PanelAnalysis): void {
  const { position, videoId } = tab;
  const enabled = overlayEnabled(tab);
  if (!enabled && tab.sent === 'off') return;
  const exploring = Boolean(panel?.target?.exploring && panel.target.fen !== position?.fen);
  const search = searches.get(tabChannel(tabId));
  const lines = search?.job.fen === position?.fen ? search?.lines : undefined;
  const preview = panel?.preview?.fen === position?.fen ? panel?.preview?.preview : undefined;
  const result = enabled && position && lines?.length ? {
    fen: position.fen,
    moves: lines.map(({ multipv, pv }) => ({ multipv, pv: pv.slice(0, 1) })),
    whiteShare: Math.round(whiteShare(lines[0], position.fen.split(' ')[1] === 'b') * 100) / 100,
  } : undefined;
  const message: VideoAnalysis = {
    type: 'cbv:video-analysis', videoId, position, enabled, exploring, result, preview,
    arrowCount: settings.videoArrowCount, evalBar: settings.videoEvalBar,
  };
  if (!message.evalBar && result) result.whiteShare = .5;
  const signature = enabled ? JSON.stringify(message) : 'off';
  if (signature === tab.sent) return;
  tab.sent = signature;
  void chrome.tabs.sendMessage(tabId, message, { frameId: 0 }).catch(() => undefined);
}

function panelFor(tabId: number, videoId: string) {
  return [...panels].reverse().find(panel => panel.target?.tabId === tabId && panel.target.videoId === videoId);
}

function update(): void {
  const next = new Map<string, RoutedSearch>();
  function route(channel: string, fen: string | null, background: boolean, videoArrows: boolean) {
    const { engineHash: hash, engineLines, engineThreads } = settings;
    const threads = engineThreads || (background ? 2 : 0);
    const lines = Math.max(background ? 0 : engineLines, videoArrows ? settings.videoArrowCount : 0);
    const prior = searches.get(channel);
    if (prior?.job.fen === fen && prior.job.hash === hash && prior.job.lines === lines &&
        prior.job.threads === threads && prior.job.background === background) next.set(channel, prior);
    else next.set(channel, {
      job: { channel, id: crypto.randomUUID(), fen, hash, lines, threads, background },
      status: prior?.job.hash === hash && prior.job.lines === lines &&
        prior.job.threads === threads && prior.job.background === background ? prior.status : undefined,
    });
  }
  const claimed = new Set<string>();
  for (const panel of [...panels].reverse()) {
    if (!panel.target) continue;
    const { tabId, videoId, terminal, fen } = panel.target;
    const tab = tabs.get(tabId);
    if (tab && (tab.live || tab.videoId !== videoId)) continue;
    const channel = panelChannel(panel);
    if (claimed.has(channel)) continue;
    claimed.add(channel);
    if (!terminal) route(channel, fen, false, tab ? overlayEnabled(tab) : settings.arrowsOnVideo);
  }
  let tracking = false;
  for (const [tabId, tab] of tabs) {
    if (!overlayEnabled(tab)) continue;
    const channel = tabChannel(tabId);
    if (tab.position) tracking = true;
    if (!claimed.has(channel) && (tab.position || (tab.holdSearch && searches.has(channel)))) {
      route(channel, tab.position?.fen ?? null, true, true);
    }
  }
  searches = next;
  for (const [tabId, tab] of tabs) sendOverlay(tabId, tab, panelFor(tabId, tab.videoId));
  void engine.update([...next.values()].map(({ job }) => job), panels.size > 0 || tracking)
    .catch(error => console.warn('Chess Board Vision engine', error));
}

function receiveSnapshot(snapshot: VisionSnapshot, sender: chrome.runtime.MessageSender) {
  const tabId = sender.tab?.id;
  if (tabId === undefined) return;
  const previous = tabs.get(tabId);
  const fromContent = sender.frameId === 0 && snapshot.tabId === -1 &&
    (snapshot.state === 'live' || snapshot.state === 'searching');
  if (fromContent) {
    snapshot = { ...snapshot, tabId };
    void chrome.runtime.sendMessage(snapshot).catch(() => undefined);
  } else if (snapshot.tabId !== tabId || previous?.live || !sender.url?.startsWith(extensionOrigin)) {
    return;
  }
  const current = snapshot.current;
  const game = current && snapshot.games.find(game => game.id === current.gameId);
  const fen = current && game && (current.ply === 0 ? game.startFen : game.moves[current.ply - 1]?.fenAfter);
  const uncertainFen = snapshot.state === 'uncertain' ? fen || undefined :
    snapshot.state === 'paused' && previous?.videoId === snapshot.videoId ? previous.uncertainFen : undefined;
  const turnKnown = current?.ply !== 0 || game?.startTurnKnown !== false;
  const position = game && fen && turnKnown && fen !== uncertainFen && snapshot.boardRect && (snapshot.state === 'tracking' || snapshot.state === 'paused')
    ? { rect: snapshot.boardRect, state: snapshot.state, fen, flipped: game.flipped } : null;
  const bench = import.meta.env.VITE_BENCH_OVERLAY === '1' &&
    /^http:\/\/(?:127\.0\.0\.1|localhost)(?::|\/)/.test(sender.tab?.url ?? '');
  tabs.set(tabId, { videoId: snapshot.videoId, live: snapshot.state === 'live', position, bench, uncertainFen, sent: previous?.sent,
    holdSearch: Boolean(snapshot.boardRect && (snapshot.state === 'uncertain' || snapshot.state === 'paused' && uncertainFen)),
  });
  update();
}

function sendPanelResult(panel: PanelAnalysis, fen: string, payload: object) {
  try {
    panel.port.postMessage({ fen, ...payload });
  } catch {
    // The port can close before its disconnect listener runs.
  }
}

function receiveResult(result: EngineResult) {
  const search = searches.get(result.channel);
  if (!search?.job.fen || result.id !== search.job.id) return;
  if ('lines' in result) search.lines = result.lines;
  if ('status' in result) search.status = result.status;
  for (const panel of panels) {
    if (panelChannel(panel) === result.channel && panel.target?.fen === search.job.fen) {
      sendPanelResult(panel, search.job.fen, result);
    }
  }
  if ('lines' in result && result.channel.startsWith('tab:')) {
    const id = Number(result.channel.slice(4));
    const tab = tabs.get(id);
    if (tab) sendOverlay(id, tab, panelFor(id, tab.videoId));
  }
}

chrome.runtime.onMessage.addListener((message, sender) => {
  if (sender.id !== chrome.runtime.id) return;
  if (message?.type === 'cbv:vision-snapshot') void settingsReady.then(() => receiveSnapshot(message, sender));
  if (message?.type === 'cbv:engine-result' && sender.url === engineUrl && !sender.tab) receiveResult(message);
});

chrome.runtime.onConnect.addListener(port => {
  if (port.name !== 'cbv:panel-engine' || port.sender?.url?.split('?')[0] !== panelUrl) return;
  const panel: PanelAnalysis = { port, target: null, channel: crypto.randomUUID() };
  panels.add(panel);
  void settingsReady.then(update);
  port.onMessage.addListener((message: PanelEngineMessage) => {
    if (message.type === 'cbv:engine-target') {
      panel.target = message.target;
      panel.preview = undefined;
      void settingsReady.then(() => {
        update();
        const search = searches.get(panelChannel(panel));
        if (search?.status && search.job.fen === panel.target?.fen) {
          sendPanelResult(panel, search.job.fen, { status: search.status });
        }
        if (search?.lines && search.job.fen === panel.target?.fen) {
          sendPanelResult(panel, search.job.fen, { lines: search.lines });
        }
      });
    } else if (message.type === 'cbv:line-preview') {
      panel.preview = message;
      const id = panel.target?.tabId;
      const tab = id === undefined ? undefined : tabs.get(id);
      if (id !== undefined && tab && panel.target?.videoId === tab.videoId) sendOverlay(id, tab, panel);
    }
  });
  port.onDisconnect.addListener(() => {
    panels.delete(panel);
    void settingsReady.then(update);
  });
});

chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm.name === idleAlarm) void settingsReady.then(() => {
    // The service worker may have slept while the persisted alarm was pending.
    update();
    return engine.closeIfIdle();
  }).catch(console.warn);
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'sync' && changes[SETTINGS_STORAGE_KEY]) void settingsReady.then(() => {
    settings = sanitizeSettings(changes[SETTINGS_STORAGE_KEY].newValue);
    update();
  });
});

function removeTab(id: number) {
  if (tabs.delete(id)) update();
}

chrome.tabs.onRemoved.addListener(removeTab);
chrome.tabs.onUpdated.addListener((id, change) => {
  if (change.status === 'loading' || change.url) removeTab(id);
});
