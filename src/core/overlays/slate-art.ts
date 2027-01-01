import { Path2D, type SKRSContext2D } from '@napi-rs/canvas';
import { overlayFontFamily, parseColor, rgba } from './canvas-utils.js';

export const COBALT = '#3b82f6';

// The two paths from src/web/public/logo.svg without the app icon's enclosing tile.
// Keeping them as paths lets the synchronous renderer scale them without image I/O.
const upper = new Path2D('M12 19h24l10 10-6 6-7-7H12Z');
const lower = new Path2D('M52 45H28L18 35l6-6 7 7h21Z');

export function drawRelayMark(ctx: SKRSContext2D, x: number, y: number, width: number): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(width / 40, width / 40);
  ctx.translate(-32, -32);
  ctx.fillStyle = '#f1f5f9';
  ctx.fill(upper);
  ctx.fillStyle = COBALT;
  ctx.fill(lower);
  ctx.restore();
}

export type SlateStyle = 'default' | 'studio' | 'minimal' | 'cyber';

/** A pair of opposing 45° folds, aligned with the bends in the mark. */
export function drawSlateBackground(
  ctx: SKRSContext2D,
  width: number,
  height: number,
  color = '#101620',
  style: SlateStyle = 'default',
  accent = COBALT,
): void {
  const base = parseColor(color, { r: 16, g: 22, b: 32, a: 1 });
  const tint = parseColor(accent, { r: 59, g: 130, b: 246, a: 1 });
  ctx.fillStyle = rgba({ ...base, a: 1 });
  ctx.fillRect(0, 0, width, height);
  if (style === 'minimal') return;

  const shade = ctx.createLinearGradient(0, 0, width, height);
  shade.addColorStop(0, 'rgba(0,0,0,0.12)');
  shade.addColorStop(0.55, 'rgba(0,0,0,0.48)');
  shade.addColorStop(1, rgba({ ...tint, a: 0.19 }));
  ctx.fillStyle = shade;
  ctx.fillRect(0, 0, width, height);

  const unit = Math.min(width, height);
  for (const flip of [false, true]) {
    ctx.save();
    if (flip) {
      ctx.translate(width, height);
      ctx.rotate(Math.PI);
    }
    ctx.scale(unit, unit);
    ctx.translate(width / unit, 0);
    const fold = new Path2D('M-.89 0H0V.32L-.18 .14H-.75Z');
    const ink = ctx.createLinearGradient(-0.88, 0, 0, 0.28);
    ink.addColorStop(0, rgba({ ...tint, a: 0.02 }));
    ink.addColorStop(1, rgba({ ...tint, a: style === 'studio' ? 0.12 : 0.36 }));
    ctx.fillStyle = ink;
    ctx.fill(fold);
    ctx.lineWidth = 1.5 / unit;
    ctx.strokeStyle = rgba({ ...tint, a: style === 'cyber' ? 0.85 : 0.28 });
    ctx.stroke(fold);
    if (style === 'cyber') {
      for (let i = 1; i <= 5; i++) {
        ctx.translate(0.018, -0.018);
        ctx.strokeStyle = rgba({ ...tint, a: 0.9 - i * 0.14 });
        ctx.stroke(fold);
      }
    } else if (style === 'studio') {
      ctx.fillStyle = COBALT;
      ctx.fill(new Path2D('M-.75 .14h.28l-.012 -.012h-.28Z'));
    } else {
      ctx.clip(fold);
      ctx.beginPath();
      for (let x = -1; x < 0; x += 0.018) {
        ctx.moveTo(x, 0);
        ctx.lineTo(x + 1, 1);
      }
      ctx.lineWidth = 1 / unit;
      ctx.strokeStyle = rgba({ ...tint, a: 0.15 });
      ctx.stroke();
    }
    ctx.restore();
  }
}

const graphemes = new Intl.Segmenter('de', { granularity: 'grapheme' });

/** Fit a single line without splitting emoji or squeezing the type horizontally. */
function fittingPrefix(ctx: SKRSContext2D, text: string, width: number): string {
  let prefix = '';
  for (const { segment } of graphemes.segment(text)) {
    if (ctx.measureText(prefix + segment).width > width) break;
    prefix += segment;
  }
  return prefix;
}

export function ellipsize(ctx: SKRSContext2D, text: string, width: number): string {
  if (ctx.measureText(text).width <= width) return text;
  return fittingPrefix(ctx, text, width - ctx.measureText('…').width).trimEnd() + '…';
}

/** Prefer a large heading, then wrap at word boundaries before truncating. */
export function fitHeading(
  ctx: SKRSContext2D,
  text: string,
  width: number,
  maxSize: number,
  minSize: number,
  maxLines: number,
  weight = 800,
): { lines: string[]; size: number } {
  const words = text.trim().split(/\s+/);
  const family = overlayFontFamily();
  for (let size = maxSize; ; size = Math.max(minSize, size - 2)) {
    ctx.font = `${weight} ${size}px ${family}`;
    const lines: string[] = [];
    let line = '';
    for (const [index, word] of words.entries()) {
      if (lines.length === maxLines - 1) {
        line = [line, ...words.slice(index)].join(' ').trim();
        break;
      }
      const next = line ? `${line} ${word}` : word;
      if (line && ctx.measureText(next).width > width) {
        lines.push(line);
        line = word;
      } else {
        line = next;
      }
    }
    lines.push(line);
    if (lines.every((part) => ctx.measureText(part).width <= width)) return { lines, size };
    if (size === minSize) {
      // A single unbroken display name can still use the remaining rows.
      while (lines.length < maxLines && ctx.measureText(lines.at(-1)!).width > width) {
        const last = lines.pop()!;
        const prefix = fittingPrefix(ctx, last, width);
        lines.push(prefix, last.slice(prefix.length));
      }
      return { lines: lines.map((part) => ellipsize(ctx, part, width)), size };
    }
  }
}
