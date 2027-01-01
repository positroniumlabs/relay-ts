import { createCanvas } from '@napi-rs/canvas';
import type { Settings } from '../config/schema.js';
import { parseColor, rgba } from './canvas-utils.js';
import { drawRelayMark, drawSlateBackground, fitHeading, type SlateStyle } from './slate-art.js';

export interface SlateRenderOptions {
  screen: 'pause' | 'startup' | 'neutral';
  width: number;
  height: number;
  text: string;
  subtext: string;
  color?: string;
  textColor?: string;
  badge?: string;
  accentColor?: string;
  layoutMode?: Settings['overlays']['chat']['layout_mode'];
  style?: SlateStyle;
}

/** Shared by live playout, the settings preview and the bundled PNG/MP4 templates. */
export function renderSlatePng(options: SlateRenderOptions): Buffer {
  const { width, height, screen } = options;
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  const style = options.style ?? (options.layoutMode === 'ultra_clean' ? 'minimal' : 'default');
  drawSlateBackground(ctx, width, height, options.color, style, options.accentColor);

  const unit = Math.min(width, height);
  if (screen === 'neutral') {
    // Leave the middle empty for the operator's two ffmpeg drawtext layers.
    drawRelayMark(ctx, width / 2, height * 0.2, unit * 0.22);
    return canvas.toBuffer('image/png');
  }

  const title =
    options.text.trim() ||
    options.badge?.trim() ||
    (screen === 'pause' ? 'PAUSE' : 'STREAM STARTET');
  const subtext = options.subtext.trim();
  const color = parseColor(options.textColor || 'white', { r: 255, g: 255, b: 255, a: 1 });
  // Work in short-edge units so the stack fits square, landscape and portrait.
  const scale = unit / 720;
  ctx.scale(scale, scale);
  ctx.translate(width / scale / 2, height / scale / 2);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const textWidth = (width / scale) * (width > height ? 0.74 : 0.86);
  const subtitle = subtext ? fitHeading(ctx, subtext, textWidth, 38, 26, 3, 500) : null;
  const subtitleFont = ctx.font;
  const heading = fitHeading(ctx, title, textWidth, width > height ? 108 : 82, 40, 3);
  const titleHeight = heading.lines.length * heading.size * 1.12;
  const subtitleHeight = subtitle ? subtitle.lines.length * subtitle.size * 1.3 + 18 : 0;
  const markWidth = height > width ? 272 : 220;
  const markHeight = markWidth * 0.65;
  const gap = height > width ? 76 : 50;
  const stackHeight = markHeight + gap + titleHeight + subtitleHeight;
  const fit = Math.min(1, ((height / scale) * 0.72) / stackHeight);
  ctx.scale(fit, fit);
  let y = -stackHeight / 2;
  drawRelayMark(ctx, 0, y + markHeight / 2, markWidth);
  y += markHeight + gap;
  ctx.fillStyle = rgba(color);
  for (const line of heading.lines) {
    ctx.fillText(line, 0, y + heading.size * 0.56);
    y += heading.size * 1.12;
  }
  if (subtitle) {
    y += 18;
    ctx.font = subtitleFont;
    ctx.fillStyle = rgba({ ...color, a: color.a * 0.76 });
    for (const line of subtitle.lines) {
      ctx.fillText(line, 0, y + subtitle.size * 0.65);
      y += subtitle.size * 1.3;
    }
  }
  return canvas.toBuffer('image/png');
}
