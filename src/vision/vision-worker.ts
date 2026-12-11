import type { VisionPerf, VisionState } from '../shared/contracts';
import { BoardFinder, type GrayImage } from './board-finder';
import { enhancePieceContrast, openingContrastNeeded, recoverOpeningColours } from './board-contrast';
import { ChangeGate } from './change-gate';
import { OnnxSquareClassifier, type IncrementalSquareClassifier } from './classifier';
import { rgbaToGray } from './fenshot-tiles';
import type { FrameContext, FrameSample, WorkerSnapshot } from './frame-messages';
import { GameTracker } from './game-tracker';
import { inferMoveHighlights, inferOrientation, openingOrientation, turnAfterHighlights } from './orientation';

const surface = new OffscreenCanvas(1, 1);
const drawing = surface.getContext('2d', { willReadFrequently: true })!;
const finder = new BoardFinder();
const gate = new ChangeGate();
let tracker = new GameTracker();
let context: FrameContext = { epoch: 0, videoId: '', videoTime: 0, playback: 'idle' };
let flipOverride: boolean | null = null;
let flipped: boolean | undefined;
let readOrientation = true;
let pieceContrast = false;
let triedOpeningContrast = false;
let probeOpening = true;
let uncertain = false;
let classifier: Promise<IncrementalSquareClassifier> | undefined;
let retryFull = false;
let stableProbabilities: Float32Array | undefined;
let pendingSeek = false;
let seekingPosition = false;
let lastChange = 0;
let moving = false;
let samples: number[] = [];
let lastReportedState: VisionState | undefined;
let firstChangeAt: number | undefined;
let boardMissingSince: number | undefined;
let openingBoundary: number | undefined;
const timings = { board: [] as number[], classify: [] as number[], latency: [] as number[] };

function measure(values: number[], time: number): void {
  values.push(time);
  if (values.length > 31) values.shift();
}

function median(values: number[]): number {
  return values.length ? [...values].sort((a, b) => a - b)[values.length >> 1] : 0;
}

function send(changed = false): void {
  const playback = context.playback;
  const state: VisionState = playback === 'idle' || playback === 'ad' || playback === 'paused' ? playback :
    !finder.rect ? 'searching' : (uncertain || playback === 'seeking') ? 'uncertain' : 'tracking';
  const now = performance.now();
  samples = samples.filter((time) => time >= now - 5000);
  const perf: VisionPerf = {
    samplesPerSecond: samples.length / 5,
    pageMsPerSample: 0,
    boardMs: median(timings.board),
    classifyMs: median(timings.classify),
    latencyMs: median(timings.latency),
  };
  const message: WorkerSnapshot = {
    epoch: context.epoch,
    burst: moving,
    still: !uncertain && performance.now() - lastChange >= 10000,
    changed: changed || state !== lastReportedState,
    snapshot: {
      type: 'cbv:vision-snapshot', videoId: context.videoId, videoTime: context.videoTime,
      state, boardRect: finder.rect, games: tracker.games,
      current: seekingPosition || playback === 'seeking' ? null : tracker.current,
      perf,
    },
  };
  lastReportedState = state;
  self.postMessage({ type: 'snapshot', message });
}

function update(next: FrameContext): void {
  const newVideo = context.videoId !== next.videoId;
  const playbackChanged = context.playback !== next.playback;
  const changedEpoch = context.epoch !== next.epoch;
  context = next;
  if (next.flipOverride !== undefined) flipOverride = next.flipOverride;
  if (newVideo) {
    tracker = new GameTracker();
    flipped = undefined;
    pieceContrast = false;
    pendingSeek = false;
    seekingPosition = false;
    samples = [];
    Object.values(timings).forEach((list) => { list.length = 0; });
  }
  if (newVideo || next.reset) {
    boardMissingSince = undefined;
    openingBoundary = undefined;
    finder.reset();
    readOrientation = true;
    triedOpeningContrast = false;
    probeOpening = true;
    stableProbabilities = undefined;
    retryFull = false;
    gate.reset();
    moving = false;
    lastChange = performance.now();
    firstChangeAt = undefined;
    if (next.reset === 'seek' && !newVideo) {
      pendingSeek = true;
      seekingPosition = true;
    }
    uncertain = pendingSeek;
  }
  if (!newVideo && next.flipOverride !== undefined) {
    stableProbabilities = undefined;
    retryFull = false;
    gate.reset();
    if (flipOverride === null) flipped = undefined;
    pendingSeek = true;
    seekingPosition = true;
    uncertain = true;
  }
  if (changedEpoch || playbackChanged) send(true);
}

function classifierForBoard(): Promise<IncrementalSquareClassifier> {
  classifier ??= OnnxSquareClassifier.load().catch((error: unknown) => {
    classifier = undefined;
    throw error;
  });
  return classifier;
}

async function analyze(sample: FrameSample): Promise<void> {
  if (sample.epoch !== context.epoch) return;
  let image: ImageBitmap;
  if (sample.type === 'cbv:bitmap') {
    image = sample.image;
  } else {
    const init = { ...sample.frame, transfer: [sample.bytes] };
    const frame = new VideoFrame(sample.bytes, init);
    try {
      image = await createImageBitmap(frame, {
        resizeWidth: sample.mode === 'search' ? 640 : 512,
        resizeHeight: sample.mode === 'search' ? Math.max(1, Math.round(640 * sample.captureRect.height / sample.captureRect.width)) : 512,
        resizeQuality: 'low',
      });
    } finally {
      frame.close();
    }
  }
  let rgba: ImageData;
  try {
    if (sample.epoch !== context.epoch) return;
    if (surface.width !== image.width) surface.width = image.width;
    if (surface.height !== image.height) surface.height = image.height;
    drawing.drawImage(image, 0, 0);
    rgba = drawing.getImageData(0, 0, image.width, image.height);
  } finally {
    image.close();
  }
  const gray = rgbaToGray(rgba.data, rgba.width, rgba.height);
  const started = performance.now();
  const before = finder.rect;
  const found = sample.mode === 'search' ? finder.search(gray, sample.captureRect) : finder.check(gray, sample.captureRect);
  measure(timings.board, performance.now() - started);
  samples.push(performance.now());
  context.videoTime = sample.videoTime;
  const rect = found && finder.localRect(gray, sample.captureRect);
  if (!finder.rect && tracker.current) boardMissingSince ??= sample.videoTime;
  if (!rect || sample.mode === 'search') {
    if (rect) {
      if (boardMissingSince !== undefined) {
        // A short loss of the crop is typically a layout change. Keep that
        // game live and reserve opening recovery for a real boardless gap.
        openingBoundary = sample.videoTime - boardMissingSince >= 1 ? sample.videoTime : undefined;
        boardMissingSince = undefined;
      }
      readOrientation = true;
      probeOpening = true;
      triedOpeningContrast = false;
      void classifierForBoard().catch(() => {});
    }
    // The following, higher-resolution crop refines the rectangle before
    // opening the change gate. All subsequent thumbnails use the same scale.
    stableProbabilities = undefined;
    retryFull = false;
    gate.reset();
    firstChangeAt = undefined;
    uncertain = !found && !!tracker.current;
    send(before !== finder.rect);
    return;
  }

  const decision = gate.sample(gray, rect, sample.videoTime);
  moving = decision.moving;
  if (moving) {
    lastChange = performance.now();
    firstChangeAt ??= sample.sentAt;
  }
  const early = !decision.classify && decision.tryMove && !!tracker.current && !seekingPosition;
  // An exact opening is safe to recognize from the first verified crop.
  // Mid-game entry still waits for the change gate to settle.
  const openingProbe = probeOpening && !decision.classify && !seekingPosition;
  probeOpening = false;
  if (!decision.classify && !early && !openingProbe) {
    if (!decision.moving) {
      firstChangeAt = undefined;
      if (stableProbabilities && !pendingSeek) {
        uncertain = false;
        retryFull = false;
      }
    }
    send(before !== finder.rect);
    return;
  }

  const reader = await classifierForBoard();
  if (sample.epoch !== context.epoch) return;

  const crop = drawing.getImageData(Math.round(rect.x), Math.round(rect.y),
    Math.round(rect.x + rect.width) - Math.round(rect.x), Math.round(rect.y + rect.height) - Math.round(rect.y));
  const classifyAt = performance.now();
  const incremental = !!reader.classifyChanged && !!stableProbabilities && !retryFull;
  let usePieceContrast = pieceContrast;
  const classifierInput = (squares?: readonly number[]) => usePieceContrast
    ? enhancePieceContrast(crop, squares && squares.length <= 16 ? squares : undefined)
    : crop;
  let probabilities = await (incremental ?
    reader.classifyChanged!(classifierInput(decision.squares), decision.squares, stableProbabilities) :
    reader.classify(classifierInput()));
  if (sample.epoch !== context.epoch) return;
  const previous = tracker.current;
  let orientation = flipped;
  const firstSeen = Math.max(decision.firstSeen, sample.videoTime - 0.6);
  let opening = readOrientation ? openingOrientation(probabilities) : undefined;
  if (!early && (usePieceContrast || !triedOpeningContrast)) {
    const orientations = flipOverride === null ? [false, true] : [flipOverride];
    const candidate = orientations.find(flipped => openingContrastNeeded(probabilities, flipped));
    if (candidate !== undefined) {
      triedOpeningContrast = true;
      const enhanced = usePieceContrast ? probabilities : await reader.classify(enhancePieceContrast(crop));
      if (sample.epoch !== context.epoch) return;
      const recovered = recoverOpeningColours(enhanced, candidate);
      if (recovered) {
        usePieceContrast = true;
        probabilities = recovered;
        opening = candidate;
      }
    }
  }
  const openingOnly = openingProbe && (opening === undefined || (flipOverride !== null && flipOverride !== opening));
  if (openingOnly && openingBoundary === undefined) {
    send(before !== finder.rect);
    return;
  }
  const read = (transitionOnly: boolean) => {
    const board: GrayImage | undefined = flipOverride === null && readOrientation && opening === undefined
      ? rgbaToGray(crop.data, crop.width, crop.height) : undefined;
    orientation = flipOverride ?? opening ?? inferOrientation(probabilities, board, readOrientation ? undefined : flipped, crop);
    // A broadcast can cut to a new game with the board rotated. Only an
    // explicit seek or flip override should restore the old opening.
    if (pendingSeek) {
      tracker.seek();
      seekingPosition = true;
    }
    pendingSeek = false;
    const highlights = inferMoveHighlights(crop, probabilities);
    return tracker.read(probabilities, firstSeen, orientation, turnAfterHighlights(highlights), {
      highlights, transitionOnly, movingSquares: early ? decision.movingSquares : [],
      openingOnly,
      openingBoundary: flipOverride === null && !seekingPosition ? openingBoundary : undefined,
    });
  };
  let accepted = read(early || incremental);
  if (openingOnly && !accepted) {
    send(before !== finder.rect);
    return;
  }
  if (!accepted && incremental && !early) {
    // A changed source or destination can be missed by the thumbnail gate.
    // Retry the whole board while this settled image is available.
    probabilities = await reader.classify(classifierInput());
    if (sample.epoch !== context.epoch) return;
    opening = readOrientation ? openingOrientation(probabilities) : undefined;
    accepted = read(false);
  }
  measure(timings.classify, performance.now() - classifyAt);
  if (!early || previous !== tracker.current) {
    uncertain = !accepted;
    retryFull = !accepted;
    if (accepted) {
      seekingPosition = false;
      openingBoundary = undefined;
      readOrientation = false;
      pieceContrast = usePieceContrast;
      gate.accept();
      stableProbabilities = probabilities;
      flipped = orientation;
      if (previous !== tracker.current && firstChangeAt !== undefined) {
        measure(timings.latency, performance.timeOrigin + performance.now() - firstChangeAt);
      }
      firstChangeAt = undefined;
    }
  }
  send(previous !== tracker.current || before !== finder.rect);
}

self.onmessage = ({ data }: MessageEvent<FrameSample | { type: 'context'; context: FrameContext }>) => {
  if (data.type === 'context') {
    update(data.context);
    return;
  }
  void analyze(data).catch((error: unknown) => {
    if (data.epoch !== context.epoch) return;
    uncertain = true;
    self.postMessage({ type: 'error', message: String(error) });
    send(true);
  }).finally(() => {
    if (data.type === 'cbv:bitmap') data.image.close();
    self.postMessage({ type: 'done', sequence: data.sequence });
  });
};
