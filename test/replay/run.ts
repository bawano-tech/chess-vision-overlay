import { existsSync, readFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { auditMoves, loadRecords, positionKey, replayRecords, type MoveEvidence } from './replay';

interface Checkpoint {
  file: string;
  videoTime: number;
  status: string;
  fen: string | null;
}

const args = process.argv.slice(2).filter(arg => arg !== '--');
const directory = args[0] && resolve(args[0]);
if (!directory || args.length > 2) throw new Error('Usage: npm run replay -- <records-dir> [labels.json]');
const records = loadRecords(join(directory, 'records.jsonl'));
const result = replayRecords(records, directory);
const defaultLabels = new URL(`./labels/${basename(directory, '-records')}.json`, import.meta.url);
const labelsPath = args[1] ?? (existsSync(defaultLabels) ? defaultLabels : undefined);
const labels: { checkpoints: Checkpoint[]; trueGames: number; moveEvidence?: MoveEvidence } | undefined = labelsPath &&
  JSON.parse(readFileSync(labelsPath, 'utf8'));
const checkpoints = labels?.checkpoints.map(checkpoint => {
  const observed = result.positions.findLast(position => position.videoTime <= checkpoint.videoTime);
  const position = positionKey(observed?.fen);
  const matches = checkpoint.status === 'position' ? position === positionKey(checkpoint.fen) : null;
  return { ...checkpoint, observed: position, matches };
}) ?? result.positions;
const labelled = checkpoints.filter(checkpoint => 'matches' in checkpoint && checkpoint.matches !== null);
const matched = labelled.filter(checkpoint => 'matches' in checkpoint && checkpoint.matches).length;
console.log(JSON.stringify({
  metrics: {
    matched, labelled: labelled.length,
    checkpointAccuracy: labelled.length ? matched / labelled.length : null,
    games: result.games.filter(game => !game.parent).length,
    trueGames: labels?.trueGames,
    analysisLines: result.games.filter(game => game.parent).length,
    ...(labels?.moveEvidence && auditMoves(result.games, labels.moveEvidence)),
    moves: result.games.reduce((count, game) => count + game.moves.length, 0),
    uncertainShare: result.positions.filter(position => !position.accepted).length / result.positions.length,
  },
  games: result.games,
  checkpoints,
}, null, 2));
