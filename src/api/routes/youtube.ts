import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import type { ApiContext } from '../context.js';
import { AppError, ValidationError } from '../../utils/errors.js';
import {
  AutoStartTimeWindowSchema,
  BroadcastTemplateSchema,
  buildAutoLiveSettingsPatch,
  normalizeAutoLiveMode,
  resolveStreamKey,
  resolveYouTubeAutoStartMode,
} from '../../core/config/schema.js';
import { buildBroadcastMetadata } from '../../core/youtube/metadata-builder.js';
import { resolveRelayIngestKey } from '../../core/youtube/ingest.js';
import { renderYouTubeThumbnailSlatePng } from '../../core/youtube/thumbnail-slate.js';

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
  auto_start: z.union([z.boolean(), z.enum(['off', 'always', 'window_only'])]).optional(),
  auto_stop: z.union([z.boolean(), z.enum(['off', 'always', 'idle_only'])]).optional(),
  auto_start_mode: z.enum(['off', 'always', 'window_only']).optional(),
  auto_stop_mode: z.enum(['off', 'always', 'idle_only']).optional(),
  auto_start_window_minutes: z.number().int().min(1).max(1440).optional(),
  auto_start_delay_seconds: z.number().int().min(0).max(3600).optional(),
  auto_stop_delay_seconds: z.number().int().min(0).max(3600).optional(),
  auto_stop_idle_minutes: z.number().int().min(0).max(1440).optional(),
  auto_transition_retries: z.number().int().min(0).max(10).optional(),
  auto_transition_backoff_seconds: z.number().int().min(1).max(60).optional(),
  auto_start_time_window: AutoStartTimeWindowSchema.optional(),
  auto_stop_on_window_end: z.boolean().optional(),
  auto_create_broadcast: z.boolean().optional(),
  auto_update_metadata: z.boolean().optional(),
  metadata_update_mode: z.enum(['on_streamer_change', 'always_on_start', 'off']).optional(),
  metadata_time_mode: z.enum(['broadcast_start', 'switch_time']).optional(),
  metadata_preserve_live_on_reconnect: z.boolean().optional(),
  metadata_update_cooldown_seconds: z.number().int().min(30).max(3600).optional(),
  auto_thumbnail: z.boolean().optional(),
  auto_thumbnail_on_switch: z.boolean().optional(),
  metadata_daily_credit_limit: z.number().int().min(0).max(10000).optional(),
  default_privacy: z.enum(['public', 'unlisted', 'private']).optional(),
  default_dvr: z.boolean().optional(),
  broadcast_template: BroadcastTemplateSchema.optional(),
});

const MetadataPreviewBody = z.object({
  streamer_id: z.string().max(64).optional(),
  tiktok_title: z.string().max(200).optional(),
  template: BroadcastTemplateSchema.optional(),
});

const ThumbnailSlateBody = z.object({
  streamer_id: z.string().max(64).optional(),
  tiktok_title: z.string().max(200).optional(),
  title: z.string().max(120).optional(),
  badge: z.string().max(32).optional(),
  accent_color: z.string().max(32).optional(),
  template: BroadcastTemplateSchema.optional(),
});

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

  app.get('/api/youtube/automation/state', async () => service.automationState());

  app.post('/api/youtube/automation/recheck', writeLimit, async () => {
    ctx.supervisor.triggerAutoLiveRecheck?.();
    return service.automationState();
  });

  app.post('/api/youtube/automation/clear-cooldown', writeLimit, async (request) => {
    const body = z
      .object({ streamer_id: z.string().trim().min(1).max(64).optional() })
      .parse(request.body ?? {});
    ctx.supervisor.clearAutoLiveCooldowns?.(body.streamer_id);
    return service.automationState();
  });

  app.put('/api/youtube/automation/mode', writeLimit, async (request) => {
    const body = z
      .object({
        mode: z.enum(['off', 'assist', 'semi', 'full', 'idle_only', 'takeover']),
      })
      .parse(request.body ?? {});
    const normalizedMode = normalizeAutoLiveMode(body.mode);
    const current = ctx.settingsService.get();
    const patch = buildAutoLiveSettingsPatch(current, normalizedMode);
    const { previous, next } = ctx.settingsService.update({
      online: patch.online,
      youtube: patch.youtube,
    });
    await ctx.supervisor.applySettings?.(next, previous);
    return {
      ok: true,
      mode: normalizedMode,
      switched_monitor_provider: patch.switchedMonitorProvider,
      settings: ctx.settingsService.sanitized(),
      automation: service.automationStatus(),
      state: service.automationState(),
    };
  });

  app.post('/api/youtube/automation/sync-metadata', writeLimit, async (request) => {
    const body = z
      .object({ upload_thumbnail: z.boolean().optional() })
      .parse(request.body ?? {});
    const active = ctx.supervisor.activeYouTubeSyncContext?.();
    const fallbackKey = relayIngestKey(ctx);
    const streamKey = active?.streamKey || fallbackKey;
    return service.syncCurrentMetadataNow(
      streamKey,
      {
        streamer: active?.streamer ?? null,
        tiktokTitle: active?.tiktokTitle ?? '',
      },
      { uploadThumbnail: Boolean(body.upload_thumbnail) },
    );
  });

  app.put('/api/youtube/automation', writeLimit, async (request) => {
    const body = AutomationBody.parse(request.body);
    const current = ctx.settingsService.get().youtube;
    const nextMetaMode =
      body.metadata_update_mode ??
      (body.auto_update_metadata === false
        ? 'off'
        : body.auto_update_metadata === true && current.metadata_update_mode === 'off'
          ? 'on_streamer_change'
          : undefined);
    const nextAutoUpdate =
      nextMetaMode !== undefined
        ? nextMetaMode !== 'off'
        : body.auto_update_metadata;
    const nextAutoStart = body.auto_start_mode ?? body.auto_start;
    const nextAutoStop = body.auto_stop_mode ?? body.auto_stop;
    const prevAutoStartMode = resolveYouTubeAutoStartMode(current.auto_start);
    const nextTimeWindow =
      body.auto_start_time_window ??
      (nextAutoStart === 'window_only'
        ? { ...current.auto_start_time_window, enabled: true }
        : nextAutoStart === 'off' ||
            nextAutoStart === false ||
            (nextAutoStart === 'always' && prevAutoStartMode === 'window_only')
          ? { ...current.auto_start_time_window, enabled: false }
          : undefined);
    const { previous, next } = ctx.settingsService.update({
      youtube: {
        ...current,
        auto_transition: body.mode !== 'off',
        auto_mode: body.mode === 'off' ? (current.auto_mode ?? 'relay_only') : body.mode,
        ...(nextAutoStart === undefined ? {} : { auto_start: nextAutoStart }),
        ...(nextAutoStop === undefined ? {} : { auto_stop: nextAutoStop }),
        ...(body.auto_start_window_minutes === undefined
          ? {}
          : { auto_start_window_minutes: body.auto_start_window_minutes }),
        ...(body.auto_start_delay_seconds === undefined
          ? {}
          : { auto_start_delay_seconds: body.auto_start_delay_seconds }),
        ...(body.auto_stop_delay_seconds === undefined
          ? {}
          : { auto_stop_delay_seconds: body.auto_stop_delay_seconds }),
        ...(body.auto_stop_idle_minutes === undefined
          ? {}
          : { auto_stop_idle_minutes: body.auto_stop_idle_minutes }),
        ...(body.auto_transition_retries === undefined
          ? {}
          : { auto_transition_retries: body.auto_transition_retries }),
        ...(body.auto_transition_backoff_seconds === undefined
          ? {}
          : { auto_transition_backoff_seconds: body.auto_transition_backoff_seconds }),
        ...(nextTimeWindow === undefined ? {} : { auto_start_time_window: nextTimeWindow }),
        ...(body.auto_stop_on_window_end === undefined
          ? {}
          : { auto_stop_on_window_end: body.auto_stop_on_window_end }),
        ...(body.auto_create_broadcast === undefined
          ? {}
          : { auto_create_broadcast: body.auto_create_broadcast }),
        ...(nextAutoUpdate === undefined
          ? {}
          : { auto_update_metadata: nextAutoUpdate }),
        ...(nextMetaMode === undefined
          ? {}
          : { metadata_update_mode: nextMetaMode }),
        ...(body.metadata_time_mode === undefined
          ? {}
          : { metadata_time_mode: body.metadata_time_mode }),
        ...(body.metadata_preserve_live_on_reconnect === undefined
          ? {}
          : { metadata_preserve_live_on_reconnect: body.metadata_preserve_live_on_reconnect }),
        ...(body.metadata_update_cooldown_seconds === undefined
          ? {}
          : { metadata_update_cooldown_seconds: body.metadata_update_cooldown_seconds }),
        ...(body.auto_thumbnail === undefined
          ? {}
          : { auto_thumbnail: body.auto_thumbnail }),
        ...(body.auto_thumbnail_on_switch === undefined
          ? {}
          : { auto_thumbnail_on_switch: body.auto_thumbnail_on_switch }),
        ...(body.metadata_daily_credit_limit === undefined
          ? {}
          : { metadata_daily_credit_limit: body.metadata_daily_credit_limit }),
        ...(body.default_privacy === undefined ? {} : { default_privacy: body.default_privacy }),
        ...(body.default_dvr === undefined ? {} : { default_dvr: body.default_dvr }),
        ...(body.broadcast_template === undefined
          ? {}
          : { broadcast_template: body.broadcast_template }),
      },
    });
    await ctx.supervisor.applySettings?.(next, previous);
    return service.automationStatus();
  });

  app.post('/api/youtube/metadata/preview', async (request) => {
    const body = MetadataPreviewBody.parse(request.body ?? {});
    const template = body.template ?? ctx.settingsService.get().youtube.broadcast_template;
    const streamer =
      (body.streamer_id ? ctx.store.get(body.streamer_id) : undefined) ??
      ctx.store.list()[0] ?? {
        id: 'demo',
        name: 'Demo-Streamer',
        tiktok: 'demo_live',
      };
    const rendered = buildBroadcastMetadata(template, {
      streamer,
      tiktokTitle: body.tiktok_title ?? 'Abend-Stream mit der Community',
    });
    return {
      ...rendered,
      title_length: rendered.title.length,
      description_length: rendered.description.length,
    };
  });

  app.post('/api/youtube/thumbnail/slate/preview', async (request, reply) => {
    const body = ThumbnailSlateBody.parse(request.body ?? {});
    const template = body.template ?? ctx.settingsService.get().youtube.broadcast_template;
    const streamer =
      (body.streamer_id ? ctx.store.get(body.streamer_id) : undefined) ??
      ctx.store.list().find((s) => s.enabled && s.preferred) ??
      ctx.store.list()[0] ?? {
        id: 'demo',
        name: 'Demo-Streamer',
        tiktok: 'demo_live',
      };
    const rendered = buildBroadcastMetadata(template, {
      streamer,
      tiktokTitle: body.tiktok_title ?? 'Abend-Stream mit der Community',
    });
    const png = renderYouTubeThumbnailSlatePng({
      streamerName: streamer.name,
      handle: streamer.tiktok,
      title: body.title?.trim() || rendered.title,
      badge: body.badge?.trim() || 'AUTOLIVE',
      accentColor: body.accent_color,
    });
    return reply
      .header('content-type', 'image/png')
      .header('cache-control', 'no-store')
      .send(png);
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

  app.post('/api/youtube/broadcasts/:id/thumbnail/slate', writeLimit, async (request) => {
    const { id } = IdParams.parse(request.params);
    const body = ThumbnailSlateBody.parse(request.body ?? {});
    const status = ctx.supervisor.buildStatus?.();
    const activeStreamer = status?.active_streamer_id
      ? ctx.store.get(status.active_streamer_id)
      : undefined;
    const streamer =
      (body.streamer_id ? ctx.store.get(body.streamer_id) : undefined) ??
      activeStreamer ??
      ctx.store.list().find((s) => s.enabled && s.preferred) ??
      ctx.store.list()[0] ?? {
        id: 'relay',
        name: 'RELAY Live',
        tiktok: '',
      };
    const list = await service.broadcasts().catch(() => null);
    const currentBroadcast = list?.items.find((b) => b.id === id);
    const template = body.template ?? ctx.settingsService.get().youtube.broadcast_template;
    const fallbackTitle = buildBroadcastMetadata(template, {
      streamer,
      tiktokTitle: body.tiktok_title ?? undefined,
    }).title;
    const png = renderYouTubeThumbnailSlatePng({
      streamerName: streamer.name,
      handle: streamer.tiktok,
      title: body.title?.trim() || currentBroadcast?.title || fallbackTitle,
      badge: body.badge?.trim() || 'AUTOLIVE',
      accentColor: body.accent_color,
    });
    return service.setBroadcastThumbnail(id, png, 'image/png');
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
