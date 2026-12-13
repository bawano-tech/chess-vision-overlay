type InjectApi = Pick<typeof chrome, 'runtime' | 'tabs' | 'scripting'>;

/**
 * Chrome only runs content scripts in pages loaded after the extension starts. After an
 * install, update or reload, put the content script into YouTube tabs that are already open,
 * so they work without a page reload. Returns how many tabs received it.
 */
export async function injectIntoOpenTabs(api: InjectApi): Promise<number> {
  const scripts = api.runtime.getManifest().content_scripts ?? [];
  let count = 0;
  for (const { js, matches } of scripts) {
    if (!js?.length || !matches?.length) continue;
    for (const tab of await api.tabs.query({ url: matches })) {
      if (tab.id === undefined) continue;
      // A copy already connected to this extension answers; only empty or orphaned tabs need one.
      const alive = await api.tabs.sendMessage(tab.id, { type: 'cbv:ping' }, { frameId: 0 })
        .then(answer => answer === true, () => false);
      if (alive) continue;
      try {
        await api.scripting.executeScript({ target: { tabId: tab.id }, files: js });
        count++;
      } catch {
        // Tabs Chrome will not let extensions script (error pages, discarded tabs) keep the old state.
      }
    }
  }
  return count;
}
