import type { OrionLiveStats } from '../orion/client.js';
import { formatChatbotPoints } from '../../shared/chatbot-points.js';
import type { SKRSContext2D } from '@napi-rs/canvas';
import type { OverlayLayer } from '../config/schema.js';
import type { ChatbotLeaderboardEntry } from '../chatbot/types.js';
import {
  computeMatchBetCutoff,
  computeMatchRemainingSeconds,
  computeMatchSplitPct,
  sampleMatchSnapshot,
} from '../earnings/match.js';
import {
  buildQueueWindow,
  renderStandardChatPanel,
  SAMPLE_MESSAGES,
  type ChatQueueInput,
} from './chat-engine.js';
import type { ChatMessage } from './chat-service.js';
import {
  DEFAULT_GIFT_ALERT_TEMPLATE,
  drawGiftAlertCard,
  type ActiveGiftAlert,
} from './gift-alert-renderer.js';
import {
  formatUptime,
  overlayFontFamily,
  parseColor,
  rgba,
  roundedRect,
} from './canvas-utils.js';
import {
  formatDecimalDe,
  formatNumberDe,
  hasEarningsData,
  resolveGoalMetrics,
  resolveShutdownCountdownValues,
  stateLabel,
  type LayerRenderContext,
} from './layer-templates.js';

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

const sampleOrionStats: OrionLiveStats = {
  handle: 'beispiel_live',
  latest_viewers: 1284,
  peak_viewers: 1750,
  like_delta: 46320,
  chats: 2108,
  gifts: 96,
  gift_diamond_delta: 8540,
};

type OrionMetricKey = OverlayLayer['orion_metrics'][number];

const ALL_ORION_METRIC_KEYS: readonly OrionMetricKey[] = [
  'latest_viewers',
  'peak_viewers',
  'like_delta',
  'chats',
  'gifts',
  'gift_diamond_delta',
];

const ORION_METRIC_LABELS: Record<OrionMetricKey, string> = {
  latest_viewers: 'Zuschauer',
  peak_viewers: 'Spitze',
  like_delta: 'Likes',
  chats: 'Nachrichten',
  gifts: 'Gift-Events',
  gift_diamond_delta: 'Diamanten',
};

export function formatCompactNumberDe(value: number): string {
  const abs = Math.abs(value);
  if (abs < 1000) return formatNumberDe(value);
  if (abs < 1_000_000) {
    const scaled = value / 1000;
    const formatted = Math.abs(scaled) >= 100
      ? String(Math.round(scaled))
      : scaled.toFixed(1).replace('.', ',').replace(/,0$/, '');
    return `${formatted}k`;
  }
  const scaled = value / 1_000_000;
  const formatted = Math.abs(scaled) >= 100
    ? String(Math.round(scaled))
    : scaled.toFixed(1).replace('.', ',').replace(/,0$/, '');
  return `${formatted}M`;
}

function formatOrionMetricValue(count: number | null, compact: boolean): string {
  if (count === null) return '–';
  return compact ? formatCompactNumberDe(count) : formatNumberDe(count);
}

export function resolveOrionMetrics(layer: OverlayLayer): OrionMetricKey[] {
  const seen = new Set<OrionMetricKey>();
  const out: OrionMetricKey[] = [];
  for (const key of layer.orion_metrics ?? ALL_ORION_METRIC_KEYS) {
    if (key in ORION_METRIC_LABELS && !seen.has(key)) {
      seen.add(key);
      out.push(key);
    }
  }
  return out.length > 0 ? out : [...ALL_ORION_METRIC_KEYS];
}

export function resolveOrionColumns(
  layer: OverlayLayer,
  count: number,
  w: number,
  h: number,
): number {
  const explicit = layer.orion_columns ?? 0;
  if (explicit > 0) return Math.max(1, Math.min(count, explicit));
  if (count <= 1) return 1;
  if (count === 2) return w < h * 0.9 ? 1 : 2;
  if (count === 3) return w < h * 1.1 ? 1 : 3;
  if (count === 4) return w < h * 1.9 ? 2 : 4;
  return w < h * 1.5 ? 2 : 3;
}

export function resolveOrionStats(ctx: LayerRenderContext) {
  return ctx.forceVisibleInStudio && ctx.sample ? sampleOrionStats : ctx.telemetry?.orion;
}

function applyOrionShadow(ctx: SKRSContext2D, layer: OverlayLayer): void {
  if (layer.style.text_shadow) {
    ctx.shadowColor = 'rgba(0, 0, 0, 0.85)';
    ctx.shadowBlur = 5;
    ctx.shadowOffsetY = 1;
    return;
  }
  applyHudTextShadow(ctx, layer);
}

function clearCanvasShadow(ctx: SKRSContext2D): void {
  ctx.shadowColor = 'transparent';
  ctx.shadowBlur = 0;
  ctx.shadowOffsetY = 0;
}

export function drawOrionStats(
  ctx: SKRSContext2D,
  w: number,
  h: number,
  layer: OverlayLayer,
  stats: OrionLiveStats,
  titleOverride?: string,
): void {
  const { style } = layer;
  const accent = rgba(parseColor(style.accent_color));
  const text = rgba(parseColor(style.text_color));
  const muted = rgba(parseColor(style.subtext_color));
  const rule = rgba(parseColor(style.track_color));
  const pad = Math.min(style.padding, w * 0.045, h * 0.08);
  const layout = layer.orion_layout ?? 'grid';
  const showHeader = layer.orion_show_header !== false;
  const showHandle = layer.orion_show_handle !== false;
  const showLiveBadge = layer.orion_show_live_badge !== false;
  const showDividers = layer.orion_show_dividers !== false;
  const compactNumbers = Boolean(layer.orion_compact_numbers);
  const highlight = layer.orion_highlight_metric ?? 'first';
  const metricKeys = resolveOrionMetrics(layer);
  const font = overlayFontFamily();
  const valueWeight = style.font_weight === 'bold' ? 700 : 500;

  const isHighlighted = (key: OrionMetricKey, idx: number): boolean => {
    if (highlight === 'none') return false;
    if (highlight === 'first') return idx === 0;
    return key === highlight;
  };

  ctx.save();
  ctx.textBaseline = 'middle';

  let contentTop = pad * 0.45;
  if (showHeader) {
    const header =
      layout === 'row'
        ? Math.min(h * 0.34, Math.max(20, style.subtext_size * 1.85), w * 0.14)
        : layout === 'list'
          ? Math.min(h * 0.16, Math.max(22, style.subtext_size * 2), w * 0.22)
          : Math.min(h * 0.23, w * 0.18);
    const titleSize = Math.max(9, Math.min(style.subtext_size, header * 0.48, w / 22));
    const mid = header / 2;

    clearCanvasShadow(ctx);
    ctx.fillStyle = accent;
    // Three ascending bars identify the statistics card even at preview size.
    for (let i = 0; i < 3; i++) {
      const barHeight = titleSize * (0.45 + i * 0.28);
      ctx.fillRect(
        pad + i * titleSize * 0.36,
        mid + titleSize / 2 - barHeight,
        titleSize * 0.22,
        barHeight,
      );
    }

    applyOrionShadow(ctx, layer);
    ctx.font = `700 ${titleSize}px ${font}`;
    let rightLimit = w - pad;
    if (showLiveBadge) {
      const liveW = ctx.measureText('LIVE').width;
      ctx.textAlign = 'right';
      ctx.fillStyle = text;
      ctx.fillText('LIVE', w - pad, mid);
      clearCanvasShadow(ctx);
      ctx.fillStyle = '#ff5269';
      ctx.beginPath();
      ctx.arc(w - pad - liveW - titleSize * 0.65, mid, titleSize * 0.28, 0, Math.PI * 2);
      ctx.fill();
      rightLimit = w - pad - liveW - titleSize * 1.4;
      applyOrionShadow(ctx, layer);
    }

    const titleX = pad + titleSize * 1.5;
    const titleText = titleOverride?.trim() || 'ORION';
    const maxTitleW = Math.max(titleSize * 2, rightLimit - titleX);
    const renderedTitle = truncateHudText(ctx, titleText, maxTitleW);
    ctx.textAlign = 'left';
    ctx.fillStyle = text;
    ctx.fillText(renderedTitle, titleX, mid);

    if (showHandle) {
      const handleX = titleX + ctx.measureText(renderedTitle).width + titleSize * 0.7;
      const availHandleW = rightLimit - handleX;
      if (availHandleW > titleSize * 2) {
        ctx.fillStyle = muted;
        ctx.fillText(truncateHudText(ctx, `@${stats.handle}`, availHandleW), handleX, mid);
      }
    }

    if (showDividers) {
      clearCanvasShadow(ctx);
      ctx.fillStyle = rule;
      ctx.fillRect(pad, Math.round(header), w - 2 * pad, 1);
    }
    contentTop = header;
  }

  const contentH = Math.max(12, h - contentTop - pad * 0.45);
  const gapShift = Math.min(0.08, ((style.line_gap ?? 4) - 4) * 0.004);

  if (layout === 'list') {
    const rows = metricKeys.length;
    const rowH = contentH / rows;
    const labelSize = Math.max(9, Math.min(style.subtext_size, rowH * 0.44, w * 0.11));
    const valueSize = Math.max(10, Math.min(style.font_size, rowH * 0.56, w * 0.16));
    const innerW = Math.max(20, w - pad * 2);

    metricKeys.forEach((key, i) => {
      const y = contentTop + i * rowH;
      if (showDividers && i > 0) {
        clearCanvasShadow(ctx);
        ctx.fillStyle = rule;
        ctx.fillRect(pad, Math.round(y), innerW, 1);
      }
      applyOrionShadow(ctx, layer);
      const midY = y + rowH * 0.5;
      ctx.textAlign = 'left';
      ctx.fillStyle = muted;
      ctx.font = `500 ${labelSize}px ${font}`;
      ctx.fillText(ORION_METRIC_LABELS[key], pad, midY, innerW * 0.54);

      ctx.textAlign = 'right';
      ctx.fillStyle = isHighlighted(key, i) ? accent : text;
      ctx.font = `${valueWeight} ${valueSize}px ${font}`;
      ctx.fillText(
        formatOrionMetricValue(stats[key], compactNumbers),
        w - pad,
        midY,
        innerW * 0.44,
      );
    });
    ctx.restore();
    return;
  }

  const columns =
    layout === 'row' ? metricKeys.length : resolveOrionColumns(layer, metricKeys.length, w, contentH);
  const rows = Math.ceil(metricKeys.length / columns);
  const colW = (w - pad * 2) / columns;
  const rowH = contentH / rows;
  const labelSize = Math.max(
    9,
    Math.min(
      style.subtext_size,
      rowH * (layout === 'row' ? 0.28 : 0.23),
      colW * (layout === 'row' ? 0.18 : 0.14),
    ),
  );
  const valueSize = Math.max(
    10,
    Math.min(
      style.font_size,
      rowH * (layout === 'row' ? 0.48 : 0.41),
      colW * (layout === 'row' ? 0.3 : 0.25),
    ),
  );

  if (showDividers) {
    clearCanvasShadow(ctx);
    ctx.fillStyle = rule;
    if (layout === 'row') {
      const divY = Math.round(contentTop + rowH * 0.16);
      const divH = Math.max(4, Math.round(rowH * 0.68));
      for (let i = 1; i < columns; i++) {
        ctx.fillRect(Math.round(pad + i * colW), divY, 1, divH);
      }
    } else {
      for (let i = 1; i < rows; i++) {
        ctx.fillRect(pad, Math.round(contentTop + i * rowH), w - 2 * pad, 1);
      }
    }
  }

  const cellAlign = style.align ?? 'center';
  ctx.textAlign = cellAlign;
  applyOrionShadow(ctx, layer);
  metricKeys.forEach((key, i) => {
    const colIdx = i % columns;
    const rowIdx = Math.floor(i / columns);
    const cellLeft = pad + colIdx * colW;
    const x =
      cellAlign === 'left'
        ? cellLeft + colW * 0.06
        : cellAlign === 'right'
          ? cellLeft + colW * 0.94
          : cellLeft + colW * 0.5;
    const y = contentTop + rowIdx * rowH;
    const available = colW * 0.9;
    ctx.fillStyle = muted;
    ctx.font = `500 ${labelSize}px ${font}`;
    ctx.fillText(ORION_METRIC_LABELS[key], x, y + rowH * (0.29 - gapShift), available);
    ctx.fillStyle = isHighlighted(key, i) ? accent : text;
    ctx.font = `${valueWeight} ${valueSize}px ${font}`;
    ctx.fillText(
      formatOrionMetricValue(stats[key], compactNumbers),
      x,
      y + rowH * (0.66 + gapShift),
      available,
    );
  });
  ctx.restore();
}

export function resolveStatusHudData(layer: OverlayLayer, ctx: LayerRenderContext, mainText: string) {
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

export function drawStatusHud(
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

export interface AutoLiveHudPalette {
  dot: string;
  pillBg: string;
  pillBorder: string;
  pillText: string;
  outerBorder: string;
}

const AUTOLIVE_PALETTES: Record<
  'HALB' | 'VOLL' | 'ASSIST' | 'AUS',
  AutoLiveHudPalette
> = {
  HALB: {
    dot: '#22c55e',
    pillBg: 'rgba(34, 197, 94, 0.22)',
    pillBorder: 'rgba(34, 197, 94, 0.55)',
    pillText: '#86efac',
    outerBorder: 'rgba(34, 197, 94, 0.55)',
  },
  VOLL: {
    dot: '#f59e0b',
    pillBg: 'rgba(245, 158, 11, 0.22)',
    pillBorder: 'rgba(245, 158, 11, 0.58)',
    pillText: '#fcd34d',
    outerBorder: 'rgba(245, 158, 11, 0.55)',
  },
  ASSIST: {
    dot: '#3b82f6',
    pillBg: 'rgba(59, 130, 246, 0.24)',
    pillBorder: 'rgba(59, 130, 246, 0.6)',
    pillText: '#93c5fd',
    outerBorder: 'rgba(59, 130, 246, 0.58)',
  },
  AUS: {
    dot: '#64748b',
    pillBg: 'rgba(148, 163, 184, 0.16)',
    pillBorder: 'rgba(148, 163, 184, 0.35)',
    pillText: '#cbd5e1',
    outerBorder: 'rgba(148, 163, 184, 0.35)',
  },
};

export function resolveAutoLiveHudData(
  layer: OverlayLayer,
  ctx: LayerRenderContext,
  mainText: string,
  subText = '',
) {
  const hasTelemetry = ctx.telemetry?.autoLiveEnabled !== undefined;
  const active = hasTelemetry
    ? Boolean(ctx.telemetry?.autoLiveEnabled)
    : Boolean(ctx.sample || ctx.forceVisibleInStudio);
  const rawMode = ctx.telemetry?.autoLiveMode;
  const modeLabel: 'HALB' | 'VOLL' | 'ASSIST' | 'AUS' = active
    ? rawMode === 'full'
      ? 'VOLL'
      : rawMode === 'assist'
        ? 'ASSIST'
        : 'HALB'
    : 'AUS';
  const palette = AUTOLIVE_PALETTES[modeLabel];
  const isAssist = modeLabel === 'ASSIST';
  const label = mainText.trim() || 'AUTOLIVE';
  const timerSec = ctx.telemetry?.autoLiveTimerSeconds ?? null;
  const timerSub = timerSec && timerSec > 0 ? `in ${timerSec}s` : '';
  const sub = subText.trim() || timerSub;
  const rawAccent = layer.style.accent_color.trim();
  const hasCustomAccent = Boolean(rawAccent) && rawAccent.toLowerCase() !== '#22c55e';
  const dotColor = active ? (hasCustomAccent ? rawAccent : palette.dot) : palette.dot;
  const rawBorder = layer.style.border_color.trim();
  const usesDefaultBorder =
    !rawBorder || /^rgba\(\s*34\s*,\s*197\s*,\s*94/i.test(rawBorder);
  const outerBorderColor = usesDefaultBorder ? palette.outerBorder : rawBorder;
  const key = `${active ? 1 : 0}|${modeLabel}|${label}|${sub}|${dotColor}|${outerBorderColor}`;
  return { active, isAssist, modeLabel, label, sub, dotColor, outerBorderColor, palette, key };
}

export function drawAutoLiveHud(
  ctx: SKRSContext2D,
  w: number,
  h: number,
  layer: OverlayLayer,
  data: ReturnType<typeof resolveAutoLiveHudData>,
): void {
  const { style } = layer;
  const font = overlayFontFamily();
  const padX = Math.max(8, Math.min(style.padding, Math.floor(w / 4)));
  const cy = h / 2;
  const weight = style.font_weight === 'bold' ? '700' : '600';
  const fontSize = Math.max(10, Math.min(style.font_size, Math.round(h * 0.56)));
  const subSize = Math.max(9, Math.min(style.subtext_size || Math.round(fontSize * 0.8), Math.round(h * 0.46)));
  const mainColor = rgba(parseColor(style.text_color, { r: 255, g: 255, b: 255, a: 1 }));
  const subColor = rgba(parseColor(style.subtext_color, { r: 203, g: 213, b: 225, a: 0.85 }));
  const dotRgba = rgba(parseColor(data.dotColor, { r: 34, g: 197, b: 94, a: 1 }));

  ctx.save();
  roundedRect(ctx, 0, 0, w, h, Math.max(0, Math.min(style.border_radius, Math.min(w, h) / 2)));
  ctx.clip();
  applyHudTextShadow(ctx, layer);

  let cursorX = padX;
  const dotR = Math.max(3, Math.round(fontSize * 0.24));
  const dotCx = cursorX + dotR;
  if (data.active) {
    // Soft outer tally ring + glowing core LED
    ctx.save();
    ctx.globalAlpha = 0.28;
    ctx.fillStyle = dotRgba;
    ctx.beginPath();
    ctx.arc(dotCx, cy, dotR * 1.85, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    ctx.save();
    ctx.shadowColor = dotRgba;
    ctx.shadowBlur = 8;
    ctx.fillStyle = dotRgba;
    ctx.beginPath();
    ctx.arc(dotCx, cy, dotR, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  } else {
    ctx.fillStyle = dotRgba;
    ctx.beginPath();
    ctx.arc(dotCx, cy, dotR, 0, Math.PI * 2);
    ctx.fill();
  }
  cursorX += dotR * 2 + 9;

  const modeFontSize = Math.max(9, Math.round(fontSize * 0.76));
  ctx.font = `700 ${modeFontSize}px ${font}`;
  const modePillPadX = 7;
  const modePillW = Math.ceil(ctx.measureText(data.modeLabel).width + modePillPadX * 2);
  const modeH = Math.min(h - 6, Math.max(14, Math.round(modeFontSize * 1.48)));
  const modeY = cy - modeH / 2;

  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.font = `${weight} ${fontSize}px ${font}`;
  const hasSub = Boolean(data.sub);
  const reserveRight = modePillW + 8 + padX;
  const maxLabelW = hasSub
    ? Math.max(24, Math.floor((w - cursorX - reserveRight) * 0.65))
    : Math.max(24, w - cursorX - reserveRight);
  const label = truncateHudText(ctx, data.label, maxLabelW);
  ctx.fillStyle = data.active ? mainColor : 'rgba(226,232,240,0.72)';
  ctx.fillText(label, cursorX, cy);
  cursorX += ctx.measureText(label).width + 8;

  // Anchor mode pill cleanly right after the label (or flush right when subtext is present)
  const pillX = hasSub
    ? Math.max(cursorX, w - padX - modePillW)
    : Math.min(cursorX, w - padX - modePillW);

  if (pillX >= cursorX - 2 && pillX + modePillW <= w - padX + 2) {
    roundedRect(ctx, pillX, modeY, modePillW, modeH, Math.min(4, modeH / 2));
    ctx.fillStyle = data.palette.pillBg;
    ctx.fill();
    ctx.strokeStyle = data.palette.pillBorder;
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.font = `700 ${modeFontSize}px ${font}`;
    ctx.textAlign = 'center';
    ctx.fillStyle = data.palette.pillText;
    ctx.fillText(data.modeLabel, pillX + modePillW / 2, cy);
  }

  if (hasSub) {
    const subStart = cursorX;
    const subAvail = (pillX >= cursorX ? pillX : w - padX) - subStart - 8;
    if (subAvail > 28) {
      ctx.font = `500 ${subSize}px ${font}`;
      ctx.textAlign = 'left';
      ctx.fillStyle = subColor;
      const subDisplay = truncateHudText(ctx, `· ${data.sub}`, subAvail);
      ctx.fillText(subDisplay, subStart, cy);
    }
  }
  ctx.restore();
}

export function resolveEarningsHudData(layer: OverlayLayer, ctx: LayerRenderContext) {
  const earningsAvailable = hasEarningsData(ctx);
  const useSample = Boolean(ctx.sample || ctx.forceVisibleInStudio);
  const coins = earningsAvailable
    ? (ctx.earningsCard?.coins ?? ctx.earnings?.coins ?? (useSample ? 42505 : null))
    : useSample
      ? 42505
      : null;
  const net = earningsAvailable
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

export interface MatchHudParticipant {
  name: string;
  displayName: string;
  handle: string;
  score: number;
  isSelf: boolean;
  pct: number;
}

function buildMatchParticipantIdentity(
  displayNameRaw: string | null | undefined,
  usernameRaw: string | null | undefined,
  fallback: string,
): { name: string; displayName: string; handle: string } {
  const cleanUser = (usernameRaw ?? '').trim().replace(/^@+/, '');
  const handle = cleanUser && !/^\d+$/.test(cleanUser) ? `@${cleanUser}` : '';
  const cleanDisplay = (displayNameRaw ?? '').trim();
  const displayMatchesHandle =
    Boolean(cleanDisplay) &&
    Boolean(cleanUser) &&
    (cleanDisplay.replace(/^@+/, '').toLowerCase() === cleanUser.toLowerCase() ||
      cleanDisplay.toLowerCase().includes(`@${cleanUser.toLowerCase()}`));
  if (cleanDisplay && handle && !displayMatchesHandle) {
    return {
      name: `${cleanDisplay} · ${handle}`,
      displayName: cleanDisplay,
      handle,
    };
  }
  if (handle) {
    return { name: handle, displayName: '', handle };
  }
  if (cleanDisplay) {
    return { name: cleanDisplay, displayName: cleanDisplay, handle: '' };
  }
  const cleanFallback = fallback.trim();
  return { name: cleanFallback, displayName: cleanFallback, handle: '' };
}

function truncateMatchLabel(
  ctx: SKRSContext2D,
  displayName: string,
  handle: string,
  maxWidth: number,
  prefix = '',
): string {
  const full = displayName && handle
    ? `${prefix}${displayName} · ${handle}`
    : `${prefix}${handle || displayName}`;
  if (ctx.measureText(full).width <= maxWidth) return full;
  if (displayName && handle) {
    const suffix = ` · ${handle}`;
    const suffixW = ctx.measureText(`${prefix}${suffix}`).width;
    if (suffixW + 18 <= maxWidth) {
      const availDisplay = maxWidth - suffixW;
      const truncatedDisplay = truncateHudText(ctx, displayName, availDisplay);
      return `${prefix}${truncatedDisplay}${suffix}`;
    }
    return truncateHudText(ctx, `${prefix}${handle}`, maxWidth);
  }
  return truncateHudText(ctx, full, maxWidth);
}

export interface MatchHudData {
  active: boolean;
  status: 'idle' | 'active' | 'punish' | 'finished';
  statusBadge: string;
  selfName: string;
  selfDisplayName: string;
  selfHandle: string;
  selfScore: number;
  oppName: string;
  oppDisplayName: string;
  oppHandle: string;
  oppScore: number;
  selfPct: number;
  oppPct: number;
  participants: MatchHudParticipant[];
  remainingText: string;
  betCutoffText: string | null;
  betCutoffClosed: boolean;
  outcome: 'winning' | 'losing' | 'tie' | 'won' | 'lost' | null;
  key: string;
}

export function resolveMatchHudData(_layer: OverlayLayer, ctx: LayerRenderContext): MatchHudData {
  const useSample = Boolean(ctx.sample || ctx.forceVisibleInStudio);
  const snap =
    ctx.match?.battle_id || ctx.match?.active
      ? ctx.match
      : useSample
        ? sampleMatchSnapshot(ctx.nowMs)
        : null;

  if (!snap || snap.status === 'idle') {
    const fallbackSelf = ctx.streamer?.name || 'Streamer';
    return {
      active: false,
      status: 'idle',
      statusBadge: 'MATCH',
      selfName: fallbackSelf,
      selfDisplayName: fallbackSelf,
      selfHandle: '',
      selfScore: 0,
      oppName: '–',
      oppDisplayName: '–',
      oppHandle: '',
      oppScore: 0,
      selfPct: 50,
      oppPct: 50,
      participants: [],
      remainingText: '–',
      betCutoffText: null,
      betCutoffClosed: false,
      outcome: null,
      key: 'idle',
    };
  }

  const remainingSec = computeMatchRemainingSeconds(snap, ctx.nowMs);
  const fmtSec = (sec: number) =>
    `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;
  let remainingText = remainingSec !== null ? fmtSec(remainingSec) : '–';
  if (
    remainingSec === null &&
    snap.started_at &&
    (snap.status === 'active' || snap.status === 'punish')
  ) {
    const startedMs = Date.parse(snap.started_at);
    if (Number.isFinite(startedMs)) {
      const elapsedSec = Math.max(0, Math.floor((ctx.nowMs - startedMs) / 1000));
      if (elapsedSec <= 300) {
        remainingText = `⏱ ${fmtSec(elapsedSec)}`;
      }
    }
  }

  const { selfPct, oppPct } = computeMatchSplitPct(snap);
  const selfId = buildMatchParticipantIdentity(
    snap.self?.display_name,
    snap.self?.username ?? ctx.streamer?.tiktok,
    ctx.streamer?.name || 'Du',
  );
  const oppId = buildMatchParticipantIdentity(
    snap.challenger?.display_name,
    snap.challenger?.username,
    'Gegner',
  );
  const selfScore = snap.self?.score ?? 0;
  const oppScore = snap.challenger?.score ?? 0;

  const rawParticipants = [
    { ...selfId, score: selfScore, isSelf: true },
    ...snap.opponents.map((o) => ({
      ...buildMatchParticipantIdentity(o.display_name, o.username, 'Gegner'),
      score: o.score,
      isSelf: false,
    })),
  ];
  const sortedParticipants =
    rawParticipants.length > 2
      ? [...rawParticipants].sort((a, b) => b.score - a.score)
      : rawParticipants;
  const maxScore = Math.max(1, ...sortedParticipants.map((p) => p.score));
  const participants: MatchHudParticipant[] = sortedParticipants.map((p) => ({
    ...p,
    pct: p.score > 0 ? Math.max(6, Math.round((p.score / maxScore) * 100)) : 0,
  }));

  const cutoffInfo = computeMatchBetCutoff(
    snap,
    ctx.matchBetCutoffMinutes ?? 0,
    ctx.nowMs,
    ctx.matchDetectedAtMs,
  );
  const betCutoffClosed = cutoffInfo?.closed ?? false;
  const betCutoffText = cutoffInfo
    ? cutoffInfo.closed
      ? 'Wette zu'
      : `Wette ${fmtSec(cutoffInfo.remainingSeconds)}`
    : null;

  const statusBadge =
    snap.status === 'punish'
      ? 'STRAFZEIT'
      : snap.status === 'finished'
        ? snap.cancelled
          ? 'ABBRUCH'
          : snap.outcome === 'won'
            ? 'SIEG'
            : snap.outcome === 'lost'
              ? 'NIEDERLAGE'
              : 'REMIS'
        : snap.mode === '2v2'
          ? '2v2 MATCH'
          : rawParticipants.length > 2
            ? `${rawParticipants.length}ER MATCH`
            : 'LIVE MATCH';
  const participantsKey = participants
    .map((p) => `${p.isSelf ? '1' : '0'}:${p.name}:${p.score}`)
    .join(',');
  const key = `${snap.battle_id ?? ''}|${snap.status}|${snap.cancelled ? 1 : 0}|${snap.mode}|${snap.outcome ?? ''}|${participantsKey}|${remainingText}|${betCutoffClosed ? 1 : 0}:${betCutoffText ?? ''}`;
  return {
    active: true,
    status: snap.status,
    statusBadge,
    selfName: selfId.name,
    selfDisplayName: selfId.displayName,
    selfHandle: selfId.handle,
    selfScore,
    oppName: oppId.name,
    oppDisplayName: oppId.displayName,
    oppHandle: oppId.handle,
    oppScore,
    selfPct,
    oppPct,
    participants,
    remainingText,
    betCutoffText,
    betCutoffClosed,
    outcome: snap.outcome,
    key,
  };
}

export function drawMatchHud(
  ctx: SKRSContext2D,
  w: number,
  h: number,
  layer: OverlayLayer,
  data: MatchHudData,
): void {
  const { style } = layer;
  const font = overlayFontFamily();
  const padX = Math.max(10, Math.min(style.padding, Math.floor(w / 8)));
  const padY = Math.max(6, Math.min(12, Math.floor(h / 8)));
  const mainColor = rgba(parseColor(style.text_color, { r: 255, g: 255, b: 255, a: 1 }));
  const subColor = rgba(parseColor(style.subtext_color, { r: 226, g: 232, b: 240, a: 0.78 }));
  const selfColor = rgba(parseColor(style.accent_color, { r: 59, g: 130, b: 246, a: 1 }));
  const oppColor = '#ef4444';

  ctx.save();
  roundedRect(ctx, 0, 0, w, h, Math.max(0, Math.min(style.border_radius, Math.min(w, h) / 2)));
  ctx.clip();
  applyHudTextShadow(ctx, layer);

  // Top row: badge left, timer right
  const topH = Math.max(16, Math.round(h * 0.28));
  const badgeSize = Math.max(9, Math.min(13, Math.round(topH * 0.62)));
  ctx.textBaseline = 'middle';
  ctx.font = `700 ${badgeSize}px ${font}`;
  ctx.textAlign = 'left';
  ctx.fillStyle = !data.active
    ? subColor
    : data.status === 'punish' || data.statusBadge === 'ABBRUCH'
      ? '#f59e0b'
      : data.outcome === 'won'
        ? '#22c55e'
        : data.outcome === 'lost'
          ? '#ef4444'
          : selfColor;
  const topCy = padY + badgeSize * 0.55;
  ctx.fillText(data.statusBadge, padX, topCy);
  const badgeW = Math.ceil(ctx.measureText(data.statusBadge).width);

  if (!data.active) {
    ctx.textAlign = 'left';
    ctx.font = `600 ${Math.max(11, Math.min(style.subtext_size || 14, Math.round(h * 0.24)))}px ${font}`;
    ctx.fillStyle = subColor;
    ctx.fillText(
      truncateHudText(ctx, 'Kein aktives Match', Math.max(40, w - padX * 2)),
      padX,
      Math.round(h * 0.62),
    );
    ctx.restore();
    return;
  }

  let timerW = 0;
  if (data.remainingText !== '–') {
    ctx.textAlign = 'right';
    ctx.fillStyle = mainColor;
    ctx.font = `700 ${Math.max(10, Math.min(15, badgeSize + 1))}px ${font}`;
    timerW = Math.ceil(ctx.measureText(data.remainingText).width);
    ctx.fillText(data.remainingText, w - padX, topCy);
  }

  if (data.betCutoffText) {
    const pillFontSize = Math.max(9, Math.min(12, badgeSize));
    ctx.font = `700 ${pillFontSize}px ${font}`;
    const gapLeft = padX + badgeW + 8;
    const gapRight = w - padX - (timerW > 0 ? timerW + 8 : 0);
    const availW = gapRight - gapLeft;
    if (availW >= 48) {
      const pillPadX = 6;
      const pillText = truncateHudText(ctx, data.betCutoffText, Math.max(24, availW - pillPadX * 2));
      const pillW = Math.min(availW, Math.ceil(ctx.measureText(pillText).width) + pillPadX * 2);
      const pillH = Math.max(14, pillFontSize + 5);
      const pillX = gapLeft + Math.max(0, Math.round((availW - pillW) / 2));
      const pillY = Math.round(topCy - pillH / 2);
      ctx.save();
      ctx.shadowColor = 'transparent';
      ctx.shadowBlur = 0;
      ctx.shadowOffsetY = 0;
      ctx.fillStyle = data.betCutoffClosed ? 'rgba(245, 158, 11, 0.18)' : 'rgba(34, 197, 94, 0.18)';
      ctx.strokeStyle = data.betCutoffClosed ? 'rgba(245, 158, 11, 0.55)' : 'rgba(34, 197, 94, 0.55)';
      ctx.lineWidth = 1;
      roundedRect(ctx, pillX, pillY, pillW, pillH, 3);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = data.betCutoffClosed ? '#fcd34d' : '#86efac';
      ctx.textAlign = 'center';
      ctx.fillText(pillText, pillX + pillW / 2, topCy);
      ctx.restore();
    }
  }

  if (data.participants.length > 2) {
    const listTop = padY + badgeSize + 6;
    const listBottom = h - padY;
    const availH = Math.max(24, listBottom - listTop);
    const count = Math.min(4, data.participants.length);
    const rowGap = 3;
    const rowH = Math.max(12, Math.floor((availH - rowGap * (count - 1)) / count));
    const rowFont = Math.max(10, Math.min(style.subtext_size || 14, Math.floor(rowH * 0.68)));
    const rowW = Math.max(40, w - padX * 2);

    for (let i = 0; i < count; i += 1) {
      const p = data.participants[i]!;
      const ry = listTop + i * (rowH + rowGap);
      const cy = ry + rowH / 2;

      ctx.fillStyle = p.isSelf ? 'rgba(59, 130, 246, 0.16)' : 'rgba(255, 255, 255, 0.06)';
      roundedRect(ctx, padX, ry, rowW, rowH, 3);
      ctx.fill();

      if (p.pct > 0) {
        ctx.fillStyle = p.isSelf ? 'rgba(59, 130, 246, 0.34)' : 'rgba(239, 68, 68, 0.24)';
        roundedRect(ctx, padX, ry, Math.max(4, Math.round((rowW * p.pct) / 100)), rowH, 3);
        ctx.fill();
      }

      if (p.isSelf) {
        ctx.fillStyle = selfColor;
        ctx.fillRect(padX, ry + 2, 2.5, Math.max(4, rowH - 4));
      }

      const scoreText = formatNumberDe(p.score);
      ctx.font = `700 ${rowFont}px ${font}`;
      const scoreW = Math.ceil(ctx.measureText(scoreText).width);
      ctx.textAlign = 'right';
      ctx.fillStyle = mainColor;
      ctx.fillText(scoreText, padX + rowW - 6, cy);

      const nameX = padX + (p.isSelf ? 8 : 6);
      const maxNameW = Math.max(20, rowW - scoreW - 18);
      ctx.font = `${p.isSelf ? '700' : '600'} ${rowFont}px ${font}`;
      ctx.textAlign = 'left';
      ctx.fillStyle = p.isSelf ? mainColor : subColor;
      ctx.fillText(
        truncateMatchLabel(ctx, p.displayName, p.handle, maxNameW, `${i + 1}. `),
        nameX,
        cy,
      );
    }

    ctx.restore();
    return;
  }

  // Names & scores row (1v1 / 2v2)
  const midY = Math.round(h * 0.53);
  const scoreSize = Math.max(12, Math.min(style.font_size, Math.round(h * 0.26)));
  const nameSize = Math.max(10, Math.min(style.subtext_size, Math.round(scoreSize * 0.68)));
  const halfW = Math.max(40, (w - padX * 2) / 2 - 8);

  ctx.textAlign = 'left';
  ctx.font = `600 ${nameSize}px ${font}`;
  ctx.fillStyle = subColor;
  ctx.fillText(
    truncateMatchLabel(ctx, data.selfDisplayName, data.selfHandle, halfW),
    padX,
    midY - scoreSize * 0.55,
  );
  ctx.font = `700 ${scoreSize}px ${font}`;
  ctx.fillStyle = mainColor;
  ctx.fillText(formatNumberDe(data.selfScore), padX, midY + scoreSize * 0.35);

  ctx.textAlign = 'right';
  ctx.font = `600 ${nameSize}px ${font}`;
  ctx.fillStyle = subColor;
  ctx.fillText(
    truncateMatchLabel(ctx, data.oppDisplayName, data.oppHandle, halfW),
    w - padX,
    midY - scoreSize * 0.55,
  );
  ctx.font = `700 ${scoreSize}px ${font}`;
  ctx.fillStyle = mainColor;
  ctx.fillText(formatNumberDe(data.oppScore), w - padX, midY + scoreSize * 0.35);

  // Split progress bar along bottom
  const barH = Math.max(6, Math.min(12, Math.round(h * 0.14)));
  const barY = h - padY - barH;
  const barW = Math.max(24, w - padX * 2);
  const selfW = Math.max(0, Math.min(barW, Math.round((barW * data.selfPct) / 100)));

  ctx.fillStyle = oppColor;
  roundedRect(ctx, padX, barY, barW, barH, barH / 2);
  ctx.fill();

  if (selfW > 0) {
    ctx.save();
    roundedRect(ctx, padX, barY, barW, barH, barH / 2);
    ctx.clip();
    ctx.fillStyle = selfColor;
    ctx.fillRect(padX, barY, selfW, barH);
    ctx.restore();
  }

  ctx.restore();
}

export function drawEarningsHud(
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

export function resolveMusicHudData(ctx: LayerRenderContext): string {
  if (ctx.music) {
    return ctx.music.paused ? `${ctx.music.name} (Pause)` : ctx.music.name;
  }
  if (ctx.sample || ctx.forceVisibleInStudio) return 'Lo-Fi Nightstream';
  return '–';
}

export function drawMusicHud(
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

export function resolveQueueHudData(layer: OverlayLayer, ctx: LayerRenderContext): ChatQueueInput {
  if (ctx.queue && ctx.queue.labels.length > 0) {
    return ctx.queue;
  }
  if (ctx.sample || ctx.forceVisibleInStudio) {
    return { labels: ['Streamer A', 'Clip B', 'Streamer C'], activeIndex: 1 };
  }
  return { labels: [], activeIndex: null };
}

export function drawQueueHud(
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

export function resolveShutdownCountdownHudData(
  layer: OverlayLayer,
  ctx: LayerRenderContext,
  mainText: string,
  subText = '',
) {
  const info = resolveShutdownCountdownValues(ctx);
  const label = mainText.trim() || info.labelText;
  const sub =
    subText.trim() ||
    (info.targetText && info.targetText !== '–' ? `bis ${info.targetText}` : '');
  const accent = info.urgent ? '#ef4444' : layer.style.accent_color || '#f59e0b';
  const dotColor = info.active || ctx.sample || ctx.forceVisibleInStudio ? accent : '#64748b';
  const key = `${info.active ? 1 : 0}|${info.remainingText}|${label}|${sub}|${info.urgent ? 1 : 0}|${Math.round(info.ratio * 40)}|${accent}`;
  return {
    active: info.active,
    remainingText: info.remainingText,
    label,
    sub,
    ratio: info.ratio,
    urgent: info.urgent,
    accent,
    dotColor,
    key,
  };
}

export function drawShutdownCountdownHud(
  ctx: SKRSContext2D,
  w: number,
  h: number,
  layer: OverlayLayer,
  data: ReturnType<typeof resolveShutdownCountdownHudData>,
): void {
  const { style } = layer;
  const font = overlayFontFamily();
  const padX = Math.max(10, Math.min(style.padding, Math.floor(w / 4)));
  const radius = Math.max(0, Math.min(style.border_radius, Math.min(w, h) / 2));
  const mainColor = rgba(parseColor(style.text_color, { r: 255, g: 255, b: 255, a: 1 }));
  const subColor = rgba(parseColor(style.subtext_color, { r: 226, g: 232, b: 240, a: 0.82 }));
  const accentRgba = rgba(parseColor(data.accent, { r: 245, g: 158, b: 11, a: 1 }));
  const dotRgba = rgba(parseColor(data.dotColor, { r: 245, g: 158, b: 11, a: 1 }));
  const trackRgba = rgba(parseColor(style.track_color, { r: 255, g: 255, b: 255, a: 0.14 }));

  const compact = h <= 52;
  const labelSize = Math.max(9, Math.min(style.subtext_size || 13, compact ? 13 : 16));
  const timerSize = Math.max(14, Math.min(style.font_size || 24, compact ? Math.round(h * 0.56) : Math.round(h * 0.44)));

  ctx.save();
  roundedRect(ctx, 0, 0, w, h, radius);
  ctx.clip();
  applyHudTextShadow(ctx, layer);

  if (compact) {
    const cy = (h - 4) / 2;
    const dotR = Math.max(3, Math.round(timerSize * 0.2));
    let x = padX;
    ctx.fillStyle = dotRgba;
    ctx.beginPath();
    ctx.arc(x + dotR, cy, dotR, 0, Math.PI * 2);
    ctx.fill();
    x += dotR * 2 + 8;

    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.font = `700 ${labelSize}px ${font}`;
    ctx.fillStyle = subColor;
    const timerW = Math.max(56, Math.ceil(timerSize * 3.6));
    const maxLabelW = Math.max(24, w - x - timerW - padX * 1.5);
    ctx.fillText(truncateHudText(ctx, data.label.toUpperCase(), maxLabelW), x, cy);

    ctx.font = `700 ${timerSize}px ${font}`;
    ctx.fillStyle = data.urgent ? accentRgba : mainColor;
    ctx.textAlign = 'right';
    ctx.fillText(data.remainingText, w - padX, cy);
  } else {
    const topY = Math.max(10, Math.round(h * 0.25));
    const bottomY = Math.round(h * 0.63);
    const dotR = Math.max(3, Math.round(labelSize * 0.28));
    let x = padX;
    ctx.fillStyle = dotRgba;
    ctx.beginPath();
    ctx.arc(x + dotR, topY, dotR, 0, Math.PI * 2);
    ctx.fill();
    x += dotR * 2 + 7;

    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.font = `700 ${labelSize}px ${font}`;
    ctx.fillStyle = subColor;
    const subReserve = data.sub ? Math.min(w * 0.36, 120) : 0;
    ctx.fillText(truncateHudText(ctx, data.label.toUpperCase(), Math.max(30, w - x - padX - subReserve)), x, topY);

    if (data.sub) {
      ctx.font = `600 ${Math.max(9, labelSize - 1)}px ${font}`;
      ctx.fillStyle = subColor;
      ctx.textAlign = 'right';
      ctx.fillText(truncateHudText(ctx, data.sub, subReserve), w - padX, topY);
    }

    ctx.font = `700 ${timerSize}px ${font}`;
    ctx.fillStyle = data.urgent ? accentRgba : mainColor;
    ctx.textAlign = 'left';
    ctx.fillText(data.remainingText, padX, bottomY);
  }

  // Bottom progress bar
  const barH = 4;
  ctx.shadowColor = 'transparent';
  ctx.shadowBlur = 0;
  ctx.shadowOffsetY = 0;
  ctx.fillStyle = trackRgba;
  ctx.fillRect(0, h - barH, w, barH);
  const fillW = Math.round(w * Math.max(0, Math.min(1, data.ratio)));
  if (fillW > 0) {
    ctx.fillStyle = accentRgba;
    ctx.fillRect(0, h - barH, fillW, barH);
  }
  ctx.restore();
}

export function resolveChatMessagesForLayer(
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

export function drawChatLayer(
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

export function drawGiftAlertLayer(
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

const SAMPLE_CHATBOT_LEADERBOARD: readonly ChatbotLeaderboardEntry[] = [
  { channel_id: 'sample-1', display_name: 'MaxLive', points: 4250 },
  { channel_id: 'sample-2', display_name: 'Anna_99', points: 3180 },
  { channel_id: 'sample-3', display_name: 'LeonPro', points: 2740 },
  { channel_id: 'sample-4', display_name: 'Klara', points: 2110 },
  { channel_id: 'sample-5', display_name: 'TimTV', points: 1890 },
  { channel_id: 'sample-6', display_name: 'Mila', points: 1540 },
  { channel_id: 'sample-7', display_name: 'Jonas', points: 1220 },
  { channel_id: 'sample-8', display_name: 'Svenja', points: 980 },
  { channel_id: 'sample-9', display_name: 'Noah', points: 760 },
  { channel_id: 'sample-10', display_name: 'Lea', points: 510 },
];

export interface ChatbotLeaderboardHudData {
  limit: number;
  title: string;
  currency: string;
  entries: readonly ChatbotLeaderboardEntry[];
  key: string;
}

export function resolveChatbotLeaderboardData(
  layer: OverlayLayer,
  ctx: LayerRenderContext,
  mainText: string,
  subText: string,
): ChatbotLeaderboardHudData {
  const limit = Math.max(1, Math.min(10, layer.leaderboard_max_entries ?? 10));
  const raw = ctx.chatbotLeaderboard ?? [];
  const entries =
    raw.length > 0
      ? raw.slice(0, limit)
      : ctx.sample
        ? SAMPLE_CHATBOT_LEADERBOARD.slice(0, limit)
        : [];
  const title = mainText.trim() || `TOP ${limit} RANGLISTE`;
  const currency = subText.trim() || ctx.chatbotCurrencyName?.trim() || 'Coins';
  const entriesKey = entries
    .map((entry) => `${entry.channel_id}:${entry.display_name}:${entry.points}`)
    .join('|');
  const key = `${limit}|${title}|${currency}|${entriesKey}`;
  return { limit, title, currency, entries, key };
}

export function drawChatbotLeaderboardLayer(
  ctx: SKRSContext2D,
  w: number,
  h: number,
  layer: OverlayLayer,
  data: ChatbotLeaderboardHudData,
): void {
  const { style } = layer;
  const font = overlayFontFamily();
  const padX = Math.max(6, Math.min(style.padding, Math.floor(w / 8)));
  const padY = Math.max(4, Math.min(style.padding, Math.floor(h / 10)));
  const radius = Math.max(0, Math.min(style.border_radius, Math.min(w, h) / 2));
  const accent = parseColor(style.accent_color, { r: 59, g: 130, b: 246, a: 1 });
  const accentRgba = rgba(accent);
  const mainColor = rgba(parseColor(style.text_color, { r: 248, g: 250, b: 252, a: 1 }));
  const subColor = rgba(parseColor(style.subtext_color, { r: 147, g: 197, b: 253, a: 0.85 }));

  ctx.save();
  roundedRect(ctx, 0, 0, w, h, radius);
  ctx.clip();
  applyHudTextShadow(ctx, layer);

  const labelSize = Math.max(9, Math.min(style.subtext_size || 11, Math.round(h * 0.12)));
  const headerH = Math.min(Math.round(h * 0.25), Math.ceil(labelSize + Math.max(6, padY * 1.4)));

  ctx.fillStyle = rgba({ ...accent, a: 0.14 });
  ctx.fillRect(0, 0, w, headerH);
  ctx.fillStyle = rgba({ ...accent, a: 0.42 });
  ctx.fillRect(0, headerH - 1, w, 1);

  const dotR = Math.max(2, Math.min(3, Math.round(labelSize * 0.24)));
  ctx.fillStyle = data.entries.length > 0 ? accentRgba : subColor;
  ctx.beginPath();
  ctx.arc(padX + dotR, headerH / 2, dotR, 0, Math.PI * 2);
  ctx.fill();

  ctx.textBaseline = 'middle';
  ctx.font = `700 ${labelSize}px ${font}`;
  const currencyLabel = data.currency.toUpperCase();
  const currencyW = Math.min(Math.round(w * 0.32), Math.ceil(ctx.measureText(currencyLabel).width));
  if (w > padX * 2 + currencyW + 40) {
    ctx.textAlign = 'right';
    ctx.fillStyle = subColor;
    ctx.fillText(truncateHudText(ctx, currencyLabel, currencyW), w - padX, headerH / 2);
  }

  const titleStartX = padX + dotR * 2 + 6;
  const maxTitleW = Math.max(16, w - titleStartX - padX - (currencyW > 0 ? currencyW + 8 : 0));
  ctx.textAlign = 'left';
  ctx.fillStyle = mainColor;
  ctx.fillText(truncateHudText(ctx, data.title, maxTitleW), titleStartX, headerH / 2);

  const bodyTop = headerH + Math.max(3, Math.round(padY * 0.5));
  const bodyBottom = h - Math.max(3, Math.round(padY * 0.5));
  const availH = Math.max(14, bodyBottom - bodyTop);

  if (data.entries.length === 0) {
    const emptyFont = Math.max(10, Math.min(style.font_size || 13, Math.round(availH * 0.45)));
    ctx.font = `500 ${emptyFont}px ${font}`;
    ctx.fillStyle = subColor;
    ctx.textAlign = 'left';
    ctx.fillText(
      truncateHudText(ctx, 'Noch keine Punkte', Math.max(20, w - padX * 2)),
      padX,
      bodyTop + availH / 2,
    );
    ctx.restore();
    return;
  }

  const rowGap = 2;
  const slotCount = Math.max(1, data.limit);
  const maxRowH = Math.floor((availH - rowGap * Math.max(0, slotCount - 1)) / slotCount);
  const baseFont = Math.max(9, style.font_size || 14);
  const rowH = Math.max(11, Math.min(Math.round(baseFont * 1.6), maxRowH));
  const rowFont = Math.max(9, Math.min(baseFont, Math.floor(rowH * 0.68)));
  const weight = style.font_weight === 'bold' ? '700' : '600';

  ctx.font = `700 ${rowFont}px ${font}`;
  const rankColW = Math.ceil(ctx.measureText(`${slotCount}.`).width) + 2;
  const innerX = padX + 4;
  const innerRight = w - padX - 4;

  for (let i = 0; i < data.entries.length; i += 1) {
    const y = bodyTop + i * (rowH + rowGap);
    if (y + rowH > bodyBottom + 2) break;
    const entry = data.entries[i]!;
    const cy = y + rowH / 2;

    if (i < 3 || i % 2 === 0) {
      ctx.fillStyle = i === 0 ? rgba({ ...accent, a: 0.14 }) : rgba({ ...accent, a: 0.06 });
      roundedRect(ctx, padX, y, Math.max(10, w - padX * 2), rowH, 2);
      ctx.fill();
    }

    const rankColor =
      i === 0 ? '#fbbf24' : i === 1 ? '#cbd5e1' : i === 2 ? '#d97706' : subColor;
    if (i < 3) {
      ctx.fillStyle = rankColor;
      ctx.fillRect(padX, y + 2, 2, Math.max(4, rowH - 4));
    }

    ctx.font = `700 ${rowFont}px ${font}`;
    ctx.textAlign = 'right';
    ctx.fillStyle = rankColor;
    ctx.fillText(`${i + 1}.`, innerX + rankColW, cy);

    const pointsText = formatChatbotPoints(entry.points);
    const pointsW = Math.ceil(ctx.measureText(pointsText).width);
    ctx.fillStyle = i === 0 ? accentRgba : mainColor;
    ctx.fillText(pointsText, innerRight, cy);

    const nameX = innerX + rankColW + 6;
    const maxNameW = Math.max(12, innerRight - pointsW - 8 - nameX);
    ctx.font = `${weight} ${rowFont}px ${font}`;
    ctx.textAlign = 'left';
    ctx.fillStyle = mainColor;
    ctx.fillText(truncateHudText(ctx, entry.display_name, maxNameW), nameX, cy);
  }

  ctx.restore();
}

export function resolveLongBets(ctx: LayerRenderContext) {
  const bets = ctx.sample
    ? [
        {
          id: 7,
          question: '100.000 Coins diese Woche?',
          status: 'open',
          pool: 1250,
          options: ['Ja', 'Nein'],
          totals: [850, 400],
          participants: 12,
          closes_at: undefined,
        },
        {
          id: 6,
          question: 'Wer gewinnt das Finale?',
          status: 'locked',
          pool: 900,
          options: ['Blau', 'Rot'],
          totals: [300, 600],
          participants: 8,
          closes_at: undefined,
        },
      ]
    : (ctx.longBets ?? []);
  const pages = Math.max(1, Math.ceil(bets.length / 3));
  const page = Math.floor(ctx.nowMs / 10000) % pages;
  const rows = bets.slice(page * 3, page * 3 + 3).map((b) => ({
    ...b,
    locked: b.status === 'locked' || (b.closes_at !== undefined && b.closes_at <= ctx.nowMs),
  }));
  return { rows, page, pages, key: JSON.stringify([rows, page, pages]) };
}

export function drawLongBets(
  ctx: SKRSContext2D,
  w: number,
  h: number,
  layer: OverlayLayer,
  title: string,
  currency: string,
  data: ReturnType<typeof resolveLongBets>,
) {
  if (!data.rows.length) return;
  const s = layer.style;
  const radius = Math.max(0, Math.min(s.border_radius, Math.min(w, h) / 2));
  const accent = rgba(parseColor(s.accent_color, { r: 59, g: 130, b: 246, a: 1 }));
  const main = rgba(parseColor(s.text_color, { r: 255, g: 255, b: 255, a: 1 }));
  const sub = rgba(parseColor(s.subtext_color, { r: 147, g: 197, b: 253, a: 1 }));
  const pad = Math.min(w / 10, Math.max(4, s.padding));
  const width = w - pad * 2;
  const lines = 1 + data.rows.reduce((n, b) => n + 3 + Math.ceil(b.options.length / 2), 0);
  const step = Math.min(h / lines, s.font_size * 1.65);
  const font = overlayFontFamily();
  ctx.save();
  roundedRect(ctx, 0, 0, w, h, radius);
  ctx.clip();
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  let y = step / 2;
  function label(text: string, color: string, bold = false, offset = 0, max = width) {
    ctx.fillStyle = color;
    ctx.font = `${bold ? 700 : 500} ${Math.min(step * 0.78, bold ? s.font_size : s.subtext_size)}px ${font}`;
    ctx.fillText(truncateHudText(ctx, text, max), pad + offset, y);
  }
  ctx.fillStyle = accent;
  ctx.fillRect(0, 0, 3, step);
  label(
    (title || 'Langzeitwetten').toUpperCase() +
      (data.pages > 1 ? ` · ${data.page + 1}/${data.pages}` : ''),
    main,
    true,
  );
  for (const b of data.rows) {
    y += step;
    label(`#${b.id}  ${b.question}`, main, true);
    y += step;
    label(
      `${b.locked ? 'GESPERRT' : 'OFFEN'} · ${formatChatbotPoints(b.pool)} ${currency} · ${b.participants} Tipps`,
      sub,
    );
    b.options.forEach((option, i) => {
      if (i % 2 === 0) y += step;
      label(
        `${i + 1}  ${option} · ${formatChatbotPoints(b.totals[i]!)}`,
        main,
        false,
        ((i % 2) * width) / 2,
        width / 2 - 3,
      );
    });
    y += step;
    let x = pad;
    b.totals.forEach((total, i) => {
      const size = width * (b.pool ? total / b.pool : 1 / b.options.length);
      ctx.fillStyle = i % 2 ? sub : accent;
      ctx.fillRect(x, y, Math.max(0, size - 1), 3);
      x += size;
    });
  }
  ctx.restore();
}
