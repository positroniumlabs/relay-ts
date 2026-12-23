import type { Logger } from 'pino';
import type { Settings, StreamerConfig } from '../config/schema.js';
import type { QueueSnapshot } from '../events.js';
import { normalizeHandle } from '../../utils/format.js';
import { incMetric } from '../metrics.js';
import { isOrionUrl, isRetiredTrackerUrl, OrionClient, OrionEventFeed } from '../orion/client.js';
import { extractRecentGifts, GiftFeedTracker, type GiftAlertEvent } from './gift-feed.js';
import { resolveMatchSourceMode, parseTokTrackerMatch, type MatchEpochToken } from './match.js';
import {
  EarningsHistoryStore,
  type EarningsDelta,
  type EarningsHistoryPoint,
  type EarningsPeriod,
} from './history.js';

export const EARNINGS_PERIOD_LABELS: Record<string, string> = {
  today: 'Heute',
  '24h': 'Letzte 24 h',
  '7d': 'Letzte 7 Tage',
  '30d': 'Letzte 30 Tage',
  all: 'Gesamt',
};

export interface EarningsRates {
  usd_per_diamond: number | null;
  gross_usd_per_coin: number | null;
  usd_to_eur_rate: number | null;
}

export interface EarningsTopGift {
  name: string;
  coins: number | null;
  count: number | null;
}

export interface EarningsTopGifter {
  username: string;
  display_name: string | null;
  coins: number | null;
}

export interface EarningsSession {
  id: string | null;
  started_at: string | null;
  ended_at: string | null;
  status: string | null;
  peak_viewers: number | null;
  last_fan_tickets: number | null;
  coins: number | null;
  gifts: number | null;
  net: number | null;
  gross: number | null;
  currency: 'EUR' | 'USD';
}

export interface EarningsDiagnostics {
  state: string | null;
  is_running: boolean | null;
  connected_since: string | null;
  last_event_at: string | null;
  last_message: string | null;
  reconnect_attempts: number | null;
  current_viewers: number | null;
  peak_viewers: number | null;
  room_fan_tickets: number | null;
  gifts_received_session: number | null;
  coins_received_session: number | null;
  session_id: string | null;
}

export type EarningsStatus =
  | 'unconfigured'
  | 'disabled'
  | 'inactive'
  | 'checking'
  | 'missing'
  | 'error'
  | 'ok';

export interface EarningsSnapshot {
  enabled: boolean;
  configured: boolean;
  status: EarningsStatus;
  streamer_id: string | null;
  streamer_name: string | null;
  streamer_handle: string | null;
  display_name: string | null;
  avatar_url: string | null;
  room_id: string | null;
  is_live: boolean | null;
  period: string;
  period_label: string;
  view: 'compact' | 'standard' | 'detailed';
  interval_seconds: number;
  net: number | null;
  gross: number | null;
  coins: number | null;
  viewers: number | null;
  followers: number | null;
  gifts: number | null;
  gifts_sent: number | null;
  gifters: number | null;
  currency: 'EUR' | 'USD';
  session: EarningsSession | null;
  top_gift: EarningsTopGift | null;
  top_gifter: EarningsTopGifter | null;
  rates: EarningsRates | null;
  diagnostics: EarningsDiagnostics | null;
  delta: EarningsDelta | null;
  last_seen_at: string | null;
  source: string | null;
  updated_at: string | null;
  last_run_at: string | null;
  missing: boolean;
  error: string | null;
}

export interface EarningsMonitorOptions {
  settings: Settings;
  logger: Logger;
  getActive: () => StreamerConfig | null;
  onUpdate: (snapshot: EarningsSnapshot, overlayText: string) => void;
  /** Match hooks shared by dedicated battle polling and legacy feeds. */
  isMatchEnabled?: () => boolean;
  beginMatchRequest?: () => MatchEpochToken;
  onMatchPayload?: (payload: unknown, streamer: StreamerConfig, token: MatchEpochToken) => void;
  history?: EarningsHistoryStore;
  /** Current regie queue for the `{queue}` overlay placeholder (#95). */
  queue?: () => QueueSnapshot;
  /** Emitted when a new gift event arrives from the TokTracker feed (#106). */
  onGiftAlert?: (event: GiftAlertEvent) => void;
  /** When true, forwards gift events for all streamers instead of filtering by active handle. */
  giftMatchAll?: () => boolean;
}

type ParsedEarnings = Pick<
  EarningsSnapshot,
  | 'display_name'
  | 'avatar_url'
  | 'room_id'
  | 'is_live'
  | 'period'
  | 'net'
  | 'gross'
  | 'coins'
  | 'viewers'
  | 'followers'
  | 'gifts'
  | 'gifts_sent'
  | 'gifters'
  | 'currency'
  | 'session'
  | 'top_gift'
  | 'top_gifter'
  | 'rates'
  | 'diagnostics'
  | 'last_seen_at'
>;

function emptySnapshot(settings: Settings): EarningsSnapshot {
  const configured = Boolean(settings.earnings.source_url.trim());
  return {
    enabled: settings.earnings.enabled && configured,
    configured,
    status: !configured ? 'unconfigured' : settings.earnings.enabled ? 'inactive' : 'disabled',
    streamer_id: null,
    streamer_name: null,
    streamer_handle: null,
    display_name: null,
    avatar_url: null,
    room_id: null,
    is_live: null,
    period: settings.earnings.period,
    period_label: EARNINGS_PERIOD_LABELS[settings.earnings.period] ?? settings.earnings.period,
    view: settings.earnings.view,
    interval_seconds: settings.earnings.interval,
    net: null,
    gross: null,
    coins: null,
    viewers: null,
    followers: null,
    gifts: null,
    gifts_sent: null,
    gifters: null,
    currency: 'EUR',
    session: null,
    top_gift: null,
    top_gifter: null,
    rates: null,
    diagnostics: null,
    delta: null,
    last_seen_at: null,
    source: safeSource(settings.earnings.source_url),
    updated_at: null,
    last_run_at: null,
    missing: false,
    error: null,
  };
}

function safeSource(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    return `${url.protocol}//${url.host}${url.pathname}`;
  } catch {
    return null;
  }
}

function numberOrNull(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    let text = value.trim().replace(/\s/g, '');
    for (const marker of ['EUR', 'USD', '€', '$']) text = text.replaceAll(marker, '');
    if (text.includes(',') && text.includes('.')) {
      text = text.lastIndexOf(',') > text.lastIndexOf('.')
        ? text.replaceAll('.', '').replace(',', '.')
        : text.replaceAll(',', '');
    } else if (text.includes(',')) {
      text = text.replace(',', '.');
    }
    const parsed = Number(text);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function boolOrNull(value: unknown): boolean | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  const text = String(value).trim().toLowerCase();
  if (['1', 'true', 'yes', 'on', 'live', 'online', 'streaming'].includes(text)) return true;
  if (['0', 'false', 'no', 'off', 'offline', 'ended', 'not_live'].includes(text)) return false;
  return null;
}

function stringOrNull(value: unknown): string | null {
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (typeof value === 'number') return String(value);
  return null;
}

function pickNumber(record: Record<string, unknown>, keys: string[]): number | null {
  for (const key of keys) {
    const value = numberOrNull(record[key]);
    if (value !== null) return value;
  }
  return null;
}

function pickString(record: Record<string, unknown>, keys: string[]): string | null {
  for (const key of keys) {
    const value = stringOrNull(record[key]);
    if (value !== null) return value;
  }
  return null;
}

function pickBool(record: Record<string, unknown>, keys: string[]): boolean | null {
  for (const key of keys) {
    const value = boolOrNull(record[key]);
    if (value !== null) return value;
  }
  return null;
}

function recordOrNull(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function handleOf(item: Record<string, unknown>): string {
  const value =
    item.username ??
    item.unique_id ??
    item.uniqueId ??
    item.handle ??
    item.tiktok ??
    item.streamer_username ??
    item.streamerUsername ??
    item.id;
  if (value && typeof value === 'object') {
    const nested = value as Record<string, unknown>;
    return normalizeHandle(
      String(nested.username ?? nested.unique_id ?? nested.uniqueId ?? nested.handle ?? ''),
    );
  }
  return typeof value === 'string' ? normalizeHandle(value) : '';
}

function mergeMissing(target: Record<string, unknown>, source: Record<string, unknown>): void {
  for (const [key, value] of Object.entries(source)) {
    if (target[key] === undefined || target[key] === null || target[key] === '') {
      target[key] = value;
    }
  }
}

function extractEntries(payload: unknown): {
  entries: Record<string, unknown>[];
  rates: EarningsRates;
  period: string;
  single: boolean;
} {
  const rates = { ...emptyRates() };
  let period = '';
  if (!payload || typeof payload !== 'object') {
    return { entries: [], rates, period, single: false };
  }
  const root = payload as Record<string, unknown>;
  mergeRates(rates, recordOrNull(root.rates));
  mergeRates(rates, recordOrNull(root.settings));
  const data = recordOrNull(root.data);
  if (data) {
    mergeRates(rates, recordOrNull(data.rates));
    mergeRates(rates, recordOrNull(data.settings));
  }
  if (typeof root.period === 'string') period = root.period.trim();

  const detail = recordOrNull(root.streamer);
  if (detail && handleOf(detail)) {
    const merged = { ...detail };
    mergeMissing(merged, recordOrNull(root.summary) ?? {});
    mergeMissing(merged, recordOrNull(root.totals) ?? {});
    if (Array.isArray(root.sessions)) merged.__sessions = root.sessions;
    if (recordOrNull(root.active_session)) merged.active_session = root.active_session;
    if (recordOrNull(root.worker_diagnostics)) {
      merged.worker_diagnostics = root.worker_diagnostics;
    }
    mergeRates(rates, recordOrNull(root.rates));
    return { entries: [merged], rates, period, single: true };
  }

  const lists = [root.streamers, root.data, root.items, root.results, root.channels, payload];
  for (const candidate of lists) {
    if (Array.isArray(candidate)) {
      return {
        entries: candidate.filter(
          (item): item is Record<string, unknown> =>
            Boolean(item) && typeof item === 'object' && !Array.isArray(item),
        ),
        rates,
        period,
        single: candidate === payload,
      };
    }
    const record = recordOrNull(candidate);
    if (record) {
      for (const nestedKey of ['streamers', 'items', 'results', 'channels']) {
        const nested = record[nestedKey];
        if (Array.isArray(nested)) {
          return {
            entries: nested.filter(
              (item): item is Record<string, unknown> =>
                Boolean(item) && typeof item === 'object' && !Array.isArray(item),
            ),
            rates,
            period,
            single: false,
          };
        }
      }
      if (handleOf(record)) {
        return { entries: [record], rates, period, single: true };
      }
    }
  }
  return { entries: [], rates, period, single: false };
}

function emptyRates(): EarningsRates {
  return { usd_per_diamond: null, gross_usd_per_coin: null, usd_to_eur_rate: null };
}

function mergeRates(target: EarningsRates, source: Record<string, unknown> | null): void {
  if (!source) return;
  target.usd_per_diamond ??=
    pickNumber(source, ['usd_per_diamond', 'usdPerDiamond']);
  target.gross_usd_per_coin ??=
    pickNumber(source, ['gross_usd_per_coin', 'grossUsdPerCoin']);
  target.usd_to_eur_rate ??=
    pickNumber(source, ['usd_to_eur_rate', 'usdToEurRate']);
}

function parseTopGift(value: unknown): EarningsTopGift | null {
  if (typeof value === 'string' && value.trim()) {
    return { name: value.trim(), coins: null, count: null };
  }
  const record = recordOrNull(value);
  if (!record) return null;
  const name = pickString(record, ['gift_name', 'giftName', 'name', 'title']);
  if (!name) return null;
  return {
    name,
    coins: pickNumber(record, ['coins', 'total_coins', 'diamond_count']),
    count: pickNumber(record, ['count', 'total', 'qty', 'quantity']),
  };
}

function parseTopGifter(value: unknown): EarningsTopGifter | null {
  if (typeof value === 'string' && value.trim()) {
    return { username: value.trim(), display_name: null, coins: null };
  }
  const record = recordOrNull(value);
  if (!record) return null;
  const username = pickString(record, [
    'sender_username',
    'senderUsername',
    'username',
    'unique_id',
    'name',
  ]);
  if (!username) return null;
  return {
    username,
    display_name: pickString(record, ['display_name', 'displayName', 'nickname']),
    coins: pickNumber(record, ['coins', 'total_coins', 'diamond_count']),
  };
}

function parseDiagnostics(value: unknown): EarningsDiagnostics | null {
  const record = recordOrNull(value);
  if (!record) return null;
  const parsed: EarningsDiagnostics = {
    state: pickString(record, ['state', 'status']),
    is_running: pickBool(record, ['is_running', 'isRunning', 'running']),
    connected_since: pickString(record, ['connected_since', 'connectedSince']),
    last_event_at: pickString(record, ['last_event_at', 'lastEventAt']),
    last_message: pickString(record, ['last_message', 'lastMessage']),
    reconnect_attempts: pickNumber(record, ['reconnect_attempts', 'reconnectAttempts']),
    current_viewers: pickNumber(record, ['current_viewers', 'currentViewers']),
    peak_viewers: pickNumber(record, ['peak_viewers', 'peakViewers']),
    room_fan_tickets: pickNumber(record, ['room_fan_tickets', 'roomFanTickets']),
    gifts_received_session: pickNumber(record, [
      'gifts_received_session',
      'giftsReceivedSession',
      'gift_events',
    ]),
    coins_received_session: pickNumber(record, [
      'coins_received_session',
      'coinsReceivedSession',
      'session_coins',
    ]),
    session_id: stringOrNull(record.session_id ?? record.sessionId),
  };
  return Object.values(parsed).some((item) => item !== null) ? parsed : null;
}

function parseSession(
  item: Record<string, unknown>,
  rates: EarningsRates,
  fallbackCurrency: 'EUR' | 'USD',
): EarningsSession | null {
  const active = recordOrNull(item.active_session) ?? recordOrNull(item.activeSession);
  const sessions = Array.isArray(item.__sessions)
    ? item.__sessions.filter(
        (entry): entry is Record<string, unknown> =>
          Boolean(entry) && typeof entry === 'object' && !Array.isArray(entry),
      )
    : [];
  const selected =
    active ??
    sessions.find((entry) => String(entry.status ?? '').toLowerCase() === 'active') ??
    sessions[0] ??
    null;
  const worker = recordOrNull(item.worker_diagnostics) ?? recordOrNull(item.workerDiagnostics);

  const coins =
    pickNumber(selected ?? {}, ['session_coins', 'total_coins', 'coins']) ??
    pickNumber(worker ?? {}, ['coins_received_session', 'session_coins']);
  let usdNet =
    pickNumber(selected ?? {}, ['usd_net', 'usdNet']) ??
    (coins !== null && rates.usd_per_diamond !== null ? coins * rates.usd_per_diamond : null);
  let eurNet =
    pickNumber(selected ?? {}, ['eur_net', 'eurNet']) ??
    (usdNet !== null && rates.usd_to_eur_rate !== null ? usdNet * rates.usd_to_eur_rate : null);
  let usdGross =
    pickNumber(selected ?? {}, ['usd_gross', 'usdGross']) ??
    (coins !== null && rates.gross_usd_per_coin !== null
      ? coins * rates.gross_usd_per_coin
      : null);
  let eurGross =
    pickNumber(selected ?? {}, ['eur_gross', 'eurGross']) ??
    (usdGross !== null && rates.usd_to_eur_rate !== null ? usdGross * rates.usd_to_eur_rate : null);

  const hasSession =
    selected !== null ||
    worker !== null ||
    coins !== null ||
    usdNet !== null ||
    eurNet !== null;
  if (!hasSession) return null;

  const currency: 'EUR' | 'USD' =
    eurNet !== null || eurGross !== null
      ? 'EUR'
      : usdNet !== null || usdGross !== null
        ? 'USD'
        : fallbackCurrency;
  usdNet = usdNet === null ? null : Math.round(usdNet * 100) / 100;
  eurNet = eurNet === null ? null : Math.round(eurNet * 100) / 100;
  usdGross = usdGross === null ? null : Math.round(usdGross * 100) / 100;
  eurGross = eurGross === null ? null : Math.round(eurGross * 100) / 100;

  return {
    id:
      stringOrNull(selected?.id ?? selected?.session_id ?? worker?.session_id) ?? null,
    started_at:
      pickString(selected ?? {}, ['started_at', 'startedAt']) ??
      pickString(worker ?? {}, ['connected_since', 'connectedSince']),
    ended_at: pickString(selected ?? {}, ['ended_at', 'endedAt']),
    status: pickString(selected ?? {}, ['status']),
    peak_viewers:
      pickNumber(selected ?? {}, ['peak_viewers', 'peakViewers']) ??
      pickNumber(worker ?? {}, ['peak_viewers', 'peakViewers']),
    last_fan_tickets:
      pickNumber(selected ?? {}, ['last_fan_tickets', 'lastFanTickets']) ??
      pickNumber(worker ?? {}, ['room_fan_tickets', 'roomFanTickets']),
    coins,
    gifts:
      pickNumber(selected ?? {}, ['gift_events', 'gifts_received_session']) ??
      pickNumber(worker ?? {}, ['gifts_received_session', 'gift_events']),
    net: currency === 'EUR' ? eurNet ?? usdNet : usdNet,
    gross: currency === 'EUR' ? eurGross : usdGross,
    currency,
  };
}

function parseEntry(
  entry: Record<string, unknown>,
  rates: EarningsRates,
  period: string,
): ParsedEarnings {
  mergeRates(rates, recordOrNull(entry.rates));
  mergeRates(rates, recordOrNull(entry.__rates));
  const coins = pickNumber(entry, ['total_coins', 'coins', 'diamonds', 'diamond_count']);
  let usdNet = pickNumber(entry, ['usd_net', 'usdNet', 'net_usd']);
  let eurNet = pickNumber(entry, ['eur_net', 'eurNet', 'net_eur']);
  let usdGross = pickNumber(entry, ['usd_gross', 'usdGross', 'gross_usd']);
  let eurGross = pickNumber(entry, ['eur_gross', 'eurGross', 'gross_eur']);

  if (coins !== null) {
    if (usdNet === null && rates.usd_per_diamond !== null) usdNet = coins * rates.usd_per_diamond;
    if (usdGross === null && rates.gross_usd_per_coin !== null) {
      usdGross = coins * rates.gross_usd_per_coin;
    }
  }
  if (usdNet !== null && eurNet === null && rates.usd_to_eur_rate !== null) {
    eurNet = usdNet * rates.usd_to_eur_rate;
  }
  if (usdGross !== null && eurGross === null && rates.usd_to_eur_rate !== null) {
    eurGross = usdGross * rates.usd_to_eur_rate;
  }

  const currency: 'EUR' | 'USD' =
    eurNet !== null || eurGross !== null
      ? 'EUR'
      : usdNet !== null || usdGross !== null
        ? 'USD'
        : 'EUR';
  const round = (value: number | null): number | null =>
    value === null ? null : Math.round(value * 100) / 100;

  return {
    display_name: pickString(entry, ['display_name', 'displayName', 'nickname', 'name']),
    avatar_url: pickString(entry, ['avatar_url', 'avatarUrl', 'avatar', 'profile_picture']),
    room_id: pickString(entry, ['room_id', 'roomId']),
    is_live: pickBool(entry, ['is_live', 'isLive', 'live', 'online', 'is_online', 'isOnline']),
    period,
    net: currency === 'EUR' ? round(eurNet) ?? round(usdNet) : round(usdNet),
    gross: currency === 'EUR' ? round(eurGross) : round(usdGross),
    coins,
    viewers: pickNumber(entry, ['current_viewers', 'currentViewers', 'viewers', 'user_count']),
    followers: pickNumber(entry, ['follower_count', 'followerCount', 'followers']),
    gifts: pickNumber(entry, ['gift_events_count', 'giftEventsCount', 'gift_events']),
    gifts_sent: pickNumber(entry, ['total_gifts_sent', 'totalGiftsSent', 'gifts_sent']),
    gifters: pickNumber(entry, ['unique_gifters', 'uniqueGifters', 'gifters']),
    currency,
    session: parseSession(entry, rates, currency),
    top_gift: parseTopGift(entry.top_gift ?? entry.topGift),
    top_gifter: parseTopGifter(
      entry.top_gifter ?? entry.topGifter ?? entry.top_supporter ?? entry.topSupporter,
    ),
    rates: { ...rates },
    diagnostics:
      parseDiagnostics(entry.worker_diagnostics) ??
      parseDiagnostics(entry.workerDiagnostics),
    last_seen_at: pickString(entry, ['last_seen_at', 'lastSeenAt', 'last_seen']),
  };
}

export function parseStreamerMatch(
  payload: unknown,
  streamer: StreamerConfig,
  activeBattleId?: string | null,
) {
  const options = {
    streamerId: streamer.id,
    selfUsername: streamer.tiktok,
    activeBattleId: activeBattleId ?? null,
  };
  const { entries } = extractEntries(payload);
  const handle = normalizeHandle(streamer.tiktok);
  const entry = entries.find((item) => handle && handleOf(item) === handle);
  if (entries.length && !entry && entries[0] !== payload) return null;
  if (entry && entry !== payload) {
    const match = parseTokTrackerMatch(entry, options);
    if (match) return match;
    if (typeof entry === 'object' && entry !== null) {
      const rec = entry as Record<string, unknown>;
      const diag = rec.worker_diagnostics ?? rec.workerDiagnostics;
      if (diag && typeof diag === 'object') {
        const diagMatch = parseTokTrackerMatch(diag, options);
        if (diagMatch) return diagMatch;
      }
    }
  }
  return parseTokTrackerMatch(payload, options);
}

export function parseEarningsPayload(
  payload: unknown,
  streamer: StreamerConfig | null,
): ParsedEarnings | null {
  if (!payload || typeof payload !== 'object' || !streamer) return null;
  const { entries, rates, period, single } = extractEntries(payload);
  const wanted = normalizeHandle(streamer.tiktok);
  const handles = new Set([wanted, streamer.id.toLowerCase(), normalizeHandle(streamer.name)]);
  let entry = entries.find((item) => handles.has(handleOf(item))) ?? null;
  if (!entry && single && entries.length === 1) entry = entries[0] ?? null;
  if (!entry) return null;
  return parseEntry(entry, rates, period);
}

export interface EarningsGoalConfig {
  goal_amount?: number;
  goal_label?: string;
  goal_bar_enabled?: boolean;
}

export interface EarningsGoalProgress {
  enabled: boolean;
  current: number;
  target: number;
  percent: number;
  clampedPercent: number;
  remaining: number;
  reached: boolean;
  bar: string;
}

/** Computes progress towards an optional earnings goal (#38). */
export function computeEarningsGoal(
  current: number | null,
  goalAmount: number,
  barWidth = 10,
): EarningsGoalProgress {
  if (!Number.isFinite(goalAmount) || goalAmount <= 0) {
    return {
      enabled: false,
      current: current ?? 0,
      target: 0,
      percent: 0,
      clampedPercent: 0,
      remaining: 0,
      reached: false,
      bar: '',
    };
  }
  const safeCurrent = current !== null && Number.isFinite(current) ? Math.max(0, current) : 0;
  const rawPercent = (safeCurrent / goalAmount) * 100;
  const percent = Math.round(rawPercent);
  const clampedPercent = Math.max(0, Math.min(100, percent));
  const remaining = Math.max(0, Math.round((goalAmount - safeCurrent) * 100) / 100);
  const filled = Math.round((clampedPercent / 100) * barWidth);
  const bar = `${'█'.repeat(filled)}${'░'.repeat(Math.max(0, barWidth - filled))}`;
  return {
    enabled: true,
    current: safeCurrent,
    target: goalAmount,
    percent,
    clampedPercent,
    remaining,
    reached: safeCurrent >= goalAmount,
    bar,
  };
}

/** Maximum entries the `{queue}` placeholder shows before summarizing the rest. */
export const QUEUE_OVERLAY_MAX_LINES = 5;

/**
 * Renders the current regie queue for viewers: the running entry first, then
 * the next ones, one per line (#95).
 */
export function formatQueueOverlay(
  queue: QueueSnapshot | null | undefined,
  maxLines = QUEUE_OVERLAY_MAX_LINES,
): string {
  if (!queue || queue.entries.length === 0) return '–';
  const start =
    queue.index !== null && queue.index >= 0
      ? Math.min(queue.index, queue.entries.length - 1)
      : 0;
  const visible = queue.entries.slice(start, start + Math.max(1, maxLines));
  const lines = visible.map((entry, offset) => {
    const current = queue.playing && start + offset === queue.index;
    return `${current ? '▶ ' : ''}${entry.label}`;
  });
  const remaining = queue.entries.length - (start + visible.length);
  if (remaining > 0) lines.push(`… +${remaining}`);
  return lines.join('\n');
}

export function formatEarningsOverlay(
  template: string,
  snapshot: EarningsSnapshot,
  goalConfig?: EarningsGoalConfig,
  queue?: QueueSnapshot | null,
): string {
  const value = (number: number | null, digits = 2): string =>
    number === null ? '–' : number.toFixed(digits);
  const session = snapshot.session;
  const goalAmount = goalConfig?.goal_amount ?? 0;
  const goalLabel = (goalConfig?.goal_label ?? 'Tagesziel').trim() || 'Tagesziel';
  const goal = computeEarningsGoal(snapshot.net, goalAmount);
  const currencySymbol = snapshot.currency === 'USD' ? '$' : '€';

  let formatted = template
    .replaceAll('{period}', snapshot.period_label || snapshot.period || '–')
    .replaceAll('{net}', value(snapshot.net))
    .replaceAll('{gross}', value(snapshot.gross))
    .replaceAll('{coins}', snapshot.coins === null ? '–' : String(Math.round(snapshot.coins)))
    .replaceAll('{gifts}', snapshot.gifts === null ? '–' : String(Math.round(snapshot.gifts)))
    .replaceAll('{gifters}', snapshot.gifters === null ? '–' : String(Math.round(snapshot.gifters)))
    .replaceAll('{session_net}', value(session?.net ?? null))
    .replaceAll('{session_gross}', value(session?.gross ?? null))
    .replaceAll(
      '{session_coins}',
      session?.coins === null || session?.coins === undefined
        ? '–'
        : String(Math.round(session.coins)),
    )
    .replaceAll('{viewers}', snapshot.viewers === null ? '–' : String(Math.round(snapshot.viewers)))
    .replaceAll(
      '{followers}',
      snapshot.followers === null ? '–' : String(Math.round(snapshot.followers)),
    )
    .replaceAll('{live}', snapshot.is_live === null ? '–' : snapshot.is_live ? 'LIVE' : 'offline')
    .replaceAll('{top_gift}', snapshot.top_gift?.name ?? '–')
    .replaceAll('{top_gifter}', snapshot.top_gifter?.username ?? '–')
    .replaceAll('{display_name}', snapshot.display_name ?? snapshot.streamer_name ?? '–')
    .replaceAll('{last_seen}', snapshot.last_seen_at ?? '–')
    .replaceAll('{name}', snapshot.streamer_name ?? '–')
    .replaceAll('{username}', snapshot.streamer_handle ?? '–')
    .replaceAll('{currency}', snapshot.currency)
    .replaceAll('{goal}', goal.enabled ? value(goal.target) : '–')
    .replaceAll('{goal_label}', goalLabel)
    .replaceAll('{goal_percent}', goal.enabled ? `${goal.percent} %` : '–')
    .replaceAll('{goal_remaining}', goal.enabled ? value(goal.remaining) : '–')
    .replaceAll('{goal_bar}', goal.enabled ? goal.bar : '')
    .replaceAll('{queue}', formatQueueOverlay(queue));

  const hasGoalPlaceholder =
    template.includes('{goal') &&
    (template.includes('{goal}') ||
      template.includes('{goal_bar}') ||
      template.includes('{goal_percent}'));
  if (goal.enabled && (goalConfig?.goal_bar_enabled ?? true) && !hasGoalPlaceholder) {
    formatted += `\n${goalLabel}: ${value(snapshot.net)}/${value(goal.target)} ${currencySymbol} (${goal.percent} %) ${goal.bar}`;
  }
  return formatted;
}

/**
 * Optional TokTracker-compatible earnings source. Polls the active streamer's
 * earnings and feeds both the dashboard and an optional text overlay.
 */
export class EarningsMonitor {
  private options: EarningsMonitorOptions;
  private timer?: NodeJS.Timeout;
  private giftTimer?: NodeJS.Timeout;
  private battleTimer?: NodeJS.Timeout;
  private battleRequest?: AbortController;
  private battleFeedActive = false;
  private lastBattleError = 0;
  private giftPolling = false;
  private orionGifts = new OrionEventFeed();
  private pollGeneration = 0;
  private earningsRequest = 0;
  private readonly giftTracker = new GiftFeedTracker();
  private snapshot: EarningsSnapshot;
  private lastErrorLog = 0;
  private lastQueueText: string | null = null;

  constructor(options: EarningsMonitorOptions) {
    this.options = options;
    this.snapshot = emptySnapshot(options.settings);
  }

  start(): void {
    this.stop();
    this.giftTracker.reset();
    const settings = this.options.settings.earnings;
    const configured = Boolean(settings.source_url.trim());
    const giftConfigured = Boolean((settings.gift_source_url ?? '').trim() || settings.source_url.trim());
    this.snapshot = {
      ...emptySnapshot(this.options.settings),
      enabled: settings.enabled && configured,
      configured,
      status: !configured ? 'unconfigured' : settings.enabled ? 'inactive' : 'disabled',
      source: safeSource(settings.source_url),
    };
    this.lastQueueText = null;
    this.emit();
    if (this.resolveBattleEndpoint(this.options.settings)) {
      this.battleTimer = setInterval(() => void this.pollBattles(), 2500);
      void this.pollBattles();
    }
    if (!settings.enabled || (!configured && !giftConfigured)) return;
    if (configured) {
      void this.poll();
      this.timer = setInterval(() => void this.poll(), Math.max(30, settings.interval) * 1000);
    }
    if (giftConfigured) {
      const giftSource = settings.gift_source_url?.trim() || settings.source_url.trim();
      const usingOrion = isOrionUrl(giftSource) || isRetiredTrackerUrl(giftSource);
      const giftIntervalSec = Math.max(usingOrion ? 4 : 2, settings.gift_poll_interval ?? 4);
      this.giftTimer = setInterval(() => void this.pollGifts(), giftIntervalSec * 1000);
      if (!configured) void this.pollGifts();
    }
    this.options.logger.info(
      { interval: settings.interval, gift_poll_interval: settings.gift_poll_interval ?? 4 },
      'Earnings-Monitor gestartet',
    );
  }

  stop(): void {
    this.pollGeneration += 1;
    this.orionGifts = new OrionEventFeed();
    this.battleFeedActive = false;
    clearInterval(this.battleTimer);
    this.battleTimer = undefined;
    this.battleRequest?.abort();
    this.battleRequest = undefined;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    if (this.giftTimer) clearInterval(this.giftTimer);
    this.giftTimer = undefined;
  }

  updateSettings(settings: Settings): void {
    const previous = this.options.settings;
    this.options.settings = settings;
    this.snapshot = {
      ...this.snapshot,
      enabled: settings.earnings.enabled && Boolean(settings.earnings.source_url.trim()),
      configured: Boolean(settings.earnings.source_url.trim()),
      period: settings.earnings.period,
      period_label: EARNINGS_PERIOD_LABELS[settings.earnings.period] ?? settings.earnings.period,
      view: settings.earnings.view,
      interval_seconds: settings.earnings.interval,
      source: safeSource(settings.earnings.source_url),
    };
    if (
      previous.earnings.enabled !== settings.earnings.enabled ||
      previous.earnings.source_url !== settings.earnings.source_url ||
      previous.earnings.api_key !== settings.earnings.api_key ||
      previous.earnings.interval !== settings.earnings.interval ||
      previous.earnings.period !== settings.earnings.period ||
      previous.earnings.gift_source_url !== settings.earnings.gift_source_url ||
      previous.earnings.gift_poll_interval !== settings.earnings.gift_poll_interval ||
      previous.online.provider !== settings.online.provider ||
      previous.online.source_url !== settings.online.source_url ||
      previous.online.api_key !== settings.online.api_key
    ) {
      this.start();
    } else {
      this.emit();
    }
  }

  setActive(): void {
    const active = this.options.getActive();
    const settings = this.options.settings.earnings;
    const sameStreamer = active?.id === this.snapshot.streamer_id;
    if (!sameStreamer) {
      this.pollGeneration += 1;
      this.orionGifts = new OrionEventFeed();
      this.giftTracker.reset();
    }
    const next: EarningsSnapshot = {
      ...(sameStreamer
        ? this.snapshot
        : {
            ...emptySnapshot(this.options.settings),
            enabled: settings.enabled && Boolean(settings.source_url.trim()),
            configured: Boolean(settings.source_url.trim()),
          }),
      streamer_id: active?.id ?? null,
      streamer_name: active?.name ?? null,
      streamer_handle: active ? normalizeHandle(active.tiktok) : null,
    };
    if (!sameStreamer) {
      next.status = !next.configured
        ? 'unconfigured'
        : !next.enabled
          ? 'disabled'
          : active
            ? 'checking'
            : 'inactive';
      next.missing = false;
      next.error = null;
    }
    this.snapshot = next;
    this.emit();
    if (this.snapshot.configured && this.snapshot.enabled && active) void this.poll();
    if (!sameStreamer && this.battleRequest) {
      this.battleRequest.abort();
      this.battleRequest = undefined;
    }
    if (this.battleTimer && active) void this.pollBattles();
  }

  get(): EarningsSnapshot {
    const active = this.options.getActive();
    return {
      ...this.snapshot,
      streamer_id: active?.id ?? null,
      streamer_name: active?.name ?? null,
      streamer_handle: active ? normalizeHandle(active.tiktok) : null,
    };
  }

  /**
   * Resets live session viewer stats to 0 and marks stream as not live.
   */
  resetLiveStats(): void {
    if (this.snapshot.viewers === 0 && this.snapshot.is_live === false) return;
    this.snapshot = {
      ...this.snapshot,
      viewers: 0,
      is_live: false,
      diagnostics: this.snapshot.diagnostics
        ? { ...this.snapshot.diagnostics, current_viewers: 0, is_running: false }
        : null,
      updated_at: new Date().toISOString(),
    };
    this.emit();
  }

  /**
   * Directly updates live room statistics (viewers, isLive, roomId) from the active live connection.
   */
  updateLiveRoomStats(stats: { roomId?: string | null; isLive?: boolean | null; viewers?: number | null; title?: string | null }): void {
    let changed = false;
    const next = { ...this.snapshot };

    if (stats.viewers !== undefined && stats.viewers !== null && stats.viewers !== next.viewers) {
      next.viewers = stats.viewers;
      changed = true;
    }
    if (stats.isLive !== undefined && stats.isLive !== null && stats.isLive !== next.is_live) {
      next.is_live = stats.isLive;
      changed = true;
    }
    if (stats.isLive === false) {
      if (next.viewers !== 0) {
        next.viewers = 0;
        changed = true;
      }
      if (next.diagnostics && next.diagnostics.current_viewers !== 0) {
        next.diagnostics = { ...next.diagnostics, current_viewers: 0 };
        changed = true;
      }
    }
    if (stats.roomId !== undefined && stats.roomId !== null && stats.roomId !== next.room_id) {
      next.room_id = stats.roomId;
      changed = true;
    }

    if (changed) {
      next.updated_at = new Date().toISOString();
      this.snapshot = next;
      this.emit();
    }
  }

  async refresh(): Promise<EarningsSnapshot> {
    await this.poll();
    return this.get();
  }

  history(period?: EarningsPeriod, limit = 240): EarningsHistoryPoint[] {
    const active = this.options.getActive();
    if (!active) return [];
    const selected = period ?? (this.options.settings.earnings.period as EarningsPeriod);
    return this.options.history?.query(active.id, selected, limit) ?? [];
  }

  /**
   * Re-renders the overlay when the queue changed, so `{queue}` stays live
   * without waiting for the next earnings poll (#95).
   */
  refreshQueueOverlay(): void {
    if (!this.options.queue) return;
    if (!this.options.settings.earnings.overlay_enabled) return;
    if (!this.options.settings.earnings.overlay_template.includes('{queue}')) return;
    const text = formatQueueOverlay(this.options.queue());
    if (text === this.lastQueueText) return;
    this.lastQueueText = text;
    this.emit();
  }

  private emit(): void {
    const snapshot = this.get();
    this.options.onUpdate(
      snapshot,
      formatEarningsOverlay(
        this.options.settings.earnings.overlay_template,
        snapshot,
        this.options.settings.earnings,
        this.options.queue?.(),
      ),
    );
  }

  private prepareUrl(streamer: StreamerConfig, rawOverride?: string): string {
    const raw = (rawOverride ?? this.options.settings.earnings.source_url).trim();
    if (!raw) return '';
    let url = raw;
    if (url.includes('{username}') || url.includes('{streamer}')) {
      const handle = encodeURIComponent(normalizeHandle(streamer.tiktok));
      url = url.replaceAll('{username}', handle).replaceAll('{streamer}', handle);
    }
    try {
      const parsed = new URL(url);
      if (!parsed.searchParams.has('period')) {
        parsed.searchParams.set('period', this.options.settings.earnings.period);
      }
      return parsed.toString();
    } catch {
      return url;
    }
  }

  private async fetchExternal(streamer: StreamerConfig, key: string, url?: string): Promise<unknown> {
    const headers: Record<string, string> = { accept: 'application/json' };
    if (key) headers['x-api-key'] = key;
    const response = await fetch(this.prepareUrl(streamer, url), {
      headers,
      signal: AbortSignal.timeout(url ? 8_000 : 15_000),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.json();
  }

  private applyGiftFeed(payload: unknown, streamer: StreamerConfig, incrementCounters: boolean): void {
    const recent = extractRecentGifts(payload);
    if (recent.length === 0) return;
    const activeHandle = normalizeHandle(streamer.tiktok);
    const fresh = this.giftTracker.ingest(recent, activeHandle, {
      matchAllStreamers: this.options.giftMatchAll?.() ?? false,
    });
    if (fresh.length === 0) return;

    if (incrementCounters && this.snapshot.streamer_id === streamer.id) {
      let addedCoins = 0;
      let addedCount = 0;
      let bestGift = this.snapshot.top_gift;
      for (const ev of fresh) {
        addedCoins += ev.coins;
        addedCount += ev.count;
        if (!bestGift || ev.coins > (bestGift.coins ?? 0)) {
          bestGift = { name: ev.gift, coins: ev.coins, count: ev.count };
        }
      }
      const next: EarningsSnapshot = {
        ...this.snapshot,
        gifts: (this.snapshot.gifts ?? 0) + fresh.length,
        gifts_sent: (this.snapshot.gifts_sent ?? 0) + addedCount,
        coins: (this.snapshot.coins ?? 0) + addedCoins,
        top_gift: bestGift,
        session: this.snapshot.session
          ? {
              ...this.snapshot.session,
              coins: (this.snapshot.session.coins ?? 0) + addedCoins,
              gifts: (this.snapshot.session.gifts ?? 0) + fresh.length,
            }
          : null,
        updated_at: new Date().toISOString(),
      };
      this.snapshot = next;
      this.emit();
    }

    for (const ev of fresh) {
      try {
        this.options.onGiftAlert?.(ev);
      } catch (err) {
        this.options.logger.debug({ err }, 'Gift-Alert-Callback fehlgeschlagen');
      }
    }
  }

  private async pollGifts(): Promise<void> {
    if (this.giftPolling) return;
    const settings = this.options.settings.earnings;
    const rawUrl = (settings.gift_source_url ?? '').trim() || settings.source_url.trim();
    const streamer = this.options.getActive();
    if (!settings.enabled || !rawUrl || !streamer) return;

    this.giftPolling = true;
    try {
      const generation = this.pollGeneration;
      if (isOrionUrl(rawUrl) || isRetiredTrackerUrl(rawUrl)) {
        const events = await this.orionGifts.poll(new OrionClient(rawUrl, settings.api_key), streamer.tiktok, 'gift');
        if (generation !== this.pollGeneration) return;
        const handle = normalizeHandle(streamer.tiktok);
        this.giftTracker.ingest([], handle, { matchAllStreamers: this.options.giftMatchAll?.() ?? false });
        this.applyGiftFeed(events.filter((event) => (event.data.deltaRepeatCount ?? 0) > 0).map((event) => ({
          event_uid: event.cursor,
          streamer_username: handle,
          sender_username: event.data.user?.uniqueId,
          sender_nickname: event.data.user?.nickname,
          gift_name: event.data.giftName,
          gift_id: event.data.giftId,
          diamond_count: event.data.diamondCount,
          total_coins: event.data.deltaDiamonds ?? 0,
          combo_count: event.data.deltaRepeatCount,
          created_at: event.occurred_at ?? event.received_at,
        })), streamer, false);
        return;
      }
      const payload = await this.fetchExternal(streamer, settings.api_key, rawUrl);
      if (generation === this.pollGeneration) this.applyGiftFeed(payload, streamer, true);
    } catch {
      // Fast gift poll stays silent on transient errors; full poll logs & tracks error state
    } finally {
      this.giftPolling = false;
    }
  }

  private resolveBattleEndpoint(settings: Settings): { url: URL; apiKey: string } | null {
    const rawBase = settings.earnings.source_url.trim();
    if (!rawBase || isOrionUrl(rawBase) || isRetiredTrackerUrl(rawBase)) return null;
    const apiKey = settings.earnings.api_key;
    try {
      const url = new URL(rawBase);
      if (/\/api(?:\/.*)?$/i.test(url.pathname)) {
        url.pathname = url.pathname.replace(/\/api(?:\/.*)?$/i, '/api/public/battles');
      } else {
        url.pathname = '/api/public/battles';
      }
      url.search = '?limit=20';
      return { url, apiKey };
    } catch {
      return null;
    }
  }

  private async pollBattles(): Promise<void> {
    const { settings, onMatchPayload, beginMatchRequest } = this.options;
    if (
      this.battleRequest ||
      !this.options.isMatchEnabled?.() ||
      !onMatchPayload ||
      !beginMatchRequest ||
      resolveMatchSourceMode(settings.overlays.layers) === 'webcast'
    ) {
      return;
    }
    const streamer = this.options.getActive();
    if (!streamer) return;
    const endpoint = this.resolveBattleEndpoint(settings);
    if (!endpoint) return;
    const controller = new AbortController();
    this.battleRequest = controller;
    try {
      const headers: Record<string, string> = { accept: 'application/json' };
      if (endpoint.apiKey) headers['x-api-key'] = endpoint.apiKey;
      const token = beginMatchRequest();
      const response = await fetch(endpoint.url, {
        headers,
        redirect: 'error',
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(6000)]),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const payload = (await response.json()) as { live_active_battles?: unknown };
      if (!Array.isArray(payload?.live_active_battles)) throw new Error('Invalid battle response');
      if (!controller.signal.aborted && this.options.getActive()?.id === streamer.id) {
        this.battleFeedActive = true;
        onMatchPayload(payload, streamer, token);
      }
    } catch (error) {
      if (!controller.signal.aborted && Date.now() - this.lastBattleError > 60_000) {
        this.lastBattleError = Date.now();
        const reason = error instanceof Error && /^HTTP [0-9]{3}$/.test(error.message)
          ? error.message : 'Request failed or invalid response';
        this.options.logger.warn({ reason }, 'TokTracker battle poll failed');
      }
    } finally {
      if (this.battleRequest === controller) this.battleRequest = undefined;
    }
  }

  private async poll(): Promise<void> {
    const settings = this.options.settings.earnings;
    const configured = Boolean(settings.source_url.trim());
    const enabled = settings.enabled && configured;
    const streamer = this.options.getActive();
    const base: EarningsSnapshot = {
      ...this.snapshot,
      enabled,
      configured,
      period: settings.period,
      period_label: EARNINGS_PERIOD_LABELS[settings.period] ?? settings.period,
      view: settings.view,
      interval_seconds: settings.interval,
      source: safeSource(settings.source_url),
      streamer_id: streamer?.id ?? null,
      streamer_name: streamer?.name ?? null,
      streamer_handle: streamer ? normalizeHandle(streamer.tiktok) : null,
      last_run_at: new Date().toISOString(),
    };
    if (!configured || !enabled || !streamer) {
      this.snapshot = {
        ...base,
        status: !configured ? 'unconfigured' : !enabled ? 'disabled' : 'inactive',
        missing: false,
        error: null,
        updated_at: null,
        ...emptyValues(),
      };
      this.emit();
      return;
    }
    const generation = ++this.earningsRequest;
    const pollGeneration = this.pollGeneration;
    const matchEnabled = Boolean(this.options.isMatchEnabled?.() && this.options.onMatchPayload);
    const matchToken = matchEnabled ? this.options.beginMatchRequest?.() : undefined;
    try {
      const source = settings.source_url.trim();
      const orion = isOrionUrl(source) || isRetiredTrackerUrl(source);
      const payload = orion
        ? await new OrionClient(source, settings.api_key).earnings(streamer.tiktok, settings.period)
        : await this.fetchExternal(streamer, settings.api_key);
      if (generation !== this.earningsRequest || pollGeneration !== this.pollGeneration) return;
      if (!orion && !this.battleFeedActive && matchEnabled && matchToken && this.options.onMatchPayload) {
        this.options.onMatchPayload(payload, streamer, matchToken);
      }
      const parsed = parseEarningsPayload(payload, streamer);
      if (!parsed) {
        this.snapshot = {
          ...base,
          status: 'missing',
          missing: true,
          error: null,
          updated_at: base.last_run_at,
          ...emptyValues(),
        };
        this.emit();
        return;
      }
      if (this.options.history) {
        this.options.history.append({
          at: base.last_run_at ?? new Date().toISOString(),
          streamer_id: streamer.id,
          period: settings.period as EarningsPeriod,
          net: parsed.net,
          gross: parsed.gross,
          coins: parsed.coins,
          currency: parsed.currency,
        });
      }
      this.snapshot = {
        ...base,
        ...parsed,
        status: 'ok',
        missing: false,
        error: null,
        updated_at: base.last_run_at,
        delta: this.options.history?.delta(streamer.id, settings.period as EarningsPeriod) ?? null,
      };
      this.emit();
      this.applyGiftFeed(payload, streamer, false);
    } catch (error) {
      if (generation !== this.earningsRequest || pollGeneration !== this.pollGeneration) return;
      incMetric('earnings_poll_errors_total');
      const message = error instanceof Error ? error.message : String(error);
      this.snapshot = {
        ...base,
        status: 'error',
        missing: false,
        error: message,
        delta: null,
      };
      const now = Date.now();
      if (now - this.lastErrorLog > 300_000) {
        this.lastErrorLog = now;
        this.options.logger.warn({ err: message }, 'Earnings-Monitor: Abruf fehlgeschlagen');
      }
      this.emit();
    }
  }
}

function emptyValues(): Pick<
  EarningsSnapshot,
  | 'display_name'
  | 'avatar_url'
  | 'room_id'
  | 'is_live'
  | 'net'
  | 'gross'
  | 'coins'
  | 'viewers'
  | 'followers'
  | 'gifts'
  | 'gifts_sent'
  | 'gifters'
  | 'session'
  | 'top_gift'
  | 'top_gifter'
  | 'rates'
  | 'diagnostics'
  | 'delta'
  | 'last_seen_at'
  | 'currency'
> {
  return {
    display_name: null,
    avatar_url: null,
    room_id: null,
    is_live: null,
    net: null,
    gross: null,
    coins: null,
    viewers: null,
    followers: null,
    gifts: null,
    gifts_sent: null,
    gifters: null,
    session: null,
    top_gift: null,
    top_gifter: null,
    rates: null,
    diagnostics: null,
    delta: null,
    last_seen_at: null,
    currency: 'EUR',
  };
}
