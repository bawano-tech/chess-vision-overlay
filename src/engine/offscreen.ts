import type { EngineJob } from '../shared/contracts';
import { StockfishEngine, type EngineStatus } from './stockfish-worker';
import type { EngineInfo } from './uci';

interface Search {
  job: EngineJob;
  engine: StockfishEngine;
  status?: EngineStatus;
  lines?: EngineInfo[];
}

const searches = new Map<string, Search>();

function publish(search: Search, payload: object): void {
  const { channel, id } = search.job;
  void chrome.runtime.sendMessage({ type: 'cbv:engine-result', channel, id, ...payload }).catch(() => undefined);
}

function createSearch(job: EngineJob): Search {
  const { threads, hash, lines, background } = job;
  const search: Search = {
    job,
    engine: new StockfishEngine({ threads, hash, lines, moveTimeMs: background ? 150 : undefined },
      status => { search.status = status; publish(search, { status }); },
      lines => { search.lines = lines; publish(search, { lines }); },
      ms => publish(search, { metric: 'first-engine-info', ms }),
      ms => publish(search, { metric: 'engine-restart', ms })),
  };
  return search;
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id || sender.tab || message?.type !== 'cbv:engine-jobs') return;
  const jobs = message.jobs as EngineJob[];
  for (const [channel, search] of searches) {
    if (jobs.some(job => job.channel === channel)) continue;
    search.engine.destroy();
    searches.delete(channel);
  }
  for (const job of jobs) {
    let search = searches.get(job.channel);
    const previous = search?.job;
    if (!search || previous?.threads !== job.threads || previous.hash !== job.hash ||
        previous.lines !== job.lines || previous.background !== job.background) {
      search?.engine.destroy();
      search = createSearch(job);
      searches.set(job.channel, search);
      search.engine.setPosition(job.fen);
    } else if (previous.id !== job.id) {
      search.job = job;
      if (search.status) publish(search, { status: search.status });
      if (previous.fen === job.fen && search.lines) {
        publish(search, { lines: search.lines });
      } else {
        search.lines = undefined;
        search.engine.setPosition(job.fen);
      }
    }
  }
  respond(true);
});
