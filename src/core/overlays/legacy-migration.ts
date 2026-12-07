import {
  OverlayLayerSchema,
  type OverlayLayer,
  type Settings,
} from '../config/schema.js';
import type { OverlayPosition } from './drawtext.js';
import { BUILTIN_LOGO_MEDIA_ID } from './layer-renderer.js';
import { parseResolutionSize } from './resolution-scale.js';

export const LEGACY_LAYER_IDS = {
  clock: 'legacy-clock',
  text: 'legacy-text',
  version: 'legacy-version',
  earnings: 'legacy-earnings',
  logo: 'legacy-logo',
} as const;

export interface LegacyMigrationInput {
  overlays: Settings['overlays'];
  earnings?: Settings['earnings'];
  resolution?: string;
}

export interface LegacyMigrationResult {
  changed: boolean;
  migratedIds: string[];
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function computeAnchoredBoxPercent(params: {
  resW: number;
  resH: number;
  position: OverlayPosition;
  margin: number;
  offsetX: number;
  offsetY: number;
  boxW: number;
  boxH: number;
  fullWidth?: boolean;
}): { x: number; y: number; width: number; height: number } {
  const { resW, resH, position, margin, offsetX, offsetY, fullWidth } = params;
  const clampedW = Math.max(20, Math.min(resW, Math.round(params.boxW)));
  const clampedH = Math.max(16, Math.min(resH, Math.round(params.boxH)));

  if (fullWidth) {
    const baseY = position.startsWith('top') ? margin : resH - clampedH - margin;
    const py = clamp(baseY + offsetY, 0, Math.max(0, resH - clampedH));
    const y = clamp(round1((py / resH) * 100), 0, 98);
    const height = clamp(round1((clampedH / resH) * 100), 2, 100 - y);
    return { x: 0, y, width: 100, height };
  }

  const baseX = position.endsWith('left') ? margin : resW - clampedW - margin;
  const baseY = position.startsWith('top') ? margin : resH - clampedH - margin;
  const px = clamp(baseX + offsetX, 0, Math.max(0, resW - clampedW));
  const py = clamp(baseY + offsetY, 0, Math.max(0, resH - clampedH));
  const x = clamp(round1((px / resW) * 100), 0, 98);
  const y = clamp(round1((py / resH) * 100), 0, 98);
  const width = clamp(round1((clampedW / resW) * 100), 2, 100 - x);
  const height = clamp(round1((clampedH / resH) * 100), 2, 100 - y);
  return { x, y, width, height };
}

export function convertLegacyClockFormat(format: string): string {
  return format
    .replace(/%H:%M:%S/g, '{{time}}')
    .replace(/%H:%M/g, '{{time_short}}')
    .replace(/%%/g, '%');
}

export function convertLegacyEarningsTemplate(
  template: string,
  earnings?: Pick<Settings['earnings'], 'goal_amount' | 'goal_label' | 'goal_bar_enabled'>,
): string {
  const goalLabel = (earnings?.goal_label ?? 'Tagesziel').trim() || 'Tagesziel';
  let converted = template
    .replaceAll('{period}', '{{earnings_period}}')
    .replaceAll('{net}', '{{net}}')
    .replaceAll('{gross}', '{{gross}}')
    .replaceAll('{coins}', '{{coins}}')
    .replaceAll('{gifts}', '{{gifts}}')
    .replaceAll('{gifters}', '{{gifters}}')
    .replaceAll('{session_net}', '{{session_net}}')
    .replaceAll('{session_gross}', '{{session_gross}}')
    .replaceAll('{session_coins}', '{{session_coins}}')
    .replaceAll('{viewers}', '{{viewers}}')
    .replaceAll('{followers}', '{{followers}}')
    .replaceAll('{live}', '{{state}}')
    .replaceAll('{top_gift}', '{{top_gift}}')
    .replaceAll('{top_gifter}', '{{top_gifter}}')
    .replaceAll('{display_name}', '{{streamer}}')
    .replaceAll('{name}', '{{streamer}}')
    .replaceAll('{username}', '{{tiktok}}')
    .replaceAll('{currency}', '{{currency}}')
    .replaceAll('{goal_label}', goalLabel)
    .replaceAll('{goal_percent}', '{{goal_percent}}')
    .replaceAll('{goal_remaining}', '{{goal_target}}')
    .replaceAll('{goal_bar}', '')
    .replaceAll('{goal}', '{{goal_target}}')
    .replaceAll('{queue}', '{{queue_lines}}')
    .replace(/[ \t]+\n/g, '\n')
    .trimEnd();

  const hasGoalToken =
    template.includes('{goal}') ||
    template.includes('{goal_bar}') ||
    template.includes('{goal_percent}');
  if (
    earnings?.goal_amount &&
    earnings.goal_amount > 0 &&
    (earnings.goal_bar_enabled ?? true) &&
    !hasGoalToken
  ) {
    converted = `${converted}\n${goalLabel}: {{net}}/{{goal_target}} € ({{goal_percent}})`;
  }
  return converted;
}

function addLayerIfSlotFree(
  layers: OverlayLayer[],
  layer: OverlayLayer,
  migratedIds: string[],
): void {
  if (layers.length >= 40) return;
  layers.push(layer);
  migratedIds.push(layer.id);
}

/**
 * Idempotently migrates enabled Phase-1 legacy overlays (`clock`, `text`,
 * `version`, `earnings`, `logo`) into `overlays.layers` with fixed `legacy-*`
 * IDs and disables the legacy flags so overlays never render twice (#60).
 */
export function migrateLegacyOverlaysToLayers(
  input: LegacyMigrationInput,
): LegacyMigrationResult {
  const { overlays, earnings } = input;
  const { width: resW, height: resH } = parseResolutionSize(input.resolution ?? '1920x1080');
  overlays.layers ??= [];
  const layers = overlays.layers;
  const existingIds = new Set(layers.map((layer) => layer.id));
  const migratedIds: string[] = [];
  let changed = false;

  if (overlays.clock?.enabled) {
    if (!existingIds.has(LEGACY_LAYER_IDS.clock)) {
      const c = overlays.clock;
      const boxW = Math.min(
        resW - 32,
        Math.max(120, Math.round(c.font_size * (c.format.includes('%S') ? 6.8 : 4.8)) + 24),
      );
      const boxH = Math.max(28, Math.round(c.font_size * 1.6 + 16));
      const bounds = computeAnchoredBoxPercent({
        resW,
        resH,
        position: c.position,
        margin: c.margin,
        offsetX: c.offset_x,
        offsetY: c.offset_y,
        boxW,
        boxH,
      });
      const layer = OverlayLayerSchema.parse({
        id: LEGACY_LAYER_IDS.clock,
        name: 'Uhrzeit',
        kind: 'text',
        enabled: true,
        z_index: 20,
        ...bounds,
        text: convertLegacyClockFormat(c.format),
        subtext: '',
        style: {
          font_size: clamp(c.font_size, 8, 160),
          text_color: c.font_color,
          bg_color: c.show_box ? c.box_color : 'rgba(0,0,0,0)',
          border_color: 'rgba(0,0,0,0)',
          border_width: 0,
          border_radius: 6,
          padding: 8,
          align: c.position.endsWith('right') ? 'right' : 'left',
        },
        animation: { enter: 'none', enter_ms: 0, loop: 'none' },
      });
      addLayerIfSlotFree(layers, layer, migratedIds);
      existingIds.add(layer.id);
    }
    overlays.clock.enabled = false;
    changed = true;
  }

  if (overlays.text?.enabled) {
    if (!existingIds.has(LEGACY_LAYER_IDS.text)) {
      const t = overlays.text;
      const isTicker = Boolean(t.marquee);
      const lineCount = Math.max(1, (t.text || '').split(/\r?\n/).length);
      const boxW = Math.min(resW - 32, Math.max(180, Math.round(resW * 0.36)));
      const boxH = isTicker
        ? Math.max(36, Math.round(t.font_size * 1.7 + 16))
        : Math.max(32, Math.round(t.font_size * 1.45 * lineCount + 18));
      const bounds = computeAnchoredBoxPercent({
        resW,
        resH,
        position: t.position,
        margin: t.margin,
        offsetX: t.offset_x,
        offsetY: t.offset_y,
        boxW,
        boxH,
        fullWidth: isTicker,
      });
      const layer = OverlayLayerSchema.parse({
        id: LEGACY_LAYER_IDS.text,
        name: isTicker ? 'Lauftext' : 'Freitext',
        kind: isTicker ? 'ticker' : 'text',
        enabled: true,
        z_index: 25,
        ...bounds,
        text: t.text || '',
        subtext: '',
        speed: clamp(t.speed || 90, 10, 800),
        style: {
          font_size: clamp(t.font_size, 8, 160),
          text_color: t.font_color,
          bg_color: t.show_box ? t.box_color : 'rgba(0,0,0,0)',
          border_color: 'rgba(0,0,0,0)',
          border_width: 0,
          border_radius: isTicker ? 0 : 6,
          padding: 8,
          align: isTicker ? 'left' : t.position.endsWith('right') ? 'right' : 'left',
        },
        animation: { enter: 'none', enter_ms: 0, loop: 'none' },
      });
      addLayerIfSlotFree(layers, layer, migratedIds);
      existingIds.add(layer.id);
    }
    overlays.text.enabled = false;
    changed = true;
  }

  if (earnings?.overlay_enabled) {
    if (!existingIds.has(LEGACY_LAYER_IDS.earnings)) {
      const convertedText = convertLegacyEarningsTemplate(earnings.overlay_template, earnings);
      const lineCount = Math.max(
        1,
        convertedText.split(/\r?\n/).length + (convertedText.includes('{{queue_lines}}') ? 3 : 0),
      );
      const boxW = Math.min(resW - 32, Math.max(220, Math.round(resW * 0.42)));
      const boxH = Math.max(36, Math.round(earnings.overlay_font_size * 1.45 * lineCount + 20));
      const bounds = computeAnchoredBoxPercent({
        resW,
        resH,
        position: earnings.overlay_position,
        margin: earnings.overlay_margin,
        offsetX: earnings.overlay_offset_x,
        offsetY: earnings.overlay_offset_y,
        boxW,
        boxH,
      });
      const layer = OverlayLayerSchema.parse({
        id: LEGACY_LAYER_IDS.earnings,
        name: 'Einnahmen-Text',
        kind: 'text',
        enabled: true,
        z_index: 30,
        ...bounds,
        text: convertedText,
        subtext: '',
        goal_source: 'net',
        goal_target: Math.max(1, earnings.goal_amount || 100),
        goal_unit: '€',
        style: {
          font_size: clamp(earnings.overlay_font_size, 8, 160),
          text_color: earnings.overlay_font_color,
          bg_color: earnings.overlay_show_box ? earnings.overlay_box_color : 'rgba(0,0,0,0)',
          border_color: 'rgba(0,0,0,0)',
          border_width: 0,
          border_radius: 6,
          padding: 10,
          align: earnings.overlay_position.endsWith('right') ? 'right' : 'left',
        },
        animation: { enter: 'none', enter_ms: 0, loop: 'none' },
      });
      addLayerIfSlotFree(layers, layer, migratedIds);
      existingIds.add(layer.id);
    }
    earnings.overlay_enabled = false;
    changed = true;
  }

  if (overlays.version?.enabled) {
    if (!existingIds.has(LEGACY_LAYER_IDS.version)) {
      const v = overlays.version;
      const hint = v.show_update_hint && v.update_hint.trim() ? ` · ${v.update_hint.trim()}` : '';
      const text = `${v.prefix}{{version}}${hint}`;
      const boxW = Math.min(resW - 32, Math.max(140, Math.round(v.font_size * 11)));
      const boxH = Math.max(24, Math.round(v.font_size * 1.7 + 12));
      const bounds = computeAnchoredBoxPercent({
        resW,
        resH,
        position: v.position,
        margin: v.margin,
        offsetX: v.offset_x,
        offsetY: v.offset_y,
        boxW,
        boxH,
      });
      const layer = OverlayLayerSchema.parse({
        id: LEGACY_LAYER_IDS.version,
        name: 'Version',
        kind: 'text',
        enabled: true,
        z_index: 35,
        ...bounds,
        text,
        subtext: '',
        style: {
          font_size: clamp(v.font_size, 8, 160),
          text_color: v.font_color,
          bg_color: v.show_box ? v.box_color : 'rgba(0,0,0,0)',
          border_color: 'rgba(0,0,0,0)',
          border_width: 0,
          border_radius: 6,
          padding: 6,
          align: v.position.endsWith('right') ? 'right' : 'left',
        },
        animation: { enter: 'none', enter_ms: 0, loop: 'none' },
      });
      addLayerIfSlotFree(layers, layer, migratedIds);
      existingIds.add(layer.id);
    }
    overlays.version.enabled = false;
    changed = true;
  }

  if (overlays.logo?.enabled) {
    if (!existingIds.has(LEGACY_LAYER_IDS.logo)) {
      const l = overlays.logo;
      const boxSize = Math.max(32, Math.min(l.width, resW));
      const bounds = computeAnchoredBoxPercent({
        resW,
        resH,
        position: l.position,
        margin: l.margin,
        offsetX: l.offset_x,
        offsetY: l.offset_y,
        boxW: boxSize,
        boxH: boxSize,
      });
      const layer = OverlayLayerSchema.parse({
        id: LEGACY_LAYER_IDS.logo,
        name: 'Logo',
        kind: 'media',
        enabled: true,
        z_index: 40,
        ...bounds,
        opacity: clamp(l.opacity, 0, 1),
        media_id: BUILTIN_LOGO_MEDIA_ID,
        media_fit: 'contain',
        style: {
          bg_color: 'rgba(0,0,0,0)',
          border_color: 'rgba(0,0,0,0)',
          border_width: 0,
          border_radius: 0,
          padding: 0,
        },
        animation: { enter: 'none', enter_ms: 0, loop: 'none' },
      });
      addLayerIfSlotFree(layers, layer, migratedIds);
      existingIds.add(layer.id);
    }
    overlays.logo.enabled = false;
    changed = true;
  }

  return { changed, migratedIds };
}
