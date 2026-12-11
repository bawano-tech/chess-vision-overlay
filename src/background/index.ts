// Background service worker
// Manages extension lifecycle and side panel
chrome.action.onClicked.addListener((tab) => {
  if (tab.id) {
    chrome.sidePanel.open({ tabId: tab.id });
  }
});

const videoCommands = new Set([
  'cbv:seek', 'cbv:play', 'cbv:pause', 'cbv:set-tracking', 'cbv:force-flip', 'cbv:rescan',
]);

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id || !sender.url?.startsWith(chrome.runtime.getURL('')) || !videoCommands.has(message?.type) ||
    !Number.isInteger(message.tabId) || message.tabId < 0) return;
  void chrome.tabs.sendMessage(message.tabId, message, { frameId: 0 }).then(
    (received) => reply(received === true),
    () => reply(false),
  );
  return true;
});
