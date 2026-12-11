import { expect, it, vi } from 'vitest';
import { OffscreenEngine } from '../src/background/offscreen-engine';

it('serializes create, reuses a document and closes only when idle', async () => {
  let open = false;
  const api = {
    exists: async () => open,
    create: vi.fn(async () => { open = true; }),
    close: vi.fn(async () => { open = false; }),
    send: vi.fn(async (_jobs: unknown) => {}),
    idle: vi.fn(async (_enabled: boolean) => {}),
  };
  const engine = new OffscreenEngine(api);
  const job = { channel: 'tab:1', id: 'position', fen: 'fen', threads: 2, hash: 64, lines: 3, background: false };
  await Promise.all([engine.update([job], true), engine.update([job], true), engine.closeIfIdle()]);
  expect(api.create).toHaveBeenCalledTimes(1);
  expect(api.send).toHaveBeenCalledWith([job]);
  expect(api.close).not.toHaveBeenCalled();
  await engine.update([], false);
  expect(api.send).toHaveBeenLastCalledWith([]);
  expect(api.idle).toHaveBeenLastCalledWith(true);
  await engine.closeIfIdle();
  expect(api.close).toHaveBeenCalledTimes(1);
  await engine.update([{ ...job, fen: null }], false);
  expect(api.create).toHaveBeenCalledTimes(1);
  await engine.update([job], true);
  expect(api.create).toHaveBeenCalledTimes(2);
});
