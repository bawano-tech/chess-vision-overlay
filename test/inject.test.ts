import { describe, expect, it } from 'vitest';
import { injectIntoOpenTabs } from '../src/background/inject';

describe('content script injection on install or update', () => {
  it('injects the content script into open YouTube tabs without a live copy', async () => {
    const injected: unknown[] = [];
    const api = {
      runtime: { getManifest: () => ({ content_scripts: [{ js: ['assets/index.ts-abc.js'], matches: ['*://*.youtube.com/*'] }] }) },
      tabs: { query: async (query: { url: string[] }) => {
        expect(query.url).toEqual(['*://*.youtube.com/*']);
        return [{ id: 4, url: 'https://www.youtube.com/watch?v=x' }, { id: undefined }, { id: 9, url: 'https://m.youtube.com/watch?v=y' },
          { id: 12, url: 'https://www.youtube.com/watch?v=live-copy' }];
      },
      // Tab 12 already runs a copy connected to this extension; the others do not answer.
      sendMessage: async (tabId: number, message: unknown) => {
        expect(message).toEqual({ type: 'cbv:ping' });
        if (tabId === 12) return true;
        throw new Error('Could not establish connection');
      } },
      scripting: { executeScript: async (details: unknown) => { injected.push(details); if (injected.length === 2) throw new Error('No access'); } },
    };
    await expect(injectIntoOpenTabs(api as never)).resolves.toBe(1);
    expect(injected).toEqual([
      { target: { tabId: 4 }, files: ['assets/index.ts-abc.js'] },
      { target: { tabId: 9 }, files: ['assets/index.ts-abc.js'] },
    ]);
  });
});
