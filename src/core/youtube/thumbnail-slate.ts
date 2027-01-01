import { createCanvas } from '@napi-rs/canvas';
import { overlayFontFamily, roundedRect } from '../overlays/canvas-utils.js';
import {
  drawRelayMark,
  drawSlateBackground,
  ellipsize,
  fitHeading,
} from '../overlays/slate-art.js';

export interface ThumbnailSlateOptions {
  streamerName: string;
  handle?: string;
  badge?: string;
  accentColor?: string;
  width?: number;
  height?: number;
  /** Accepted for older callers. Broadcast metadata stays off the thumbnail. */
  title?: string;
  now?: Date;
}

export function renderYouTubeThumbnailSlatePng(options: ThumbnailSlateOptions): Buffer {
  const width = Math.max(640, Math.min(1920, Math.round(options.width ?? 1280)));
  const height = Math.max(360, Math.min(1080, Math.round(options.height ?? 720)));
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  drawSlateBackground(ctx, width, height, undefined, 'default', options.accentColor);

  // Fit the 16:9 composition without distorting the mark. Reserve the right corners
  // for YouTube's hover actions and duration/live badge, and the bottom for progress.
  const scale = Math.min(width / 1280, height / 720);
  ctx.translate((width - 1280 * scale) / 2, (height - 720 * scale) / 2);
  ctx.scale(scale, scale);
  drawRelayMark(ctx, 942, 360, 368);

  const name = options.streamerName.trim() || 'RELAY Live';
  const handle = options.handle?.trim().replace(/^@+/, '');
  const showHandle = handle && name.replace(/^@/, '').toLowerCase() !== handle.toLowerCase();
  const x = 76;
  const textWidth = 620;
  const font = overlayFontFamily();
  const heading = fitHeading(ctx, name, textWidth, 136, 56, 2);
  const lineHeight = heading.size * 1.06;
  const textHeight = lineHeight * heading.lines.length;
  const top = (720 - (84 + 32 + textHeight + (showHandle ? 80 : 0))) / 2;

  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#f8fafc';
  heading.lines.forEach((line, index) => {
    ctx.fillText(line, x - 4, top + 116 + lineHeight * (index + 0.5));
  });
  if (showHandle) {
    ctx.font = `600 48px ${font}`;
    ctx.fillStyle = '#94bfff';
    ctx.fillText(ellipsize(ctx, `@${handle}`, textWidth), x, top + 116 + textHeight + 48);
  }

  const badge = (options.badge?.trim() || 'AUTOLIVE').toUpperCase();
  ctx.font = `800 46px ${font}`;
  const label = ellipsize(ctx, badge, textWidth - 94);
  ctx.fillStyle = '#e52239';
  roundedRect(ctx, x, top, ctx.measureText(label).width + 94, 84, 8);
  ctx.fill();
  ctx.fillStyle = '#fff';
  ctx.beginPath();
  ctx.arc(x + 38, top + 42, 13, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillText(label, x + 68, top + 46);
  return canvas.toBuffer('image/png');
}
