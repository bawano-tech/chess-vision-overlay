import type { EngineInfo } from '../engine/uci';

export function whiteScore(info: EngineInfo, blackTurn: boolean): number {
  return blackTurn ? -info.score.value : info.score.value;
}

export function whiteShare(info: EngineInfo, blackTurn: boolean): number {
  const score = whiteScore(info, blackTurn);
  return info.score.type === 'mate' ? Number(score > 0) : 1 / (1 + Math.exp(-score / 230));
}
