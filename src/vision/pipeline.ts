// Compatibility adapter for the existing side panel. Vision runs in vision-worker.ts.
import type { VideoRect, VisionSnapshot } from '../shared/contracts';

export interface VisionPerformanceStats {
  fps: number;
  processingMs: number;
  detectorMs: number;
  classifierMs: number;
  confidenceAverage: number;
  lowConfidenceSquares: number;
}

export interface VisionPipelineUpdate {
  fen: string;
  boardRegion: VideoRect;
  change: 'no-change' | 'move' | 'new-game';
  timestamp: number;
  wasFlipped: boolean;
  performance: VisionPerformanceStats;
}

export function legacyUpdate(snapshot: VisionSnapshot): VisionPipelineUpdate | null {
  const game = snapshot.games.find(({ id }) => id === snapshot.current?.gameId);
  if (!game || !snapshot.current || !snapshot.boardRect) return null;
  const move = game.moves[snapshot.current.ply - 1];
  return {
    fen: move?.fenAfter ?? game.startFen,
    boardRegion: snapshot.boardRect,
    change: move ? 'move' : 'new-game',
    timestamp: snapshot.videoTime,
    wasFlipped: game.flipped,
    performance: {
      fps: snapshot.perf.samplesPerSecond,
      processingMs: snapshot.perf.boardMs + snapshot.perf.classifyMs,
      detectorMs: snapshot.perf.boardMs,
      classifierMs: snapshot.perf.classifyMs,
      confidenceAverage: 0,
      lowConfidenceSquares: 0,
    },
  };
}
