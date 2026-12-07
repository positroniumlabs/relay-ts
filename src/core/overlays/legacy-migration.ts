import {
  OverlayLayerSchema,
  type OverlayLayer,
  type Settings,
} from '../config/schema.js';
import type { OverlayPosition } from './drawtext.js';
import { DEFAULT_GIFT_ALERT_TEMPLATE } from './gift-alert-renderer.js';
import { BUILTIN_LOGO_MEDIA_ID } from './layer-renderer.js';
import { parseResolutionSize } from './resolution-scale.js';

export const LEGACY_LAYER_IDS = {
  clock: 'legacy-clock',
  text: 'legacy-text',
  version: 'legacy-version',
  earnings: 'legacy-earnings',
  logo: 'legacy-logo',
  status: 'legacy-status',
  earningsHud: 'legacy-earnings-hud',
  music: 'legacy-music',
  queue: 'legacy-queue',
  chat: 'legacy-chat',
  giftAlerts: 'legacy-gift-alerts',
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

  const chat = overlays.chat;
  if (chat?.enabled && chat.engine === 'canvas') {
    const isBroadcast = chat.layout_mode === 'glass_minimal' || chat.layout_mode === 'ultra_clean';
    const isGlass = chat.layout_mode === 'glass_minimal';
    const margin = Math.max(16, Math.round(Math.min(resW, resH) * 0.022));
    const baseFont = clamp(chat.font_size || 18, 12, 48);
    const smallFont = Math.max(11, Math.round(baseFont * 0.72));
    const opacity = clamp(chat.bubble_opacity ?? 1, 0.15, 1);
    const hudBg = isGlass ? 'rgba(12,15,22,0.64)' : 'rgba(0,0,0,0)';
    const hudBorder = isGlass ? 'rgba(255,255,255,0.12)' : 'rgba(0,0,0,0)';
    const hudBorderW = isGlass ? 1 : 0;

    if (isBroadcast && chat.top_banner_enabled !== false) {
      if (!existingIds.has(LEGACY_LAYER_IDS.status)) {
        const fontSize = chat.status_font_size > 0 ? chat.status_font_size : smallFont;
        const boxW = Math.min(resW - margin * 2, Math.max(260, Math.round(fontSize * 20)));
        const boxH = Math.max(28, Math.round(fontSize * 2.1));
        const bounds = computeAnchoredBoxPercent({
          resW,
          resH,
          position: chat.status_position ?? 'top-left',
          margin,
          offsetX: chat.status_offset_x ?? 0,
          offsetY: chat.status_offset_y ?? 0,
          boxW,
          boxH,
        });
        const layer = OverlayLayerSchema.parse({
          id: LEGACY_LAYER_IDS.status,
          name: 'Status-HUD',
          kind: 'status_hud',
          enabled: true,
          z_index: 42,
          ...bounds,
          opacity,
          style: {
            bg_color: hudBg,
            border_color: hudBorder,
            border_width: hudBorderW,
            border_radius: Math.round(boxH / 2),
            text_color: '#ffffff',
            accent_color: '#22d3ee',
            font_size: clamp(fontSize, 8, 160),
            padding: 14,
          },
          animation: { enter: 'none', enter_ms: 0, loop: 'none' },
        });
        addLayerIfSlotFree(layers, layer, migratedIds);
        existingIds.add(layer.id);
      }
      chat.top_banner_enabled = false;
      changed = true;
    }

    if (isBroadcast && chat.banner_show_stats !== false) {
      if (!existingIds.has(LEGACY_LAYER_IDS.earningsHud)) {
        const fontSize = chat.earnings_hud_font_size > 0 ? chat.earnings_hud_font_size : smallFont;
        const showGoal = Boolean(
          chat.banner_show_goal !== false && earnings?.goal_amount && earnings.goal_amount > 0,
        );
        const boxW = Math.min(resW - margin * 2, Math.max(200, Math.round(fontSize * 15)));
        const boxH = Math.max(28, Math.round(fontSize * 2.1)) + (showGoal ? 10 : 0);
        const bounds = computeAnchoredBoxPercent({
          resW,
          resH,
          position: chat.earnings_hud_position ?? 'top-right',
          margin,
          offsetX: chat.earnings_hud_offset_x ?? 0,
          offsetY: chat.earnings_hud_offset_y ?? 0,
          boxW,
          boxH,
        });
        const layer = OverlayLayerSchema.parse({
          id: LEGACY_LAYER_IDS.earningsHud,
          name: 'Einnahmen-HUD',
          kind: 'earnings_hud',
          enabled: true,
          visible_when: 'earnings_available',
          z_index: 44,
          ...bounds,
          opacity,
          show_goal_bar: showGoal,
          goal_source: 'net',
          goal_target: Math.max(1, earnings?.goal_amount || 100),
          goal_unit: '€',
          style: {
            bg_color: hudBg,
            border_color: hudBorder,
            border_width: hudBorderW,
            border_radius: showGoal ? 14 : Math.round(boxH / 2),
            text_color: '#ffffff',
            accent_color: '#22d3ee',
            font_size: clamp(fontSize, 8, 160),
            padding: 14,
          },
          animation: { enter: 'none', enter_ms: 0, loop: 'none' },
        });
        addLayerIfSlotFree(layers, layer, migratedIds);
        existingIds.add(layer.id);
      }
      chat.banner_show_stats = false;
      changed = true;
    }

    if (isBroadcast && chat.music_overlay_enabled !== false) {
      if (!existingIds.has(LEGACY_LAYER_IDS.music)) {
        const fontSize = chat.music_font_size > 0 ? chat.music_font_size : smallFont;
        const boxW = Math.min(resW - margin * 2, Math.max(220, Math.round(fontSize * 16)));
        const boxH = Math.max(28, Math.round(fontSize * 2.1));
        const bounds = computeAnchoredBoxPercent({
          resW,
          resH,
          position: chat.music_position ?? 'top-right',
          margin,
          offsetX: chat.music_offset_x ?? 0,
          offsetY: chat.music_offset_y ?? 54,
          boxW,
          boxH,
        });
        const layer = OverlayLayerSchema.parse({
          id: LEGACY_LAYER_IDS.music,
          name: 'Musik-HUD',
          kind: 'music_hud',
          enabled: true,
          visible_when: 'music_playing',
          z_index: 46,
          ...bounds,
          opacity,
          style: {
            bg_color: hudBg,
            border_color: hudBorder,
            border_width: hudBorderW,
            border_radius: Math.round(boxH / 2),
            text_color: '#ffffff',
            accent_color: '#22d3ee',
            font_size: clamp(fontSize, 8, 160),
            padding: 14,
          },
          animation: { enter: 'none', enter_ms: 0, loop: 'none' },
        });
        addLayerIfSlotFree(layers, layer, migratedIds);
        existingIds.add(layer.id);
      }
      chat.music_overlay_enabled = false;
      changed = true;
    }

    if (chat.queue_enabled) {
      if (!existingIds.has(LEGACY_LAYER_IDS.queue)) {
        const fontSize = chat.queue_font_size > 0 ? chat.queue_font_size : smallFont;
        const isLandscape = resW >= resH;
        const centerFeedW = isLandscape ? Math.round((resH * 9) / 16) : resW;
        const pillarW = isLandscape
          ? Math.max(200, Math.floor((resW - centerFeedW) / 2) - margin * 2)
          : resW - margin * 2;
        const boxW =
          chat.queue_width > 0
            ? Math.min(resW - margin * 2, chat.queue_width)
            : Math.min(resW - margin * 2, pillarW);
        const boxH = Math.max(46, Math.round(fontSize * 3.1));
        const bounds = computeAnchoredBoxPercent({
          resW,
          resH,
          position: chat.queue_position ?? 'bottom-right',
          margin,
          offsetX: chat.queue_offset_x ?? 0,
          offsetY: chat.queue_offset_y ?? 0,
          boxW,
          boxH,
        });
        const queueBg = isBroadcast
          ? hudBg
          : chat.queue_show_box !== false
            ? chat.queue_box_color || 'black@0.45'
            : 'rgba(0,0,0,0)';
        const layer = OverlayLayerSchema.parse({
          id: LEGACY_LAYER_IDS.queue,
          name: 'Regie-Queue',
          kind: 'queue_hud',
          enabled: true,
          visible_when: 'queue_active',
          z_index: 48,
          ...bounds,
          opacity,
          queue_max_entries: clamp(chat.queue_max_entries || 5, 1, 10),
          style: {
            bg_color: queueBg,
            border_color: isBroadcast ? hudBorder : 'rgba(0,0,0,0)',
            border_width: isBroadcast ? hudBorderW : 0,
            border_radius: isBroadcast ? 14 : 8,
            text_color: chat.queue_font_color || '#ffffff',
            accent_color: chat.queue_active_color || (isBroadcast ? '#22d3ee' : '#00f0ff'),
            font_size: clamp(fontSize, 8, 160),
            padding: 14,
          },
          animation: { enter: 'none', enter_ms: 0, loop: 'none' },
        });
        addLayerIfSlotFree(layers, layer, migratedIds);
        existingIds.add(layer.id);
      }
      chat.queue_enabled = false;
      changed = true;
    }

    if (!isBroadcast || chat.chat_monitor_enabled !== false) {
      if (!existingIds.has(LEGACY_LAYER_IDS.chat)) {
        const panelMargin = isBroadcast ? margin : Math.max(16, Math.round(resW * 0.03));
        const isLandscape = resW >= resH;
        const centerFeedW = isLandscape ? Math.round((resH * 9) / 16) : resW;
        const autoW = isBroadcast
          ? isLandscape
            ? Math.max(220, Math.floor((resW - centerFeedW) / 2) - panelMargin * 2)
            : Math.round(resW * 0.62)
          : Math.round(resW * (isLandscape ? 0.6 : 0.92));
        const boxW = Math.max(
          200,
          Math.min(resW - panelMargin * 2, chat.panel_width > 0 ? chat.panel_width : autoW),
        );
        const fontSize = clamp(chat.font_size || 22, 8, 96);
        const lineH = Math.round(fontSize * 1.55);
        const nameLineH = Math.round(fontSize * 0.82 * 1.3);
        const autoH = isBroadcast
          ? Math.round(resH * 0.44)
          : chat.max_lines * (32 + nameLineH + lineH * 2) + 32;
        const boxH =
          chat.panel_height > 0
            ? Math.max(80, Math.min(resH - panelMargin * 2, chat.panel_height))
            : Math.min(resH - panelMargin * 2, Math.max(120, autoH));
        const bounds = computeAnchoredBoxPercent({
          resW,
          resH,
          position: chat.position,
          margin: panelMargin,
          offsetX: chat.offset_x,
          offsetY: chat.offset_y,
          boxW,
          boxH,
        });
        const layer = OverlayLayerSchema.parse({
          id: LEGACY_LAYER_IDS.chat,
          name: 'Live-Chat',
          kind: 'chat',
          enabled: true,
          visible_when: 'always',
          z_index: 35,
          ...bounds,
          opacity: clamp(chat.bubble_opacity ?? 1, 0, 1),
          chat_style: chat.style,
          chat_max_lines: clamp(chat.max_lines || 8, 1, 30),
          chat_show_timestamps: Boolean(chat.show_timestamps),
          chat_show_tiers: Boolean(chat.show_badges && chat.show_tiers),
          chat_show_stats: Boolean(chat.show_stats),
          chat_name_colors: chat.name_colors !== false,
          style: {
            bg_color: chat.box_color || 'black@0.45',
            border_color: 'rgba(255,255,255,0.12)',
            border_width: 0,
            border_radius: chat.style === 'panel' ? 12 : 10,
            text_color: chat.font_color || '#ffffff',
            font_size: fontSize,
            padding: 12,
          },
          animation: { enter: 'none', enter_ms: 0, loop: 'none' },
        });
        addLayerIfSlotFree(layers, layer, migratedIds);
        existingIds.add(layer.id);
      }
      chat.chat_monitor_enabled = false;
    }

    chat.enabled = false;
    changed = true;
  }

  const ga = overlays.gift_alerts;
  if (ga?.enabled) {
    if (!existingIds.has(LEGACY_LAYER_IDS.giftAlerts)) {
      const fontSize = clamp(ga.font_size || 22, 10, 72);
      const kickerSize = Math.max(10, Math.round(fontSize * 0.58));
      const padY = Math.max(10, Math.round(fontSize * 0.52));
      const iconSize = ga.show_icon ? Math.round(fontSize * 1.95) : 0;
      const textAreaH = Math.round(kickerSize * 1.3 + fontSize * 1.32 + 4);
      const boxH = padY * 2 + Math.max(iconSize, textAreaH);
      const boxW = Math.max(200, Math.min(Math.max(200, resW - ga.margin * 2), ga.width));
      const bounds = computeAnchoredBoxPercent({
        resW,
        resH,
        position: ga.position,
        margin: ga.margin,
        offsetX: ga.offset_x,
        offsetY: ga.offset_y,
        boxW,
        boxH,
      });
      const layer = OverlayLayerSchema.parse({
        id: LEGACY_LAYER_IDS.giftAlerts,
        name: 'Gift-Alerts',
        kind: 'gift_alerts',
        enabled: true,
        visible_when: 'always',
        z_index: 60,
        ...bounds,
        opacity: 1,
        text: ga.template || DEFAULT_GIFT_ALERT_TEMPLATE,
        gift_min_coins: clamp(ga.min_coins || 1, 1, 1_000_000),
        gift_duration_ms: clamp(ga.duration_ms || 4500, 1000, 30_000),
        gift_combo_window_ms: clamp(ga.combo_window_ms ?? 3000, 0, 15_000),
        gift_show_icon: Boolean(ga.show_icon),
        gift_match_all_streamers: Boolean(ga.match_all_streamers),
        gift_soundboard_sound_id: ga.soundboard_sound_id || '',
        gift_animation: ga.animation || 'slide_up',
        style: {
          bg_color: ga.bg_color,
          border_color: ga.border_color,
          border_width: 1.5,
          border_radius: 12,
          glow_color: ga.glow_color,
          accent_color: ga.accent_color,
          text_color: ga.text_color,
          font_size: fontSize,
          padding: Math.max(10, Math.round(fontSize * 0.65)),
        },
        animation: { enter: 'none', enter_ms: 0, loop: 'none' },
      });
      addLayerIfSlotFree(layers, layer, migratedIds);
      existingIds.add(layer.id);
    }
    ga.enabled = false;
    changed = true;
  }

  return { changed, migratedIds };
}
