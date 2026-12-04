import { createCanvas, type Canvas, type SKRSContext2D } from '@napi-rs/canvas';
import type { Settings } from '../config/schema.js';
import { overlayFontFamily } from './canvas-utils.js';

export type CrtOverlayConfig = Settings['overlays']['crt'];

export interface CrtRenderCache {
  key: string;
  maskCanvas: Canvas;
  grainCanvas: Canvas;
}

function buildCrtMask(width: number, height: number, crt: CrtOverlayConfig): Canvas {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');

  // Horizontal CRT scanlines
  if (crt.scanlines > 0) {
    const alpha = Math.max(0, Math.min(0.75, crt.scanlines * 0.5));
    ctx.fillStyle = `rgba(0, 0, 0, ${alpha.toFixed(3)})`;
    const step = height >= 900 ? 3 : 2;
    for (let y = 0; y < height; y += step) {
      ctx.fillRect(0, y, width, 1);
    }
  }

  // CRT corner vignette
  if (crt.vignette > 0) {
    const cx = width / 2;
    const cy = height / 2;
    const innerR = Math.min(width, height) * 0.32;
    const outerR = Math.hypot(cx, cy);
    const grad = ctx.createRadialGradient(cx, cy, innerR, cx, cy, outerR);
    grad.addColorStop(0, 'rgba(0, 0, 0, 0)');
    grad.addColorStop(0.65, `rgba(0, 0, 0, ${(crt.vignette * 0.25).toFixed(3)})`);
    grad.addColorStop(1, `rgba(0, 0, 0, ${(crt.vignette * 0.85).toFixed(3)})`);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);
  }

  return canvas;
}

function buildGrainTile(grain: number): Canvas {
  const size = 128;
  const canvas = createCanvas(size, size);
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(size, size);
  const data = img.data;
  const maxAlpha = Math.round(Math.max(0, Math.min(0.4, grain)) * 180);
  for (let i = 0; i < data.length; i += 4) {
    const bright = Math.random() > 0.5 ? 255 : 0;
    data[i] = bright;
    data[i + 1] = bright;
    data[i + 2] = bright;
    data[i + 3] = Math.floor(Math.random() * maxAlpha);
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

export function createCrtCache(
  width: number,
  height: number,
  crt: CrtOverlayConfig,
): CrtRenderCache {
  return {
    key: `${width}x${height}:${crt.scanlines}:${crt.vignette}:${crt.grain}`,
    maskCanvas: buildCrtMask(width, height, crt),
    grainCanvas: buildGrainTile(crt.grain),
  };
}

export function drawCrtOverlay(
  ctx: SKRSContext2D,
  width: number,
  height: number,
  crt: CrtOverlayConfig,
  options: { nowMs?: number; cache?: CrtRenderCache; previewTint?: boolean } = {},
): void {
  if (!crt.enabled) return;

  if (options.previewTint) {
    const tint =
      crt.preset === 'amber_crt'
        ? 'rgba(255, 168, 32, 0.24)'
        : crt.preset === 'bw_ir'
          ? 'rgba(210, 220, 230, 0.14)'
          : 'rgba(32, 255, 96, 0.24)';
    ctx.save();
    ctx.fillStyle = tint;
    ctx.fillRect(0, 0, width, height);
    ctx.restore();
  }

  const cache = options.cache ?? createCrtCache(width, height, crt);
  ctx.drawImage(cache.maskCanvas, 0, 0);

  if (crt.grain > 0) {
    const tile = cache.grainCanvas;
    const nowMs = options.nowMs ?? Date.now();
    const ox = Math.floor((nowMs * 0.37) % tile.width);
    const oy = Math.floor((nowMs * 0.53) % tile.height);
    ctx.save();
    for (let y = -oy; y < height; y += tile.height) {
      for (let x = -ox; x < width; x += tile.width) {
        ctx.drawImage(tile, x, y);
      }
    }
    ctx.restore();
  }

  if (crt.osd) {
    const now = new Date(options.nowMs ?? Date.now());
    const blink = Math.floor(now.getTime() / 600) % 2 === 0;
    const label =
      crt.preset === 'amber_crt'
        ? 'CRT-AMBER'
        : crt.preset === 'bw_ir'
          ? 'IR-MONO'
          : 'NVG-CRT';
    const timeStr = now.toTimeString().slice(0, 8);
    const fontSize = Math.max(13, Math.round(height * 0.018));
    const padX = Math.round(width * 0.022);
    const padY = Math.round(height * 0.028);
    const accentColor =
      crt.preset === 'amber_crt'
        ? '#ffb340'
        : crt.preset === 'bw_ir'
          ? '#e5e7eb'
          : '#4ade80';

    ctx.save();
    ctx.font = `700 ${fontSize}px ${overlayFontFamily()}`;
    ctx.textBaseline = 'top';
    ctx.fillStyle = 'rgba(0, 0, 0, 0.45)';
    const text = `${label} · ${timeStr}`;
    const textW = ctx.measureText(text).width;
    ctx.fillRect(padX - 6, padY - 4, textW + 26, fontSize + 10);

    if (blink) {
      ctx.fillStyle = '#ef4444';
      ctx.beginPath();
      ctx.arc(padX + 4, padY + fontSize / 2, Math.max(3, fontSize * 0.24), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = accentColor;
    ctx.fillText(text, padX + 14, padY);
    ctx.restore();
  }
}
