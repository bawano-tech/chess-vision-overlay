import type { SnapshotRequest, VideoCommand, VisionSnapshot } from '../shared/contracts';

interface PanelTab { id: number; videoId?: string }

function youtubeTab(tab?: chrome.tabs.Tab): PanelTab | null {
  if (tab?.id === undefined || !tab.url) return null;
  const url = new URL(tab.url);
  if (!['http:', 'https:'].includes(url.protocol) ||
      !(url.hostname === 'youtube.com' || url.hostname.endsWith('.youtube.com'))) return null;
  return { id: tab.id, videoId: url.pathname === '/watch' ? url.searchParams.get('v') ?? undefined : undefined };
}

function isSnapshot(message: unknown): message is VisionSnapshot {
  if (!message || typeof message !== 'object') return false;
  const snapshot = message as Partial<VisionSnapshot>;
  return snapshot.type === 'cbv:vision-snapshot' && Array.isArray(snapshot.games);
}

export async function connectVideoTab(
  changed: (hasTab: boolean) => void,
  receive: (snapshot: VisionSnapshot) => void,
): Promise<(command: VideoCommand) => void> {
  const panelWindow = (await chrome.windows.getCurrent()).id;
  let active: PanelTab | null = null;
  let generation = 0;
  let received = false;

  function accept(snapshot: unknown): void {
    if (isSnapshot(snapshot) && active?.id === snapshot.tabId &&
        (!active.videoId || active.videoId === snapshot.videoId)) {
      received = true;
      receive(snapshot);
    }
  }

  chrome.runtime.onMessage.addListener((message, sender) => {
    if (sender.id !== chrome.runtime.id || (sender.tab && sender.tab.id !== active?.id)) return;
    accept(message);
  });

  async function refresh(force = false) {
    const currentGeneration = ++generation;
    const [tab] = await chrome.tabs.query({ windowId: panelWindow, active: true });
    if (currentGeneration !== generation) return;
    const next = youtubeTab(tab);
    const changedTab = next?.id !== active?.id || next?.videoId !== active?.videoId;
    if (!force && !changedTab) return;
    active = next;
    received = false;
    if (changedTab) changed(Boolean(next));
    if (next) {
      const request: SnapshotRequest = { type: 'cbv:request-snapshot', tabId: next.id };
      void chrome.runtime.sendMessage(request).then(snapshot => {
        if (generation === currentGeneration && !received) accept(snapshot);
      }).catch(() => undefined);
    }
  }

  chrome.tabs.onActivated.addListener(({ windowId }) => {
    if (windowId === panelWindow) void refresh(true);
  });
  chrome.tabs.onUpdated.addListener((id, change, tab) => {
    if (tab.windowId === panelWindow && tab.active && (change.url || (id === active?.id && change.status === 'complete'))) {
      void refresh(change.status === 'complete');
    }
  });
  await refresh(true);
  return command => {
    if (command.tabId === active?.id) void chrome.runtime.sendMessage(command).catch(() => undefined);
  };
}
