import type { Logger } from 'pino';
import { ValidationError } from '../../utils/errors.js';
import type {
  AssistFallbackMode,
  AutoStartTimeWindow,
  PreferredAutoMode,
  YouTubeAutoStartMode,
  YouTubeAutoStopMode,
} from '../config/schema.js';
import type { YouTubeAuthStore } from './auth-store.js';
import type { YouTubeBroadcastStore } from './broadcast-store.js';
import type { AutomationSettings } from './automation.js';
import type { LiveBroadcastResource, LiveStreamResource } from './client.js';
import type { OAuthCredentials } from './oauth.js';

export type YouTubeAuthConfig = OAuthCredentials;

export interface YouTubeStatus {
  configured: boolean;
  connected: boolean;
  account: { channel_id: string; channel_title: string };
  scopes: string[];
  connected_at: string | null;
  expires_at: string | null;
  automation: YouTubeAutomationStatus;
}

export interface YouTubeQuotaStatus {
  used_today: number;
  auto_update_used_today: number;
  auto_update_daily_limit: number;
  daily_quota_limit: number;
  exhausted: boolean;
  reset_date_pt: string;
}

export interface YouTubeAutomationStatus {
  mode: 'off' | 'relay_only' | 'all';
  auto_transition: boolean;
  auto_start: boolean;
  auto_stop: boolean;
  auto_start_mode: YouTubeAutoStartMode;
  auto_stop_mode: YouTubeAutoStopMode;
  auto_start_window_minutes: number;
  auto_start_delay_seconds: number;
  auto_stop_delay_seconds: number;
  auto_stop_idle_minutes: number;
  auto_transition_retries: number;
  auto_transition_backoff_seconds: number;
  auto_start_time_window: AutoStartTimeWindow;
  auto_stop_on_window_end: boolean;
  auto_create_broadcast: boolean;
  auto_update_metadata: boolean;
  metadata_update_mode: 'on_streamer_change' | 'always_on_start' | 'off';
  metadata_time_mode: 'broadcast_start' | 'switch_time';
  metadata_preserve_live_on_reconnect: boolean;
  metadata_update_cooldown_seconds: number;
  auto_thumbnail: boolean;
  auto_thumbnail_on_switch: boolean;
  metadata_daily_credit_limit: number;
  default_privacy: 'public' | 'unlisted' | 'private';
  default_dvr: boolean;
  quota: YouTubeQuotaStatus;
}

export type YouTubeAutomationEventKind =
  | 'broadcast_created'
  | 'transition_live'
  | 'transition_complete'
  | 'transition_failed'
  | 'metadata_updated'
  | 'thumbnail_updated'
  | 'auto_stop_scheduled'
  | 'auto_stop_cancelled'
  | 'assist_hint'
  | 'preferred_switch'
  | 'preferred_delay'
  | 'window_blocked';

export interface YouTubeAutomationHistoryEntry {
  id: string;
  timestamp: string;
  kind: YouTubeAutomationEventKind;
  broadcast_id: string | null;
  broadcast_title: string | null;
  streamer_id: string | null;
  reason: string;
  message: string;
  delay_seconds: number;
  attempts: number;
  status: 'ok' | 'pending' | 'warning' | 'error';
}

export interface YouTubeAssistHint {
  broadcast_id: string;
  broadcast_title: string;
  status: string;
  message: string;
  suggested_action: 'go_live';
  detected_at: string;
}

export interface YouTubePendingStartDelayView {
  streamer_id: string;
  streamer_name: string;
  ready_at: string;
  remaining_seconds: number;
}

export interface YouTubePendingStopTimerView {
  stream_key_masked: string;
  broadcast_id: string | null;
  execute_at: string;
  remaining_seconds: number;
  mode: 'delay' | 'idle_only';
}

export interface YouTubeSuppressedStreamerView {
  streamer_id: string;
  streamer_name: string;
  until: string;
  remaining_seconds: number;
}

export interface AutoLiveRuntimeContext {
  autoLiveMode: PreferredAutoMode;
  assistActive: boolean;
  assistStreamerId: string | null;
  assistFallbackActive: boolean;
  assistFallbackMode?: AssistFallbackMode;
  pendingStartDelays: YouTubePendingStartDelayView[];
  suppressedStreamers?: YouTubeSuppressedStreamerView[];
  windowActive?: boolean;
  windowOpensAt?: string | null;
  windowClosesAt?: string | null;
}

export interface YouTubeAutomationRuntimeState {
  auto_live_mode: PreferredAutoMode;
  effective_mode: PreferredAutoMode;
  assist_active: boolean;
  assist_streamer_id: string | null;
  assist_fallback_active: boolean;
  assist_fallback_mode: AssistFallbackMode;
  within_start_window: boolean;
  window_opens_at: string | null;
  window_closes_at: string | null;
  pending_start_delays: YouTubePendingStartDelayView[];
  pending_stop_timers: YouTubePendingStopTimerView[];
  suppressed_streamers: YouTubeSuppressedStreamerView[];
  quota: YouTubeQuotaStatus;
  assist_hint: YouTubeAssistHint | null;
  last_transition: YouTubeAutomationHistoryEntry | null;
  history: YouTubeAutomationHistoryEntry[];
}

export type CallbackResult =
  | { ok: true }
  | { ok: false; reason: 'not_configured' | 'cancelled' | 'state_invalid' | 'exchange_failed' };

export interface BroadcastSummary {
  id: string;
  title: string;
  description: string;
  status: string;
  privacy: string;
  scheduled_start: string | null;
  actual_start: string | null;
  actual_end: string | null;
  bound_stream_id: string | null;
  stream_status: string | null;
  stream_health: string | null;
  thumbnail_url: string | null;
  watch_url: string;
  /** True when RELAY created this broadcast and may automate it. */
  relay_managed: boolean;
}

export interface BroadcastList {
  items: BroadcastSummary[];
  fetched_at: string;
}

export interface CreateBroadcastInput {
  title: string;
  description?: string;
  scheduled_start: string;
  privacy?: 'public' | 'unlisted' | 'private';
  enable_dvr?: boolean;
  enable_auto_start?: boolean;
  enable_auto_stop?: boolean;
}

export interface UpdateBroadcastInput {
  title?: string;
  description?: string;
  scheduled_start?: string;
  privacy?: 'public' | 'unlisted' | 'private';
}

export type BroadcastTransition = 'testing' | 'live' | 'complete';

export interface YouTubeLiveChatMessage {
  id: string;
  author: string;
  avatar_url: string | null;
  is_moderator: boolean;
  is_owner: boolean;
  is_sponsor: boolean;
  text: string;
  published_at: string;
}

export interface YouTubeLiveChatPage {
  broadcast_id: string;
  live_chat_id: string | null;
  next_page_token: string | null;
  polling_interval_ms: number;
  offline: boolean;
  messages: YouTubeLiveChatMessage[];
}

export const MIN_CHAT_POLLING_MS = 10_000;
export const BROADCAST_STATUS_ORDER: Record<string, number> = {
  live: 0,
  testing: 1,
  ready: 2,
  created: 3,
  complete: 4,
  revoked: 5,
};
export const BROADCAST_CACHE_MS = 20_000;
export const RECENT_BROADCAST_HOLD_MS = 90_000;

export interface YouTubeAuthServiceOptions {
  config: YouTubeAuthConfig;
  store: YouTubeAuthStore;
  logger: Logger;
  now?: () => number;
  /** Optional sleep override for deterministic retry tests. */
  sleep?: (ms: number) => Promise<void>;
  /** Global automation defaults; per-broadcast overrides can be layered later. */
  automation?: () => AutomationSettings;
  /** Returns true when RELAY should assist a self-managed stream instead of controlling start/stop. */
  isAssistMode?: () => boolean;
  /** Supplies live AutoLive/Preferred-Switch context for runtime observability. */
  autoLiveContext?: () => AutoLiveRuntimeContext;
  /** Emitted whenever a notable automation transition or Assist hint occurs. */
  onAutomationEvent?: (
    event: YouTubeAutomationHistoryEntry,
    state: YouTubeAutomationRuntimeState,
  ) => void;
  onActiveBroadcastChanged?: () => void;
  /** Registry of broadcasts created through RELAY. */
  broadcasts?: YouTubeBroadcastStore;
  /** Invoked when a revoked refresh token clears the stored auth. */
  onReconnectRequired?: () => void;
}

export function maskStreamKey(key: string): string {
  const trimmed = key.trim();
  if (trimmed.length <= 6) return '***';
  return `${trimmed.slice(0, 3)}…${trimmed.slice(-3)}`;
}

export function ptDateKey(epochMs: number): string {
  return new Date(epochMs).toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' });
}

export function normalizeScheduled(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new ValidationError('Die Startzeit ist ungültig');
  }
  return date.toISOString();
}

export function mapBroadcast(
  broadcast: LiveBroadcastResource,
  streams: LiveStreamResource[],
): BroadcastSummary {
  const boundStreamId = broadcast.contentDetails?.boundStreamId ?? null;
  const stream = boundStreamId ? streams.find((item) => item.id === boundStreamId) : undefined;
  return {
    id: broadcast.id,
    title: broadcast.snippet?.title ?? '',
    description: broadcast.snippet?.description ?? '',
    status: broadcast.status?.lifeCycleStatus ?? 'created',
    privacy: broadcast.status?.privacyStatus ?? 'private',
    scheduled_start: broadcast.snippet?.scheduledStartTime ?? null,
    actual_start: broadcast.snippet?.actualStartTime ?? null,
    actual_end: broadcast.snippet?.actualEndTime ?? null,
    bound_stream_id: boundStreamId,
    stream_status: stream?.status?.streamStatus ?? null,
    stream_health: stream?.status?.healthStatus?.status ?? null,
    thumbnail_url: broadcast.snippet?.thumbnails?.default?.url ?? null,
    watch_url: `https://www.youtube.com/watch?v=${broadcast.id}`,
    relay_managed: false,
  };
}

export function compareBroadcasts(a: BroadcastSummary, b: BroadcastSummary): number {
  const rank = (BROADCAST_STATUS_ORDER[a.status] ?? 9) - (BROADCAST_STATUS_ORDER[b.status] ?? 9);
  if (rank !== 0) return rank;
  const time = (item: BroadcastSummary): string =>
    item.actual_start ?? item.scheduled_start ?? '';
  return time(b).localeCompare(time(a));
}
