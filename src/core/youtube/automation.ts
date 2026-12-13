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
  auto_stop_on_window_end?: boolean;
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

const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;
const WEEKDAY_MAP: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

function parseHhMmMinutes(hhmm: string): number {
  const [hRaw, mRaw] = hhmm.split(':');
  return Number(hRaw) * 60 + Number(mRaw);
}

function zonedDateAtMidnightApprox(nowMs: number, dayOffset: number, timezone: string): {
  year: number;
  month: number;
  day: number;
  weekday: number;
} | null {
  try {
    const sample = new Date(nowMs + dayOffset * DAY_MS);
    const fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      weekday: 'short',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    let year = 1970;
    let month = 1;
    let day = 1;
    let wd = 0;
    for (const part of fmt.formatToParts(sample)) {
      if (part.type === 'year') year = Number(part.value);
      else if (part.type === 'month') month = Number(part.value);
      else if (part.type === 'day') day = Number(part.value);
      else if (part.type === 'weekday') wd = WEEKDAY_MAP[part.value] ?? 0;
    }
    return { year, month, day, weekday: wd };
  } catch {
    return null;
  }
}

function zonedWallToUtcMs(
  year: number,
  month: number,
  day: number,
  minuteOfDay: number,
  timezone: string,
): number {
  const hour = Math.floor(minuteOfDay / 60);
  const minute = minuteOfDay % 60;
  const desiredWallMs = Date.UTC(year, month - 1, day, hour, minute, 0);
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  let guess = desiredWallMs;
  for (let i = 0; i < 3; i += 1) {
    const parts = fmt.formatToParts(new Date(guess));
    let py = 1970;
    let pm = 1;
    let pd = 1;
    let ph = 0;
    let pmin = 0;
    let ps = 0;
    for (const p of parts) {
      if (p.type === 'year') py = Number(p.value);
      else if (p.type === 'month') pm = Number(p.value);
      else if (p.type === 'day') pd = Number(p.value);
      else if (p.type === 'hour') ph = Number(p.value) % 24;
      else if (p.type === 'minute') pmin = Number(p.value);
      else if (p.type === 'second') ps = Number(p.value);
    }
    const wallAtGuess = Date.UTC(py, pm - 1, pd, ph, pmin, ps);
    const diff = desiredWallMs - wallAtGuess;
    if (diff === 0) break;
    guess += diff;
  }
  return guess;
}

export interface AutoStartWindowBounds {
  active: boolean;
  nextOpenAtMs: number | null;
  nextCloseAtMs: number | null;
}

/**
 * Computes whether `nowMs` is inside the configured Auto-Start window and when
 * the window next opens (when closed) or next closes (when open).
 */
export function computeAutoStartWindowBounds(
  window: AutoStartTimeWindow | undefined,
  nowMs = Date.now(),
): AutoStartWindowBounds {
  if (!window || !Array.isArray(window.days) || window.days.length === 0) {
    return { active: false, nextOpenAtMs: null, nextCloseAtMs: null };
  }
  const tz = window.timezone || 'Europe/Berlin';
  const startMin = parseHhMmMinutes(window.start_time);
  const endMin = parseHhMmMinutes(window.end_time);
  if (!Number.isFinite(startMin) || !Number.isFinite(endMin)) {
    return { active: false, nextOpenAtMs: null, nextCloseAtMs: null };
  }
  const days = new Set(window.days);
  const sameAllDay = startMin === endMin;
  const intervals: Array<{ start: number; end: number }> = [];

  for (let offset = -1; offset <= 7; offset += 1) {
    const info = zonedDateAtMidnightApprox(nowMs, offset, tz);
    if (!info || !days.has(info.weekday)) continue;
    const startUtc = zonedWallToUtcMs(info.year, info.month, info.day, startMin, tz);
    let endUtc: number;
    if (sameAllDay) {
      endUtc = startUtc + DAY_MS;
    } else if (startMin < endMin) {
      endUtc = zonedWallToUtcMs(info.year, info.month, info.day, endMin, tz);
    } else {
      const nextDay = new Date(Date.UTC(info.year, info.month - 1, info.day + 1));
      endUtc = zonedWallToUtcMs(
        nextDay.getUTCFullYear(),
        nextDay.getUTCMonth() + 1,
        nextDay.getUTCDate(),
        endMin,
        tz,
      );
    }
    if (endUtc > startUtc + MINUTE_MS - 1) {
      intervals.push({ start: startUtc, end: endUtc });
    }
  }
  intervals.sort((a, b) => a.start - b.start);

  // Merge adjacent/overlapping intervals (e.g. consecutive days in 24h mode)
  const merged: Array<{ start: number; end: number }> = [];
  for (const iv of intervals) {
    const prev = merged[merged.length - 1];
    if (prev && iv.start <= prev.end) {
      prev.end = Math.max(prev.end, iv.end);
    } else {
      merged.push({ ...iv });
    }
  }

  for (const iv of merged) {
    if (nowMs >= iv.start && nowMs < iv.end) {
      return { active: true, nextOpenAtMs: null, nextCloseAtMs: iv.end };
    }
  }
  const upcoming = merged.find((iv) => iv.start > nowMs);
  return {
    active: false,
    nextOpenAtMs: upcoming ? upcoming.start : null,
    nextCloseAtMs: null,
  };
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
