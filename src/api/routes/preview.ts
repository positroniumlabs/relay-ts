import { PassThrough } from 'node:stream';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ApiContext } from '../context.js';

const MAX_BUFFERED_BYTES = 8 * 1024 * 1024;

type PreviewSource = 'relay' | 'program';

function servePreviewStream(
  request: FastifyRequest,
  reply: FastifyReply,
  subscribe: (listener: (chunk: Buffer) => void) => () => void,
) {
  const stream = new PassThrough({ highWaterMark: 1024 * 1024 });
  let closed = false;
  const cleanup = () => {
    if (closed) return;
    closed = true;
    unsubscribe();
    stream.end();
  };
  const unsubscribe = subscribe((chunk) => {
    if (closed) return;
    if (stream.writableLength > MAX_BUFFERED_BYTES) {
      cleanup();
      stream.destroy();
      return;
    }
    stream.write(chunk);
  });
  request.raw.once('close', cleanup);

  reply
    .header('content-type', 'video/mp2t')
    .header('cache-control', 'no-store')
    .header('x-accel-buffering', 'no')
    .header('connection', 'keep-alive');
  return reply.send(stream);
}

/**
 * MPEG-TS taps for the dashboard preview:
 * - `relay` (default): raw source tap from MpegTsRelay
 * - `program`: encoded YouTube program output (overlays, CRT, soundboard) via tee muxer
 */
export async function registerPreviewRoutes(app: FastifyInstance, ctx: ApiContext): Promise<void> {
  app.get('/api/preview.ts', async (request, reply) => {
    const rawSource = (request.query as { source?: string } | undefined)?.source;
    const source: PreviewSource = rawSource === 'program' ? 'program' : 'relay';
    if (source === 'program' && !ctx.supervisor.programPreviewReady?.()) {
      return reply.code(503).send({
        error: 'program_preview_unavailable',
        message: 'Programmvorschau erfordert einen laufenden YouTube-Sink.',
      });
    }
    return servePreviewStream(request, reply, (listener) =>
      ctx.supervisor.subscribePreview(listener, source),
    );
  });

  app.get('/api/preview/program.ts', async (request, reply) => {
    if (!ctx.supervisor.programPreviewReady?.()) {
      return reply.code(503).send({
        error: 'program_preview_unavailable',
        message: 'Programmvorschau erfordert einen laufenden YouTube-Sink.',
      });
    }
    return servePreviewStream(request, reply, (listener) =>
      ctx.supervisor.subscribePreview(listener, 'program'),
    );
  });
}
