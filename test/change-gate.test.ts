import { expect, it } from 'vitest';
import { ChangeGate } from '../src/vision/change-gate';

function image(offset = 0, piece = false) {
  const data = new Float32Array(256 * 256).fill(100);
  for (let y = 0; y < 32; y++) {
    for (let x = 0; x < 32; x++) data[y * 256 + x] = 100 + offset + (piece && x > 8 && x < 24 && y > 7 && y < 25 ? 85 : 0);
  }
  return { width: 256, height: 256, data };
}

it('waits for one still sample, ignores a square tint and dates changes to their first appearance', () => {
  const gate = new ChangeGate();
  const rect = { x: 0, y: 0, width: 256, height: 256 };
  expect(gate.sample(image(), rect, 0)).toMatchObject({ classify: false });
  expect(gate.sample(image(), rect, 0.125)).toMatchObject({ classify: true, firstSeen: 0 });
  gate.accept();
  expect(gate.sample(image(22), rect, 1)).toMatchObject({ classify: false, moving: false });
  expect(gate.sample(image(22, true), rect, 2)).toMatchObject({ classify: false, moving: true });
  expect(gate.sample(image(20, true), rect, 2.125)).toMatchObject({ classify: true, firstSeen: 2 });
  gate.accept();
  expect(gate.sample(image(22, true), rect, 2.25)).toMatchObject({ classify: false, moving: false });
});

it('reports only tiles changed relative to the accepted board', () => {
  const gate = new ChangeGate();
  const rect = { x: 0, y: 0, width: 256, height: 256 };
  gate.sample(image(), rect, 0);
  expect(gate.sample(image(), rect, 0.1).squares).toHaveLength(64);
  gate.accept();
  gate.sample(image(22, true), rect, 1);
  expect(gate.sample(image(22, true), rect, 1.1).squares).toEqual([0]);
});

it('ignores a tint that changes the contrast of an unchanged piece', () => {
  const gate = new ChangeGate();
  const rect = { x: 0, y: 0, width: 256, height: 256 };
  gate.sample(image(0, true), rect, 0);
  gate.sample(image(0, true), rect, 0.1);
  gate.accept();
  const tinted = image(0, true);
  for (let y = 0; y < 32; y++) {
    for (let x = 0; x < 32; x++) tinted.data[y * 256 + x] = 50 + 0.6 * tinted.data[y * 256 + x];
  }
  expect(gate.sample(tinted, rect, 1)).toMatchObject({ classify: false, moving: false, squares: [] });
});

it('offers a moving two-square transition for legal-move validation before the still sample', () => {
  const gate = new ChangeGate();
  const rect = { x: 0, y: 0, width: 256, height: 256 };
  const initial = image(0, true);
  gate.sample(initial, rect, 0);
  gate.sample(initial, rect, 0.125);
  gate.accept();
  const moved = image();
  for (let y = 0; y < 32; y++) {
    for (let x = 0; x < 32; x++) moved.data[y * 256 + 32 + x] = initial.data[y * 256 + x];
  }
  expect(gate.sample(moved, rect, 1)).toMatchObject({
    classify: false, tryMove: true, moving: true, firstSeen: 1, squares: [0, 1],
  });
});
