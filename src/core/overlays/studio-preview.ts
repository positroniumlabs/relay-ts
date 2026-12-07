import { createCanvas, type Canvas, type Image, type SKRSContext2D } from '@napi-rs/canvas';
import type { Logger } from 'pino';
import { VERSION } from '../../version.js';
import type { Settings } from '../config/schema.js';
import {
  ChatOverlayEngine,
  overlayFontFamily,
  parseColor,
  type ChatEarningsCard,
  type ChatQueueInput,
} from './chat-engine.js';
import type { ChatMessage } from './chat-service.js';
import { formatClockText, isBroadcastCanvasMode, rgba } from './canvas-utils.js';
import { drawCrtOverlay } from './crt-renderer.js';
import { formatVersionOverlayText, type OverlayPosition } from './drawtext.js';
import { drawGiftAlertCard } from './gift-alert-renderer.js';
import {
  computeAspectVideoRect,
  MultiLayerRenderer,
  type LayerChatMetrics,
  type LayerEarningsMetrics,
  type LayerLastGiftInfo,
  type LayerMediaPlaybackInfo,
  type LayerStreamTelemetry,
  type PinnedMediaItem,
} from './layer-renderer.js';
import type { PauseSituation } from './pause-screen.js';
import type { StreamState } from '../events.js';

export type PreviewAspect = '9:16' | '16:9' | '1:1';

export interface StudioPreviewOptions {
  settings: Settings;
  overlays: Settings['overlays'];
  logger: Logger;
  sample?: boolean;
  earningsText?: string;
  earningsCard?: ChatEarningsCard | null;
  earnings?: LayerEarningsMetrics | null;
  chat?: LayerChatMetrics | null;
  lastGift?: LayerLastGiftInfo | null;
  chatMessages?: ChatMessage[];
  queue?: ChatQueueInput | null;
  viewers?: number | null;
  music?: { name: string; paused: boolean } | null;
  soundboardSfx?: string | null;
  mediaInfo?: LayerMediaPlaybackInfo | null;
  telemetry?: LayerStreamTelemetry | null;
  streamer?: { name: string; tiktok: string; status: string } | null;
  title?: string;
  streamState?: StreamState;
  pauseSituation?: PauseSituation | null;
  mediaPlaying?: boolean;
  sessionStartedAtMs?: number | null;
  logoImage?: Image;
  maxDimension?: number;
  videoAspect?: PreviewAspect;
  mediaImages?: Map<string, Canvas | Image>;
  pinnedMedia?: PinnedMediaItem[];
}

/** Splits overlay text into rendered lines, ignoring trailing blank lines. */
export function splitTextLines(text: string): string[] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  while (lines.length > 1 && lines[lines.length - 1]?.trim() === '') lines.pop();
  return lines.length > 0 ? lines : [''];
}

export function drawBoxedText(
  ctx: SKRSContext2D,
  text: string,
  target: OverlayPosition,
  opts: {
    width: number;
    height: number;
    fontSize: number;
    fontColor: string;
    boxColor: string;
    showBox: boolean;
    margin: number;
    alignTop: boolean;
    offsetX?: number;
    offsetY?: number;
  },
): void {
  ctx.font = `700 ${opts.fontSize}px ${overlayFontFamily()}`;
  ctx.textBaseline = 'top';
  const lines = splitTextLines(text);
  const availableWidth = Math.max(1, opts.width - opts.margin * 2);
  const lineHeight = Math.round(opts.fontSize * 1.3);
  const lineWidths = lines.map((line) => Math.min(availableWidth, ctx.measureText(line).width));
  const blockWidth = Math.max(0, ...lineWidths);
  const blockHeight = lineHeight * lines.length;
  const x =
    (target.endsWith('left')
      ? opts.margin
      : Math.max(opts.margin, opts.width - blockWidth - opts.margin)) + (opts.offsetX ?? 0);
  const y =
    (opts.alignTop
      ? opts.margin
      : Math.max(opts.margin, opts.height - blockHeight - opts.margin)) + (opts.offsetY ?? 0);
  if (opts.showBox) {
    const box = parseColor(opts.boxColor, { r: 0, g: 0, b: 0, a: 0.45 });
    ctx.fillStyle = `rgba(${box.r},${box.g},${box.b},${box.a})`;
    ctx.fillRect(x - 8, y - 6, blockWidth + 16, blockHeight + 8);
  }
  const fontRgba = parseColor(opts.fontColor, { r: 255, g: 255, b: 255, a: 1 });
  ctx.fillStyle = rgba(fontRgba);
  lines.forEach((line, index) => {
    const lineX = target.endsWith('left') ? x : x + (blockWidth - (lineWidths[index] ?? 0));
    ctx.fillText(line, lineX, y + index * lineHeight, availableWidth);
  });
}

function drawBackground(
  ctx: SKRSContext2D,
  width: number,
  height: number,
): void {
  const gradient = ctx.createLinearGradient(0, 0, width, height);
  gradient.addColorStop(0, '#101722');
  gradient.addColorStop(0.55, '#0b1018');
  gradient.addColorStop(1, '#151d2a');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, width, height);
  ctx.strokeStyle = 'rgba(255,255,255,0.035)';
  ctx.lineWidth = 1;
  const step = Math.max(48, Math.round(width / 12));
  for (let x = step; x < width; x += step) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, height);
    ctx.stroke();
  }
  for (let y = step; y < height; y += step) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(width, y);
    ctx.stroke();
  }
  ctx.fillStyle = 'rgba(255,255,255,0.035)';
  ctx.font = `700 18px ${overlayFontFamily()}`;
  ctx.textAlign = 'center';
  ctx.fillText('STREAM PREVIEW', width / 2, height / 2 - 10);
  ctx.font = `12px ${overlayFontFamily()}`;
  ctx.fillText(`${width} × ${height}`, width / 2, height / 2 + 16);
  ctx.textAlign = 'left';
}

function drawVideoArea(
  ctx: SKRSContext2D,
  width: number,
  height: number,
  layout: Settings['video']['layout'],
  aspect: PreviewAspect,
): void {
  const { x, y, w: videoWidth, h: videoHeight } = computeAspectVideoRect(width, height, layout, aspect);

  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, width, height);
  ctx.clip();
  ctx.fillStyle = '#080d13';
  ctx.fillRect(x, y, videoWidth, videoHeight);
  ctx.strokeStyle = 'rgba(255,255,255,0.24)';
  ctx.lineWidth = Math.max(1, Math.round(width / 640));
  ctx.strokeRect(x + 0.5, y + 0.5, videoWidth - 1, videoHeight - 1);

  const labelSize = Math.max(12, Math.round(width * 0.016));
  ctx.textAlign = 'center';
  ctx.fillStyle = 'rgba(255,255,255,0.52)';
  ctx.font = `700 ${labelSize}px ${overlayFontFamily()}`;
  const labelX = Math.min(width - 16, Math.max(16, x + videoWidth / 2));
  const labelY = Math.min(height - 16, Math.max(16, y + videoHeight / 2));
  ctx.fillText('TIKTOK LIVE', labelX, labelY);
  ctx.font = `${Math.max(10, Math.round(labelSize * 0.7))}px ${overlayFontFamily()}`;
  ctx.fillText(
    `${aspect}${layout.enabled ? ` · ${layout.scale} %` : ''}`,
    labelX,
    labelY + labelSize,
  );
  ctx.restore();
  ctx.textAlign = 'left';
}

export function renderStudioPreview(options: StudioPreviewOptions): Buffer {
  const { settings, overlays, logger, sample = true } = options;
  const [width, height] = settings.video.resolution.split('x').map(Number) as [number, number];
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  drawBackground(ctx, width, height);
  drawVideoArea(ctx, width, height, settings.video.layout, options.videoAspect ?? '9:16');
  if (overlays.crt?.enabled) {
    drawCrtOverlay(ctx, width, height, overlays.crt, { previewTint: true });
  }

  const unifiedCanvas = isBroadcastCanvasMode(settings);
  const clock = overlays.clock;
  if (!unifiedCanvas && clock.enabled) {
    drawBoxedText(ctx, formatClockText(clock.format), clock.position, {
      width,
      height,
      fontSize: clock.font_size,
      fontColor: clock.font_color,
      boxColor: clock.box_color,
      showBox: clock.show_box,
      margin: clock.margin,
      alignTop: clock.position.startsWith('top'),
      offsetX: clock.offset_x,
      offsetY: clock.offset_y,
    });
  }

  const text = overlays.text;
  if (!unifiedCanvas && text.enabled && text.text.trim()) {
    drawBoxedText(ctx, text.marquee ? `${text.text}     ${text.text}` : text.text, text.position, {
      width,
      height,
      fontSize: text.font_size,
      fontColor: text.font_color,
      boxColor: text.box_color,
      showBox: text.show_box,
      margin: text.margin,
      alignTop: text.position.startsWith('top'),
      offsetX: text.offset_x,
      offsetY: text.offset_y,
    });
  }

  const chat = overlays.chat;
  if (chat.enabled) {
    const engine = new ChatOverlayEngine({ settings, overlays, logger });
    if (options.chatMessages && options.chatMessages.length > 0) {
      engine.setMessages(options.chatMessages);
    }
    if (options.earningsCard !== undefined) {
      engine.setEarningsCard(options.earningsCard);
    }
    if (options.earningsText) {
      engine.setEarningsText(options.earningsText);
    }
    if (options.queue !== undefined) {
      engine.setQueue(options.queue);
    }
    if (options.viewers !== undefined) {
      engine.setViewers(options.viewers);
    }
    if (options.music !== undefined) {
      engine.setMusic(options.music);
    }
    const panel = engine.panel;
    ctx.drawImage(engine.previewCanvas(sample), panel.x, panel.y);
    engine.stop();
  }

  const logo = overlays.logo;
  if (logo?.enabled && options.logoImage) {
    const logoWidth = Math.max(32, Math.min(logo.width, width));
    const ratio =
      options.logoImage.width > 0 && options.logoImage.height > 0
        ? options.logoImage.height / options.logoImage.width
        : 1;
    const logoHeight = Math.max(1, Math.round(logoWidth * ratio));
    const margin = Math.max(0, logo.margin);
    const x = logo.position.endsWith('right') ? width - logoWidth - margin : margin;
    const y = logo.position.startsWith('top') ? margin : height - logoHeight - margin;
    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(1, logo.opacity));
    ctx.drawImage(
      options.logoImage,
      x + logo.offset_x,
      y + logo.offset_y,
      logoWidth,
      logoHeight,
    );
    ctx.restore();
  }

  if (!unifiedCanvas && settings.earnings.overlay_enabled && options.earningsText) {
    drawBoxedText(
      ctx,
      options.earningsText,
      settings.earnings.overlay_position,
      {
        width,
        height,
        fontSize: settings.earnings.overlay_font_size,
        fontColor: settings.earnings.overlay_font_color,
        boxColor: settings.earnings.overlay_box_color,
        showBox: settings.earnings.overlay_show_box,
        margin: settings.earnings.overlay_margin,
        alignTop: settings.earnings.overlay_position.startsWith('top'),
        offsetX: settings.earnings.overlay_offset_x,
        offsetY: settings.earnings.overlay_offset_y,
      },
    );
  }

  const version = overlays.version;
  if (!unifiedCanvas && version?.enabled) {
    drawBoxedText(
      ctx,
      formatVersionOverlayText(version, VERSION),
      version.position,
      {
        width,
        height,
        fontSize: version.font_size,
        fontColor: version.font_color,
        boxColor: version.box_color,
        showBox: version.show_box,
        margin: version.margin,
        alignTop: version.position.startsWith('top'),
        offsetX: version.offset_x,
        offsetY: version.offset_y,
      },
    );
  }

  const hasUnifiedMediaLayer = Boolean(
    overlays.layers?.some((layer) => layer.kind === 'media' && !layer.media_id),
  );
  if (!hasUnifiedMediaLayer && options.pinnedMedia && options.pinnedMedia.length > 0) {
    const orderedPinned = [...options.pinnedMedia].sort((a, b) => a.zIndex - b.zIndex);
    for (const item of orderedPinned) {
      const img = options.mediaImages?.get(item.id);
      if (!img) continue;
      const aspect = item.width > 0 ? item.height / item.width : 1;
      const drawW = Math.max(24, Math.round(item.renderWidth));
      const drawH =
        img.width > 0 && img.height > 0
          ? Math.max(24, Math.round(drawW * (img.height / img.width)))
          : Math.max(24, Math.round(drawW * aspect));
      const drawX = Math.round((width * item.xPct) / 100 - drawW / 2);
      const drawY = Math.round((height * item.yPct) / 100 - drawH / 2);
      ctx.save();
      ctx.globalAlpha = Math.max(0, Math.min(1, item.opacity));
      ctx.drawImage(img, drawX, drawY, drawW, drawH);
      ctx.restore();
    }
  }

  if (overlays.layers && overlays.layers.length > 0) {
    const previewAspect = options.videoAspect ?? '9:16';
    new MultiLayerRenderer().render(ctx, overlays.layers, {
      width,
      height,
      nowMs: Date.now(),
      sample,
      forceVisibleInStudio: true,
      streamState: options.streamState,
      pauseSituation: options.pauseSituation,
      mediaPlaying: options.mediaPlaying,
      sessionStartedAtMs: options.sessionStartedAtMs,
      streamer: options.streamer,
      title: options.title,
      viewers: options.viewers,
      earningsCard: options.earningsCard,
      earnings: options.earnings,
      chat: options.chat,
      lastGift: options.lastGift,
      queue: options.queue,
      music: options.music,
      soundboardSfx: options.soundboardSfx,
      mediaInfo: options.mediaInfo,
      telemetry: options.telemetry,
      videoRect: computeAspectVideoRect(width, height, settings.video.layout, previewAspect),
      videoLayout: settings.video.layout,
      videoAspect: previewAspect,
      mediaImages: options.mediaImages,
      pinnedMedia: options.pinnedMedia,
    });
  }

  if (overlays.gift_alerts?.enabled && sample) {
    const now = Date.now();
    drawGiftAlertCard(ctx, {
      width,
      height,
      config: overlays.gift_alerts,
      nowMs: now,
      sample: true,
      active: {
        startedAtMs: now - 500,
        endsAtMs: now + overlays.gift_alerts.duration_ms,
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
      },
    });
  }

  const maxDimension = options.maxDimension ?? 720;
  const scale = Math.min(1, maxDimension / Math.max(width, height));
  if (scale < 1) {
    const scaled = createCanvas(Math.round(width * scale), Math.round(height * scale));
    const target = scaled.getContext('2d');
    target.drawImage(canvas, 0, 0, scaled.width, scaled.height);
    return scaled.toBuffer('image/png');
  }
  return canvas.toBuffer('image/png');
}
