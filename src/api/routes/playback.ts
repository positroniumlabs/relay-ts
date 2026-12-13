import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { ApiContext } from '../context.js';
import { formatZodError } from '../../core/config/schema.js';
import { NotFoundError, StreamerOfflineError, ValidationError } from '../../utils/errors.js';

const SeekBodySchema = z.object({
  seconds: z.coerce.number().finite().min(0).max(24 * 60 * 60),
});

const EnqueueBodySchema = z.object({
  channel: z.string().min(1).max(300),
  mode: z.enum(['now', 'next', 'end']).optional().default('next'),
});

const FromPlaylistBodySchema = z.object({
  playlist_id: z.string().min(1).max(120),
  mode: z.enum(['replace', 'append']).optional().default('replace'),
  play: z.boolean().optional().default(false),
});

const LoopBodySchema = z.object({
  /** `off` and `all` map onto the existing queue loop flag (#94). */
  loop: z.enum(['off', 'all', 'one']),
});

/**
 * Unified playback control (#94). These routes are the single transport the
 * cockpit uses; `/api/queue/*` and `/api/playlists/*` stay as compatible
 * aliases for Telegram, MCP and older clients.
 */
export async function registerPlaybackRoutes(app: FastifyInstance, ctx: ApiContext): Promise<void> {
  const supervisor = () => ctx.supervisor;

  app.get('/api/playback', async () => supervisor().buildPlaybackState());

  app.post('/api/playback/play', async () => {
    const state = supervisor().buildPlaybackState();
    if (state.paused) {
      return { ok: true, status: await supervisor().resumePlayback() };
    }
    if (state.source === 'queue') {
      const index = state.queue_index ?? 0;
      return { ok: true, status: await supervisor().queuePlay(index) };
    }
    const active = ctx.supervisor.playlistsView().find((playlist) => playlist.active);
    if (active) {
      return { ok: true, status: await supervisor().playPlaylist(active.id) };
    }
    // Nothing is running: the regie queue is the default play surface (#94).
    const queue = supervisor().buildQueueSnapshot();
    const enabled = (supervisor().streamersView?.() ?? [])
      .filter((streamer) => streamer.enabled)
      .sort((a, b) => a.priority - b.priority);
    const liveCandidate =
      enabled.find((s) => s.preferred && s.status.online === true) ??
      enabled.find((s) => s.status.online === true);
    if (queue.entries.length > 0) {
      try {
        return { ok: true, status: await supervisor().queuePlay(queue.index ?? 0) };
      } catch (err) {
        // Stale offline queue entry shouldn't block starting an available live streamer.
        if (!(err instanceof StreamerOfflineError) || !liveCandidate) {
          throw err;
        }
        return { ok: true, status: await supervisor().queuePlayNow(liveCandidate.id) };
      }
    }
    const candidate = liveCandidate ?? enabled.find((s) => s.preferred) ?? enabled[0];
    if (candidate) {
      return { ok: true, status: await supervisor().queuePlayNow(candidate.id) };
    }
    throw new ValidationError('Es ist nichts abspielbar');
  });

  app.post('/api/playback/pause', async () => {
    // The pause screen keeps the queue entry active; resume returns to it.
    return { ok: true, status: await supervisor().showScreen('pause') };
  });

  app.post('/api/playback/resume', async () => {
    return { ok: true, status: await supervisor().resumePlayback() };
  });

  app.post('/api/playback/hold', async () => {
    return { ok: true, status: await supervisor().holdPlayback() };
  });

  app.post('/api/playback/release', async () => {
    return { ok: true, status: await supervisor().resumePlayback() };
  });

  app.post('/api/playback/stop', async () => {
    return { ok: true, status: await supervisor().stop() };
  });

  app.post('/api/playback/next', async () => {
    const state = supervisor().buildPlaybackState();
    if (state.source === 'queue') {
      return { ok: true, status: await supervisor().queueNext() };
    }
    if (state.source === 'playlist') {
      return { ok: true, status: await supervisor().playlistNext() };
    }
    throw new ValidationError('Es läuft keine Wiedergabeliste');
  });

  app.post('/api/playback/previous', async () => {
    const state = supervisor().buildPlaybackState();
    if (state.source === 'queue') {
      return { ok: true, status: await supervisor().queuePrevious() };
    }
    if (state.source === 'playlist') {
      return { ok: true, status: await supervisor().playlistPrevious() };
    }
    throw new ValidationError('Es läuft keine Wiedergabeliste');
  });

  app.post('/api/playback/seek', async (request: FastifyRequest) => {
    const parsed = SeekBodySchema.safeParse(request.body);
    if (!parsed.success) {
      throw new ValidationError(
        `Ungültige Position: ${formatZodError(parsed.error)}`,
        parsed.error.issues,
      );
    }
    const state = supervisor().buildPlaybackState();
    if ((state.source !== 'queue' && state.source !== 'playlist') || state.duration_seconds === null) {
      throw new ValidationError('Seek ist nur für lokale Videos verfügbar');
    }
    const position = Math.min(parsed.data.seconds, Math.max(0, state.duration_seconds - 1));
    return { ok: true, status: await supervisor().seekActiveVideo(position) };
  });

  app.post('/api/playback/loop', async (request: FastifyRequest) => {
    const parsed = LoopBodySchema.safeParse(request.body);
    if (!parsed.success) {
      throw new ValidationError(
        `Ungültiger Loop-Modus: ${formatZodError(parsed.error)}`,
        parsed.error.issues,
      );
    }
    const queue = await supervisor().queueSetLoopMode(parsed.data.loop);
    return { ok: true, queue, state: supervisor().buildPlaybackState() };
  });

  app.post('/api/playback/enqueue', async (request: FastifyRequest) => {
    const parsed = EnqueueBodySchema.safeParse(request.body);
    if (!parsed.success) {
      throw new ValidationError(
        `Ungültiger Eintrag: ${formatZodError(parsed.error)}`,
        parsed.error.issues,
      );
    }
    const queue = await supervisor().queueEnqueue(parsed.data.channel, parsed.data.mode);
    return { ok: true, queue, state: supervisor().buildPlaybackState() };
  });

  app.post('/api/playback/queue-from-playlist', async (request: FastifyRequest) => {
    const parsed = FromPlaylistBodySchema.safeParse(request.body);
    if (!parsed.success) {
      throw new ValidationError(
        `Ungültige Playlist: ${formatZodError(parsed.error)}`,
        parsed.error.issues,
      );
    }
    const queue = await supervisor().queueFromPlaylist(parsed.data.playlist_id, parsed.data.mode);
    if (parsed.data.play && queue.entries.length > 0) {
      const status = await supervisor().queuePlay(0);
      return {
        ok: true,
        queue: supervisor().buildQueueSnapshot(),
        state: supervisor().buildPlaybackState(),
        status,
      };
    }
    return { ok: true, queue, state: supervisor().buildPlaybackState() };
  });

  app.post('/api/playback/queue-now', async (request: FastifyRequest) => {
    const body = request.body as { channel?: string } | undefined;
    const channel = typeof body?.channel === 'string' ? body.channel.trim() : '';
    if (!channel) throw new NotFoundError('Kein Kanal angegeben');
    return { ok: true, status: await supervisor().queuePlayNow(channel) };
  });
}
