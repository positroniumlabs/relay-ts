import type { Settings } from '../config/schema.js';
import type { OverlayMediaEntry } from './media-types.js';

export interface ResolutionSize {
  width: number;
  height: number;
}

export interface ResolutionScaleFactors {
  sameOrientation: boolean;
  scaleX: number;
  scaleY: number;
  fontScale: number;
  width: number;
  height: number;
}

export function parseResolutionSize(resolution: string): ResolutionSize {
  const [w, h] = resolution.split('x').map(Number);
  return {
    width: w && Number.isFinite(w) && w > 0 ? w : 1280,
    height: h && Number.isFinite(h) && h > 0 ? h : 720,
  };
}

export function computeResolutionScale(fromResolution: string, toResolution: string): ResolutionScaleFactors {
  const prev = parseResolutionSize(fromResolution);
  const next = parseResolutionSize(toResolution);
  const sameOrientation = (prev.width >= prev.height) === (next.width >= next.height);
  const shortPrev = Math.min(prev.width, prev.height);
  const shortNext = Math.min(next.width, next.height);
  const fontScale = shortNext / shortPrev;
  return {
    sameOrientation,
    scaleX: sameOrientation ? next.width / prev.width : fontScale,
    scaleY: sameOrientation ? next.height / prev.height : fontScale,
    fontScale,
    width: next.width,
    height: next.height,
  };
}

function scaleInt(value: number, factor: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.round(value * factor)));
}

function scaleOptionalPositive(value: number, factor: number, min: number, max: number): number {
  if (value <= 0) return 0;
  return scaleInt(value, factor, min, max);
}

/**
 * Proportionally scales pixel-based overlay coordinates, fonts, margins and dimensions
 * when `video.resolution` changes (e.g. 720p -> 1080p) so existing Studio/Broadcast layouts
 * keep their visual proportions instead of shrinking or colliding.
 */
export function rescaleSettingsForResolution(
  settings: Settings,
  fromResolution: string,
  toResolution: string,
  options: { scaleOverlays?: boolean; scaleEarningsOverlay?: boolean } = {},
): Settings {
  if (fromResolution === toResolution) return settings;
  const factors = computeResolutionScale(fromResolution, toResolution);
  const { scaleX, scaleY, fontScale } = factors;
  const next = structuredClone(settings);

  if (options.scaleOverlays !== false) {
    const c = next.overlays.chat;
    c.font_size = scaleInt(c.font_size, fontScale, 10, 48);
    c.panel_width = scaleOptionalPositive(c.panel_width, scaleX, 120, 1920);
    c.panel_height = scaleOptionalPositive(c.panel_height, scaleY, 80, 1920);
    c.offset_x = scaleInt(c.offset_x, scaleX, -1920, 1920);
    c.offset_y = scaleInt(c.offset_y, scaleY, -1080, 1080);

    c.status_font_size = scaleOptionalPositive(c.status_font_size, fontScale, 8, 64);
    c.status_offset_x = scaleInt(c.status_offset_x, scaleX, -1920, 1920);
    c.status_offset_y = scaleInt(c.status_offset_y, scaleY, -1080, 1080);

    c.queue_font_size = scaleOptionalPositive(c.queue_font_size, fontScale, 8, 64);
    c.queue_width = scaleOptionalPositive(c.queue_width, scaleX, 120, 1920);
    c.queue_offset_x = scaleInt(c.queue_offset_x, scaleX, -1920, 1920);
    c.queue_offset_y = scaleInt(c.queue_offset_y, scaleY, -1080, 1080);

    c.music_font_size = scaleOptionalPositive(c.music_font_size, fontScale, 8, 64);
    c.music_offset_x = scaleInt(c.music_offset_x, scaleX, -1920, 1920);
    c.music_offset_y = scaleInt(c.music_offset_y, scaleY, -1080, 1080);

    c.earnings_hud_font_size = scaleOptionalPositive(c.earnings_hud_font_size, fontScale, 8, 64);
    c.earnings_hud_offset_x = scaleInt(c.earnings_hud_offset_x, scaleX, -1920, 1920);
    c.earnings_hud_offset_y = scaleInt(c.earnings_hud_offset_y, scaleY, -1080, 1080);

    for (const boxed of [next.overlays.clock, next.overlays.text, next.overlays.version]) {
      boxed.font_size = scaleInt(boxed.font_size, fontScale, 8, 72);
      boxed.margin = scaleInt(boxed.margin, fontScale, 0, 200);
      boxed.offset_x = scaleInt(boxed.offset_x, scaleX, -1920, 1920);
      boxed.offset_y = scaleInt(boxed.offset_y, scaleY, -1080, 1080);
    }
    next.overlays.text.speed = scaleInt(next.overlays.text.speed, scaleX, 10, 500);

    next.overlays.logo.width = scaleInt(next.overlays.logo.width, fontScale, 32, 800);
    next.overlays.logo.margin = scaleInt(next.overlays.logo.margin, fontScale, 0, 200);
    next.overlays.logo.offset_x = scaleInt(next.overlays.logo.offset_x, scaleX, -1920, 1920);
    next.overlays.logo.offset_y = scaleInt(next.overlays.logo.offset_y, scaleY, -1080, 1080);

    const ga = next.overlays.gift_alerts;
    if (ga) {
      ga.width = scaleInt(ga.width, scaleX, 200, 1400);
      ga.font_size = scaleInt(ga.font_size, fontScale, 10, 72);
      ga.margin = scaleInt(ga.margin, fontScale, 0, 200);
      ga.offset_x = scaleInt(ga.offset_x, scaleX, -1920, 1920);
      ga.offset_y = scaleInt(ga.offset_y, scaleY, -1080, 1080);
    }

    for (const layer of next.overlays.layers ?? []) {
      layer.style.font_size = scaleInt(layer.style.font_size, fontScale, 8, 160);
      layer.style.subtext_size = scaleInt(layer.style.subtext_size, fontScale, 8, 120);
      if (layer.style.border_width > 0) {
        layer.style.border_width = scaleInt(layer.style.border_width, fontScale, 1, 32);
      }
      if (layer.style.border_radius > 0) {
        layer.style.border_radius = scaleInt(layer.style.border_radius, fontScale, 1, 200);
      }
      if (layer.style.padding > 0) {
        layer.style.padding = scaleInt(layer.style.padding, fontScale, 1, 80);
      }
      layer.speed = scaleInt(layer.speed, scaleX, 10, 800);
      if (layer.frame_padding !== 0) {
        layer.frame_padding = scaleInt(layer.frame_padding, fontScale, -40, 80);
      }
    }
  }

  if (options.scaleEarningsOverlay !== false) {
    const e = next.earnings;
    e.overlay_font_size = scaleInt(e.overlay_font_size, fontScale, 12, 72);
    e.overlay_margin = scaleInt(e.overlay_margin, fontScale, 0, 200);
    e.overlay_offset_x = scaleInt(e.overlay_offset_x, scaleX, -500, 500);
    e.overlay_offset_y = scaleInt(e.overlay_offset_y, scaleY, -500, 500);
  }

  return next;
}

export function scaleMediaRenderWidth(
  entry: OverlayMediaEntry,
  fromResolution: string,
  toResolution: string,
): number {
  const { fontScale } = computeResolutionScale(fromResolution, toResolution);
  return scaleInt(entry.render_width, fontScale, 32, 1920);
}
