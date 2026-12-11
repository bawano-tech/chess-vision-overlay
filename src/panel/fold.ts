const EXPLORE_KEY = 'cbv:explore-open';

export async function loadExploreOpen(storage: Pick<chrome.storage.StorageArea, 'get'>): Promise<boolean> {
  return (await storage.get(EXPLORE_KEY))[EXPLORE_KEY] === true;
}

export async function saveExploreOpen(storage: Pick<chrome.storage.StorageArea, 'set'>, open: boolean): Promise<void> {
  await storage.set({ [EXPLORE_KEY]: open });
}
