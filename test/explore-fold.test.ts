import { expect, it } from 'vitest';
import { loadExploreOpen, saveExploreOpen } from '../src/panel/fold';

it('defaults to folded and loads the saved choice on a new panel', async () => {
  let saved = {};
  const storage = {
    get: async () => saved,
    set: async (value: object) => { saved = { ...saved, ...value }; },
  };
  expect(await loadExploreOpen(storage)).toBe(false);
  await saveExploreOpen(storage, true);
  expect(await loadExploreOpen(storage)).toBe(true);
  await saveExploreOpen(storage, false);
  expect(await loadExploreOpen(storage)).toBe(false);
});
