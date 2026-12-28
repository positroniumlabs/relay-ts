import { z } from 'zod';
import {
  AutoStartTimeWindowSchema,
  BroadcastTemplateSchema,
  OverlaysSettingsSchema,
} from '../../core/config/schema.js';

export type Schema = Record<string, unknown>;
export type Operation = Record<string, unknown>;

export const STATUS_STATES = [
  'idle',
  'starting',
  'live',
  'reconnecting',
  'paused',
  'stopping',
  'error',
] as const;
export const PERIODS = ['today', '24h', '7d', '30d', 'all'] as const;

export function schemaOf(schema: z.ZodTypeAny): Schema {
  const converted = z.toJSONSchema(schema, {
    target: 'draft-2020-12',
    io: 'input',
  }) as Record<string, unknown>;
  const { $schema: _schema, ...rest } = converted;
  return rest;
}

export function ref(name: string): Schema {
  return { $ref: `#/components/schemas/${name}` };
}

export function errorResponse(description: string): Schema {
  return {
    description,
    content: { 'application/json': { schema: ref('Error') } },
  };
}

export function jsonResponse(schema: Schema | string, description = 'OK'): Schema {
  return {
    description,
    content: {
      'application/json': { schema: typeof schema === 'string' ? ref(schema) : schema },
    },
  };
}

export function body(schema: Schema | string, contentType = 'application/json'): Schema {
  return {
    required: true,
    content: {
      [contentType]: { schema: typeof schema === 'string' ? ref(schema) : schema },
    },
  };
}

export function pathParameters(path: string): Schema[] {
  return [...path.matchAll(/:([A-Za-z0-9_]+)/g)].map((match) => ({
    name: match[1] ?? '',
    in: 'path',
    required: true,
    schema: { type: 'string' },
  }));
}

export const LoginBody = z.object({
  password: z.string().min(1),
  totp_code: z.string().max(32).optional(),
});
export const TotpEnableBody = z.object({ code: z.string().min(6).max(16) });
export const TotpDisableBody = z.object({ password: z.string().min(1) });
export const TelegramCheckBody = z.object({ token: z.string().min(1) });
export const TelegramWebAppBody = z.object({
  init_data: z.string().describe('Telegram WebApp initData query string'),
});
export const ChatTestBody = z.object({
  username: z.string().max(40).optional(),
  text: z.string().max(300).optional(),
});
export const EarningsPeriodBody = z.object({ period: z.enum(PERIODS) });
export const QuickStartBody = z.object({
  tiktok: z.string().min(1),
  youtube_key: z.string().min(1),
  name: z.string().optional(),
  quality: z.enum(['best', '1080p', '720p', '480p', '360p']).optional(),
});
export const BulkAddBody = z.object({
  channels: z.array(z.string().min(1)).min(1).max(200),
  playlist_id: z.string().optional(),
});
export const PausePreviewBody = z.object({
  screen: z.enum(['pause', 'startup']).optional(),
  situation: z.enum(['disconnect', 'offline', 'manual', 'default']).optional(),
  text: z.string().max(200).optional(),
  subtext: z.string().max(200).optional(),
  color: z.string().optional(),
  background: z.string().max(500).optional(),
  font: z.string().max(500).optional(),
  text_color: z.string().max(64).optional(),
  fit: z.enum(['cover', 'contain', 'stretch']).optional(),
});
export const StudioPreviewBody = z.object({
  overlays: z.unknown(),
  earnings: z.unknown().optional(),
  video_layout: z.unknown().optional(),
  video_aspect: z.enum(['9:16', '16:9', '1:1']).optional(),
  sample: z.boolean().optional(),
  max_dimension: z.number().int().min(120).max(1200).optional(),
});
export const OverlaySaveBody = z.object({ overlays: OverlaysSettingsSchema });
export const YouTubeAutomationBody = z.object({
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
export const YouTubeMetadataPreviewBody = z.object({
  streamer_id: z.string().max(64).optional(),
  tiktok_title: z.string().max(200).optional(),
  template: BroadcastTemplateSchema.optional(),
});
export const YouTubeThumbnailSlateBody = z.object({
  streamer_id: z.string().max(64).optional(),
  tiktok_title: z.string().max(200).optional(),
  title: z.string().max(120).optional(),
  badge: z.string().max(32).optional(),
  accent_color: z.string().max(32).optional(),
  template: BroadcastTemplateSchema.optional(),
});
export const CreateBroadcastBody = z.object({
  title: z.string().min(1).max(100),
  description: z.string().max(5000).optional(),
  scheduled_start: z.string().min(1),
  privacy: z.enum(['public', 'unlisted', 'private']).optional(),
  enable_dvr: z.boolean().optional(),
  enable_auto_start: z.boolean().optional(),
  enable_auto_stop: z.boolean().optional(),
  streamer_id: z.string().optional(),
});
export const UpdateBroadcastBody = z.object({
  title: z.string().min(1).max(100).optional(),
  description: z.string().max(5000).optional(),
  scheduled_start: z.string().min(1).optional(),
  privacy: z.enum(['public', 'unlisted', 'private']).optional(),
});
export const TransitionBody = z.object({ status: z.enum(['testing', 'live', 'complete']) });
export const AssignBody = z.object({ streamer_id: z.string().min(1) });

export const LogQuery = z.object({
  limit: z.number().int().min(1).max(2000).optional(),
  offset: z.number().int().min(0).max(100_000).optional(),
  level: z.enum(['debug', 'info', 'warn', 'error']).optional(),
  q: z.string().max(200).optional(),
  streamer: z.string().max(120).optional(),
  since: z.string().max(64).optional(),
  until: z.string().max(64).optional(),
});
export const LogExportQuery = LogQuery.extend({
  format: z.enum(['log', 'json']).optional(),
  limit: z.number().int().min(1).max(10_000).optional(),
});
export const AuditQuery = z.object({
  actor: z.string().max(120).optional(),
  action: z.string().max(80).optional(),
  source: z.enum(['web', 'api', 'telegram', 'system']).optional(),
  q: z.string().max(200).optional(),
  limit: z.number().int().min(1).max(500).optional(),
  offset: z.number().int().min(0).max(100_000).optional(),
});
export const DiagnosticsQuery = z.object({
  refresh: z.boolean().optional(),
});
export const EarningsHistoryQuery = z.object({
  period: z.enum(PERIODS).optional(),
  limit: z.number().int().min(1).max(1000).optional(),
});

export function queryParams(schema: z.ZodObject<z.ZodRawShape>): Schema[] {
  const properties = (z.toJSONSchema(schema, {
    target: 'draft-2020-12',
    io: 'input',
  }) as { properties?: Record<string, { type?: string; enum?: unknown[] }> }).properties;
  return Object.entries(properties ?? {}).map(([name, value]) => ({
    name,
    in: 'query',
    required: false,
    schema: {
      type: value.type ?? 'string',
      ...(value.enum ? { enum: value.enum } : {}),
    },
  }));
}

export interface RouteDoc {
  method: 'get' | 'post' | 'put' | 'patch' | 'delete';
  path: string;
  tag: string;
  summary: string;
  description?: string;
  public?: boolean;
  body?: Schema | string;
  bodyContentType?: string;
  response?: Schema | string;
  responseDescription?: string;
  responseType?: string;
  status?: number;
  query?: Schema[];
  parameters?: Schema[];
}
