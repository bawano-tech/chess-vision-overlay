import './analysis';
import { injectIntoOpenTabs } from './inject';
import type { SnapshotRequest, VideoCommand } from '../shared/contracts';

chrome.runtime.onInstalled.addListener(() => {
  void injectIntoOpenTabs(chrome).catch(console.warn);
});

void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(console.warn);

const panelUrl = chrome.runtime.getURL('src/panel/panel.html');
const commands = new Set([
  'cbv:seek', 'cbv:play', 'cbv:pause', 'cbv:set-tracking', 'cbv:force-flip', 'cbv:rescan',
  'cbv:request-snapshot',
]);

chrome.runtime.onMessage.addListener((message: VideoCommand | SnapshotRequest, sender, respond) => {
  if (sender.id !== chrome.runtime.id || sender.url?.split('?')[0] !== panelUrl ||
      !commands.has(message?.type) || !Number.isInteger(message.tabId)) return;
  // Extension frames also receive the original runtime broadcast directly.
  // The relay reaches the top-frame content script, including snapshot bridges.
  void chrome.tabs.sendMessage(message.tabId, message, { frameId: 0 }).then(respond, () => respond());
  return true;
});
