/** Zero uses the ordinary elapsed-time scheduler. The other offsets span
 * one 125 ms burst interval, expressed at normal playback speed. */
export function parseCapturePhases(value?: string): number[] {
  if (value === undefined) return [0];
  const parts = value.split(',');
  const phases = parts.map(Number);
  if (parts.some(part => !/^\d+$/.test(part)) ||
      phases.some(phase => phase >= 125) || new Set(phases).size !== phases.length) {
    throw new Error('Use distinct capture phases in milliseconds from 0 to 124');
  }
  return phases;
}

/** Map a frame to an adaptive capture slot on the media clock. Backpressure
 * can skip a slot, but it does not shift the grid for later frames. */
export function captureSlot(mediaTime: number, interval: number, phase: number, playbackRate: number): number {
  return Math.floor((mediaTime * 1000 / playbackRate + 1e-6 - phase) / interval);
}
