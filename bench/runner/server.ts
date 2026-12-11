import { createReadStream, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';

export async function servePlayer(videos: string, player: string, oracle: boolean) {
  const server = createServer((request, response) => {
    const path = new URL(request.url ?? '/', 'http://127.0.0.1').pathname;
    const match = /^\/videos\/([\w-]+\.(?:mp4|truth\.json))$/.exec(path);
    if (path !== '/' && (!match || (!oracle && path.endsWith('.json')))) {
      response.writeHead(404).end();
      return;
    }
    const filename = match ? join(videos, match[1]) : player;
    let size: number;
    try {
      size = statSync(filename).size;
    } catch {
      response.writeHead(404).end();
      return;
    }
    const contentType = path.endsWith('.mp4') ? 'video/mp4' : path.endsWith('.json')
      ? 'application/json' : 'text/html; charset=utf-8';
    const range = request.headers.range;
    const bytes = range?.match(/^bytes=(\d+)-(\d*)$/);
    const start = bytes ? Number(bytes[1]) : 0;
    const end = bytes && bytes[2] ? Math.min(Number(bytes[2]), size - 1) : size - 1;
    if ((range && !bytes) || start > end) {
      response.writeHead(416, { 'Content-Range': `bytes */${size}` }).end();
      return;
    }
    response.writeHead(bytes ? 206 : 200, {
      'Content-Type': contentType, 'Content-Length': end - start + 1, 'Accept-Ranges': 'bytes',
      ...(bytes ? { 'Content-Range': `bytes ${start}-${end}/${size}` } : {}),
    });
    if (request.method === 'HEAD') {
      response.end();
      return;
    }
    const stream = createReadStream(filename, { start, end });
    stream.on('error', () => response.destroy());
    response.on('close', () => stream.destroy());
    stream.pipe(response);
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected TCP address');
  return {
    url: `http://127.0.0.1:${address.port}`,
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    },
  };
}
