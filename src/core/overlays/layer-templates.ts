import type { Canvas, Image } from '@napi-rs/canvas';
import { VERSION } from '../../version.js';
import type { OverlayLayer } from '../config/schema.js';
import type { StreamState } from '../events.js';
import type { ChatEarningsCard, ChatQueueInput } from './chat-engine.js';
import type { ChatMessage } from './chat-service.js';
import type { ActiveGiftAlert } from './gift-alert-renderer.js';
import type { PauseSituation } from './pause-screen.js';
import type { ShutdownCountdownSnapshot } from '../supervisor/shutdown-countdown.js';
import {
  computeMatchRemainingSeconds,
  isMatchVisible,
  sampleMatchSnapshot,
  type MatchSnapshot,
} from '../earnings/match.js';
import type { BlizzardCharacterData, BlizzardCharacterSnapshot } from '../integrations/blizzard/service.js';
import type { VideoRect } from './layer-bounds.js';
import { formatUptime } from './canvas-utils.js';

export const BUILTIN_LOGO_MEDIA_ID = 'logo.png';

export type { VideoRect };

export interface LayerMediaFrame {
  image: Canvas | Image;
  key: string;
}

export interface PinnedMediaItem {
  id: string;
  layerId?: string | null;
  xPct: number;
  yPct: number;
  renderWidth: number;
  opacity: number;
  width: number;
  height: number;
  animated: boolean;
  zIndex: number;
}

export interface LayerEarningsMetrics {
  status?: string;
  missing?: boolean;
  coins: number | null;
  net?: number | null;
  gross?: number | null;
  followers?: number | null;
  currency?: string;
  period_label?: string;
  gifts: number | null;
  gifts_sent: number | null;
  gifters: number | null;
  top_gift?: { name: string; coins: number | null; count: number | null } | null;
  top_gifter?: { username: string; display_name: string | null; coins: number | null } | null;
  session?: {
    gifts: number | null;
    coins: number | null;
    net?: number | null;
    gross?: number | null;
    peak_viewers?: number | null;
  } | null;
  diagnostics?: { peak_viewers: number | null } | null;
  delta?: { coins: number | null } | null;
}

export interface LayerChatMetrics {
  sessionMessages: number;
  messagesPerMinute: number;
  peakPerMinute: number;
  uniqueChatters: number;
  topChatter?: { username: string; count: number } | null;
}

export interface LayerLastGiftInfo {
  user: string;
  displayName?: string | null;
  gift: string;
  count: number;
  coins: number;
}

export interface LayerMediaPlaybackInfo {
  file: string | null;
  durationSeconds: number | null;
  remainingSeconds: number | null;
}

export interface LayerStreamTelemetry {
  sceneName?: string | null;
  playlistName?: string | null;
  playlistIndex?: number | null;
  playlistTotal?: number;
  reconnects?: number;
  sinkFps?: number | null;
  sinkBitrateKbps?: number | null;
  sourceBitrateKbps?: number | null;
  delaySeconds?: number;
  recordingActive?: boolean;
  autoLiveEnabled?: boolean;
  autoLiveMode?: 'off' | 'assist' | 'semi' | 'full';
  assistActive?: boolean;
  assistFallbackActive?: boolean;
  autoLiveTimerSeconds?: number | null;
}

export interface LayerRenderContext {
  width: number;
  height: number;
  nowMs: number;
  sample?: boolean;
  /** When true (Studio preview), enabled layers render regardless of `visible_when`. */
  forceVisibleInStudio?: boolean;
  streamState?: StreamState;
  pauseSituation?: PauseSituation | null;
  mediaPlaying?: boolean;
  sessionStartedAtMs?: number | null;
  streamer?: { name: string; tiktok: string; status: string } | null;
  title?: string;
  viewers?: number | null;
  earningsCard?: ChatEarningsCard | null;
  earnings?: LayerEarningsMetrics | null;
  chat?: LayerChatMetrics | null;
  lastGift?: LayerLastGiftInfo | null;
  queue?: ChatQueueInput | null;
  music?: { name: string; paused: boolean } | null;
  soundboardSfx?: string | null;
  mediaInfo?: LayerMediaPlaybackInfo | null;
  telemetry?: LayerStreamTelemetry | null;
  shutdownCountdown?: ShutdownCountdownSnapshot | null;
  match?: MatchSnapshot | null;
  blizzard?: BlizzardCharacterSnapshot | null;
  /** Live active video rectangle from CompositorEngine (or Studio preview layout). */
  videoRect?: VideoRect | null;
  /** Fallback video layout configuration when no live compositor rect is present. */
  videoLayout?: {
    enabled: boolean;
    scale: number;
    position_x: number;
    position_y: number;
  } | null;
  /** Preview source aspect ratio (defaults to `'9:16'` on landscape outputs). */
  videoAspect?: string;
  /** Live chat messages for `chat` Pro layers. */
  chatMessages?: readonly ChatMessage[];
  /** Currently active gift alert for `gift_alerts` Pro layers. */
  activeGiftAlert?: ActiveGiftAlert | null;
  /** Icon resolver for active gift alert cards. */
  resolveGiftIcon?: (url: string) => Image | null;
  /** Remote image lookup (e.g. Blizzard character render/portrait PNGs). */
  resolveRemoteImage?: (url: string) => Canvas | Image | null;
  /** Static image lookup for `media` layers (used in Studio preview). */
  mediaImages?: Map<string, Canvas | Image>;
  /** Frame resolver for static & animated `media` layers (used in live render loop). */
  resolveMediaFrame?: (
    mediaId: string,
    width: number,
    height: number,
    nowMs: number,
  ) => LayerMediaFrame | null;
}

export interface LayerRenderStats {
  activeLayers: number;
  renderedLayers: number;
  cachedLayers: number;
}

const TOKEN_RE = /\{\{\s*([a-z0-9_]+)\s*\}\}/gi;

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

const deNumberFormatter = new Intl.NumberFormat('de-DE');
const deDecimalFormatter = new Intl.NumberFormat('de-DE', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const deCurrencyFormatters = new Map<string, Intl.NumberFormat>();

export function formatNumberDe(value: number): string {
  try {
    return deNumberFormatter.format(Math.round(value));
  } catch {
    return String(Math.round(value));
  }
}

function formatDeltaDe(value: number): string {
  const rounded = Math.round(value);
  const formatted = formatNumberDe(Math.abs(rounded));
  if (rounded > 0) return `+${formatted}`;
  if (rounded < 0) return `-${formatted}`;
  return '0';
}

function formatCurrencyDe(amount: number, currency: string): string {
  try {
    let fmt = deCurrencyFormatters.get(currency);
    if (!fmt) {
      fmt = new Intl.NumberFormat('de-DE', { style: 'currency', currency });
      deCurrencyFormatters.set(currency, fmt);
    }
    return fmt.format(amount);
  } catch {
    return `${amount.toFixed(2)} ${currency}`;
  }
}

export function formatDecimalDe(amount: number): string {
  try {
    return deDecimalFormatter.format(amount);
  } catch {
    return amount.toFixed(2);
  }
}

export function hasToktrackerData(ctx: LayerRenderContext): boolean {
  if (ctx.sample) return true;
  if (ctx.earnings?.missing) return false;
  if (ctx.earnings?.status && ctx.earnings.status !== 'ok') return false;
  return Boolean(ctx.earnings || ctx.earningsCard);
}

function formatMoney(
  card: ChatEarningsCard | null | undefined,
  earnings: LayerEarningsMetrics | null | undefined,
  sample?: boolean,
): string {
  if (sample && !card && !earnings) return '42,50 €';
  if (earnings?.missing || (earnings?.status && earnings.status !== 'ok')) {
    return sample ? '42,50 €' : '–';
  }
  if (card && (card.net !== null || card.gross !== null)) {
    const amount = card.net ?? card.gross ?? 0;
    const currency = card.currency || 'EUR';
    return formatCurrencyDe(amount, currency);
  }
  if (earnings && earnings.gross !== null && earnings.gross !== undefined) {
    return formatCurrencyDe(earnings.gross, earnings.currency || 'EUR');
  }
  return sample ? '42,50 €' : '–';
}

function formatCompactQueue(queue: ChatQueueInput | null | undefined, sample?: boolean): string {
  if (!queue || queue.labels.length === 0) {
    return sample ? '▶ Live-Stream → Highlight Clip' : '–';
  }
  const activeIdx =
    queue.activeIndex !== null && queue.activeIndex >= 0 && queue.activeIndex < queue.labels.length
      ? queue.activeIndex
      : 0;
  const parts = queue.labels.slice(activeIdx, activeIdx + 3).map((label, offset) => {
    const isActive = queue.activeIndex !== null && offset === 0;
    return isActive ? `▶ ${label}` : label;
  });
  return parts.join(' → ');
}

function formatQueueLines(queue: ChatQueueInput | null | undefined, sample?: boolean): string {
  if (!queue || queue.labels.length === 0) {
    return sample ? '▶ Live-Stream\nHighlight Clip' : '–';
  }
  const start =
    queue.activeIndex !== null && queue.activeIndex >= 0
      ? Math.min(queue.activeIndex, queue.labels.length - 1)
      : 0;
  const visible = queue.labels.slice(start, start + 5);
  const lines = visible.map((label, offset) => {
    const isActive = queue.activeIndex !== null && start + offset === queue.activeIndex;
    return `${isActive ? '▶ ' : ''}${label}`;
  });
  const remaining = queue.labels.length - (start + visible.length);
  if (remaining > 0) lines.push(`… +${remaining}`);
  return lines.join('\n');
}

function formatRemainingShort(seconds: number): string {
  const clamped = Math.max(0, Math.floor(seconds));
  const hrs = Math.floor(clamped / 3600);
  const mins = Math.floor((clamped % 3600) / 60);
  const secs = clamped % 60;
  return hrs > 0
    ? `${pad2(hrs)}:${pad2(mins)}:${pad2(secs)}`
    : `${pad2(mins)}:${pad2(secs)}`;
}

export function stateLabel(ctx: LayerRenderContext): string {
  if (ctx.sample && !ctx.streamState) return 'LIVE';
  switch (ctx.streamState) {
    case 'live':
      return 'LIVE';
    case 'paused':
      if (ctx.pauseSituation === 'disconnect') return 'RECONNECT';
      if (ctx.pauseSituation === 'offline') return 'OFFLINE';
      return 'PAUSE';
    case 'reconnecting':
      return 'RECONNECT';
    case 'starting':
      return 'STARTET';
    case 'error':
      return 'FEHLER';
    default:
      return 'BEREIT';
  }
}

export function isLayerVisible(layer: OverlayLayer, ctx: LayerRenderContext): boolean {
  if (!layer.enabled) return false;
  if (layer.kind === 'gift_alerts' && !ctx.forceVisibleInStudio) {
    const active = ctx.activeGiftAlert;
    if (!active) return false;
    if (!active.event.is_test && active.event.coins < layer.gift_min_coins) return false;
  }
  if (ctx.forceVisibleInStudio) return true;
  switch (layer.visible_when) {
    case 'always':
      return true;
    case 'live':
      return ctx.streamState === 'live';
    case 'paused':
      return ctx.streamState === 'paused';
    case 'disconnect':
      return (
        ctx.streamState === 'reconnecting' ||
        (ctx.streamState === 'paused' && ctx.pauseSituation === 'disconnect')
      );
    case 'offline':
      return ctx.streamState === 'paused' && ctx.pauseSituation === 'offline';
    case 'manual_pause':
      return ctx.streamState === 'paused' && ctx.pauseSituation === 'manual';
    case 'media_playing':
      return Boolean(ctx.mediaPlaying);
    case 'music_playing':
      return Boolean(ctx.music && !ctx.music.paused);
    case 'music_paused':
      return Boolean(ctx.music && ctx.music.paused);
    case 'soundboard_active':
      return Boolean((ctx.music && !ctx.music.paused) || ctx.soundboardSfx?.trim());
    case 'queue_active':
      return Boolean(
        ctx.queue &&
          ctx.queue.labels.length > 0 &&
          ctx.queue.activeIndex !== null &&
          ctx.queue.activeIndex >= 0,
      );
    case 'chat_active':
      return (ctx.chat?.messagesPerMinute ?? 0) > 0 || (ctx.chat?.sessionMessages ?? 0) > 0;
    case 'recording':
      return Boolean(ctx.telemetry?.recordingActive);
    case 'gift_received':
      return (ctx.earnings?.gifts ?? ctx.earnings?.session?.gifts ?? 0) > 0 || Boolean(ctx.lastGift);
    case 'earnings_available':
      return (
        hasToktrackerData(ctx) &&
        ((ctx.earningsCard?.coins !== null && ctx.earningsCard?.coins !== undefined) ||
          (ctx.earnings?.coins !== null && ctx.earnings?.coins !== undefined) ||
          (ctx.earningsCard?.net !== null && ctx.earningsCard?.net !== undefined) ||
          (ctx.earnings?.session?.coins !== null && ctx.earnings?.session?.coins !== undefined))
      );
    case 'streamer_selected':
      return Boolean(ctx.streamer);
    case 'auto_live_enabled':
      return Boolean(ctx.telemetry?.autoLiveEnabled);
    case 'shutdown_countdown_active':
      return Boolean(ctx.shutdownCountdown?.active);
    case 'in_match':
      return isMatchVisible(ctx.match, ctx.nowMs) || Boolean(ctx.sample);
    case 'wow_available':
      return (
        Boolean(ctx.blizzard?.character && ctx.blizzard.status !== 'disabled') ||
        Boolean(ctx.sample)
      );
  }
}

export function resolveShutdownCountdownValues(ctx: LayerRenderContext): {
  active: boolean;
  remainingSeconds: number | null;
  totalSeconds: number | null;
  ratio: number;
  remainingText: string;
  targetText: string;
  labelText: string;
  urgent: boolean;
} {
  const sc = ctx.shutdownCountdown;
  if (sc?.active && sc.target_at) {
    const targetMs = Date.parse(sc.target_at);
    const remainingSec = Number.isFinite(targetMs)
      ? Math.max(0, Math.ceil((targetMs - ctx.nowMs) / 1000))
      : Math.max(0, sc.remaining_seconds ?? 0);
    const totalSec = Math.max(1, sc.total_seconds ?? Math.max(remainingSec, 1));
    const ratio = Math.max(0, Math.min(1, 1 - remainingSec / totalSec));
    let targetText = '–';
    if (Number.isFinite(targetMs)) {
      try {
        const fmt = new Intl.DateTimeFormat('de-DE', {
          timeZone: sc.timezone || 'Europe/Berlin',
          hour: '2-digit',
          minute: '2-digit',
        });
        targetText = `${fmt.format(new Date(targetMs))} Uhr`;
      } catch {
        const d = new Date(targetMs);
        targetText = `${pad2(d.getHours())}:${pad2(d.getMinutes())} Uhr`;
      }
    }
    return {
      active: true,
      remainingSeconds: remainingSec,
      totalSeconds: totalSec,
      ratio,
      remainingText: formatRemainingShort(remainingSec),
      targetText,
      labelText: sc.label || 'Stream endet in',
      urgent: remainingSec <= 60,
    };
  }
  if (ctx.sample || ctx.forceVisibleInStudio) {
    return {
      active: false,
      remainingSeconds: 1785,
      totalSeconds: 3600,
      ratio: 0.5,
      remainingText: '29:45',
      targetText: '23:30 Uhr',
      labelText: 'Stream endet in',
      urgent: false,
    };
  }
  return {
    active: false,
    remainingSeconds: null,
    totalSeconds: null,
    ratio: 0,
    remainingText: '–',
    targetText: '–',
    labelText: 'Stream endet in',
    urgent: false,
  };
}

export function resolveCountdownText(layer: OverlayLayer, ctx: LayerRenderContext): string {
  const nowMs = ctx.nowMs;
  if (layer.countdown_mode === 'session_uptime') {
    const start = ctx.sessionStartedAtMs ?? (ctx.sample ? nowMs - 3_723_000 : nowMs);
    return formatUptime(Math.max(0, nowMs - start));
  }
  if (layer.countdown_mode === 'until' && layer.countdown_until.trim()) {
    const raw = layer.countdown_until.trim();
    let targetMs: number | null = null;
    const hm = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(raw);
    if (hm) {
      const target = new Date(nowMs);
      target.setHours(Number(hm[1]), Number(hm[2]), hm[3] ? Number(hm[3]) : 0, 0);
      if (target.getTime() < nowMs) target.setDate(target.getDate() + 1);
      targetMs = target.getTime();
    } else {
      const parsed = Date.parse(raw);
      if (Number.isFinite(parsed)) targetMs = parsed;
    }
    if (targetMs !== null) {
      return formatRemainingShort((targetMs - nowMs) / 1000);
    }
  }
  const baseStart = layer.countdown_started_at ? Date.parse(layer.countdown_started_at) : NaN;
  const elapsedSec = Number.isFinite(baseStart) ? Math.max(0, (nowMs - baseStart) / 1000) : 0;
  return formatRemainingShort(Math.max(0, layer.countdown_seconds - elapsedSec));
}

export function resolveGoalMetrics(layer: OverlayLayer, ctx: LayerRenderContext): {
  value: number;
  target: number;
  ratio: number;
  percent: number;
  unavailable?: boolean;
} {
  const target = Math.max(1, layer.goal_target || 100);
  const tokOk = hasToktrackerData(ctx);
  let value = layer.goal_value || 0;
  let unavailable = false;
  if (layer.goal_source === 'coins') {
    const raw = tokOk ? (ctx.earningsCard?.coins ?? ctx.earnings?.coins ?? null) : null;
    if (raw !== null && raw !== undefined) value = raw;
    else if (ctx.sample) value = Math.round(target * 0.64);
    else {
      value = 0;
      unavailable = true;
    }
  } else if (layer.goal_source === 'net') {
    const raw = tokOk
      ? (ctx.earningsCard?.net ?? ctx.earnings?.net ?? ctx.earningsCard?.gross ?? ctx.earnings?.gross ?? null)
      : null;
    if (raw !== null && raw !== undefined) value = raw;
    else if (ctx.sample) value = Math.round(target * 0.64 * 100) / 100;
    else {
      value = 0;
      unavailable = true;
    }
  } else if (layer.goal_source === 'viewers') {
    value = ctx.viewers ?? (ctx.sample ? Math.round(target * 0.58) : 0);
  } else if (layer.goal_source === 'gifts') {
    const raw = tokOk ? (ctx.earnings?.gifts ?? ctx.earnings?.session?.gifts ?? null) : null;
    if (raw !== null && raw !== undefined) value = raw;
    else if (ctx.sample) value = Math.round(target * 0.42);
    else {
      value = 0;
      unavailable = true;
    }
  } else if (layer.goal_source === 'followers') {
    const raw = tokOk ? (ctx.earnings?.followers ?? null) : null;
    if (raw !== null && raw !== undefined) value = raw;
    else if (ctx.sample) value = Math.round(target * 0.72);
    else {
      value = 0;
      unavailable = true;
    }
  } else if (layer.goal_source === 'session_coins') {
    const raw = tokOk ? (ctx.earnings?.session?.coins ?? null) : null;
    if (raw !== null && raw !== undefined) value = raw;
    else if (ctx.sample) value = Math.round(target * 0.48);
    else {
      value = 0;
      unavailable = true;
    }
  } else if (layer.goal_source === 'peak_viewers') {
    const raw = tokOk
      ? (ctx.earnings?.session?.peak_viewers ?? ctx.earnings?.diagnostics?.peak_viewers ?? null)
      : null;
    if (raw !== null && raw !== undefined) value = raw;
    else if (ctx.sample) value = Math.round(target * 0.65);
    else {
      value = 0;
      unavailable = true;
    }
  } else if (layer.goal_source === 'chat_messages') {
    value = ctx.chat?.sessionMessages ?? (ctx.sample ? Math.round(target * 0.54) : 0);
  } else if (layer.goal_source === 'unique_chatters') {
    value = ctx.chat?.uniqueChatters ?? (ctx.sample ? Math.round(target * 0.38) : 0);
  }
  const ratio = Math.max(0, Math.min(1, value / target));
  return unavailable
    ? {
        value,
        target,
        ratio,
        percent: Math.round(ratio * 100),
        unavailable: true,
      }
    : {
        value,
        target,
        ratio,
        percent: Math.round(ratio * 100),
      };
}

export const SAMPLE_WOW_CHARACTER: BlizzardCharacterData = {
  name: 'Theron',
  surname: 'Sturmsang',
  full_name: 'Theron Sturmsang',
  level: 60,
  race: 'Mensch',
  class_name: 'Paladin',
  class_id: 2,
  spec: 'Vergeltung',
  talents: '11/7/33',
  guild: 'Silberhand',
  faction: 'Allianz',
  ruleset: 'Forever PvP',
  title: 'Oberster Kriegsfürst',
  title_display: 'Theron Sturmsang, Oberster Kriegsfürst',
  equipped_ilvl: 64,
  average_ilvl: 64,
  achievement_points: 1420,
  honorable_kills: 318,
  professions: [
    { name: 'Schmiedekunst', skill_points: 300, max_skill_points: 300, primary: true },
    { name: 'Bergbau', skill_points: 300, max_skill_points: 300, primary: true },
  ],
  professions_summary: 'Schmiedekunst 300/300 · Bergbau 300/300',
  weapon: 'Aschenbringer',
  offhand: null,
  gear_summary: '16 Slots · Aschenbringer',
  equipped_items: [
    { slot: 'MAIN_HAND', slot_name: 'Waffenhand', name: 'Aschenbringer', quality: 'EPIC', item_level: 71 },
  ],
  avatar_url: null,
  bust_url: null,
  render_url: null,
  last_login_at: null,
  stats: {
    health: 4280,
    power: 2150,
    power_type: 'Mana',
    stamina: 198,
    strength: 164,
    agility: 82,
    intellect: 112,
    armor: 5840,
    crit_pct: 18.4,
    haste_pct: 6.2,
    mastery_pct: 0,
    versatility_pct: 0,
    attack_power: 492,
    spell_power: 140,
  },
};

export function resolveWowCharacter(ctx: LayerRenderContext): BlizzardCharacterData | null {
  if (ctx.blizzard?.character && ctx.blizzard.status !== 'disabled') {
    return ctx.blizzard.character;
  }
  if (ctx.sample || ctx.forceVisibleInStudio) {
    return SAMPLE_WOW_CHARACTER;
  }
  return null;
}

export function resolveLayerTemplates(
  template: string,
  layer: OverlayLayer,
  ctx: LayerRenderContext,
): string {
  if (!template.includes('{{')) return template;
  const now = new Date(ctx.nowMs);
  const qLabels = ctx.queue?.labels ?? [];
  const qIdx = ctx.queue?.activeIndex ?? null;
  const qCurrent =
    qIdx !== null && qIdx >= 0 && qIdx < qLabels.length
      ? (qLabels[qIdx] ?? '–')
      : ctx.sample
        ? 'Live-Stream'
        : '–';
  const qNext =
    qIdx !== null && qIdx + 1 < qLabels.length
      ? (qLabels[qIdx + 1] ?? '–')
      : ctx.sample
        ? 'Highlight Clip'
        : '–';

  const tokOk = hasToktrackerData(ctx);
  const coins = tokOk
    ? (ctx.earningsCard?.coins ?? ctx.earnings?.coins ?? (ctx.sample ? 42505 : null))
    : ctx.sample
      ? 42505
      : null;
  const viewers = ctx.viewers ?? (ctx.sample ? 344 : null);
  const gifts = tokOk ? (ctx.earnings?.gifts ?? (ctx.sample ? 148 : null)) : ctx.sample ? 148 : null;
  const giftsSent = tokOk
    ? (ctx.earnings?.gifts_sent ?? (ctx.sample ? 412 : null))
    : ctx.sample
      ? 412
      : null;
  const gifters = tokOk ? (ctx.earnings?.gifters ?? (ctx.sample ? 64 : null)) : ctx.sample ? 64 : null;
  const sessionGifts = tokOk
    ? (ctx.earnings?.session?.gifts ?? ctx.earnings?.gifts ?? (ctx.sample ? 148 : null))
    : ctx.sample
      ? 148
      : null;
  const topGiftName = tokOk ? (ctx.earnings?.top_gift?.name ?? (ctx.sample ? 'Galaxy' : '–')) : ctx.sample ? 'Galaxy' : '–';
  const topGiftCoins = tokOk ? (ctx.earnings?.top_gift?.coins ?? (ctx.sample ? 1000 : null)) : ctx.sample ? 1000 : null;
  const topGiftCount = tokOk ? (ctx.earnings?.top_gift?.count ?? (ctx.sample ? 3 : null)) : ctx.sample ? 3 : null;
  const topGifterName = tokOk
    ? (ctx.earnings?.top_gifter?.display_name ||
        (ctx.earnings?.top_gifter?.username ? `@${ctx.earnings.top_gifter.username.replace(/^@/, '')}` : null) ||
        (ctx.sample ? '@max_live' : '–'))
    : ctx.sample
      ? '@max_live'
      : '–';
  const followers = tokOk ? (ctx.earnings?.followers ?? (ctx.sample ? 76800 : null)) : ctx.sample ? 76800 : null;
  const peakViewers = tokOk
    ? (ctx.earnings?.session?.peak_viewers ??
        ctx.earnings?.diagnostics?.peak_viewers ??
        (ctx.sample ? 412 : null))
    : ctx.sample
      ? 412
      : null;
  const sessionCoins = tokOk
    ? (ctx.earnings?.session?.coins ?? (ctx.sample ? 2450 : null))
    : ctx.sample
      ? 2450
      : null;
  const currency = ctx.earningsCard?.currency || ctx.earnings?.currency || 'EUR';
  const netAmount = tokOk
    ? (ctx.earningsCard?.net ?? ctx.earnings?.net ?? (ctx.sample ? 42.5 : null))
    : ctx.sample
      ? 42.5
      : null;
  const grossAmount = tokOk
    ? (ctx.earningsCard?.gross ?? ctx.earnings?.gross ?? (ctx.sample ? 85 : null))
    : ctx.sample
      ? 85
      : null;
  const sessionNetAmount = tokOk
    ? (ctx.earnings?.session?.net ?? (ctx.sample ? 12.4 : null))
    : ctx.sample
      ? 12.4
      : null;
  const sessionGrossAmount = tokOk
    ? (ctx.earnings?.session?.gross ?? (ctx.sample ? 24.8 : null))
    : ctx.sample
      ? 24.8
      : null;
  const deltaCoins = tokOk ? (ctx.earnings?.delta?.coins ?? (ctx.sample ? 1250 : null)) : ctx.sample ? 1250 : null;
  const uptime = ctx.sessionStartedAtMs
    ? formatUptime(Math.max(0, ctx.nowMs - ctx.sessionStartedAtMs))
    : ctx.sample
      ? '01:02:03'
      : '00:00';
  const playlistPos =
    ctx.telemetry?.playlistIndex !== null &&
    ctx.telemetry?.playlistIndex !== undefined &&
    (ctx.telemetry?.playlistTotal ?? 0) > 0
      ? `${ctx.telemetry.playlistIndex + 1}/${ctx.telemetry.playlistTotal}`
      : ctx.sample
        ? '2/6'
        : '–';
  const autoLiveHasTelemetry = ctx.telemetry?.autoLiveEnabled !== undefined;
  const autoLiveOn = autoLiveHasTelemetry
    ? Boolean(ctx.telemetry?.autoLiveEnabled)
    : Boolean(ctx.sample || ctx.forceVisibleInStudio);
  const resolvedAutoLiveMode =
    ctx.telemetry?.autoLiveMode && ctx.telemetry.autoLiveMode !== 'off'
      ? ctx.telemetry.autoLiveMode === 'full'
        ? 'VOLL'
        : ctx.telemetry.autoLiveMode === 'assist'
          ? 'ASSIST'
          : 'HALB'
      : autoLiveOn
        ? 'HALB'
        : 'AUS';
  const assistActive =
    ctx.telemetry?.assistActive !== undefined
      ? Boolean(ctx.telemetry.assistActive)
      : ctx.telemetry?.autoLiveMode === 'assist' && autoLiveOn;
  const goal = resolveGoalMetrics(layer, ctx);
  const countdown = resolveCountdownText(layer, ctx);
  const shutdownCd = resolveShutdownCountdownValues(ctx);
  const wow = resolveWowCharacter(ctx);
  const fmtInt = (val: number | null | undefined): string =>
    val !== null && val !== undefined && Number.isFinite(val) ? formatNumberDe(Math.round(val)) : '–';
  const fmtPct = (val: number | null | undefined): string =>
    val !== null && val !== undefined && Number.isFinite(val)
      ? `${val.toLocaleString('de-DE', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`
      : '–';

  const matchSnap = ctx.match ?? (ctx.sample ? sampleMatchSnapshot(ctx.nowMs) : null);
  const matchRemainingSec = computeMatchRemainingSeconds(matchSnap, ctx.nowMs);
  const matchSelfScore = matchSnap?.self?.score ?? null;
  const matchOppScore = matchSnap?.challenger?.score ?? null;
  const matchDiff =
    matchSelfScore !== null && matchOppScore !== null ? matchSelfScore - matchOppScore : null;
  const matchStatusLabel =
    !matchSnap || matchSnap.status === 'idle'
      ? 'Kein Match'
      : matchSnap.status === 'punish'
        ? 'Strafzeit'
        : matchSnap.status === 'finished'
          ? matchSnap.outcome === 'won'
            ? 'Sieg'
            : matchSnap.outcome === 'lost'
              ? 'Niederlage'
              : 'Unentschieden'
          : 'Match läuft';

  const values: Record<string, string> = {
    streamer: ctx.streamer?.name || (ctx.sample ? 'Beispiel-Streamer' : '–'),
    tiktok: ctx.streamer?.tiktok ? `@${ctx.streamer.tiktok.replace(/^@/, '')}` : ctx.sample ? '@beispiel' : '–',
    title: ctx.title || (ctx.sample ? 'Late Night Live Stream' : ''),
    viewers: viewers !== null ? formatNumberDe(viewers) : '–',
    coins: coins !== null ? formatNumberDe(coins) : '–',
    money: formatMoney(ctx.earningsCard, ctx.earnings, ctx.sample),
    net: netAmount !== null ? formatDecimalDe(netAmount) : '–',
    gross: grossAmount !== null ? formatDecimalDe(grossAmount) : '–',
    session_net: sessionNetAmount !== null ? formatDecimalDe(sessionNetAmount) : '–',
    session_gross: sessionGrossAmount !== null ? formatDecimalDe(sessionGrossAmount) : '–',
    money_gross: grossAmount !== null ? formatCurrencyDe(grossAmount, currency) : '–',
    currency,
    earnings_period: ctx.earnings?.period_label || ctx.earningsCard?.periodLabel || 'Heute',
    period: ctx.earnings?.period_label || ctx.earningsCard?.periodLabel || 'Heute',
    followers: followers !== null ? formatNumberDe(followers) : '–',
    peak_viewers: peakViewers !== null ? formatNumberDe(peakViewers) : '–',
    session_coins: sessionCoins !== null ? formatNumberDe(sessionCoins) : '–',
    coins_delta: deltaCoins !== null ? formatDeltaDe(deltaCoins) : '–',
    gifts: gifts !== null ? formatNumberDe(gifts) : '–',
    gifts_sent: giftsSent !== null ? formatNumberDe(giftsSent) : '–',
    gifters: gifters !== null ? formatNumberDe(gifters) : '–',
    session_gifts: sessionGifts !== null ? formatNumberDe(sessionGifts) : '–',
    top_gift: topGiftName,
    top_gift_coins: topGiftCoins !== null ? formatNumberDe(topGiftCoins) : '–',
    top_gift_count: topGiftCount !== null ? formatNumberDe(topGiftCount) : '–',
    top_gifter: topGifterName,
    last_gift: ctx.lastGift
      ? ctx.lastGift.count > 1
        ? `${ctx.lastGift.count}× ${ctx.lastGift.gift}`
        : ctx.lastGift.gift
      : ctx.sample
        ? '1× Rose'
        : '–',
    last_gift_user: ctx.lastGift
      ? `@${ctx.lastGift.user.replace(/^@/, '')}`
      : ctx.sample
        ? '@lisa_99'
        : '–',
    chat_messages: ctx.chat ? formatNumberDe(ctx.chat.sessionMessages) : ctx.sample ? '1.284' : '0',
    chat_rate: ctx.chat ? formatNumberDe(ctx.chat.messagesPerMinute) : ctx.sample ? '18' : '0',
    chat_peak_rate: ctx.chat ? formatNumberDe(ctx.chat.peakPerMinute) : ctx.sample ? '42' : '0',
    unique_chatters: ctx.chat ? formatNumberDe(ctx.chat.uniqueChatters) : ctx.sample ? '96' : '0',
    top_chatter: ctx.chat?.topChatter
      ? `${ctx.chat.topChatter.username} (${formatNumberDe(ctx.chat.topChatter.count)})`
      : ctx.sample
        ? 'max_live (24)'
        : '–',
    queue: formatCompactQueue(ctx.queue, ctx.sample),
    queue_lines: formatQueueLines(ctx.queue, ctx.sample),
    queue_current: qCurrent,
    queue_next: qNext,
    queue_count: ctx.queue ? formatNumberDe(ctx.queue.labels.length) : ctx.sample ? '4' : '0',
    queue_index:
      ctx.queue && ctx.queue.activeIndex !== null && ctx.queue.activeIndex >= 0
        ? formatNumberDe(ctx.queue.activeIndex + 1)
        : ctx.sample
          ? '1'
          : '0',
    media_name: ctx.mediaInfo?.file || (ctx.sample ? 'Intro-Clip.mp4' : '–'),
    media_remaining:
      ctx.mediaInfo?.remainingSeconds !== null && ctx.mediaInfo?.remainingSeconds !== undefined
        ? formatRemainingShort(ctx.mediaInfo.remainingSeconds)
        : ctx.sample
          ? '03:45'
          : '–',
    media_duration:
      ctx.mediaInfo?.durationSeconds !== null && ctx.mediaInfo?.durationSeconds !== undefined
        ? formatRemainingShort(ctx.mediaInfo.durationSeconds)
        : ctx.sample
          ? '05:00'
          : '–',
    music: ctx.music ? (ctx.music.paused ? `${ctx.music.name} (Pause)` : ctx.music.name) : ctx.sample ? 'Synthwave Mix' : '–',
    soundboard_sfx: ctx.soundboardSfx?.trim() ? ctx.soundboardSfx : ctx.sample ? 'Airhorn' : '–',
    time: `${pad2(now.getHours())}:${pad2(now.getMinutes())}:${pad2(now.getSeconds())}`,
    time_short: `${pad2(now.getHours())}:${pad2(now.getMinutes())}`,
    date: `${pad2(now.getDate())}.${pad2(now.getMonth() + 1)}.${now.getFullYear()}`,
    uptime,
    state: stateLabel(ctx),
    scene: ctx.telemetry?.sceneName || (ctx.sample ? 'Standard' : '–'),
    playlist: ctx.telemetry?.playlistName || (ctx.sample ? 'Abend-Rotation' : '–'),
    playlist_pos: playlistPos,
    reconnects: ctx.telemetry?.reconnects !== undefined ? formatNumberDe(ctx.telemetry.reconnects) : '0',
    version: VERSION,
    fps:
      ctx.telemetry?.sinkFps !== null && ctx.telemetry?.sinkFps !== undefined
        ? formatNumberDe(ctx.telemetry.sinkFps)
        : ctx.sample
          ? '30'
          : '–',
    bitrate:
      ctx.telemetry?.sinkBitrateKbps !== null && ctx.telemetry?.sinkBitrateKbps !== undefined
        ? formatNumberDe(ctx.telemetry.sinkBitrateKbps)
        : ctx.sample
          ? '4500'
          : '–',
    source_bitrate:
      ctx.telemetry?.sourceBitrateKbps !== null && ctx.telemetry?.sourceBitrateKbps !== undefined
        ? formatNumberDe(ctx.telemetry.sourceBitrateKbps)
        : ctx.sample
          ? '3200'
          : '–',
    resolution: ctx.width && ctx.height ? `${ctx.width}x${ctx.height}` : '1920x1080',
    delay_seconds:
      ctx.telemetry?.delaySeconds !== undefined ? formatNumberDe(ctx.telemetry.delaySeconds) : '0',
    recording_status: ctx.telemetry?.recordingActive ? 'REC' : ctx.sample ? 'REC' : '–',
    auto_live: autoLiveOn ? 'EIN' : 'AUS',
    auto_live_mode: resolvedAutoLiveMode,
    assist_active: assistActive ? 'EIN' : 'AUS',
    auto_live_timer:
      ctx.telemetry?.autoLiveTimerSeconds !== null &&
      ctx.telemetry?.autoLiveTimerSeconds !== undefined &&
      ctx.telemetry.autoLiveTimerSeconds > 0
        ? formatRemainingShort(ctx.telemetry.autoLiveTimerSeconds)
        : ctx.sample
          ? '00:15'
          : '–',
    countdown,
    shutdown_countdown: shutdownCd.remainingText,
    shutdown_target: shutdownCd.targetText,
    shutdown_label: shutdownCd.labelText,
    goal_value: goal.unavailable ? '–' : formatNumberDe(goal.value),
    goal_target: formatNumberDe(goal.target),
    goal_percent: goal.unavailable ? '–' : `${goal.percent}%`,
    wow_name: wow?.name || '–',
    wow_surname: wow?.surname || '–',
    wow_full_name: wow?.full_name || '–',
    wow_level: fmtInt(wow?.level),
    wow_class: wow?.class_name || '–',
    wow_spec: wow?.spec || '–',
    wow_race: wow?.race || '–',
    wow_guild: wow?.guild || '–',
    wow_faction: wow?.faction || '–',
    wow_ilvl: fmtInt(wow?.equipped_ilvl ?? wow?.average_ilvl),
    wow_hp: fmtInt(wow?.stats.health),
    wow_power: fmtInt(wow?.stats.power),
    wow_power_type: wow?.stats.power_type || '–',
    wow_stamina: fmtInt(wow?.stats.stamina),
    wow_str: fmtInt(wow?.stats.strength),
    wow_agi: fmtInt(wow?.stats.agility),
    wow_int: fmtInt(wow?.stats.intellect),
    wow_armor: fmtInt(wow?.stats.armor),
    wow_crit: fmtPct(wow?.stats.crit_pct),
    wow_haste: fmtPct(wow?.stats.haste_pct),
    wow_ap: fmtInt(wow?.stats.attack_power),
    wow_sp: fmtInt(wow?.stats.spell_power),
    wow_kills: fmtInt(wow?.honorable_kills),
    wow_achievements: fmtInt(wow?.achievement_points),
    wow_title: wow?.title || '–',
    wow_title_display: wow?.title_display || wow?.full_name || '–',
    wow_ruleset: wow?.ruleset || '–',
    wow_talents: wow?.talents || wow?.spec || '–',
    wow_professions: wow?.professions_summary || '–',
    wow_weapon: wow?.weapon || '–',
    wow_offhand: wow?.offhand || '–',
    wow_gear_summary: wow?.gear_summary || '–',
    wow_avatar_url: wow?.avatar_url || '',
    wow_render_url: wow?.render_url || '',
    match_status: matchStatusLabel,
    match_self_score: matchSelfScore !== null ? formatNumberDe(matchSelfScore) : '–',
    match_opponent:
      matchSnap?.challenger?.display_name || matchSnap?.challenger?.username || '–',
    match_opponent_score: matchOppScore !== null ? formatNumberDe(matchOppScore) : '–',
    match_remaining: matchRemainingSec !== null ? formatRemainingShort(matchRemainingSec) : '–',
    match_diff:
      matchDiff !== null
        ? `${matchDiff > 0 ? '+' : ''}${formatNumberDe(matchDiff)}`
        : '–',
  };

  return template.replace(TOKEN_RE, (_full, key: string) => values[key.toLowerCase()] ?? '');
}
