import type { Image, SKRSContext2D } from '@napi-rs/canvas';
import type { OverlayLayer, Settings } from '../config/schema.js';
import type { GiftAlertEvent } from '../earnings/gift-feed.js';
import { overlayFontFamily, parseColor, rgba, roundedRect } from './canvas-utils.js';

export interface GiftAlertConfig {
  enabled: boolean;
  min_coins: number;
  duration_ms: number;
  combo_window_ms: number;
  position: 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';
  offset_x: number;
  offset_y: number;
  width: number;
  font_size: number;
  margin: number;
  bg_color: string;
  border_color: string;
  accent_color: string;
  text_color: string;
  glow_color: string;
  show_icon: boolean;
  match_all_streamers: boolean;
  animation: 'fade' | 'slide_up' | 'scale';
  template: string;
  soundboard_sound_id: string;
}
export const DEFAULT_GIFT_ALERT_TEMPLATE = '{{user}} · {{count}}× {{gift}} (+{{coins}} Coins)';

export function findActiveGiftAlertLayer(overlays: Settings['overlays']): OverlayLayer | undefined {
  return (overlays.layers ?? []).find((layer) => layer.enabled && layer.kind === 'gift_alerts');
}

export function resolveEffectiveGiftAlertConfig(
  overlays: Settings['overlays'],
): GiftAlertConfig | undefined {
  const layer = findActiveGiftAlertLayer(overlays);
  if (layer) {
    return {
      enabled: true,
      min_coins: layer.gift_min_coins,
      duration_ms: layer.gift_duration_ms,
      combo_window_ms: layer.gift_combo_window_ms,
      position: 'top-right',
      offset_x: 0,
      offset_y: 0,
      width: 440,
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
    };
  }
  return undefined;
}

export function createSampleGiftAlert(options: {
  streamer?: { name: string; tiktok: string } | null;
  nowMs?: number;
  durationMs?: number;
} = {}): ActiveGiftAlert {
  const now = options.nowMs ?? Date.now();
  const durationMs = Math.max(1000, options.durationMs ?? 4500);
  return {
    startedAtMs: now - 500,
    endsAtMs: now + durationMs,
    lastComboAtMs: now - 500,
    event: {
      id: 'studio-sample-gift',
      streamer_username: options.streamer?.tiktok?.replace(/^@/, '') || 'beispiel',
      streamer_display_name: options.streamer?.name || 'Beispiel-Streamer',
      user: 'max_live',
      display_name: 'Max Live',
      gift: 'Galaxy',
      gift_id: 7121,
      gift_icon_url: null,
      count: 1,
      combo_count: 3,
      diamond_count: 1000,
      coins: 1000,
      group_id: null,
      created_at: new Date(now).toISOString(),
      is_test: true,
    },
  };
}

export interface ActiveGiftAlert {
  event: GiftAlertEvent;
  startedAtMs: number;
  endsAtMs: number;
  lastComboAtMs: number;
}

const MAX_QUEUE_SIZE = 25;
const ENTER_ANIM_MS = 260;
const EXIT_ANIM_MS = 260;
const TOKEN_RE = /\{\{\s*([a-z0-9_]+)\s*\}\}/gi;

const deGiftNumberFormatter = new Intl.NumberFormat('de-DE');

function formatNumberDe(value: number): string {
  try {
    return deGiftNumberFormatter.format(Math.round(value));
  } catch {
    return String(Math.round(value));
  }
}

export function formatGiftAlertText(template: string, event: GiftAlertEvent): string {
  const displayUser = event.display_name?.trim() || `@${event.user.replace(/^@/, '')}`;
  const handle = `@${event.user.replace(/^@/, '')}`;
  const streamer =
    event.streamer_display_name?.trim() || `@${event.streamer_username.replace(/^@/, '')}`;
  const values: Record<string, string> = {
    user: displayUser,
    username: handle,
    sender: displayUser,
    gift: event.gift,
    count: formatNumberDe(event.count),
    combo: formatNumberDe(Math.max(event.count, event.combo_count)),
    coins: formatNumberDe(event.coins),
    diamonds: formatNumberDe(event.diamond_count),
    streamer,
  };
  return template.replace(TOKEN_RE, (_full, key: string) => values[key.toLowerCase()] ?? '');
}

function sameComboTarget(a: GiftAlertEvent, b: GiftAlertEvent): boolean {
  if (a.group_id && b.group_id && a.group_id === b.group_id) return true;
  return (
    a.user.toLowerCase() === b.user.toLowerCase() &&
    a.gift.toLowerCase() === b.gift.toLowerCase() &&
    a.streamer_username.toLowerCase() === b.streamer_username.toLowerCase()
  );
}

function mergeGiftEvents(existing: GiftAlertEvent, incoming: GiftAlertEvent): GiftAlertEvent {
  return {
    ...existing,
    count: existing.count + Math.max(1, incoming.count),
    combo_count: Math.max(existing.combo_count, incoming.combo_count),
    coins: existing.coins + Math.max(0, incoming.coins),
    gift_icon_url: incoming.gift_icon_url ?? existing.gift_icon_url,
    display_name: incoming.display_name ?? existing.display_name,
    created_at: incoming.created_at,
  };
}

/**
 * FIFO queue with per-sender / per-combo-group aggregation inside `combo_window_ms`.
 */
export class GiftAlertQueue {
  private active: ActiveGiftAlert | null = null;
  private queue: GiftAlertEvent[] = [];

  enqueue(event: GiftAlertEvent, cfg: GiftAlertConfig, nowMs = Date.now()): boolean {
    if (!cfg.enabled) return false;
    if (!event.is_test && event.coins < cfg.min_coins) return false;

    const comboWindow = Math.max(0, cfg.combo_window_ms);
    const durationMs = Math.max(1000, cfg.duration_ms);

    if (
      this.active &&
      comboWindow > 0 &&
      nowMs - this.active.lastComboAtMs <= comboWindow &&
      sameComboTarget(this.active.event, event)
    ) {
      this.active = {
        ...this.active,
        event: mergeGiftEvents(this.active.event, event),
        endsAtMs: nowMs + durationMs,
        lastComboAtMs: nowMs,
      };
      return true;
    }

    if (comboWindow > 0) {
      for (let i = this.queue.length - 1; i >= 0; i--) {
        const queued = this.queue[i]!;
        if (sameComboTarget(queued, event)) {
          this.queue[i] = mergeGiftEvents(queued, event);
          return true;
        }
      }
    }

    if (!this.active) {
      this.active = {
        event,
        startedAtMs: nowMs,
        endsAtMs: nowMs + durationMs,
        lastComboAtMs: nowMs,
      };
      return true;
    }

    if (this.queue.length >= MAX_QUEUE_SIZE) {
      this.queue.shift();
    }
    this.queue.push(event);
    return true;
  }

  advance(nowMs: number, cfg: GiftAlertConfig): boolean {
    const durationMs = Math.max(1000, cfg.duration_ms);
    if (!this.active) {
      const next = this.queue.shift();
      if (!next) return false;
      this.active = {
        event: next,
        startedAtMs: nowMs,
        endsAtMs: nowMs + durationMs,
        lastComboAtMs: nowMs,
      };
      return true;
    }

    if (nowMs < this.active.endsAtMs) return false;

    const next = this.queue.shift();
    if (next) {
      this.active = {
        event: next,
        startedAtMs: nowMs,
        endsAtMs: nowMs + durationMs,
        lastComboAtMs: nowMs,
      };
    } else {
      this.active = null;
    }
    return true;
  }

  getActive(): ActiveGiftAlert | null {
    return this.active;
  }

  queuedCount(): number {
    return this.queue.length;
  }

  isActive(): boolean {
    return this.active !== null || this.queue.length > 0;
  }

  clear(): void {
    this.active = null;
    this.queue = [];
  }
}

function fitTextWithEllipsis(ctx: SKRSContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let trimmed = text;
  while (trimmed.length > 1 && ctx.measureText(`${trimmed}…`).width > maxWidth) {
    trimmed = trimmed.slice(0, -1);
  }
  return `${trimmed}…`;
}

function drawFallbackGiftBadge(
  ctx: SKRSContext2D,
  x: number,
  y: number,
  size: number,
  accent: { r: number; g: number; b: number; a: number },
): void {
  ctx.save();
  ctx.fillStyle = `rgba(${accent.r},${accent.g},${accent.b},0.22)`;
  roundedRect(ctx, x, y, size, size, Math.round(size * 0.22));
  ctx.fill();
  ctx.strokeStyle = `rgba(${accent.r},${accent.g},${accent.b},0.85)`;
  ctx.lineWidth = 2;
  roundedRect(ctx, x, y, size, size, Math.round(size * 0.22));
  ctx.stroke();

  const cx = x + size / 2;
  const cy = y + size / 2;
  const r = size * 0.28;
  ctx.fillStyle = rgba({ ...accent, a: 1 });
  ctx.beginPath();
  ctx.moveTo(cx, cy - r);
  ctx.lineTo(cx + r, cy);
  ctx.lineTo(cx, cy + r);
  ctx.lineTo(cx - r, cy);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

export function drawGiftAlertCard(
  ctx: SKRSContext2D,
  options: {
    width: number;
    height: number;
    config: GiftAlertConfig;
    active: ActiveGiftAlert;
    nowMs: number;
    icon?: Image | null;
    sample?: boolean;
    rect?: { x: number; y: number; width: number; height: number; radius?: number; padding?: number };
  },
): void {
  const { width, height, config, active, nowMs, icon, sample, rect } = options;
  if (!config.enabled) return;

  const fontSize = Math.max(10, config.font_size);
  const kickerSize = Math.max(10, Math.round(fontSize * 0.58));
  const cardWidth = rect
    ? Math.max(120, rect.width)
    : Math.max(200, Math.min(Math.max(200, width - config.margin * 2), config.width));
  const padX = rect?.padding !== undefined ? Math.max(8, rect.padding) : Math.max(14, Math.round(fontSize * 0.72));
  const padY = rect?.padding !== undefined ? Math.max(6, Math.round(rect.padding * 0.75)) : Math.max(10, Math.round(fontSize * 0.52));
  const iconSize = config.show_icon ? Math.round(fontSize * 1.95) : 0;
  const gap = config.show_icon ? Math.max(10, Math.round(fontSize * 0.55)) : 0;
  const textAreaHeight = Math.round(kickerSize * 1.3 + fontSize * 1.32 + 4);
  const cardHeight = rect
    ? Math.max(40, rect.height)
    : padY * 2 + Math.max(iconSize, textAreaHeight);

  const margin = Math.max(0, config.margin);
  const baseX = config.position.endsWith('right') ? width - cardWidth - margin : margin;
  const baseY = config.position.startsWith('top') ? margin : height - cardHeight - margin;
  const x = rect ? rect.x : baseX + config.offset_x;
  const y = rect ? rect.y : baseY + config.offset_y;

  let alpha = 1;
  let slideY = 0;
  let scale = 1;

  if (!sample) {
    const elapsed = Math.max(0, nowMs - active.startedAtMs);
    const remaining = Math.max(0, active.endsAtMs - nowMs);
    const inT = Math.min(1, elapsed / ENTER_ANIM_MS);
    const outT = Math.min(1, remaining / EXIT_ANIM_MS);
    const easeIn = 1 - Math.pow(1 - inT, 3);
    const easeOut = 1 - Math.pow(1 - outT, 2);
    alpha = Math.max(0, Math.min(1, Math.min(easeIn, easeOut)));
    if (config.animation === 'slide_up') {
      slideY = Math.round((1 - easeIn) * 26 - (1 - easeOut) * 14);
    } else if (config.animation === 'scale') {
      scale = 0.86 + 0.14 * Math.min(easeIn, easeOut);
    }
  }

  if (alpha <= 0.01) return;

  const bg = parseColor(config.bg_color, { r: 15, g: 23, b: 42, a: 0.92 });
  const border = parseColor(config.border_color, { r: 59, g: 130, b: 246, a: 0.7 });
  const accent = parseColor(config.accent_color, { r: 245, g: 158, b: 11, a: 1 });
  const textColor = parseColor(config.text_color, { r: 255, g: 255, b: 255, a: 1 });
  const glow = parseColor(config.glow_color, { r: 59, g: 130, b: 246, a: 0.55 });

  ctx.save();
  ctx.globalAlpha = alpha;
  const cx = x + cardWidth / 2;
  const cy = y + slideY + cardHeight / 2;
  ctx.translate(cx, cy);
  ctx.scale(scale, scale);
  ctx.translate(-cx, -cy);

  const radius = rect?.radius !== undefined ? rect.radius : Math.min(12, Math.round(cardHeight * 0.22));
  const drawY = y + slideY;

  if (glow.a > 0) {
    ctx.save();
    ctx.shadowColor = `rgba(${glow.r},${glow.g},${glow.b},${glow.a})`;
    ctx.shadowBlur = 18;
    ctx.fillStyle = `rgba(${bg.r},${bg.g},${bg.b},${bg.a})`;
    roundedRect(ctx, x, drawY, cardWidth, cardHeight, radius);
    ctx.fill();
    ctx.restore();
  }

  ctx.fillStyle = `rgba(${bg.r},${bg.g},${bg.b},${bg.a})`;
  roundedRect(ctx, x, drawY, cardWidth, cardHeight, radius);
  ctx.fill();

  // Left accent bar clipped inside rounded card
  ctx.save();
  roundedRect(ctx, x, drawY, cardWidth, cardHeight, radius);
  ctx.clip();
  ctx.fillStyle = rgba({ ...accent, a: 1 });
  ctx.fillRect(x, drawY, 4, cardHeight);
  ctx.restore();

  if (border.a > 0) {
    ctx.strokeStyle = `rgba(${border.r},${border.g},${border.b},${border.a})`;
    ctx.lineWidth = 1.5;
    roundedRect(ctx, x, drawY, cardWidth, cardHeight, radius);
    ctx.stroke();
  }

  const innerX = x + padX + 4;
  if (config.show_icon && iconSize > 0) {
    const iconY = drawY + Math.round((cardHeight - iconSize) / 2);
    if (icon) {
      ctx.save();
      roundedRect(ctx, innerX, iconY, iconSize, iconSize, Math.round(iconSize * 0.2));
      ctx.clip();
      ctx.drawImage(icon, innerX, iconY, iconSize, iconSize);
      ctx.restore();
    } else {
      drawFallbackGiftBadge(ctx, innerX, iconY, iconSize, accent);
    }
  }

  const textX = innerX + iconSize + gap;
  const textMaxW = Math.max(40, x + cardWidth - padX - textX);
  const contentTop = drawY + Math.round((cardHeight - textAreaHeight) / 2);

  // Top kicker line: GIFT ALERT on left, Coins badge on right
  ctx.textBaseline = 'top';
  ctx.font = `700 ${kickerSize}px ${overlayFontFamily()}`;
  const coinBadge = `+${formatNumberDe(active.event.coins)} Coins`;
  const coinWidth = ctx.measureText(coinBadge).width;
  ctx.fillStyle = rgba({ ...accent, a: 1 });
  ctx.fillText(coinBadge, textX + Math.max(0, textMaxW - coinWidth), contentTop);

  ctx.fillStyle = `rgba(${textColor.r},${textColor.g},${textColor.b},0.72)`;
  const kickerLeft =
    active.event.combo_count > 1
      ? `GIFT ALERT · x${formatNumberDe(active.event.combo_count)} COMBO`
      : 'GIFT ALERT';
  ctx.fillText(
    fitTextWithEllipsis(ctx, kickerLeft, Math.max(20, textMaxW - coinWidth - 10)),
    textX,
    contentTop,
  );

  // Main message line
  ctx.font = `700 ${fontSize}px ${overlayFontFamily()}`;
  ctx.fillStyle = rgba(textColor);
  const headline = formatGiftAlertText(config.template, active.event);
  ctx.fillText(
    fitTextWithEllipsis(ctx, headline, textMaxW),
    textX,
    contentTop + Math.round(kickerSize * 1.3) + 4,
  );

  ctx.restore();
}
