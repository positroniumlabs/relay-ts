import { createCanvas } from '@napi-rs/canvas';
import { overlayFontFamily, parseColor, roundedRect } from '../overlays/canvas-utils.js';

export interface ThumbnailSlateOptions {
  /** Primary streamer display name rendered prominently on the thumbnail. */
  streamerName: string;
  /** Optional TikTok handle (with or without leading `@`). */
  handle?: string;
  /** Rendered broadcast or stream title shown under the streamer heading. */
  title?: string;
  /** Distinct status pill label (defaults to `'AUTOLIVE'`). */
  badge?: string;
  /** Accent hex color (defaults to cobalt/blue `'#3b82f6'`). */
  accentColor?: string;
  /** Output width in pixels (YouTube default: 1280). */
  width?: number;
  /** Output height in pixels (YouTube default: 720). */
  height?: number;
  /** Reference timestamp for the corner date/time pill. */
  now?: Date;
}

function wrapLines(
  ctx: ReturnType<ReturnType<typeof createCanvas>['getContext']>,
  text: string,
  maxWidth: number,
  maxLines: number,
): string[] {
  const paragraphs = text.replace(/\r\n?/g, '\n').split('\n');
  const lines: string[] = [];
  for (const para of paragraphs) {
    const words = para.trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) continue;
    let current = '';
    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (ctx.measureText(candidate).width <= maxWidth) {
        current = candidate;
      } else {
        if (current) {
          lines.push(current);
          if (lines.length >= maxLines) break;
        }
        current = word;
      }
    }
    if (current && lines.length < maxLines) {
      lines.push(current);
    }
    if (lines.length >= maxLines) break;
  }
  return lines.slice(0, maxLines);
}

/**
 * Generates a high-contrast 16:9 (1280x720) PNG thumbnail with unmistakable
 * `AUTOLIVE` marking in the top-left corner (clear of YouTube's bottom-right badge).
 */
export function renderYouTubeThumbnailSlatePng(options: ThumbnailSlateOptions): Buffer {
  const width = Math.max(640, Math.min(1920, Math.round(options.width ?? 1280)));
  const height = Math.max(360, Math.min(1080, Math.round(options.height ?? 720)));
  const font = overlayFontFamily();
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  const scale = width / 1280;
  const s = (n: number) => Math.round(n * scale);

  const accent = parseColor(options.accentColor || '#3b82f6', {
    r: 59,
    g: 130,
    b: 246,
    a: 1,
  });

  // 1. Deep broadcast studio background gradient
  const bgGrad = ctx.createLinearGradient(0, 0, width, height);
  bgGrad.addColorStop(0, '#070b14');
  bgGrad.addColorStop(0.55, '#0c1324');
  bgGrad.addColorStop(1, '#090d16');
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, width, height);

  // Ambient studio glows (top-left warm alert + center-right cobalt accent)
  const leftGlow = ctx.createRadialGradient(
    width * 0.16,
    height * 0.16,
    0,
    width * 0.16,
    height * 0.16,
    width * 0.45,
  );
  leftGlow.addColorStop(0, 'rgba(239, 68, 68, 0.18)');
  leftGlow.addColorStop(0.6, 'rgba(239, 68, 68, 0.04)');
  leftGlow.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = leftGlow;
  ctx.fillRect(0, 0, width, height);

  const rightGlow = ctx.createRadialGradient(
    width * 0.72,
    height * 0.52,
    0,
    width * 0.72,
    height * 0.52,
    width * 0.62,
  );
  rightGlow.addColorStop(0, `rgba(${accent.r}, ${accent.g}, ${accent.b}, 0.24)`);
  rightGlow.addColorStop(0.5, 'rgba(34, 211, 238, 0.08)');
  rightGlow.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = rightGlow;
  ctx.fillRect(0, 0, width, height);

  // Subtle architectural grid
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.03)';
  ctx.lineWidth = 1;
  const gridStep = Math.max(48, s(80));
  for (let x = gridStep; x < width; x += gridStep) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, height);
    ctx.stroke();
  }
  for (let y = gridStep; y < height; y += gridStep) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(width, y);
    ctx.stroke();
  }

  // Outer industrial frame border
  const margin = s(44);
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
  ctx.lineWidth = Math.max(1, s(2));
  ctx.strokeRect(s(14), s(14), width - s(28), height - s(28));

  // 2. Top-left unmistakable AUTOLIVE pill badge
  const badgeText = (options.badge?.trim() || 'AUTOLIVE').toUpperCase();
  const badgeFontSize = Math.max(18, s(26));
  ctx.font = `800 ${badgeFontSize}px ${font}`;
  const badgeTextWidth = ctx.measureText(badgeText).width;
  const dotRadius = Math.max(6, s(8));
  const pillH = Math.max(40, s(54));
  const pillW = Math.round(badgeTextWidth + s(74));
  const pillX = margin;
  const pillY = margin;

  ctx.save();
  ctx.shadowColor = 'rgba(239, 68, 68, 0.42)';
  ctx.shadowBlur = s(22);
  ctx.fillStyle = 'rgba(127, 29, 29, 0.78)';
  roundedRect(ctx, pillX, pillY, pillW, pillH, pillH / 2);
  ctx.fill();
  ctx.restore();

  ctx.save();
  ctx.strokeStyle = 'rgba(248, 113, 113, 0.85)';
  ctx.lineWidth = Math.max(1.5, s(2));
  roundedRect(ctx, pillX, pillY, pillW, pillH, pillH / 2);
  ctx.stroke();

  const pillCy = pillY + pillH / 2;
  ctx.fillStyle = '#ef4444';
  ctx.beginPath();
  ctx.arc(pillX + s(26), pillCy, dotRadius, 0, Math.PI * 2);
  ctx.fill();

  ctx.font = `800 ${badgeFontSize}px ${font}`;
  ctx.fillStyle = '#ffffff';
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.fillText(badgeText, pillX + s(46), pillCy + s(1));
  ctx.restore();

  // 3. Top-right mode + timestamp pill
  const refNow = options.now ?? new Date();
  const dateLabel = refNow.toLocaleDateString('de-DE', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    timeZone: 'Europe/Berlin',
  });
  const timeLabel = refNow.toLocaleTimeString('de-DE', {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Europe/Berlin',
  });
  const metaText = `TIKTOK → YOUTUBE  ·  ${dateLabel} ${timeLabel}`;
  const metaFontSize = Math.max(14, s(20));
  ctx.font = `600 ${metaFontSize}px ${font}`;
  const metaW = Math.round(ctx.measureText(metaText).width + s(38));
  const metaH = Math.max(36, s(46));
  const metaX = width - margin - metaW;
  const metaY = pillY + Math.round((pillH - metaH) / 2);

  ctx.save();
  ctx.fillStyle = 'rgba(15, 23, 42, 0.84)';
  roundedRect(ctx, metaX, metaY, metaW, metaH, s(10));
  ctx.fill();
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.28)';
  ctx.lineWidth = Math.max(1, s(1.5));
  roundedRect(ctx, metaX, metaY, metaW, metaH, s(10));
  ctx.stroke();
  ctx.fillStyle = 'rgba(226, 232, 240, 0.9)';
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  ctx.fillText(metaText, metaX + metaW / 2, metaY + metaH / 2 + s(1));
  ctx.restore();

  // 4. Central broadcast card
  const cardX = margin;
  const cardY = pillY + pillH + s(34);
  const cardW = width - margin * 2;
  const cardH = height - cardY - margin - s(44);
  const padX = s(48);
  const innerW = cardW - padX * 2;

  ctx.save();
  ctx.shadowColor = 'rgba(0, 0, 0, 0.55)';
  ctx.shadowBlur = s(36);
  ctx.shadowOffsetY = s(12);
  ctx.fillStyle = 'rgba(13, 18, 30, 0.86)';
  roundedRect(ctx, cardX, cardY, cardW, cardH, s(16));
  ctx.fill();
  ctx.restore();

  ctx.save();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
  ctx.lineWidth = Math.max(1, s(2));
  roundedRect(ctx, cardX, cardY, cardW, cardH, s(16));
  ctx.stroke();

  // Top cobalt gradient stripe on the card
  const stripeGrad = ctx.createLinearGradient(cardX, 0, cardX + cardW, 0);
  stripeGrad.addColorStop(0, 'rgba(239, 68, 68, 0.9)');
  stripeGrad.addColorStop(0.5, `rgba(${accent.r}, ${accent.g}, ${accent.b}, 0.95)`);
  stripeGrad.addColorStop(1, 'rgba(34, 211, 238, 0.9)');
  ctx.fillStyle = stripeGrad;
  ctx.fillRect(cardX + s(24), cardY, cardW - s(48), Math.max(3, s(5)));
  ctx.restore();

  // 5. Typography inside card
  const cleanName = options.streamerName.trim() || 'RELAY Live';
  const cleanHandle = (options.handle ?? '').replace(/^@/, '').trim();
  const cleanTitle = (options.title ?? '').trim();

  const nameFontSize = cleanName.length > 18 ? s(58) : s(72);
  const handleFontSize = s(32);
  const titleFontSize = s(34);

  ctx.font = `800 ${nameFontSize}px ${font}`;
  const nameLines = wrapLines(ctx, cleanName, innerW, 2);
  const nameLineH = Math.round(nameFontSize * 1.15);

  ctx.font = `600 ${titleFontSize}px ${font}`;
  const titleLines = cleanTitle ? wrapLines(ctx, cleanTitle, innerW, 2) : [];
  const titleLineH = Math.round(titleFontSize * 1.3);

  const handleH = cleanHandle ? Math.round(handleFontSize * 1.3) : 0;
  const gapAfterName = cleanHandle ? s(10) : 0;
  const gapBeforeTitle = titleLines.length > 0 ? s(24) : 0;

  const totalTextH =
    nameLines.length * nameLineH +
    gapAfterName +
    handleH +
    gapBeforeTitle +
    titleLines.length * titleLineH;

  let cursorY = cardY + Math.max(s(36), Math.round((cardH - totalTextH) / 2));

  // Streamer Name
  ctx.save();
  ctx.font = `800 ${nameFontSize}px ${font}`;
  ctx.fillStyle = '#ffffff';
  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';
  for (const line of nameLines) {
    ctx.fillText(line, cardX + padX, cursorY);
    cursorY += nameLineH;
  }
  ctx.restore();

  // @Handle
  if (cleanHandle) {
    cursorY += gapAfterName;
    ctx.save();
    ctx.font = `700 ${handleFontSize}px ${font}`;
    ctx.fillStyle = '#38bdf8';
    ctx.textBaseline = 'top';
    ctx.textAlign = 'left';
    ctx.fillText(`@${cleanHandle}`, cardX + padX, cursorY);
    ctx.restore();
    cursorY += handleH;
  }

  // Stream / Broadcast Title
  if (titleLines.length > 0) {
    cursorY += gapBeforeTitle;
    ctx.save();
    ctx.font = `500 ${titleFontSize}px ${font}`;
    ctx.fillStyle = 'rgba(226, 232, 240, 0.88)';
    ctx.textBaseline = 'top';
    ctx.textAlign = 'left';
    for (const line of titleLines) {
      ctx.fillText(line, cardX + padX, cursorY);
      cursorY += titleLineH;
    }
    ctx.restore();
  }

  // 6. Footer strip
  const footerY = height - margin + s(12);
  ctx.save();
  ctx.font = `700 ${Math.max(13, s(18))}px ${font}`;
  ctx.fillStyle = 'rgba(148, 163, 184, 0.82)';
  ctx.textBaseline = 'bottom';
  ctx.textAlign = 'left';
  ctx.fillText('RELAY  ·  AUTOLIVE RESTREAM SLATE', margin, footerY);
  ctx.restore();

  return canvas.toBuffer('image/png');
}
