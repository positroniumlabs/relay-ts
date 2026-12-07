import { createCanvas, type Canvas, type Image, type SKRSContext2D } from '@napi-rs/canvas';
import { VERSION } from '../../version.js';
import type { OverlayLayer } from '../config/schema.js';
import type { StreamState } from '../events.js';
import {
  buildQueueWindow,
  computeChatStatsLabel,
  renderStandardChatPanel,
  SAMPLE_MESSAGES,
  type ChatEarningsCard,
  type ChatQueueInput,
} from './chat-engine.js';
import type { ChatMessage } from './chat-service.js';
import {
  createSampleGiftAlert,
  DEFAULT_GIFT_ALERT_TEMPLATE,
  drawGiftAlertCard,
  type ActiveGiftAlert,
} from './gift-alert-renderer.js';
import type { PauseSituation } from './pause-screen.js';
import type { VideoRect } from './layer-bounds.js';
import {
  formatUptime,
  overlayFontFamily,
  parseColor,
  registerFonts,
  rgba,
  roundedRect,
  wrapText,
} from './canvas-utils.js';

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
  /** Pinned media items rendered inside a unified `kind: 'media'` container layer. */
  pinnedMedia?: readonly PinnedMediaItem[];
  /** Live chat messages for `chat` Pro layers. */
  chatMessages?: readonly ChatMessage[];
  /** Currently active gift alert for `gift_alerts` Pro layers. */
  activeGiftAlert?: ActiveGiftAlert | null;
  /** Icon resolver for active gift alert cards. */
  resolveGiftIcon?: (url: string) => Image | null;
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

function formatNumberDe(value: number): string {
  try {
    return new Intl.NumberFormat('de-DE').format(Math.round(value));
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
    return new Intl.NumberFormat('de-DE', { style: 'currency', currency }).format(amount);
  } catch {
    return `${amount.toFixed(2)} ${currency}`;
  }
}

function formatDecimalDe(amount: number): string {
  try {
    return new Intl.NumberFormat('de-DE', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(amount);
  } catch {
    return amount.toFixed(2);
  }
}

function hasToktrackerData(ctx: LayerRenderContext): boolean {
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

function stateLabel(ctx: LayerRenderContext): string {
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
  }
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
  const goal = resolveGoalMetrics(layer, ctx);
  const countdown = resolveCountdownText(layer, ctx);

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
    countdown,
    goal_value: goal.unavailable ? '–' : formatNumberDe(goal.value),
    goal_target: formatNumberDe(goal.target),
    goal_percent: goal.unavailable ? '–' : `${goal.percent}%`,
  };

  return template.replace(TOKEN_RE, (_full, key: string) => values[key.toLowerCase()] ?? '');
}

function drawLayerBackground(
  ctx: SKRSContext2D,
  w: number,
  h: number,
  layer: OverlayLayer,
  glowBoost = 0,
): void {
  const { style } = layer;
  const radius = Math.max(0, Math.min(style.border_radius, Math.min(w, h) / 2));
  const bg = parseColor(style.bg_color, { r: 15, g: 23, b: 42, a: 0 });
  const gradEnd = style.bg_gradient_end.trim()
    ? parseColor(style.bg_gradient_end, { r: bg.r, g: bg.g, b: bg.b, a: bg.a })
    : null;

  ctx.save();
  if (style.glow_color.trim()) {
    const glow = parseColor(style.glow_color, { r: 59, g: 130, b: 246, a: 0.65 });
    ctx.shadowColor = rgba({ ...glow, a: Math.min(1, glow.a + glowBoost * 0.25) });
    ctx.shadowBlur = 14 + glowBoost * 10;
  }

  roundedRect(ctx, 0, 0, w, h, radius);
  if (gradEnd) {
    const gradient = ctx.createLinearGradient(0, 0, w, h);
    gradient.addColorStop(0, rgba(bg));
    gradient.addColorStop(1, rgba(gradEnd));
    ctx.fillStyle = gradient;
    ctx.fill();
  } else if (bg.a > 0) {
    ctx.fillStyle = rgba(bg);
    ctx.fill();
  }
  ctx.restore();

  if (style.border_width > 0) {
    const border = parseColor(style.border_color, { r: 59, g: 130, b: 246, a: 0.45 });
    if (border.a > 0) {
      ctx.save();
      roundedRect(ctx, style.border_width / 2, style.border_width / 2, Math.max(1, w - style.border_width), Math.max(1, h - style.border_width), radius);
      ctx.strokeStyle = rgba(border);
      ctx.lineWidth = style.border_width;
      ctx.stroke();
      ctx.restore();
    }
  }
}

function drawTextLines(
  ctx: SKRSContext2D,
  text: string,
  subtext: string,
  w: number,
  h: number,
  layer: OverlayLayer,
): void {
  const { style } = layer;
  const pad = Math.min(style.padding, Math.floor(Math.min(w, h) / 3));
  const innerW = Math.max(16, w - pad * 2);
  const weight = style.font_weight === 'bold' ? '700' : '400';
  const mainColor = rgba(parseColor(style.text_color, { r: 255, g: 255, b: 255, a: 1 }));
  const subColor = rgba(parseColor(style.subtext_color, { r: 226, g: 232, b: 240, a: 0.78 }));

  ctx.save();
  roundedRect(ctx, 0, 0, w, h, style.border_radius);
  ctx.clip();

  ctx.font = `${weight} ${style.font_size}px ${overlayFontFamily()}`;
  const mainLineHeight = Math.round(style.font_size * 1.24);
  const mainLines = text.trim()
    ? text.split(/\r?\n/).flatMap((part) => wrapText(ctx, part, innerW, 4))
    : [];

  ctx.font = `400 ${style.subtext_size}px ${overlayFontFamily()}`;
  const subLineHeight = Math.round(style.subtext_size * 1.25);
  const subLines = subtext.trim()
    ? subtext.split(/\r?\n/).flatMap((part) => wrapText(ctx, part, innerW, 3))
    : [];

  const totalTextHeight =
    mainLines.length * mainLineHeight +
    (mainLines.length > 0 && subLines.length > 0 ? 4 : 0) +
    subLines.length * subLineHeight;

  let cursorY = Math.max(pad, Math.round((h - totalTextHeight) / 2));
  const align = style.align;
  const anchorX = align === 'center' ? Math.round(w / 2) : align === 'right' ? w - pad : pad;
  ctx.textAlign = align;
  ctx.textBaseline = 'top';

  if (mainLines.length > 0) {
    ctx.font = `${weight} ${style.font_size}px ${overlayFontFamily()}`;
    ctx.fillStyle = mainColor;
    for (const line of mainLines) {
      if (cursorY + mainLineHeight > h - pad / 2) break;
      ctx.fillText(line, anchorX, cursorY, innerW);
      cursorY += mainLineHeight;
    }
  }

  if (subLines.length > 0) {
    if (mainLines.length > 0) cursorY += 4;
    ctx.font = `400 ${style.subtext_size}px ${overlayFontFamily()}`;
    ctx.fillStyle = subColor;
    for (const line of subLines) {
      if (cursorY + subLineHeight > h - pad / 2) break;
      ctx.fillText(line, anchorX, cursorY, innerW);
      cursorY += subLineHeight;
    }
  }

  ctx.restore();
}

function drawProgressBar(
  ctx: SKRSContext2D,
  w: number,
  h: number,
  layer: OverlayLayer,
  mainText: string,
  subText: string,
  goal: { value: number; target: number; ratio: number; percent: number; unavailable?: boolean },
): void {
  const { style } = layer;
  const pad = Math.min(style.padding, Math.floor(Math.min(w, h) / 3));
  const innerW = Math.max(24, w - pad * 2);
  const barH = Math.max(10, Math.min(28, Math.round(h * 0.24)));
  const headerH = Math.round(style.font_size * 1.15);
  const totalH = headerH + 8 + barH + (subText.trim() ? Math.round(style.subtext_size * 1.2) + 4 : 0);
  const startY = Math.max(pad, Math.round((h - totalH) / 2));

  const titleLabel = mainText.trim() || `${layer.name}`;
  const valueLabel = goal.unavailable ? '–' : formatNumberDe(goal.value);
  const rightLabel =
    layer.show_percent && !goal.unavailable
      ? `${valueLabel} / ${formatNumberDe(goal.target)} ${layer.goal_unit} (${goal.percent}%)`.trim()
      : `${valueLabel} / ${formatNumberDe(goal.target)} ${layer.goal_unit}`.trim();

  ctx.save();
  ctx.textBaseline = 'top';
  ctx.font = `700 ${style.font_size}px ${overlayFontFamily()}`;
  ctx.fillStyle = rgba(parseColor(style.text_color, { r: 255, g: 255, b: 255, a: 1 }));
  ctx.textAlign = 'left';
  ctx.fillText(titleLabel, pad, startY, Math.round(innerW * 0.56));

  ctx.font = `700 ${Math.max(12, Math.round(style.font_size * 0.85))}px ${overlayFontFamily()}`;
  ctx.textAlign = 'right';
  ctx.fillText(rightLabel, w - pad, startY + 2, Math.round(innerW * 0.52));

  const barY = startY + headerH + 6;
  const barR = Math.min(Math.round(barH / 2), 12);
  roundedRect(ctx, pad, barY, innerW, barH, barR);
  ctx.fillStyle = rgba(parseColor(style.track_color, { r: 255, g: 255, b: 255, a: 0.14 }));
  ctx.fill();

  const fillW = Math.round(innerW * goal.ratio);
  if (fillW > 2) {
    const accent = parseColor(style.accent_color, { r: 59, g: 130, b: 246, a: 1 });
    ctx.save();
    roundedRect(ctx, pad, barY, Math.max(barR * 2, fillW), barH, barR);
    ctx.fillStyle = rgba(accent);
    ctx.fill();
    ctx.restore();
  }

  if (subText.trim()) {
    ctx.textAlign = 'left';
    ctx.font = `400 ${style.subtext_size}px ${overlayFontFamily()}`;
    ctx.fillStyle = rgba(parseColor(style.subtext_color, { r: 226, g: 232, b: 240, a: 0.78 }));
    ctx.fillText(subText, pad, barY + barH + 4, innerW);
  }
  ctx.restore();
}

function drawTicker(
  ctx: SKRSContext2D,
  w: number,
  h: number,
  layer: OverlayLayer,
  resolvedText: string,
  nowMs: number,
): void {
  const { style } = layer;
  const pad = Math.min(style.padding, Math.floor(Math.min(w, h) / 3));
  const sep = layer.separator || '   •   ';
  const items = resolvedText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const content = items.length > 0 ? items.join(sep) : layer.name;
  const unit = `${content}${sep}`;
  const weight = style.font_weight === 'bold' ? '700' : '400';

  ctx.save();
  roundedRect(ctx, pad, 0, Math.max(16, w - pad * 2), h, Math.max(0, style.border_radius - 2));
  ctx.clip();

  ctx.font = `${weight} ${style.font_size}px ${overlayFontFamily()}`;
  ctx.fillStyle = rgba(parseColor(style.text_color, { r: 255, g: 255, b: 255, a: 1 }));
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';

  const unitWidth = Math.max(40, ctx.measureText(unit).width);
  const speed = Math.max(10, layer.speed || 90);
  const shift = ((nowMs / 1000) * speed) % unitWidth;
  let drawX = pad - shift;
  const centerY = Math.round(h / 2);
  while (drawX < w - pad) {
    ctx.fillText(unit, drawX, centerY);
    drawX += unitWidth;
  }
  ctx.restore();
}

export function computeAspectVideoRect(
  width: number,
  height: number,
  layout?: { enabled: boolean; scale: number; position_x: number; position_y: number } | null,
  aspect = '9:16',
): VideoRect {
  const parts = aspect.split(':').map(Number);
  const aspectW = parts[0] && Number.isFinite(parts[0]) ? parts[0] : 9;
  const aspectH = parts[1] && Number.isFinite(parts[1]) ? parts[1] : 16;
  const ratio = aspectW / aspectH;
  const frameRatio = width / Math.max(1, height);
  const baseWidth = frameRatio > ratio ? height * ratio : width;
  const baseHeight = frameRatio > ratio ? height : width / ratio;
  const scale = (layout?.enabled ? layout.scale : 100) / 100;
  const posX = layout?.enabled ? layout.position_x : 50;
  const posY = layout?.enabled ? layout.position_y : 50;
  const videoW = Math.max(24, baseWidth * scale);
  const videoH = Math.max(24, baseHeight * scale);
  return {
    x: Math.round(((width - videoW) * posX) / 100),
    y: Math.round(((height - videoH) * posY) / 100),
    w: Math.round(videoW),
    h: Math.round(videoH),
  };
}

export function activeVideoRectForContext(ctx: LayerRenderContext): VideoRect {
  const defaultAspect = ctx.videoAspect ?? (ctx.width >= ctx.height ? '9:16' : `${ctx.width}:${ctx.height}`);
  return (
    ctx.videoRect ?? computeAspectVideoRect(ctx.width, ctx.height, ctx.videoLayout, defaultAspect)
  );
}

export function resolveLayerBounds(
  layer: OverlayLayer,
  ctx: LayerRenderContext,
  _allLayers?: readonly OverlayLayer[],
): VideoRect {
  if (layer.kind === 'video_frame' && layer.frame_follow_video !== false) {
    const pad = layer.frame_padding ?? 0;
    const left = Math.max(0, Math.round(-pad));
    const top = Math.max(0, Math.round(-pad));
    const right = Math.min(ctx.width, Math.round(ctx.width + pad));
    const bottom = Math.min(ctx.height, Math.round(ctx.height + pad));
    return {
      x: left,
      y: top,
      w: Math.max(24, right - left),
      h: Math.max(24, bottom - top),
    };
  }
  return {
    x: Math.round((ctx.width * layer.x) / 100),
    y: Math.round((ctx.height * layer.y) / 100),
    w: Math.max(20, Math.round((ctx.width * layer.width) / 100)),
    h: Math.max(16, Math.round((ctx.height * layer.height) / 100)),
  };
}

function drawCornerBrackets(
  ctx: SKRSContext2D,
  inset: number,
  w: number,
  h: number,
  radius: number,
  len: number,
): void {
  const r = Math.min(radius, len * 0.6);
  const x0 = inset;
  const y0 = inset;
  const x1 = w - inset;
  const y1 = h - inset;

  // Top-left
  ctx.beginPath();
  ctx.moveTo(x0, y0 + len);
  ctx.lineTo(x0, y0 + r);
  if (r > 0) ctx.arcTo(x0, y0, x0 + r, y0, r);
  ctx.lineTo(x0 + len, y0);
  ctx.stroke();

  // Top-right
  ctx.beginPath();
  ctx.moveTo(x1 - len, y0);
  ctx.lineTo(x1 - r, y0);
  if (r > 0) ctx.arcTo(x1, y0, x1, y0 + r, r);
  ctx.lineTo(x1, y0 + len);
  ctx.stroke();

  // Bottom-right
  ctx.beginPath();
  ctx.moveTo(x1, y1 - len);
  ctx.lineTo(x1, y1 - r);
  if (r > 0) ctx.arcTo(x1, y1, x1 - r, y1, r);
  ctx.lineTo(x1 - len, y1);
  ctx.stroke();

  // Bottom-left
  ctx.beginPath();
  ctx.moveTo(x0 + len, y1);
  ctx.lineTo(x0 + r, y1);
  if (r > 0) ctx.arcTo(x0, y1, x0, y1 - r, r);
  ctx.lineTo(x0, y1 - len);
  ctx.stroke();
}

function drawVideoFrame(
  ctx: SKRSContext2D,
  w: number,
  h: number,
  layer: OverlayLayer,
  mainText: string,
  subText: string,
  glowBoost = 0,
): void {
  const { style } = layer;
  const frameStyle = layer.frame_style ?? 'solid';
  const bw = Math.max(1, style.border_width || 4);
  const radius = Math.max(0, Math.min(style.border_radius, Math.min(w, h) / 2));
  const bg = parseColor(style.bg_color, { r: 0, g: 0, b: 0, a: 0 });
  const borderColor = parseColor(style.border_color, { r: 59, g: 130, b: 246, a: 0.9 });
  const accentColor = parseColor(style.accent_color, { r: 56, g: 189, b: 248, a: 1 });
  const glowRaw = style.glow_color.trim()
    ? parseColor(style.glow_color, { r: borderColor.r, g: borderColor.g, b: borderColor.b, a: 0.75 })
    : frameStyle === 'neon_pulse'
      ? { r: borderColor.r, g: borderColor.g, b: borderColor.b, a: 0.78 }
      : null;

  if (bg.a > 0) {
    ctx.save();
    roundedRect(ctx, bw / 2, bw / 2, Math.max(1, w - bw), Math.max(1, h - bw), radius);
    ctx.fillStyle = rgba(bg);
    ctx.fill();
    ctx.restore();
  }

  ctx.save();
  if (glowRaw && glowRaw.a > 0) {
    ctx.shadowColor = rgba({ ...glowRaw, a: Math.min(1, glowRaw.a + glowBoost * 0.25) });
    ctx.shadowBlur = (frameStyle === 'neon_pulse' ? 20 : 14) + glowBoost * 10;
  }

  const inset = bw / 2;
  const strokeW = Math.max(1, w - bw);
  const strokeH = Math.max(1, h - bw);
  const innerRadius = Math.max(0, radius - inset);

  if (frameStyle === 'corners') {
    if (bw > 2 && borderColor.a > 0) {
      ctx.save();
      ctx.shadowBlur = 0;
      roundedRect(ctx, inset, inset, strokeW, strokeH, innerRadius);
      ctx.strokeStyle = rgba({ ...borderColor, a: borderColor.a * 0.28 });
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.restore();
    }
    const bracketLen = Math.min(84, Math.max(18, Math.round(Math.min(w, h) * 0.14)));
    ctx.strokeStyle = rgba(accentColor);
    ctx.lineWidth = Math.max(3, bw);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    drawCornerBrackets(ctx, inset, w, h, innerRadius, bracketLen);
  } else if (frameStyle === 'gradient') {
    roundedRect(ctx, inset, inset, strokeW, strokeH, innerRadius);
    const grad = ctx.createLinearGradient(0, 0, w, h);
    grad.addColorStop(0, rgba(borderColor));
    grad.addColorStop(1, rgba(accentColor));
    ctx.strokeStyle = grad;
    ctx.lineWidth = bw;
    ctx.stroke();
  } else if (frameStyle === 'double') {
    roundedRect(ctx, inset, inset, strokeW, strokeH, innerRadius);
    ctx.strokeStyle = rgba(borderColor);
    ctx.lineWidth = bw;
    ctx.stroke();

    const gap = Math.max(5, bw + 4);
    if (w > gap * 2 + 12 && h > gap * 2 + 12) {
      ctx.shadowBlur = 0;
      const innerBw = Math.max(1, Math.round(bw * 0.45));
      roundedRect(
        ctx,
        gap + innerBw / 2,
        gap + innerBw / 2,
        Math.max(1, w - gap * 2 - innerBw),
        Math.max(1, h - gap * 2 - innerBw),
        Math.max(0, radius - gap),
      );
      ctx.strokeStyle = rgba(accentColor);
      ctx.lineWidth = innerBw;
      ctx.stroke();
    }
  } else if (frameStyle === 'neon_pulse') {
    roundedRect(ctx, inset, inset, strokeW, strokeH, innerRadius);
    ctx.strokeStyle = rgba(borderColor);
    ctx.lineWidth = bw;
    ctx.stroke();

    ctx.shadowBlur = 0;
    roundedRect(ctx, inset, inset, strokeW, strokeH, innerRadius);
    ctx.strokeStyle = 'rgba(255,255,255,0.82)';
    ctx.lineWidth = Math.max(1, bw * 0.3);
    ctx.stroke();
  } else {
    roundedRect(ctx, inset, inset, strokeW, strokeH, innerRadius);
    ctx.strokeStyle = rgba(borderColor);
    ctx.lineWidth = bw;
    ctx.stroke();
  }
  ctx.restore();

  const label = mainText.trim();
  const sub = subText.trim();
  if (!label && !sub) return;

  const badgeText = sub ? `${label}${label ? ' · ' : ''}${sub}` : label;
  const fontSize = Math.max(10, Math.min(style.font_size, Math.floor(h * 0.14)));
  const weight = style.font_weight === 'bold' ? '700' : '400';
  ctx.save();
  ctx.font = `${weight} ${fontSize}px ${overlayFontFamily()}`;
  const padX = Math.max(10, Math.round(fontSize * 0.65));
  const padY = Math.max(4, Math.round(fontSize * 0.3));
  const maxBadgeW = Math.max(40, w - 24);
  const measuredW = Math.min(maxBadgeW, Math.ceil(ctx.measureText(badgeText).width + padX * 2));
  const pillH = fontSize + padY * 2;
  const edgePad = Math.max(10, bw + 8);
  const pillX =
    style.align === 'center'
      ? Math.round((w - measuredW) / 2)
      : style.align === 'right'
        ? Math.max(edgePad, w - measuredW - edgePad)
        : edgePad;
  const pillY = Math.max(6, bw + 6);
  const pillRadius = Math.min(radius || 6, Math.round(pillH / 2));

  roundedRect(ctx, pillX, pillY, measuredW, pillH, pillRadius);
  ctx.fillStyle = 'rgba(8, 12, 20, 0.88)';
  ctx.fill();
  ctx.strokeStyle = rgba(accentColor);
  ctx.lineWidth = 1.5;
  ctx.stroke();

  ctx.fillStyle = rgba(parseColor(style.text_color, { r: 255, g: 255, b: 255, a: 1 }));
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  ctx.fillText(badgeText, pillX + measuredW / 2, pillY + pillH / 2, measuredW - padX);
  ctx.restore();
}

function drawMediaLayer(
  ctx: SKRSContext2D,
  w: number,
  h: number,
  layer: OverlayLayer,
  image: Canvas | Image | null,
  mainText: string,
  studioPlaceholder: boolean,
): void {
  const { style } = layer;
  const radius = Math.max(0, Math.min(style.border_radius, Math.min(w, h) / 2));
  const pad = Math.min(style.padding, Math.floor(Math.min(w, h) / 4));
  const innerW = Math.max(8, w - pad * 2);
  const innerH = Math.max(8, h - pad * 2);

  ctx.save();
  roundedRect(ctx, 0, 0, w, h, radius);
  ctx.clip();

  if (image && image.width > 0 && image.height > 0) {
    const fit = layer.media_fit ?? 'contain';
    let drawX = pad;
    let drawY = pad;
    let drawW = innerW;
    let drawH = innerH;

    if (fit === 'contain') {
      const scale = Math.min(innerW / image.width, innerH / image.height);
      drawW = Math.max(1, Math.round(image.width * scale));
      drawH = Math.max(1, Math.round(image.height * scale));
      drawX = pad + Math.round((innerW - drawW) / 2);
      drawY = pad + Math.round((innerH - drawH) / 2);
    } else if (fit === 'cover') {
      const scale = Math.max(innerW / image.width, innerH / image.height);
      drawW = Math.max(1, Math.round(image.width * scale));
      drawH = Math.max(1, Math.round(image.height * scale));
      drawX = pad + Math.round((innerW - drawW) / 2);
      drawY = pad + Math.round((innerH - drawH) / 2);
    }
    ctx.drawImage(image, drawX, drawY, drawW, drawH);
  } else if (studioPlaceholder) {
    ctx.fillStyle = 'rgba(15, 23, 42, 0.72)';
    ctx.fillRect(0, 0, w, h);
    ctx.save();
    ctx.setLineDash([6, 4]);
    ctx.strokeStyle = rgba(parseColor(style.accent_color, { r: 59, g: 130, b: 246, a: 0.75 }));
    ctx.lineWidth = 2;
    roundedRect(ctx, 4, 4, Math.max(8, w - 8), Math.max(8, h - 8), Math.max(0, radius - 3));
    ctx.stroke();
    ctx.restore();
    ctx.font = `700 ${Math.max(12, Math.min(18, Math.round(Math.min(w, h) * 0.14)))}px ${overlayFontFamily()}`;
    ctx.fillStyle = 'rgba(226, 232, 240, 0.9)';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('Bild / GIF wählen', Math.round(w / 2), Math.round(h / 2), Math.max(20, w - 16));
  }

  const caption = mainText.trim();
  if (caption && image) {
    const fontSize = Math.max(10, Math.min(style.font_size, Math.round(h * 0.18)));
    ctx.font = `700 ${fontSize}px ${overlayFontFamily()}`;
    const padX = Math.max(8, Math.round(fontSize * 0.55));
    const pillH = Math.round(fontSize * 1.45);
    const pillW = Math.min(w - 12, Math.ceil(ctx.measureText(caption).width + padX * 2));
    const pillX = Math.round((w - pillW) / 2);
    const pillY = Math.max(4, h - pillH - 6);
    roundedRect(ctx, pillX, pillY, pillW, pillH, Math.min(8, Math.round(pillH / 2)));
    ctx.fillStyle = 'rgba(8, 12, 20, 0.82)';
    ctx.fill();
    ctx.fillStyle = rgba(parseColor(style.text_color, { r: 255, g: 255, b: 255, a: 1 }));
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'center';
    ctx.fillText(caption, pillX + pillW / 2, pillY + pillH / 2, pillW - padX);
  }

  ctx.restore();
}

function applyHudTextShadow(ctx: SKRSContext2D, layer: OverlayLayer): void {
  const bg = parseColor(layer.style.bg_color, { r: 0, g: 0, b: 0, a: 0 });
  if (bg.a > 0.05) {
    ctx.shadowColor = 'transparent';
    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;
    return;
  }
  ctx.shadowColor = 'rgba(0, 0, 0, 0.85)';
  ctx.shadowBlur = 6;
  ctx.shadowOffsetY = 1;
}

function truncateHudText(ctx: SKRSContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let out = text;
  while (out.length > 1 && ctx.measureText(`${out}…`).width > maxWidth) {
    out = out.slice(0, -1);
  }
  return `${out}…`;
}

function resolveStatusHudData(layer: OverlayLayer, ctx: LayerRenderContext, mainText: string) {
  const stateText = stateLabel(ctx);
  const dotColor =
    stateText === 'LIVE'
      ? layer.style.accent_color || '#22d3ee'
      : stateText === 'PAUSE' || stateText === 'RECONNECT'
        ? '#f59e0b'
        : stateText === 'FEHLER' || stateText === 'OFFLINE'
          ? '#ef4444'
          : '#94a3b8';
  const name = ctx.streamer?.tiktok
    ? `@${ctx.streamer.tiktok.replace(/^@/, '')}`
    : ctx.streamer?.name || (ctx.sample || ctx.forceVisibleInStudio ? '@creator_live' : 'RELAY');
  const viewerCount =
    ctx.viewers !== undefined && ctx.viewers !== null
      ? ctx.viewers
      : ctx.sample || ctx.forceVisibleInStudio
        ? 1284
        : null;
  const viewerLabel = viewerCount !== null ? `👥 ${formatNumberDe(viewerCount)}` : null;
  const uptime = ctx.sessionStartedAtMs
    ? formatUptime(Math.max(0, ctx.nowMs - ctx.sessionStartedAtMs))
    : ctx.sample || ctx.forceVisibleInStudio
      ? '01:24:10'
      : '00:00:00';
  const custom = mainText.trim();
  const key = `${stateText}|${name}|${viewerLabel ?? ''}|${uptime}|${custom}`;
  return { stateText, dotColor, name, viewerLabel, uptime, custom, key };
}

function drawStatusHud(
  ctx: SKRSContext2D,
  w: number,
  h: number,
  layer: OverlayLayer,
  data: ReturnType<typeof resolveStatusHudData>,
): void {
  const { style } = layer;
  const font = overlayFontFamily();
  const padX = Math.min(style.padding, Math.floor(w / 4));
  const cy = h / 2;
  const weight = style.font_weight === 'bold' ? '700' : '600';
  const fontSize = Math.max(10, Math.min(style.font_size, Math.round(h * 0.56)));
  const mainColor = rgba(parseColor(style.text_color, { r: 255, g: 255, b: 255, a: 1 }));
  const dotRgba = rgba(parseColor(data.dotColor, { r: 34, g: 211, b: 238, a: 1 }));

  ctx.save();
  roundedRect(ctx, 0, 0, w, h, Math.max(0, Math.min(style.border_radius, Math.min(w, h) / 2)));
  ctx.clip();
  applyHudTextShadow(ctx, layer);

  let cursorX = Math.max(8, padX);
  const dotR = Math.max(3, Math.round(fontSize * 0.22));
  ctx.fillStyle = dotRgba;
  ctx.beginPath();
  ctx.arc(cursorX + dotR, cy, dotR, 0, Math.PI * 2);
  ctx.fill();
  cursorX += dotR * 2 + 8;

  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';

  if (data.custom) {
    ctx.font = `${weight} ${fontSize}px ${font}`;
    ctx.fillStyle = mainColor;
    ctx.fillText(truncateHudText(ctx, data.custom, Math.max(20, w - cursorX - padX)), cursorX, cy);
    ctx.restore();
    return;
  }

  ctx.font = `700 ${Math.max(10, fontSize - 1)}px ${font}`;
  ctx.fillStyle = mainColor;
  ctx.fillText(data.stateText, cursorX, cy);
  cursorX += ctx.measureText(data.stateText).width + 8;

  const drawSep = () => {
    if (cursorX + 16 > w - padX) return false;
    ctx.fillStyle = 'rgba(255,255,255,0.35)';
    ctx.fillText('·', cursorX, cy);
    cursorX += 10;
    return true;
  };

  if (drawSep()) {
    ctx.font = `${weight} ${fontSize}px ${font}`;
    ctx.fillStyle = mainColor;
    const maxNameW = Math.max(30, w - cursorX - padX - 60);
    const label = truncateHudText(ctx, data.name, maxNameW);
    ctx.fillText(label, cursorX, cy);
    cursorX += ctx.measureText(label).width + 8;
  }

  if (data.viewerLabel && drawSep()) {
    ctx.font = `600 ${fontSize}px ${font}`;
    ctx.fillStyle = 'rgba(255,255,255,0.85)';
    if (cursorX + ctx.measureText(data.viewerLabel).width <= w - padX) {
      ctx.fillText(data.viewerLabel, cursorX, cy);
      cursorX += ctx.measureText(data.viewerLabel).width + 8;
    }
  }

  if (drawSep()) {
    ctx.font = `600 ${fontSize}px ${font}`;
    ctx.fillStyle = 'rgba(255,255,255,0.68)';
    if (cursorX + 20 < w - padX) {
      ctx.fillText(truncateHudText(ctx, data.uptime, w - cursorX - padX), cursorX, cy);
    }
  }
  ctx.restore();
}

function resolveEarningsHudData(layer: OverlayLayer, ctx: LayerRenderContext) {
  const tokOk = hasToktrackerData(ctx);
  const useSample = Boolean(ctx.sample || ctx.forceVisibleInStudio);
  const coins = tokOk
    ? (ctx.earningsCard?.coins ?? ctx.earnings?.coins ?? (useSample ? 42505 : null))
    : useSample
      ? 42505
      : null;
  const net = tokOk
    ? (ctx.earningsCard?.net ?? ctx.earnings?.net ?? (useSample ? 205.28 : null))
    : useSample
      ? 205.28
      : null;
  const currency = ctx.earningsCard?.currency || ctx.earnings?.currency || 'EUR';
  const symbol = currency === 'USD' ? '$' : '€';
  const coinsLabel = coins !== null ? `${formatNumberDe(coins)} Coins` : '';
  const netLabel = net !== null ? `${symbol}${formatDecimalDe(net)}` : '';
  const showGoal = Boolean(layer.show_goal_bar);
  const goal = showGoal ? resolveGoalMetrics(layer, ctx) : null;
  const key = `${coinsLabel}|${netLabel}|${showGoal ? `${goal?.value}:${goal?.target}:${goal?.unavailable ?? false}` : '0'}`;
  return { coinsLabel, netLabel, showGoal, goal, key };
}

function drawEarningsHud(
  ctx: SKRSContext2D,
  w: number,
  h: number,
  layer: OverlayLayer,
  data: ReturnType<typeof resolveEarningsHudData>,
): void {
  const { style } = layer;
  const font = overlayFontFamily();
  const padX = Math.min(style.padding, Math.floor(w / 4));
  const hasGoalBar = data.showGoal && data.goal && !data.goal.unavailable;
  const cy = hasGoalBar ? Math.max(12, Math.round((h - 10) / 2)) : h / 2;
  const fontSize = Math.max(10, Math.min(style.font_size, Math.round((hasGoalBar ? h - 10 : h) * 0.56)));
  const mainColor = rgba(parseColor(style.text_color, { r: 255, g: 255, b: 255, a: 1 }));
  const accentRgba = rgba(parseColor(style.accent_color, { r: 103, g: 232, b: 249, a: 1 }));

  ctx.save();
  roundedRect(ctx, 0, 0, w, h, Math.max(0, Math.min(style.border_radius, Math.min(w, h) / 2)));
  ctx.clip();
  applyHudTextShadow(ctx, layer);

  let cursorX = Math.max(8, padX);
  const dotR = Math.max(3, Math.round(fontSize * 0.2));
  ctx.fillStyle = '#fbbf24';
  ctx.beginPath();
  ctx.arc(cursorX + dotR, cy, dotR, 0, Math.PI * 2);
  ctx.fill();
  cursorX += dotR * 2 + 8;

  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.font = `600 ${fontSize}px ${font}`;

  if (!data.coinsLabel && !data.netLabel) {
    ctx.fillStyle = 'rgba(255,255,255,0.65)';
    ctx.fillText('Einnahmen: –', cursorX, cy, Math.max(20, w - cursorX - padX));
  } else {
    if (data.coinsLabel) {
      ctx.fillStyle = mainColor;
      ctx.fillText(data.coinsLabel, cursorX, cy);
      cursorX += ctx.measureText(data.coinsLabel).width + 8;
    }
    if (data.coinsLabel && data.netLabel && cursorX + 12 < w - padX) {
      ctx.fillStyle = 'rgba(255,255,255,0.35)';
      ctx.fillText('·', cursorX, cy);
      cursorX += 10;
    }
    if (data.netLabel && cursorX + 16 < w - padX) {
      ctx.fillStyle = accentRgba;
      ctx.font = `700 ${fontSize}px ${font}`;
      ctx.fillText(truncateHudText(ctx, data.netLabel, w - cursorX - padX), cursorX, cy);
    }
  }

  if (hasGoalBar && data.goal) {
    const barX = Math.max(8, padX);
    const barW = Math.max(16, w - barX * 2);
    const barY = h - 9;
    ctx.fillStyle = rgba(parseColor(style.track_color, { r: 255, g: 255, b: 255, a: 0.14 }));
    roundedRect(ctx, barX, barY, barW, 3.5, 1.75);
    ctx.fill();
    if (data.goal.ratio > 0) {
      ctx.fillStyle = accentRgba;
      roundedRect(ctx, barX, barY, Math.max(4, barW * data.goal.ratio), 3.5, 1.75);
      ctx.fill();
    }
  }
  ctx.restore();
}

function resolveMusicHudData(ctx: LayerRenderContext): string {
  if (ctx.music) {
    return ctx.music.paused ? `${ctx.music.name} (Pause)` : ctx.music.name;
  }
  if (ctx.sample || ctx.forceVisibleInStudio) return 'Lo-Fi Nightstream';
  return '–';
}

function drawMusicHud(
  ctx: SKRSContext2D,
  w: number,
  h: number,
  layer: OverlayLayer,
  label: string,
): void {
  const { style } = layer;
  const font = overlayFontFamily();
  const padX = Math.min(style.padding, Math.floor(w / 4));
  const cy = h / 2;
  const fontSize = Math.max(10, Math.min(style.font_size, Math.round(h * 0.56)));
  const mainColor = rgba(parseColor(style.text_color, { r: 255, g: 255, b: 255, a: 1 }));
  const accentRgba = rgba(parseColor(style.accent_color, { r: 34, g: 211, b: 238, a: 1 }));

  ctx.save();
  roundedRect(ctx, 0, 0, w, h, Math.max(0, Math.min(style.border_radius, Math.min(w, h) / 2)));
  ctx.clip();
  applyHudTextShadow(ctx, layer);

  let cursorX = Math.max(8, padX);
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.font = `700 ${fontSize}px ${font}`;
  ctx.fillStyle = accentRgba;
  ctx.fillText('♪', cursorX, cy);
  cursorX += ctx.measureText('♪').width + 8;

  ctx.font = `600 ${fontSize}px ${font}`;
  ctx.fillStyle = mainColor;
  const availW = Math.max(20, w - cursorX - padX);
  ctx.fillText(truncateHudText(ctx, label, availW), cursorX, cy);
  ctx.restore();
}

function resolveQueueHudData(layer: OverlayLayer, ctx: LayerRenderContext): ChatQueueInput {
  if (ctx.queue && ctx.queue.labels.length > 0) {
    return ctx.queue;
  }
  if (ctx.sample || ctx.forceVisibleInStudio) {
    return { labels: ['Streamer A', 'Clip B', 'Streamer C'], activeIndex: 1 };
  }
  return { labels: [], activeIndex: null };
}

function drawQueueHud(
  ctx: SKRSContext2D,
  w: number,
  h: number,
  layer: OverlayLayer,
  queue: ChatQueueInput,
): void {
  const { style } = layer;
  const font = overlayFontFamily();
  const padX = Math.min(style.padding, Math.floor(w / 4));
  const maxEntries = Math.max(1, Math.min(10, layer.queue_max_entries ?? 5));
  const itemFont = Math.max(10, Math.min(style.font_size, Math.round(h * 0.42)));
  const headerFont = Math.max(9, Math.round(itemFont * 0.8));
  const mainColor = rgba(parseColor(style.text_color, { r: 255, g: 255, b: 255, a: 1 }));
  const accentRgba = rgba(parseColor(style.accent_color, { r: 34, g: 211, b: 238, a: 1 }));

  ctx.save();
  roundedRect(ctx, 0, 0, w, h, Math.max(0, Math.min(style.border_radius, Math.min(w, h) / 2)));
  ctx.clip();
  applyHudTextShadow(ctx, layer);

  const headerY = Math.max(6, Math.round(h * 0.14));
  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';
  ctx.font = `700 ${headerFont}px ${font}`;
  ctx.fillStyle = 'rgba(255,255,255,0.52)';
  ctx.fillText('REGIE-QUEUE', padX, headerY);

  if (queue.activeIndex !== null && queue.activeIndex >= 0 && queue.labels.length > 0) {
    ctx.textAlign = 'right';
    ctx.fillStyle = accentRgba;
    ctx.fillText(`${queue.activeIndex + 1}/${queue.labels.length}`, w - padX, headerY);
  }

  ctx.textAlign = 'left';
  const rowY = Math.max(headerY + headerFont + 3, h - itemFont - Math.max(8, Math.round(h * 0.18)));
  if (queue.labels.length === 0) {
    ctx.font = `600 ${itemFont}px ${font}`;
    ctx.fillStyle = 'rgba(255,255,255,0.55)';
    ctx.fillText('Keine Einträge', padX, rowY, Math.max(20, w - padX * 2));
    ctx.restore();
    return;
  }

  const win = buildQueueWindow(queue.labels, queue.activeIndex, maxEntries);
  ctx.font = `600 ${itemFont}px ${font}`;
  let x = padX;
  const maxX = w - padX;
  const availW = Math.max(40, maxX - x);
  const sep = ' → ';
  const sepW = ctx.measureText(sep).width;
  const ellipsisW = ctx.measureText('… ').width;

  let startIdx = 0;
  if (win.activeOffset > 0) {
    while (startIdx < win.activeOffset) {
      const hasLead = win.hasBefore || startIdx > 0;
      let needed = hasLead ? ellipsisW : 0;
      for (let j = startIdx; j <= win.activeOffset; j += 1) {
        if (j > startIdx) needed += sepW;
        const txt = j === win.activeOffset ? `▶ ${win.labels[j]}` : win.labels[j]!;
        needed += ctx.measureText(txt).width;
      }
      if (needed <= availW) break;
      startIdx += 1;
    }
  }

  if (win.hasBefore || startIdx > 0) {
    ctx.fillStyle = 'rgba(255,255,255,0.45)';
    ctx.fillText('… ', x, rowY);
    x += ellipsisW;
  }

  for (let i = startIdx; i < win.labels.length; i += 1) {
    if (i > startIdx) {
      if (x + sepW > maxX) break;
      ctx.fillStyle = 'rgba(255,255,255,0.32)';
      ctx.fillText(sep, x, rowY);
      x += sepW;
    }
    const isActive = i === win.activeOffset;
    const rawLabel = isActive ? `▶ ${win.labels[i]}` : win.labels[i]!;
    const lw = ctx.measureText(rawLabel).width;
    if (x + lw > maxX) {
      if (isActive) {
        ctx.fillStyle = accentRgba;
        ctx.fillText(truncateHudText(ctx, rawLabel, Math.max(20, maxX - x)), x, rowY);
      } else {
        ctx.fillStyle = 'rgba(255,255,255,0.45)';
        ctx.fillText('…', x, rowY);
      }
      break;
    }
    ctx.fillStyle = isActive ? accentRgba : mainColor;
    ctx.fillText(rawLabel, x, rowY);
    x += lw;
  }
  ctx.restore();
}

function resolveChatMessagesForLayer(
  layer: OverlayLayer,
  ctx: LayerRenderContext,
): readonly ChatMessage[] {
  const incoming = ctx.chatMessages ?? [];
  if (incoming.length > 0) return incoming.slice(-Math.max(1, layer.chat_max_lines));
  if (ctx.sample || ctx.forceVisibleInStudio) {
    return SAMPLE_MESSAGES.slice(-Math.max(1, layer.chat_max_lines));
  }
  return [];
}

function drawChatLayer(
  ctx: SKRSContext2D,
  w: number,
  h: number,
  layer: OverlayLayer,
  messages: readonly ChatMessage[],
  statsLabel: string | null,
): void {
  renderStandardChatPanel(ctx, w, h, messages, {
    style: layer.chat_style,
    fontSize: Math.max(10, layer.style.font_size),
    fontColor: layer.style.text_color,
    boxColor: layer.style.bg_color,
    bubbleOpacity: 1,
    maxLines: layer.chat_max_lines,
    showTimestamps: layer.chat_show_timestamps,
    showTiers: layer.chat_show_tiers,
    showStats: layer.chat_show_stats,
    nameColors: layer.chat_name_colors,
    padding: Math.max(4, Math.min(24, layer.style.padding || 12)),
    borderRadius: layer.style.border_radius,
    borderColor: layer.style.border_color,
    borderWidth: layer.style.border_width,
    statsLabel,
  });
}

function drawGiftAlertLayer(
  ctx: SKRSContext2D,
  w: number,
  h: number,
  layer: OverlayLayer,
  ctxData: LayerRenderContext,
  active: ActiveGiftAlert,
): void {
  const iconUrl = active.event.gift_icon_url;
  drawGiftAlertCard(ctx, {
    width: ctxData.width,
    height: ctxData.height,
    nowMs: ctxData.nowMs,
    icon: iconUrl ? (ctxData.resolveGiftIcon?.(iconUrl) ?? null) : null,
    sample: Boolean(ctxData.forceVisibleInStudio && !ctxData.activeGiftAlert),
    active,
    rect: {
      x: 0,
      y: 0,
      width: w,
      height: h,
      radius: layer.style.border_radius,
      padding: layer.style.padding,
    },
    config: {
      enabled: true,
      min_coins: layer.gift_min_coins,
      duration_ms: layer.gift_duration_ms,
      combo_window_ms: layer.gift_combo_window_ms,
      position: 'top-right',
      offset_x: 0,
      offset_y: 0,
      width: w,
      font_size: layer.style.font_size,
      margin: 0,
      bg_color: layer.style.bg_color,
      border_color: layer.style.border_color,
      accent_color: layer.style.accent_color,
      text_color: layer.style.text_color,
      glow_color: layer.style.glow_color,
      show_icon: layer.gift_show_icon,
      match_all_streamers: layer.gift_match_all_streamers,
      animation: layer.gift_animation,
      template: layer.text.trim() || DEFAULT_GIFT_ALERT_TEMPLATE,
      soundboard_sound_id: layer.gift_soundboard_sound_id,
    },
  });
}

/**
 * Renders and caches user-defined vector/widget overlay layers (#105).
 * Designed for zero-browser CPU/RAM footprint via per-layer offscreen bitmap caching.
 */
export class MultiLayerRenderer {
  private readonly cache = new Map<string, { key: string; canvas: Canvas }>();
  private readonly glowCache = new Map<string, { baseKey: string; buckets: Map<number, Canvas> }>();
  private readonly enterStartedAt = new Map<string, number>();
  private readonly prevVisible = new Set<string>();

  constructor() {
    registerFonts();
  }

  hasTimeSensitiveLayer(layers: OverlayLayer[], ctx: LayerRenderContext): boolean {
    for (const layer of layers) {
      if (layer.enabled && layer.visible_when === 'recording') return true;
      if (!isLayerVisible(layer, ctx)) continue;
      if (layer.kind === 'countdown' || layer.kind === 'status_hud') return true;
      if (
        /\{\{\s*(time|time_short|date|countdown|uptime|media_remaining|fps|bitrate|source_bitrate|delay_seconds|chat_rate|recording_status|scene|playlist|playlist_pos|reconnects)\s*\}\}/i.test(
          `${layer.text} ${layer.subtext}`,
        )
      ) {
        return true;
      }
    }
    return false;
  }

  hasContinuousLayer(layers: OverlayLayer[], ctx: LayerRenderContext): boolean {
    for (const layer of layers) {
      if (!isLayerVisible(layer, ctx)) continue;
      if (layer.kind === 'ticker') return true;
      if (layer.kind === 'gift_alerts' && ctx.activeGiftAlert) return true;
      if (layer.animation.loop !== 'none') return true;
      const enterStart = this.enterStartedAt.get(layer.id);
      if (
        enterStart !== undefined &&
        layer.animation.enter !== 'none' &&
        ctx.nowMs - enterStart < layer.animation.enter_ms
      ) {
        return true;
      }
    }
    return false;
  }

  clear(): void {
    this.cache.clear();
    this.glowCache.clear();
    this.enterStartedAt.clear();
    this.prevVisible.clear();
  }

  render(
    targetCtx: SKRSContext2D,
    layers: OverlayLayer[],
    ctx: LayerRenderContext,
  ): LayerRenderStats {
    const activeIds = new Set<string>();
    const ordered = [...layers].sort((a, b) => a.z_index - b.z_index);
    const unifiedMediaLayers = ordered.filter((item) => item.kind === 'media' && !item.media_id);
    const unifiedMediaIds = new Set(unifiedMediaLayers.map((item) => item.id));
    const defaultUnifiedMediaId = unifiedMediaLayers[0]?.id ?? null;

    let activeLayers = 0;
    let renderedLayers = 0;
    let cachedLayers = 0;

    for (const layer of ordered) {
      const visible = isLayerVisible(layer, ctx);
      if (!visible) {
        this.prevVisible.delete(layer.id);
        this.enterStartedAt.delete(layer.id);
        continue;
      }
      activeIds.add(layer.id);
      activeLayers += 1;

      if (!this.prevVisible.has(layer.id)) {
        this.prevVisible.add(layer.id);
        if (layer.animation.enter !== 'none' && layer.animation.enter_ms > 0 && !ctx.forceVisibleInStudio) {
          this.enterStartedAt.set(layer.id, ctx.nowMs);
        }
      }

      // Unified Medien-Layer (kind: 'media' with empty media_id) composites pinned
      // media items assigned to this layer (or unassigned items on the first Medien-Layer).
      if (layer.kind === 'media' && !layer.media_id) {
        const items = [...(ctx.pinnedMedia ?? [])]
          .filter((item) => {
            if (item.layerId && unifiedMediaIds.has(item.layerId)) {
              return item.layerId === layer.id;
            }
            return layer.id === defaultUnifiedMediaId;
          })
          .sort((a, b) => a.zIndex - b.zIndex);
        let drewAny = false;
        for (const item of items) {
          const aspect = item.width > 0 ? item.height / item.width : 1;
          const targetW = Math.max(24, Math.round(item.renderWidth));
          const targetH = Math.max(24, Math.round(targetW * aspect));
          let frame: LayerMediaFrame | null =
            ctx.resolveMediaFrame?.(item.id, targetW, targetH, ctx.nowMs) ?? null;
          if (!frame) {
            const staticImg = ctx.mediaImages?.get(item.id);
            if (staticImg) frame = { image: staticImg, key: item.id };
          }
          if (!frame) continue;
          const drawW = frame.image.width > 0 ? targetW : targetW;
          const drawH =
            frame.image.width > 0 && frame.image.height > 0
              ? Math.max(24, Math.round(targetW * (frame.image.height / frame.image.width)))
              : targetH;
          const drawX = Math.round((ctx.width * item.xPct) / 100 - drawW / 2);
          const drawY = Math.round((ctx.height * item.yPct) / 100 - drawH / 2);
          targetCtx.save();
          targetCtx.globalAlpha = Math.max(0, Math.min(1, layer.opacity * item.opacity));
          targetCtx.drawImage(frame.image, drawX, drawY, drawW, drawH);
          targetCtx.restore();
          drewAny = true;
        }
        if (drewAny) renderedLayers += 1;
        continue;
      }

      const { x, y, w, h } = resolveLayerBounds(layer, ctx, layers);

      const mainText =
        layer.kind === 'countdown'
          ? layer.text.trim()
            ? resolveLayerTemplates(layer.text, layer, ctx)
            : resolveCountdownText(layer, ctx)
          : resolveLayerTemplates(layer.text, layer, ctx);
      const subText = resolveLayerTemplates(layer.subtext, layer, ctx);
      const goal =
        layer.kind === 'progress_bar' || layer.kind === 'earnings_hud'
          ? resolveGoalMetrics(layer, ctx)
          : null;
      const statusData =
        layer.kind === 'status_hud' ? resolveStatusHudData(layer, ctx, mainText) : null;
      const earningsHudData =
        layer.kind === 'earnings_hud' ? resolveEarningsHudData(layer, ctx) : null;
      const musicHudLabel = layer.kind === 'music_hud' ? resolveMusicHudData(ctx) : null;
      const queueHudData =
        layer.kind === 'queue_hud' ? resolveQueueHudData(layer, ctx) : null;
      const chatMessages = layer.kind === 'chat' ? resolveChatMessagesForLayer(layer, ctx) : [];
      const chatStatsLabel =
        layer.kind === 'chat' && layer.chat_show_stats && chatMessages.length > 0
          ? computeChatStatsLabel(chatMessages, ctx.nowMs)
          : null;
      const activeGiftForLayer =
        layer.kind === 'gift_alerts'
          ? (ctx.activeGiftAlert ??
              (ctx.forceVisibleInStudio
                ? createSampleGiftAlert({
                    streamer: ctx.streamer,
                    nowMs: ctx.nowMs,
                    durationMs: layer.gift_duration_ms,
                  })
                : null))
          : null;
      const chatKey =
        layer.kind === 'chat'
          ? `${layer.chat_style}:${layer.chat_max_lines}:${layer.chat_show_timestamps}:${layer.chat_show_tiers}:${layer.chat_show_stats}:${layer.chat_name_colors}:${chatStatsLabel ?? ''}:${chatMessages.map((m) => `${m.id}:${m.text}`).join('|')}`
          : '';
      const giftKey =
        layer.kind === 'gift_alerts' && activeGiftForLayer
          ? `${activeGiftForLayer.event.id}:${activeGiftForLayer.event.count}:${activeGiftForLayer.event.coins}:${layer.gift_show_icon}:${layer.text}`
          : '';
      const hudKey =
        statusData?.key ??
        earningsHudData?.key ??
        musicHudLabel ??
        (queueHudData
          ? `${queueHudData.activeIndex}:${layer.queue_max_entries}:${queueHudData.labels.join('\n')}`
          : chatKey || giftKey);
      let mediaFrame: LayerMediaFrame | null = null;
      if (layer.kind === 'media' && layer.media_id) {
        mediaFrame = ctx.resolveMediaFrame?.(layer.media_id, w, h, ctx.nowMs) ?? null;
        if (!mediaFrame) {
          const staticImg = ctx.mediaImages?.get(layer.media_id);
          if (staticImg) mediaFrame = { image: staticImg, key: layer.media_id };
        }
      }

      let loopAlpha = 1;
      let glowBoost = 0;
      if (!ctx.forceVisibleInStudio && layer.animation.loop !== 'none') {
        const phase = ((ctx.nowMs % 2400) / 2400) * Math.PI * 2;
        const wave = (Math.sin(phase) + 1) / 2;
        if (layer.animation.loop === 'pulse') loopAlpha = 0.78 + wave * 0.22;
        if (layer.animation.loop === 'glow') glowBoost = wave;
      }

      const isVideoFrame = layer.kind === 'video_frame';
      const bleed =
        (isVideoFrame && (layer.style.glow_color.trim() || layer.frame_style === 'neon_pulse')) ||
        layer.kind === 'gift_alerts'
          ? 28
          : 0;
      const canvasW = w + bleed * 2;
      const canvasH = h + bleed * 2;

      const isDynamicLayer =
        layer.kind === 'ticker' ||
        (layer.kind === 'gift_alerts' && Boolean(ctx.activeGiftAlert));
      const glowBucket = Math.round(glowBoost * 12);
      const isGlowAnimated = !isDynamicLayer && !ctx.forceVisibleInStudio && layer.animation.loop === 'glow';
      const cacheKey = isDynamicLayer
        ? ''
        : JSON.stringify([
            w,
            h,
            bleed,
            layer.kind,
            layer.frame_style,
            layer.frame_follow_video,
            layer.frame_padding,
            layer.media_id,
            layer.media_fit,
            layer.avoid_video,
            mediaFrame?.key ?? (ctx.forceVisibleInStudio ? 'studio-empty' : ''),
            mainText,
            subText,
            goal?.value,
            goal?.target,
            goal?.unavailable,
            layer.goal_unit,
            layer.show_percent,
            layer.show_goal_bar,
            layer.queue_max_entries,
            hudKey,
            layer.style,
            isGlowAnimated ? 0 : glowBucket,
          ]);

      let layerCanvas: Canvas;
      const glowEntry = isGlowAnimated ? this.glowCache.get(layer.id) : undefined;
      const glowCached =
        isGlowAnimated && glowEntry && glowEntry.baseKey === cacheKey
          ? glowEntry.buckets.get(glowBucket)
          : undefined;
      const existing = !isGlowAnimated && cacheKey ? this.cache.get(layer.id) : undefined;
      if (glowCached) {
        layerCanvas = glowCached;
        cachedLayers += 1;
      } else if (existing && existing.key === cacheKey) {
        layerCanvas = existing.canvas;
        cachedLayers += 1;
      } else {
        layerCanvas =
          existing && existing.canvas.width === canvasW && existing.canvas.height === canvasH
            ? existing.canvas
            : createCanvas(canvasW, canvasH);
        const lctx = layerCanvas.getContext('2d');
        lctx.clearRect(0, 0, canvasW, canvasH);
        lctx.save();
        if (bleed > 0) lctx.translate(bleed, bleed);

        if (isVideoFrame) {
          drawVideoFrame(lctx, w, h, layer, mainText, subText, glowBoost);
        } else if (layer.kind === 'chat') {
          drawChatLayer(lctx, w, h, layer, chatMessages, chatStatsLabel);
        } else if (layer.kind === 'gift_alerts' && activeGiftForLayer) {
          drawGiftAlertLayer(lctx, w, h, layer, ctx, activeGiftForLayer);
        } else {
          drawLayerBackground(lctx, w, h, layer, glowBoost);
          if (layer.kind === 'media') {
            drawMediaLayer(
              lctx,
              w,
              h,
              layer,
              mediaFrame?.image ?? null,
              mainText,
              Boolean(ctx.forceVisibleInStudio),
            );
          } else if (layer.kind === 'progress_bar' && goal) {
            drawProgressBar(lctx, w, h, layer, mainText, subText, goal);
          } else if (layer.kind === 'status_hud' && statusData) {
            drawStatusHud(lctx, w, h, layer, statusData);
          } else if (layer.kind === 'earnings_hud' && earningsHudData) {
            drawEarningsHud(lctx, w, h, layer, earningsHudData);
          } else if (layer.kind === 'music_hud' && musicHudLabel !== null) {
            drawMusicHud(lctx, w, h, layer, musicHudLabel);
          } else if (layer.kind === 'queue_hud' && queueHudData) {
            drawQueueHud(lctx, w, h, layer, queueHudData);
          } else if (layer.kind === 'ticker') {
            drawTicker(lctx, w, h, layer, mainText, ctx.nowMs);
          } else if (layer.kind === 'card') {
            if (mainText.trim() || subText.trim()) {
              drawTextLines(lctx, mainText, subText, w, h, layer);
            }
          } else {
            drawTextLines(lctx, mainText, subText, w, h, layer);
          }
        }
        lctx.restore();
        if (isGlowAnimated && cacheKey) {
          let entry = this.glowCache.get(layer.id);
          if (!entry || entry.baseKey !== cacheKey) {
            entry = { baseKey: cacheKey, buckets: new Map() };
            this.glowCache.set(layer.id, entry);
          }
          entry.buckets.set(glowBucket, layerCanvas);
        } else if (cacheKey) {
          this.cache.set(layer.id, { key: cacheKey, canvas: layerCanvas });
        }
        renderedLayers += 1;
      }

      let enterAlpha = 1;
      let offsetX = 0;
      let offsetY = 0;
      let scale = 1;
      const enterStart = this.enterStartedAt.get(layer.id);
      if (
        enterStart !== undefined &&
        layer.kind !== 'gift_alerts' &&
        layer.animation.enter !== 'none' &&
        layer.animation.enter_ms > 0 &&
        !ctx.forceVisibleInStudio
      ) {
        const rawT = Math.min(1, Math.max(0, (ctx.nowMs - enterStart) / layer.animation.enter_ms));
        const eased = 1 - Math.pow(1 - rawT, 3);
        const inv = 1 - eased;
        enterAlpha = eased;
        switch (layer.animation.enter) {
          case 'slide_left':
            offsetX = -Math.round(w * 0.25 * inv);
            break;
          case 'slide_right':
            offsetX = Math.round(w * 0.25 * inv);
            break;
          case 'slide_up':
            offsetY = -Math.round(h * 0.35 * inv);
            break;
          case 'slide_down':
            offsetY = Math.round(h * 0.35 * inv);
            break;
          case 'scale':
            scale = 0.88 + 0.12 * eased;
            break;
        }
      }

      const drawW = Math.round(canvasW * scale);
      const drawH = Math.round(canvasH * scale);
      const drawX = x - Math.round(bleed * scale) + offsetX + Math.round((w - w * scale) / 2);
      const drawY = y - Math.round(bleed * scale) + offsetY + Math.round((h - h * scale) / 2);

      targetCtx.save();
      targetCtx.globalAlpha = Math.max(0, Math.min(1, layer.opacity * loopAlpha * enterAlpha));
      targetCtx.drawImage(layerCanvas, drawX, drawY, drawW, drawH);
      targetCtx.restore();
    }

    for (const key of this.cache.keys()) {
      if (!activeIds.has(key)) this.cache.delete(key);
    }
    for (const key of this.glowCache.keys()) {
      if (!activeIds.has(key)) this.glowCache.delete(key);
    }

    return { activeLayers, renderedLayers, cachedLayers };
  }
}
