import type { LongBet } from '../../shared/longbets.js';
import { createCanvas, type Canvas, type Image, type SKRSContext2D } from '@napi-rs/canvas';
import type { Logger } from 'pino';
import type { ChatbotLeaderboardEntry } from '../chatbot/types.js';
import type { Settings } from '../config/schema.js';
import {
  overlayFontFamily,
  parseColor,
  SAMPLE_MESSAGES,
  type ChatEarningsCard,
  type ChatQueueInput,
} from './chat-engine.js';
import type { ChatMessage } from './chat-service.js';
import { rgba } from './canvas-utils.js';
import type { OverlayPosition } from './drawtext.js';
import { createSampleGiftAlert } from './gift-alert-renderer.js';
import {
  MultiLayerRenderer,
  type LayerChatMetrics,
  type LayerEarningsMetrics,
  type LayerLastGiftInfo,
  type LayerMediaPlaybackInfo,
  type LayerSilvesterBarometer,
  type LayerStreamTelemetry,
} from './layer-renderer.js';
import { computeVideoLayerRect } from './video-layer.js';
import type { PauseSituation } from './pause-screen.js';
import type { ShutdownCountdownSnapshot } from '../supervisor/shutdown-countdown.js';
import type { MatchSnapshot } from '../earnings/match.js';
import type { MultiViewState } from '../multiview/schema.js';
import type { StreamState } from '../events.js';

export type PreviewAspect = '9:16' | '16:9' | '1:1';

export interface StudioPreviewOptions {
  settings: Settings;
  overlays: Settings['overlays'];
  logger?: Logger;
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
  shutdownCountdown?: ShutdownCountdownSnapshot | null;
  match?: MatchSnapshot | null;
  multiview?: MultiViewState | null;
  longBets?: readonly LongBet[];
  chatbotLeaderboard?: readonly ChatbotLeaderboardEntry[];
  silvesterBarometer?: LayerSilvesterBarometer | null;
  streamer?: { name: string; tiktok: string; status: string } | null;
  title?: string;
  streamState?: StreamState;
  pauseSituation?: PauseSituation | null;
  mediaPlaying?: boolean;
  sessionStartedAtMs?: number | null;
  maxDimension?: number;
  videoAspect?: PreviewAspect;
  mediaImages?: Map<string, Canvas | Image>;
  remoteImages?: Map<string, Canvas | Image>;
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

export function renderStudioPreview(options: StudioPreviewOptions): Buffer {
  const { settings, overlays, sample = true } = options;
  const [width, height] = settings.video.resolution.split('x').map(Number) as [number, number];
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  drawBackground(ctx, width, height);

  const layers = overlays.layers ?? [];
  if (layers.length > 0) {
    const previewAspect = options.videoAspect ?? '9:16';
    const primaryVideo = layers.find(
      (layer) => layer.enabled && layer.kind === 'video' && (layer.video_source ?? 'primary') === 'primary',
    );
    const videoRect = primaryVideo
      ? computeVideoLayerRect(width, height, primaryVideo, previewAspect)
      : { x: 0, y: 0, w: 0, h: 0 };

    new MultiLayerRenderer().render(
      ctx,
      layers,
      {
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
        shutdownCountdown: options.shutdownCountdown,
        match: options.match,
        matchBetCutoffMinutes:
          settings.chatbot.enabled && settings.chatbot.restream.wette
            ? settings.chatbot.restream.bet_cutoff_minutes
            : 0,
        multiview: options.multiview,
        videoRect,
        videoAspect: previewAspect,
        chatMessages:
          options.chatMessages && options.chatMessages.length > 0
            ? options.chatMessages
            : sample
              ? SAMPLE_MESSAGES
              : [],
        activeGiftAlert: sample ? createSampleGiftAlert({ streamer: options.streamer }) : null,
        longBets: options.longBets,
        chatbotLeaderboard: options.chatbotLeaderboard,
        silvesterBarometer: options.silvesterBarometer,
        chatbotCurrencyName: settings.chatbot.currency_name,
        mediaImages: options.mediaImages,
        resolveRemoteImage: (url) => options.remoteImages?.get(url) ?? null,
      },
      { renderVideoPlaceholder: true },
    );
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
