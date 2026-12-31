import { createCanvas, type Canvas, type Image, type SKRSContext2D } from '@napi-rs/canvas';
import type { OverlayLayer } from '../config/schema.js';
import type { ChatbotToastInput } from '../chatbot/types.js';

const SAMPLE_CHATBOT_MESSAGES: readonly ChatbotToastInput[] = [
  {
    id: 'sample-1',
    command: 'gamble',
    triggeredBy: 'MaxLive',
    text: '@MaxLive [🎲 74] Gewonnen! +100 Coins (Stand: 320)',
    durationMs: 6000,
    priority: 'game',
  },
  {
    id: 'sample-2',
    command: 'slots',
    triggeredBy: 'Anna',
    text: '@Anna [💎|💎|💎] JACKPOT! +90 Coins (Stand: 540)',
    durationMs: 6000,
    priority: 'game',
  },
  {
    id: 'sample-3',
    command: 'heist_result',
    triggeredBy: 'heist',
    text: 'Heist vorbei (2/3 geschafft): MaxLive +100, Anna +100 Coins!',
    durationMs: 6000,
    priority: 'heist_result',
  },
];

export function drawChatbotLayer(
  ctx: SKRSContext2D,
  w: number,
  h: number,
  layer: OverlayLayer,
  messages: readonly ChatbotToastInput[],
  headerOverride: string,
): void {
  drawLayerBackground(ctx, w, h, layer);
  const pad = Math.max(6, Math.min(layer.style.padding, w / 8));
  const contentW = w - pad * 2;
  const fontSize = Math.max(11, layer.style.font_size);
  const labelSize = Math.max(10, layer.style.subtext_size);
  const lineHeight = Math.ceil(fontSize * 1.35);
  const headerH = Math.min(h, Math.ceil(labelSize + pad * 1.5));
  const accent = parseColor(layer.style.accent_color);
  const accentColor = rgba(accent);
  const mutedColor = rgba(parseColor(layer.style.subtext_color));
  const textColor = rgba(parseColor(layer.style.text_color));
  const title = headerOverride.trim() || 'Chatbot';

  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, w, h);
  ctx.clip();
  ctx.fillStyle = rgba({ ...accent, a: 0.15 });
  ctx.fillRect(0, 0, w, headerH);
  ctx.fillStyle = rgba({ ...accent, a: 0.45 });
  ctx.fillRect(0, headerH - 1, w, 1);
  ctx.fillStyle = messages.length > 0 ? accentColor : mutedColor;
  ctx.beginPath();
  ctx.arc(pad + 3, headerH / 2, 3, 0, Math.PI * 2);
  ctx.fill();
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.font = `700 ${labelSize}px ${overlayFontFamily()}`;
  ctx.fillStyle = textColor;
  ctx.fillText(title, pad + 14, headerH / 2, Math.max(1, contentW - 14));

  if (messages.length === 0 && h - headerH >= lineHeight + pad) {
    ctx.fillStyle = mutedColor;
    ctx.font = `500 ${fontSize}px ${overlayFontFamily()}`;
    ctx.fillText('Warte auf Chatbefehle …', pad, headerH + (h - headerH) / 2, contentW);
  }

  ctx.textBaseline = 'top';
  const gap = Math.max(4, Math.round(pad / 2));
  let y = headerH + gap;
  for (const entry of messages.slice(-layer.chat_max_lines).reverse()) {
    const rowInset = gap + 3;
    const labelH = labelSize + gap;
    const availableLines = Math.floor((h - y - gap * 3 - labelH) / lineHeight);
    if (availableLines < 1) break;
    const messageW = Math.max(1, contentW - rowInset * 2);
    ctx.font = `500 ${fontSize}px ${overlayFontFamily()}`;
    const lines = wrapText(ctx, entry.text, messageW, Math.min(entry.live ? 6 : 3, availableLines));
    const progress = entry.live?.progress;
    const rowHeight = labelH + lines.length * lineHeight + gap * 2;
    ctx.fillStyle = rgba({ ...accent, a: 0.09 });
    ctx.fillRect(pad, y, contentW, rowHeight);
    ctx.fillStyle = accentColor;
    ctx.fillRect(pad, y, 2, rowHeight);
    ctx.font = `700 ${labelSize}px ${overlayFontFamily()}`;
    ctx.fillText(
      entry.command.replace(/_/g, ' ').toUpperCase(),
      pad + rowInset,
      y + gap,
      messageW,
    );
    ctx.font = `500 ${fontSize}px ${overlayFontFamily()}`;
    ctx.fillStyle = textColor;
    lines.forEach((line, index) => {
      ctx.fillText(line, pad + rowInset, y + gap + labelH + index * lineHeight, messageW);
    });
    if (progress !== undefined) {
      ctx.fillStyle = rgba({ ...accent, a: 0.35 });
      ctx.fillRect(pad, y + rowHeight - 3, contentW, 3);
      ctx.fillStyle = accentColor;
      ctx.fillRect(pad, y + rowHeight - 3, contentW * progress, 3);
    }
    y += rowHeight + gap;
  }
  ctx.restore();
}
import { computeChatStatsLabel } from './chat-engine.js';
import { createSampleGiftAlert } from './gift-alert-renderer.js';
import type { VideoRect } from './layer-bounds.js';
import { computeVideoLayerRect } from './video-layer.js';
import {
  overlayFontFamily,
  parseColor,
  registerFonts,
  rgba,
  roundedRect,
  wrapText,
} from './canvas-utils.js';
import {
  formatNumberDe,
  isLayerVisible,
  resolveCountdownText,
  resolveGoalMetrics,
  resolveLayerTemplates,
  type LayerMediaFrame,
  type LayerRenderContext,
  type LayerRenderStats,
} from './layer-templates.js';
import {
  drawAutoLiveHud,
  drawLongBets, resolveLongBets,
  drawChatbotLeaderboardLayer,
  drawChatLayer,
  drawEarningsHud,
  drawGiftAlertLayer,
  drawMatchHud,
  drawMusicHud,
  drawQueueHud,
  drawShutdownCountdownHud,
  drawStatusHud,
  resolveAutoLiveHudData,
  resolveChatbotLeaderboardData,
  resolveChatMessagesForLayer,
  resolveEarningsHudData,
  resolveMatchHudData,
  resolveMusicHudData,
  resolveQueueHudData,
  resolveShutdownCountdownHudData,
  resolveStatusHudData,
} from './layer-hud-renderers.js';
import {
  drawSilvesterCountdownHud,
  resolveSilvesterCountdownData,
  SilvesterEffectEngine,
  type SilvesterBurstEvent,
} from './silvester-renderer.js';

export * from './layer-templates.js';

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
    const dir = style.bg_gradient_direction ?? 'diagonal';
    const gradient =
      dir === 'horizontal'
        ? ctx.createLinearGradient(0, 0, w, 0)
        : dir === 'vertical'
          ? ctx.createLinearGradient(0, 0, 0, h)
          : ctx.createLinearGradient(0, 0, w, h);
    gradient.addColorStop(0, rgba(bg));
    gradient.addColorStop(1, rgba(gradEnd));
    ctx.fillStyle = gradient;
    ctx.fill();
  } else if (bg.a > 0) {
    ctx.fillStyle = rgba(bg);
    ctx.fill();
  }

  const accentBar = style.accent_bar ?? 'none';
  if (accentBar !== 'none') {
    const barW = Math.min(Math.max(1, style.accent_bar_width ?? 5), Math.floor(Math.min(w, h) / 2));
    const accent = parseColor(style.accent_color, { r: 59, g: 130, b: 246, a: 1 });
    if (accent.a > 0) {
      ctx.save();
      roundedRect(ctx, 0, 0, w, h, radius);
      ctx.clip();
      ctx.shadowColor = 'transparent';
      ctx.shadowBlur = 0;
      ctx.fillStyle = rgba(accent);
      if (accentBar === 'left') ctx.fillRect(0, 0, barW, h);
      else if (accentBar === 'right') ctx.fillRect(w - barW, 0, barW, h);
      else if (accentBar === 'top') ctx.fillRect(0, 0, w, barW);
      else if (accentBar === 'bottom') ctx.fillRect(0, h - barW, w, barW);
      ctx.restore();
    }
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
  const accentBar = style.accent_bar ?? 'none';
  const barExtra = accentBar !== 'none' ? Math.max(2, (style.accent_bar_width ?? 5) + 4) : 0;
  const leftPad = pad + (accentBar === 'left' ? barExtra : 0);
  const rightPad = pad + (accentBar === 'right' ? barExtra : 0);
  const topPad = pad + (accentBar === 'top' ? barExtra : 0);
  const bottomPad = pad + (accentBar === 'bottom' ? barExtra : 0);
  const innerW = Math.max(16, w - leftPad - rightPad);
  const weight = style.font_weight === 'bold' ? '700' : '400';
  const mainColor = rgba(parseColor(style.text_color, { r: 255, g: 255, b: 255, a: 1 }));
  const subColor = rgba(parseColor(style.subtext_color, { r: 226, g: 232, b: 240, a: 0.78 }));
  const lineGap = Math.max(0, style.line_gap ?? 4);

  ctx.save();
  roundedRect(ctx, 0, 0, w, h, style.border_radius);
  ctx.clip();

  if (style.text_shadow) {
    ctx.shadowColor = 'rgba(0, 0, 0, 0.85)';
    ctx.shadowBlur = 5;
    ctx.shadowOffsetY = 1;
  }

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
    (mainLines.length > 0 && subLines.length > 0 ? lineGap : 0) +
    subLines.length * subLineHeight;

  const vAlign = style.vertical_align ?? 'middle';
  let cursorY =
    vAlign === 'top'
      ? topPad
      : vAlign === 'bottom'
        ? Math.max(topPad, h - bottomPad - totalTextHeight)
        : Math.max(topPad, Math.round(topPad + (h - topPad - bottomPad - totalTextHeight) / 2));
  const align = style.align;
  const anchorX =
    align === 'center'
      ? Math.round(leftPad + innerW / 2)
      : align === 'right'
        ? w - rightPad
        : leftPad;
  ctx.textAlign = align;
  ctx.textBaseline = 'top';

  if (mainLines.length > 0) {
    ctx.font = `${weight} ${style.font_size}px ${overlayFontFamily()}`;
    ctx.fillStyle = mainColor;
    for (const line of mainLines) {
      if (cursorY + mainLineHeight > h - bottomPad / 2) break;
      ctx.fillText(line, anchorX, cursorY, innerW);
      cursorY += mainLineHeight;
    }
  }

  if (subLines.length > 0) {
    if (mainLines.length > 0) cursorY += lineGap;
    ctx.font = `400 ${style.subtext_size}px ${overlayFontFamily()}`;
    ctx.fillStyle = subColor;
    for (const line of subLines) {
      if (cursorY + subLineHeight > h - bottomPad / 2) break;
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

export function activeVideoRectForContext(
  ctx: LayerRenderContext,
  allLayers?: readonly OverlayLayer[],
): VideoRect {
  const defaultAspect = ctx.videoAspect ?? (ctx.width >= ctx.height ? '9:16' : `${ctx.width}:${ctx.height}`);
  if (ctx.videoRect) return ctx.videoRect;
  const primaryVideo = allLayers?.find(
    (item) => item.enabled && item.kind === 'video' && (item.video_source ?? 'primary') === 'primary',
  );
  if (primaryVideo) {
    return computeVideoLayerRect(ctx.width, ctx.height, primaryVideo, defaultAspect);
  }
  return computeAspectVideoRect(ctx.width, ctx.height, ctx.videoLayout, defaultAspect);
}

export function resolveLayerBounds(
  layer: OverlayLayer,
  ctx: LayerRenderContext,
  allLayers?: readonly OverlayLayer[],
): VideoRect {
  if (layer.kind === 'video_frame' && layer.frame_follow_video !== false) {
    const base = activeVideoRectForContext(ctx, allLayers);
    const pad = layer.frame_padding ?? 0;
    const left = Math.max(0, Math.round(base.x - pad));
    const top = Math.max(0, Math.round(base.y - pad));
    const right = Math.min(ctx.width, Math.round(base.x + base.w + pad));
    const bottom = Math.min(ctx.height, Math.round(base.y + base.h + pad));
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

function drawVideoPlaceholder(
  ctx: SKRSContext2D,
  w: number,
  h: number,
  layer: OverlayLayer,
  sourceAspect: string,
  pipLabel?: string,
): void {
  const { style } = layer;
  const radius = Math.max(0, Math.min(style.border_radius, Math.min(w, h) / 2));
  const bw = Math.max(0, style.border_width || 0);
  const fit = layer.video_fit ?? 'contain';

  ctx.save();
  if (style.glow_color.trim()) {
    const glow = parseColor(style.glow_color, { r: 59, g: 130, b: 246, a: 0.6 });
    ctx.shadowColor = rgba(glow);
    ctx.shadowBlur = 18;
  }
  roundedRect(ctx, 0, 0, w, h, radius);
  ctx.fillStyle = '#080d13';
  ctx.fill();
  ctx.restore();

  // Inner aspect guide when fit === 'contain'
  let innerX = 0;
  let innerY = 0;
  let innerW = w;
  let innerH = h;
  if (fit === 'contain' && layer.video_aspect_lock !== false) {
    const [aw, ah] = sourceAspect.split(':').map(Number);
    const ratio = aw && ah && Number.isFinite(aw) && Number.isFinite(ah) && ah > 0 ? aw / ah : w / h;
    if (w / h > ratio) {
      innerH = h;
      innerW = Math.round(h * ratio);
    } else {
      innerW = w;
      innerH = Math.round(w / ratio);
    }
    innerX = Math.round((w - innerW) / 2);
    innerY = Math.round((h - innerH) / 2);
  }

  ctx.save();
  roundedRect(ctx, 0, 0, w, h, radius);
  ctx.clip();
  ctx.fillStyle = 'rgba(15, 23, 42, 0.72)';
  ctx.fillRect(innerX, innerY, innerW, innerH);
  ctx.strokeStyle = 'rgba(255,255,255,0.22)';
  ctx.lineWidth = Math.max(1, Math.round(w / 640));
  ctx.strokeRect(innerX + 0.5, innerY + 0.5, Math.max(1, innerW - 1), Math.max(1, innerH - 1));

  const labelSize = Math.max(12, Math.min(28, Math.round(Math.min(w, h) * 0.04)));
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = 'rgba(255,255,255,0.6)';
  ctx.font = `700 ${labelSize}px ${overlayFontFamily()}`;
  const title =
    layer.video_source === 'pip'
      ? pipLabel
        ? `PiP · ${pipLabel}`
        : 'PiP-VIDEO (LEER)'
      : 'TIKTOK LIVE';
  ctx.fillText(title, innerX + innerW / 2, innerY + innerH / 2 - labelSize * 0.45);
  ctx.font = `${Math.max(10, Math.round(labelSize * 0.7))}px ${overlayFontFamily()}`;
  ctx.fillStyle = 'rgba(226,232,240,0.48)';
  ctx.fillText(`${sourceAspect} · ${fit}`, innerX + innerW / 2, innerY + innerH / 2 + labelSize * 0.55);
  ctx.restore();

  if (bw > 0) {
    const border = parseColor(style.border_color, { r: 59, g: 130, b: 246, a: 0.85 });
    if (border.a > 0) {
      ctx.save();
      const inset = bw / 2;
      roundedRect(ctx, inset, inset, Math.max(1, w - bw), Math.max(1, h - bw), Math.max(0, radius - inset));
      ctx.strokeStyle = rgba(border);
      ctx.lineWidth = bw;
      ctx.stroke();
      ctx.restore();
    }
  }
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

/**
 * Renders and caches user-defined vector/widget overlay layers (#105).
 * Designed for zero-browser CPU/RAM footprint via per-layer offscreen bitmap caching.
 */
export class MultiLayerRenderer {
  private readonly cache = new Map<string, { key: string; canvas: Canvas }>();
  private readonly glowCache = new Map<string, { baseKey: string; buckets: Map<number, Canvas> }>();
  private readonly enterStartedAt = new Map<string, number>();
  private readonly prevVisible = new Set<string>();
  private readonly silvesterEngines = new Map<string, SilvesterEffectEngine>();
  private readonly midnightBurstsFired = new Set<string>();
  private readonly autoMidnightBursts: SilvesterBurstEvent[] = [];

  constructor() {
    registerFonts();
  }

  hasTimeSensitiveLayer(layers: OverlayLayer[], ctx: LayerRenderContext): boolean {
    for (const layer of layers) {
      if (
        layer.enabled &&
        (layer.visible_when === 'recording' ||
          layer.visible_when === 'auto_live_enabled' ||
          layer.visible_when === 'shutdown_countdown_active' ||
          layer.visible_when === 'in_match')
      ) {
        return true;
      }
      if (!isLayerVisible(layer, ctx)) continue;
      if (
        layer.kind === 'countdown' ||
        layer.kind === 'silvester_countdown' ||
        layer.kind === 'chatbot_longbets' ||
        layer.kind === 'shutdown_countdown' ||
        layer.kind === 'status_hud' ||
        layer.kind === 'autolive_hud' ||
        layer.kind === 'match_hud'
      ) {
        return true;
      }
      if (
        /\{\{\s*(time|time_short|date|countdown|new_year_countdown|new_year_year|shutdown_countdown|shutdown_target|shutdown_label|uptime|media_remaining|fps|bitrate|source_bitrate|delay_seconds|chat_rate|recording_status|auto_live|auto_live_mode|assist_active|auto_live_timer|scene|playlist|playlist_pos|reconnects|multiview_layout|slot_[1-4]_(?:name|status)|match_(?:status|self_score|opponent|opponent_score|remaining|bet_cutoff|diff))\s*\}\}/i.test(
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
      if (layer.kind === 'ticker' || layer.kind === 'silvester_effects') return true;
      if (layer.kind === 'silvester_countdown') {
        const cd = resolveSilvesterCountdownData(layer, ctx, '', '');
        if (cd.phase === 'final_ten' || cd.phase === 'celebration') return true;
      }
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
    for (const engine of this.silvesterEngines.values()) engine.clear();
    this.silvesterEngines.clear();
    this.midnightBurstsFired.clear();
    this.autoMidnightBursts.length = 0;
  }

  render(
    targetCtx: SKRSContext2D,
    layers: OverlayLayer[],
    ctx: LayerRenderContext,
    options?: {
      zFilter?: (layer: OverlayLayer) => boolean;
      renderVideoPlaceholder?: boolean;
    },
  ): LayerRenderStats {
    const activeIds = new Set<string>();
    const ordered = [...layers].sort((a, b) => a.z_index - b.z_index);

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

      if (layer.kind === 'video' && !options?.renderVideoPlaceholder) {
        continue;
      }
      if (options?.zFilter && !options.zFilter(layer)) {
        continue;
      }
      activeLayers += 1;

      if (!this.prevVisible.has(layer.id)) {
        this.prevVisible.add(layer.id);
        if (layer.animation.enter !== 'none' && layer.animation.enter_ms > 0 && !ctx.forceVisibleInStudio) {
          this.enterStartedAt.set(layer.id, ctx.nowMs);
        }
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
      const autoLiveHudData =
        layer.kind === 'autolive_hud' ? resolveAutoLiveHudData(layer, ctx, mainText, subText) : null;
      const shutdownCountdownData =
        layer.kind === 'shutdown_countdown'
          ? resolveShutdownCountdownHudData(layer, ctx, mainText, subText)
          : null;
      const silvesterCountdownData =
        layer.kind === 'silvester_countdown'
          ? resolveSilvesterCountdownData(layer, ctx, mainText, subText)
          : null;
      if (
        silvesterCountdownData &&
        silvesterCountdownData.phase === 'celebration' &&
        !ctx.forceVisibleInStudio
      ) {
        const burstKey = `${layer.id}:${silvesterCountdownData.targetMs}`;
        if (!this.midnightBurstsFired.has(burstKey)) {
          this.midnightBurstsFired.add(burstKey);
          this.autoMidnightBursts.push({
            id: `midnight-${burstKey}`,
            kind: 'mega_salvo',
            label: `🎆 FROHES NEUES JAHR ${silvesterCountdownData.targetYear}! 🥂`,
            count: 8,
            triggeredAtMs: ctx.nowMs,
          });
          if (this.autoMidnightBursts.length > 8) this.autoMidnightBursts.shift();
        }
      }
      const earningsHudData =
        layer.kind === 'earnings_hud' ? resolveEarningsHudData(layer, ctx) : null;
      const matchHudData =
        layer.kind === 'match_hud' ? resolveMatchHudData(layer, ctx) : null;
      const musicHudLabel = layer.kind === 'music_hud' ? resolveMusicHudData(ctx) : null;
      const queueHudData =
        layer.kind === 'queue_hud' ? resolveQueueHudData(layer, ctx) : null;
      const bets = layer.kind === 'chatbot_longbets' ? resolveLongBets(ctx) : null;
      const leaderboardHudData =
        layer.kind === 'chatbot_leaderboard'
          ? resolveChatbotLeaderboardData(layer, ctx, mainText, subText)
          : null;
      const chatMessages = layer.kind === 'chat' ? resolveChatMessagesForLayer(layer, ctx) : [];
      const chatbotMessages =
        layer.kind === 'chatbot'
          ? (ctx.chatbotMessages && ctx.chatbotMessages.length > 0
              ? ctx.chatbotMessages
              : ctx.forceVisibleInStudio && ctx.sample
                ? SAMPLE_CHATBOT_MESSAGES
                : [])
          : [];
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
          : layer.kind === 'chatbot'
            ? `chatbot:${layer.chat_max_lines}:${layer.text}:${chatbotMessages.map((m) => `${m.id}:${m.command}:${m.text}:${m.live?.progress ?? ''}`).join('|')}`
            : '';
      const giftKey =
        layer.kind === 'gift_alerts' && activeGiftForLayer
          ? `${activeGiftForLayer.event.id}:${activeGiftForLayer.event.count}:${activeGiftForLayer.event.coins}:${layer.gift_show_icon}:${layer.text}`
          : '';
      const hudKey =
        statusData?.key ??
        autoLiveHudData?.key ??
        shutdownCountdownData?.key ??
        silvesterCountdownData?.key ??
        matchHudData?.key ??
        earningsHudData?.key ??
        musicHudLabel ??
        bets?.key ??
        leaderboardHudData?.key ??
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
        if (layer.animation.loop === 'pulse') {
          const quantizedWave = Math.round(wave * 12) / 12;
          loopAlpha = 0.78 + quantizedWave * 0.22;
        }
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
        layer.kind === 'silvester_effects' ||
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
            layer.video_source,
            layer.video_fit,
            layer.video_crop,
            layer.video_aspect_lock,
            layer.avoid_video,
            layer.wow_media_variant,
            layer.wow_flip_x,
            layer.wow_show_portrait,
            layer.wow_show_extra,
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
            layer.leaderboard_max_entries,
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
        } else if (layer.kind === 'video') {
          const defaultAspect = ctx.videoAspect ?? (ctx.width >= ctx.height ? '9:16' : `${ctx.width}:${ctx.height}`);
          drawVideoPlaceholder(lctx, w, h, layer, defaultAspect, ctx.multiview?.slots?.[1]?.label);
        } else if (layer.kind === 'chat') {
          drawChatLayer(lctx, w, h, layer, chatMessages, chatStatsLabel);
        } else if (layer.kind === 'chatbot') {
          drawChatbotLayer(lctx, w, h, layer, chatbotMessages, mainText);
        } else if (layer.kind === 'gift_alerts' && activeGiftForLayer) {
          drawGiftAlertLayer(lctx, w, h, layer, ctx, activeGiftForLayer);
        } else if (layer.kind === 'silvester_effects') {
          let fxEngine = this.silvesterEngines.get(layer.id);
          if (!fxEngine) {
            fxEngine = new SilvesterEffectEngine();
            this.silvesterEngines.set(layer.id, fxEngine);
          }
          if (ctx.forceVisibleInStudio) {
            fxEngine.drawStudioPreview(lctx, w, h, layer.silvester_effect ?? 'fireworks');
          } else {
            const combinedBursts =
              this.autoMidnightBursts.length > 0
                ? [...(ctx.silvesterBursts ?? []), ...this.autoMidnightBursts]
                : ctx.silvesterBursts;
            fxEngine.render(lctx, w, h, layer, ctx.nowMs, combinedBursts);
          }
        } else {
          const bgLayer =
            autoLiveHudData && autoLiveHudData.outerBorderColor !== layer.style.border_color
              ? {
                  ...layer,
                  style: { ...layer.style, border_color: autoLiveHudData.outerBorderColor },
                }
              : shutdownCountdownData?.urgent
                ? {
                    ...layer,
                    style: { ...layer.style, border_color: 'rgba(239, 68, 68, 0.72)' },
                  }
                : silvesterCountdownData?.phase === 'celebration' || silvesterCountdownData?.phase === 'final_ten'
                  ? {
                      ...layer,
                      style: {
                        ...layer.style,
                        border_color: 'rgba(250, 204, 21, 0.85)',
                        glow_color: layer.style.glow_color || '#f59e0b@0.45',
                      },
                    }
                  : layer;
          drawLayerBackground(lctx, w, h, bgLayer, glowBoost);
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
          } else if (layer.kind === 'autolive_hud' && autoLiveHudData) {
            drawAutoLiveHud(lctx, w, h, layer, autoLiveHudData);
          } else if (layer.kind === 'shutdown_countdown' && shutdownCountdownData) {
            drawShutdownCountdownHud(lctx, w, h, layer, shutdownCountdownData);
          } else if (layer.kind === 'silvester_countdown' && silvesterCountdownData) {
            drawSilvesterCountdownHud(lctx, w, h, layer, silvesterCountdownData, ctx.nowMs);
          } else if (layer.kind === 'earnings_hud' && earningsHudData) {
            drawEarningsHud(lctx, w, h, layer, earningsHudData);
          } else if (layer.kind === 'match_hud' && matchHudData) {
            drawMatchHud(lctx, w, h, layer, matchHudData);
          } else if (layer.kind === 'music_hud' && musicHudLabel !== null) {
            drawMusicHud(lctx, w, h, layer, musicHudLabel);
          } else if (layer.kind === 'queue_hud' && queueHudData) {
            drawQueueHud(lctx, w, h, layer, queueHudData);
          } else if (bets) {
            drawLongBets(lctx, w, h, layer, mainText, subText || ctx.chatbotCurrencyName || 'Punkte', bets);
          } else if (layer.kind === 'chatbot_leaderboard' && leaderboardHudData) {
            drawChatbotLeaderboardLayer(lctx, w, h, layer, leaderboardHudData);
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
    for (const key of this.silvesterEngines.keys()) {
      if (!activeIds.has(key)) {
        this.silvesterEngines.get(key)?.clear();
        this.silvesterEngines.delete(key);
      }
    }

    return { activeLayers, renderedLayers, cachedLayers };
  }
}
