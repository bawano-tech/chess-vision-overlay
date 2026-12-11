import { expect, it } from 'vitest';
import { captureSlot, parseCapturePhases } from '../src/content/bench-phase';

it('defaults to the production scheduler and validates a list of distinct offsets', () => {
  expect(parseCapturePhases()).toEqual([0]);
  expect(parseCapturePhases('0,25,50,75,100')).toEqual([0, 25, 50, 75, 100]);
  for (const invalid of ['', '0,', '5,5', '20.5', '-1', '125', 'NaN']) {
    expect(() => parseCapturePhases(invalid)).toThrow('capture phases');
  }
});

it('anchors eligibility to media time across skipped frames, adaptive rates and 2× playback', () => {
  expect([0, 0.024, 0.025, 0.149, 0.15, 0.4].map(t => captureSlot(t, 125, 25, 1)))
    .toEqual([-1, -1, 0, 0, 1, 3]);
  expect(captureSlot(0.275, 250, 25, 1)).toBe(1);
  expect(captureSlot(0.5, 500, 25, 1)).toBe(0);
  expect(captureSlot(0.3, 125, 25, 2)).toBe(1);
});
