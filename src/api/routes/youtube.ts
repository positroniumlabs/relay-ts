import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import type { ApiContext } from '../context.js';
import { AppError, ValidationError } from '../../utils/errors.js';
import {
  YouTubeAutopilotSettingsSchema,
  resolveStreamKey,
} from '../../core/config/schema.js';
import { resolveRelayIngestKey } from '../../core/youtube/ingest.js';

const CallbackQuery = z.object({
  code: z.string().max(2048).optional(),
  state: z.string().max(512).optional(),
  error: z.string().max(120).optional(),
});

const IdParams = z.object({ id: z.string().min(1).max(64) });

const CreateBroadcastBody = z.object({
  title: z.string().trim().min(1).max(100),
  description: z.string().max(5000).optional(),
  scheduled_start: z.string().min(1).max(64),
  privacy: z.enum(['public', 'unlisted', 'private']).optional(),
  enable_dvr: z.boolean().optional(),
  enable_auto_start: z.boolean().optional(),
  enable_auto_stop: z.boolean().optional(),
  streamer_id: z.string().min(1).max(64).optional(),
});

const UpdateBroadcastBody = z.object({
  title: z.string().trim().min(1).max(100).optional(),
  description: z.string().max(5000).optional(),
  scheduled_start: z.string().min(1).max(64).optional(),
  privacy: z.enum(['public', 'unlisted', 'private']).optional(),
});

const TransitionBody = z.object({
  status: z.enum(['testing', 'live', 'complete']),
});

const AssignBody = z.object({
  streamer_id: z.string().min(1).max(64),
});

const AutomationBody = z.object({
  mode: z.enum(['off', 'relay_only', 'all']),
  auto_start: z.boolean().optional(),
  auto_stop: z.boolean().optional(),
});

const AutopilotUpdateBody = YouTubeAutopilotSettingsSchema.partial();

const AutopilotEvaluateBody = z
  .object({
    dry_run: z.boolean().optional(),
  })
  .optional();

const ChatQuery = z.object({
  broadcast_id: z.string().min(1).max(64),
  page_token: z.string().max(512).optional(),
});

function streamerKey(ctx: ApiContext, id: string): string {
  const streamer = ctx.store.require(id);
  const { key } = resolveStreamKey(streamer);
  if (!key) {
    throw new ValidationError(`Für Streamer "${id}" ist kein YouTube-Key hinterlegt`);
  }
  return key;
}

/**
 * Broadcasts created through RELAY must use the ingest RELAY is actually
 * streaming to. Prefer the active streamer, then the preferred one, then the
 * first enabled streamer with a key. Only fall back to YOUTUBE_STREAM_KEY.
 */
function relayIngestKey(ctx: ApiContext): string {
  return resolveRelayIngestKey(
    ctx.store,
    ctx.supervisor.buildStatus?.().active_streamer_id ?? null,
  );
}

/**
 * YouTube OAuth and broadcast management (#18). The callback is the only
 * public endpoint: Google redirects the browser there without a dashboard
 * session, so it is protected by the single-use OAuth state and PKCE instead
 * of the cookie.
 */
export async function registerYouTubeRoutes(app: FastifyInstance, ctx: ApiContext): Promise<void> {
  const service = ctx.youtubeAuth;
  if (!service) return;

  const writeLimit = { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } };

  app.get('/api/youtube/status', async () => service.status());

  app.put('/api/youtube/automation', writeLimit, async (request) => {
    const body = AutomationBody.parse(request.body);
    const current = ctx.settingsService.get().youtube;
    ctx.settingsService.update({
      youtube: {
        ...current,
        auto_transition: body.mode !== 'off',
        auto_mode: body.mode === 'off' ? (current.auto_mode ?? 'relay_only') : body.mode,
        ...(body.auto_start === undefined ? {} : { auto_start: body.auto_start }),
        ...(body.auto_stop === undefined ? {} : { auto_stop: body.auto_stop }),
      },
    });
    return service.automationStatus();
  });

  app.get('/api/youtube/autopilot', async () => {
    if (!ctx.autopilot) {
      throw new AppError('autopilot_unavailable', 'YouTube Autopilot nicht verfügbar', 503);
    }
    return ctx.autopilot.status();
  });

  app.put('/api/youtube/autopilot', writeLimit, async (request) => {
    if (!ctx.autopilot) {
      throw new AppError('autopilot_unavailable', 'YouTube Autopilot nicht verfügbar', 503);
    }
    const patch = AutopilotUpdateBody.parse(request.body ?? {});
    const current = ctx.settingsService.get().youtube;
    ctx.settingsService.update({
      youtube: {
        ...current,
        autopilot: {
          ...current.autopilot,
          ...patch,
        },
      },
    });
    ctx.autopilot.rescheduleTimer();
    if (patch.mode && patch.mode !== 'off') {
      await ctx.autopilot.evaluateNow({ trigger: 'settings_update' });
    }
    return ctx.autopilot.status();
  });

  app.post('/api/youtube/autopilot/evaluate', writeLimit, async (request) => {
    if (!ctx.autopilot) {
      throw new AppError('autopilot_unavailable', 'YouTube Autopilot nicht verfügbar', 503);
    }
    const body = AutopilotEvaluateBody.parse(request.body);
    if (body?.dry_run) {
      return ctx.autopilot.dryRun();
    }
    return ctx.autopilot.evaluateNow({ trigger: 'manual_api' });
  });

  app.post('/api/youtube/autopilot/proposals/:id/approve', writeLimit, async (request) => {
    if (!ctx.autopilot) {
      throw new AppError('autopilot_unavailable', 'YouTube Autopilot nicht verfügbar', 503);
    }
    const { id } = IdParams.parse(request.params);
    return ctx.autopilot.approveProposal(id);
  });

  app.post('/api/youtube/autopilot/proposals/:id/reject', writeLimit, async (request) => {
    if (!ctx.autopilot) {
      throw new AppError('autopilot_unavailable', 'YouTube Autopilot nicht verfügbar', 503);
    }
    const { id } = IdParams.parse(request.params);
    return ctx.autopilot.rejectProposal(id);
  });

  app.post('/api/youtube/autopilot/ai/test', writeLimit, async () => {
    if (!ctx.director) {
      throw new AppError('director_unavailable', 'KI-Agent nicht verfügbar', 503);
    }
    return ctx.director.testConnection();
  });

  app.get('/api/youtube/broadcasts', async () => service.broadcasts());

  app.get(
    '/api/youtube/chat',
    { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } },
    async (request) => {
      const query = ChatQuery.parse(request.query ?? {});
      return service.liveChatMessages(query.broadcast_id, query.page_token);
    },
  );

  app.post('/api/youtube/broadcasts', writeLimit, async (request) => {
    const body = CreateBroadcastBody.parse(request.body);
    const key = body.streamer_id ? streamerKey(ctx, body.streamer_id) : relayIngestKey(ctx);
    return service.createBroadcast(
      {
        title: body.title,
        description: body.description,
        scheduled_start: body.scheduled_start,
        privacy: body.privacy,
        enable_dvr: body.enable_dvr,
        enable_auto_start: body.enable_auto_start,
        enable_auto_stop: body.enable_auto_stop,
      },
      key,
    );
  });

  app.put('/api/youtube/broadcasts/:id', writeLimit, async (request) => {
    const { id } = IdParams.parse(request.params);
    const patch = UpdateBroadcastBody.parse(request.body);
    return service.updateBroadcastById(id, patch);
  });

  app.post('/api/youtube/broadcasts/:id/publish', writeLimit, async (request) => {
    const { id } = IdParams.parse(request.params);
    return service.publishBroadcast(id);
  });

  app.post('/api/youtube/broadcasts/:id/thumbnail', writeLimit, async (request, reply) => {
    const { id } = IdParams.parse(request.params);
    let upload;
    try {
      upload = await request.file({ limits: { fileSize: 2 * 1024 * 1024 } });
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === 'FST_REQ_FILE_TOO_LARGE') {
        return reply.code(413).send({
          error: { code: 'file_too_large', message: 'Thumbnail darf maximal 2 MB groß sein' },
        });
      }
      throw error;
    }
    if (!upload) {
      return reply.code(400).send({
        error: { code: 'validation_failed', message: 'Keine Datei übermittelt' },
      });
    }
    if (upload.file.truncated) {
      return reply.code(413).send({
        error: { code: 'file_too_large', message: 'Thumbnail darf maximal 2 MB groß sein' },
      });
    }

    const buffer = await upload.toBuffer().catch((error) => {
      const code = (error as { code?: string }).code;
      if (code === 'FST_REQ_FILE_TOO_LARGE') return null;
      throw error;
    });
    if (!buffer || buffer.length > 2 * 1024 * 1024) {
      return reply.code(413).send({
        error: { code: 'file_too_large', message: 'Thumbnail darf maximal 2 MB groß sein' },
      });
    }
    if (buffer.length === 0) {
      return reply.code(400).send({
        error: { code: 'validation_failed', message: 'Datei ist leer' },
      });
    }

    let mimeType: 'image/jpeg' | 'image/png' | null = null;
    if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
      mimeType = 'image/jpeg';
    } else if (
      buffer.length >= 8 &&
      buffer[0] === 0x89 &&
      buffer[1] === 0x50 &&
      buffer[2] === 0x4e &&
      buffer[3] === 0x47 &&
      buffer[4] === 0x0d &&
      buffer[5] === 0x0a &&
      buffer[6] === 0x1a &&
      buffer[7] === 0x0a
    ) {
      mimeType = 'image/png';
    }

    if (!mimeType) {
      return reply.code(400).send({
        error: {
          code: 'invalid_file_type',
          message: 'Nur JPEG- oder PNG-Dateien werden unterstützt',
        },
      });
    }

    return service.setBroadcastThumbnail(id, buffer, mimeType);
  });

  app.post('/api/youtube/broadcasts/:id/transition', writeLimit, async (request) => {
    const { id } = IdParams.parse(request.params);
    const { status } = TransitionBody.parse(request.body);
    return service.transitionBroadcastById(id, status);
  });

  app.post('/api/youtube/broadcasts/:id/assign', writeLimit, async (request) => {
    const { id } = IdParams.parse(request.params);
    const { streamer_id } = AssignBody.parse(request.body);
    return service.assignBroadcast(id, streamerKey(ctx, streamer_id));
  });

  app.delete('/api/youtube/broadcasts/:id', writeLimit, async (request) => {
    const { id } = IdParams.parse(request.params);
    await service.deleteBroadcastById(id);
    return { ok: true };
  });

  app.get(
    '/api/youtube/oauth/start',
    { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } },
    async (request) => {
      const forwardedHost = request.headers['x-forwarded-host'];
      const host = (Array.isArray(forwardedHost) ? forwardedHost[0] : forwardedHost) ?? request.headers.host;
      const forwardedProto = request.headers['x-forwarded-proto'];
      const proto =
        (Array.isArray(forwardedProto) ? forwardedProto[0] : forwardedProto)?.split(',')[0]?.trim() ||
        request.protocol ||
        'https';
      const redirectUriOverride =
        host && !/^(localhost|127\.0\.0\.1)(:|$)/i.test(host)
          ? `${proto}://${host}/api/youtube/oauth/callback`
          : undefined;
      return service.begin(redirectUriOverride);
    },
  );

  app.get(
    '/api/youtube/oauth/callback',
    { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const parsed = CallbackQuery.safeParse(request.query ?? {});
      if (!parsed.success) {
        throw new AppError('youtube_invalid_callback', 'Ungültige OAuth-Antwort', 400);
      }
      const result = await service.complete(parsed.data);
      const target = result.ok
        ? '/#/youtube?connected=1'
        : `/#/youtube?error=${encodeURIComponent(result.reason)}`;
      return reply.code(302).header('location', target).header('cache-control', 'no-store').send();
    },
  );

  app.post('/api/youtube/oauth/disconnect', async () => {
    await service.disconnect();
    return service.status();
  });
}
