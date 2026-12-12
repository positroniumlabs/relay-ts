import type { LiveBroadcastResource } from './client.js';
import {
  resolveYouTubeAutoStartMode,
  resolveYouTubeAutoStopMode,
  type AutoStartTimeWindow,
  type BroadcastTemplateSettings,
  type YouTubeAutoStartMode,
  type YouTubeAutoStopMode,
} from '../config/schema.js';
import { localTimeParts } from '../scheduler/scheduler.js';

/**
 * Automation policy for YouTube broadcasts. The global settings provide the
 * defaults; callers can override them per broadcast through `override`, so a
 * future per-broadcast store can opt out without touching this module.
 */
export interface AutomationPolicy {
  mode: 'off' | 'relay_only' | 'all';
  autoTransition: boolean;
  autoStart: boolean;
  autoStop: boolean;
  autoStartMode: YouTubeAutoStartMode;
  autoStopMode: YouTubeAutoStopMode;
  withinWindow: boolean;
  startWindowMs: number;
}

export interface AutomationSettings {
  auto_transition: boolean;
  auto_mode?: 'off' | 'relay_only' | 'all';
  auto_start: boolean | YouTubeAutoStartMode;
  auto_stop: boolean | YouTubeAutoStopMode;
  auto_start_window_minutes?: number;
  auto_start_delay_seconds?: number;
  auto_stop_delay_seconds?: number;
  auto_stop_idle_minutes?: number;
  auto_transition_retries?: number;
  auto_transition_backoff_seconds?: number;
  auto_start_time_window?: AutoStartTimeWindow;
  auto_create_broadcast?: boolean;
  auto_update_metadata?: boolean;
  metadata_update_mode?: 'on_streamer_change' | 'always_on_start' | 'off';
  metadata_time_mode?: 'broadcast_start' | 'switch_time';
  metadata_preserve_live_on_reconnect?: boolean;
  metadata_update_cooldown_seconds?: number;
  auto_thumbnail?: boolean;
  auto_thumbnail_on_switch?: boolean;
  metadata_daily_credit_limit?: number;
  default_privacy: 'public' | 'unlisted' | 'private';
  default_dvr: boolean;
  broadcast_template?: BroadcastTemplateSettings;
}

/** Returns true/false to override the global setting, or undefined to inherit. */
export type AutomationOverride = (
  broadcastId: string,
) => { auto_start?: boolean; auto_stop?: boolean } | undefined;

export interface BroadcastSelectionOptions {
  /** Restrict candidates to broadcasts created by RELAY. */
  managedIds?: ReadonlySet<string>;
  /** Clock for tests. */
  now?: number;
  /** Only start broadcasts scheduled within this distance from now. */
  windowMs?: number;
}

const STARTABLE = new Set(['created', 'ready', 'testing']);
const COMPLETABLE = new Set(['live', 'testing']);
const DEFAULT_START_WINDOW_MS = 30 * 60 * 1000;

function parseHhMmMinutes(hhmm: string): number {
  const [hRaw, mRaw] = hhmm.split(':');
  return Number(hRaw) * 60 + Number(mRaw);
}

/**
 * Evaluates whether `nowMs` falls inside a configured weekday + HH:MM window,
 * supporting both same-day (18:00-23:00) and overnight (22:00-02:00) ranges.
 */
export function isWithinAutoStartWindow(
  window: AutoStartTimeWindow | undefined,
  nowMs = Date.now(),
): boolean {
  if (!window || !Array.isArray(window.days) || window.days.length === 0) return false;
  let parts: { day: number; hhmm: string };
  try {
    parts = localTimeParts(new Date(nowMs), window.timezone || 'Europe/Berlin');
  } catch {
    return false;
  }
  const nowMin = parseHhMmMinutes(parts.hhmm);
  const startMin = parseHhMmMinutes(window.start_time);
  const endMin = parseHhMmMinutes(window.end_time);
  if (!Number.isFinite(nowMin) || !Number.isFinite(startMin) || !Number.isFinite(endMin)) {
    return false;
  }
  const days = new Set(window.days);
  if (startMin === endMin) {
    return days.has(parts.day);
  }
  if (startMin < endMin) {
    return days.has(parts.day) && nowMin >= startMin && nowMin < endMin;
  }
  // Overnight window (e.g. 22:00 - 02:00): valid from startMin on an active day
  // or before endMin when yesterday was an active day.
  const yesterday = (parts.day + 6) % 7;
  return (days.has(parts.day) && nowMin >= startMin) || (days.has(yesterday) && nowMin < endMin);
}

export function automationPolicy(
  settings: AutomationSettings,
  nowMs = Date.now(),
): AutomationPolicy {
  const mode = settings.auto_transition ? (settings.auto_mode ?? 'relay_only') : 'off';
  const autoStartMode = resolveYouTubeAutoStartMode(settings.auto_start);
  const autoStopMode = resolveYouTubeAutoStopMode(settings.auto_stop);
  const enforceWindow =
    autoStartMode === 'window_only' ||
    (autoStartMode === 'always' && Boolean(settings.auto_start_time_window?.enabled));
  const withinWindow = enforceWindow
    ? isWithinAutoStartWindow(settings.auto_start_time_window, nowMs)
    : true;
  const windowMinutes = Math.max(1, settings.auto_start_window_minutes ?? 30);
  return {
    mode,
    autoTransition: mode !== 'off',
    autoStart: autoStartMode !== 'off' && withinWindow,
    autoStop: autoStopMode !== 'off',
    autoStartMode,
    autoStopMode,
    withinWindow,
    startWindowMs: windowMinutes * 60 * 1000,
  };
}

function autoStartEnabled(
  broadcast: LiveBroadcastResource,
  policy: AutomationPolicy,
  override?: AutomationOverride,
): boolean {
  if (!policy.autoTransition || !policy.autoStart) return false;
  const value = override?.(broadcast.id)?.auto_start;
  return value ?? true;
}

function autoStopEnabled(
  broadcast: LiveBroadcastResource,
  policy: AutomationPolicy,
  override?: AutomationOverride,
): boolean {
  if (!policy.autoTransition || !policy.autoStop) return false;
  const value = override?.(broadcast.id)?.auto_stop;
  return value ?? true;
}

function isManaged(broadcast: LiveBroadcastResource, options: BroadcastSelectionOptions): boolean {
  return !options.managedIds || options.managedIds.has(broadcast.id);
}

function isWithinStartWindow(
  broadcast: LiveBroadcastResource,
  options: BroadcastSelectionOptions,
): boolean {
  const scheduled = Date.parse(broadcast.snippet?.scheduledStartTime ?? '');
  if (!Number.isFinite(scheduled)) return false;
  const now = options.now ?? Date.now();
  const windowMs = options.windowMs ?? DEFAULT_START_WINDOW_MS;
  return Math.abs(scheduled - now) <= windowMs;
}

/**
 * Picks the broadcast RELAY should start. Without a set of managed IDs this
 * keeps the old behaviour for the explicit `all` mode; with managed IDs it only
 * considers broadcasts RELAY created itself.
 */
export function pickBroadcastToStart(
  broadcasts: LiveBroadcastResource[],
  streamId: string,
  policy: AutomationPolicy,
  override?: AutomationOverride,
  options: BroadcastSelectionOptions = {},
): LiveBroadcastResource | null {
  const now = options.now ?? Date.now();
  const effectiveOptions: BroadcastSelectionOptions = {
    ...options,
    now,
    windowMs: options.windowMs ?? policy.startWindowMs ?? DEFAULT_START_WINDOW_MS,
  };
  return (
    broadcasts
      .filter((item) => item.contentDetails?.boundStreamId === streamId)
      .filter((item) => STARTABLE.has(item.status?.lifeCycleStatus ?? ''))
      .filter((item) => isManaged(item, effectiveOptions))
      .filter((item) => isWithinStartWindow(item, effectiveOptions))
      .filter((item) => autoStartEnabled(item, policy, override))
      .sort((a, b) => {
        const left = Date.parse(a.snippet?.scheduledStartTime ?? '');
        const right = Date.parse(b.snippet?.scheduledStartTime ?? '');
        return Math.abs(left - now) - Math.abs(right - now);
      })[0] ?? null
  );
}

/** Picks live/testing broadcasts bound to the given ingest that should end. */
export function pickBroadcastsToComplete(
  broadcasts: LiveBroadcastResource[],
  streamId: string,
  policy: AutomationPolicy,
  override?: AutomationOverride,
  options: BroadcastSelectionOptions = {},
): LiveBroadcastResource[] {
  return broadcasts
    .filter((item) => item.contentDetails?.boundStreamId === streamId)
    .filter((item) => COMPLETABLE.has(item.status?.lifeCycleStatus ?? ''))
    .filter((item) => isManaged(item, options))
    .filter((item) => autoStopEnabled(item, policy, override));
}
