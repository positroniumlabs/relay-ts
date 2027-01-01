import type { OverlayLayer } from '../config/schema.js';
import type { VideoRect } from './layer-bounds.js';

export type VideoSourceSlot = 'primary' | 'pip';
export type VideoFitMode = 'contain' | 'cover' | 'fill';

export interface VideoCropRect {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface CompositorVideoLayerSpec {
  id: string;
  source: VideoSourceSlot;
  enabled: boolean;
  z_index: number;
  x: number;
  y: number;
  width: number;
  height: number;
  fit: VideoFitMode;
  crop: VideoCropRect;
  opacity: number;
  border_radius: number;
  border_width: number;
  border_color: string;
  glow_color: string;
}

export interface LegacyVideoLayoutLike {
  enabled?: boolean;
  scale?: number;
  position_x?: number;
  position_y?: number;
}

export function isVideoLayer(layer: Pick<OverlayLayer, 'kind'>): boolean {
  return layer.kind === 'video';
}

export function createPrimaryVideoLayer(overrides: Partial<OverlayLayer> = {}): OverlayLayer {
  return {
    id: 'video-main',
    name: 'Hauptvideo',
    kind: 'video',
    enabled: true,
    locked: false,
    visible_when: 'always',
    z_index: 10,
    x: 0,
    y: 0,
    width: 100,
    height: 100,
    opacity: 1,
    text: '',
    subtext: '',
    speed: 90,
    separator: '   •   ',
    goal_source: 'coins',
    goal_target: 10000,
    goal_value: 0,
    goal_unit: 'Coins',
    show_percent: true,
    show_goal_bar: false,
    queue_max_entries: 5,
    leaderboard_max_entries: 10,
    chat_style: 'bubbles',
    chat_max_lines: 8,
    chat_show_timestamps: false,
    chat_show_tiers: true,
    chat_show_stats: false,
    chat_name_colors: true,
    gift_min_coins: 1,
    gift_duration_ms: 4500,
    gift_combo_window_ms: 3000,
    gift_show_icon: true,
    gift_match_all_streamers: false,
    gift_soundboard_sound_id: '',
    gift_animation: 'slide_up',
    countdown_mode: 'duration',
    countdown_seconds: 300,
    countdown_started_at: '',
    countdown_until: '',
    frame_style: 'solid',
    frame_follow_video: true,
    frame_padding: 0,
    media_id: '',
    media_fit: 'contain',
    video_source: 'primary',
    video_fit: 'contain',
    video_crop: { top: 0, right: 0, bottom: 0, left: 0 },
    video_aspect_lock: true,
    avoid_video: false,
    wow_media_variant: 'render',
    match_source_mode: 'auto',
    orion_layout: 'grid',
    orion_columns: 0,
    orion_metrics: [
      'latest_viewers',
      'peak_viewers',
      'like_delta',
      'chats',
      'gifts',
      'gift_diamond_delta',
    ],
    orion_show_header: true,
    orion_show_handle: true,
    orion_show_live_badge: true,
    orion_show_dividers: true,
    orion_compact_numbers: false,
    orion_highlight_metric: 'first',
    wow_flip_x: false,
    wow_show_portrait: true,
    wow_show_extra: true,
    style: {
      bg_color: 'rgba(0,0,0,0)',
      bg_gradient_end: '',
      bg_gradient_direction: 'diagonal',
      border_color: '#3b82f6@0.8',
      border_width: 0,
      border_radius: 0,
      glow_color: '',
      accent_bar: 'none',
      accent_bar_width: 5,
      text_color: '#ffffff',
      subtext_color: 'rgba(226,232,240,0.78)',
      accent_color: '#3b82f6',
      track_color: 'rgba(255,255,255,0.14)',
      font_size: 16,
      subtext_size: 14,
      font_weight: 'bold',
      align: 'left',
      vertical_align: 'middle',
      line_gap: 4,
      text_shadow: false,
      padding: 0,
    },
    animation: { enter: 'none', enter_ms: 0, loop: 'none' },
    ...overrides,
  };
}

/**
 * Converts a legacy `video.layout` ({ enabled, scale, position_x, position_y })
 * into a first-class `kind: 'video'` layer box.
 */
export function videoLayerFromLegacyLayout(layout?: LegacyVideoLayoutLike | null): OverlayLayer {
  if (!layout?.enabled) {
    return createPrimaryVideoLayer();
  }
  const scale = Math.max(20, Math.min(400, Number(layout.scale ?? 100)));
  const posX = Math.max(0, Math.min(100, Number(layout.position_x ?? 50)));
  const posY = Math.max(0, Math.min(100, Number(layout.position_y ?? 50)));
  if (scale <= 100) {
    const x = Math.round((((100 - scale) * posX) / 100) * 10) / 10;
    const y = Math.round((((100 - scale) * posY) / 100) * 10) / 10;
    return createPrimaryVideoLayer({
      x,
      y,
      width: scale,
      height: scale,
      video_fit: 'contain',
    });
  }
  // Scale > 100% in legacy layout acted like zoomed cover crop inside full canvas.
  return createPrimaryVideoLayer({
    x: 0,
    y: 0,
    width: 100,
    height: 100,
    video_fit: 'cover',
  });
}

export function extractCompositorVideoSpecs(
  layers: readonly OverlayLayer[],
): CompositorVideoLayerSpec[] {
  return [...layers]
    .filter((layer) => layer.kind === 'video' && layer.enabled)
    .sort((a, b) => a.z_index - b.z_index)
    .map((layer) => ({
      id: layer.id,
      source: layer.video_source ?? 'primary',
      enabled: layer.enabled,
      z_index: layer.z_index,
      x: layer.x,
      y: layer.y,
      width: layer.width,
      height: layer.height,
      fit: layer.video_fit ?? 'contain',
      crop: layer.video_crop ?? { top: 0, right: 0, bottom: 0, left: 0 },
      opacity: layer.opacity,
      border_radius: layer.style.border_radius ?? 0,
      border_width: layer.style.border_width ?? 0,
      border_color: layer.style.border_color ?? '#3b82f6',
      glow_color: layer.style.glow_color ?? '',
    }));
}

/** Minimum z_index among active video layers (layers below this render in Underlay). */
export function resolveMinVideoZIndex(layers: readonly OverlayLayer[]): number {
  let minZ = Number.POSITIVE_INFINITY;
  let found = false;
  for (const layer of layers) {
    if (layer.kind === 'video' && layer.enabled) {
      found = true;
      if (layer.z_index < minZ) minZ = layer.z_index;
    }
  }
  return found ? minZ : Number.NEGATIVE_INFINITY;
}

/**
 * Computes the destination pixel rectangle on the output canvas for a given video layer,
 * preserving the source aspect ratio when `fit === 'contain'`.
 */
export function computeVideoLayerRect(
  canvasW: number,
  canvasH: number,
  layer: Pick<OverlayLayer, 'x' | 'y' | 'width' | 'height' | 'video_fit' | 'video_aspect_lock'>,
  sourceAspect = '9:16',
): VideoRect {
  const boxX = Math.round((canvasW * Math.max(0, Math.min(100, layer.x))) / 100);
  const boxY = Math.round((canvasH * Math.max(0, Math.min(100, layer.y))) / 100);
  const boxW = Math.max(24, Math.round((canvasW * Math.max(2, Math.min(100, layer.width))) / 100));
  const boxH = Math.max(24, Math.round((canvasH * Math.max(2, Math.min(100, layer.height))) / 100));

  const fit = layer.video_fit ?? 'contain';
  if (fit !== 'contain' || layer.video_aspect_lock === false) {
    return { x: boxX, y: boxY, w: boxW, h: boxH };
  }

  const [aw, ah] = sourceAspect.split(':').map(Number);
  const ratio = aw && ah && Number.isFinite(aw) && Number.isFinite(ah) && ah > 0 ? aw / ah : canvasW / canvasH;
  let w = boxW;
  let h = Math.round(w / ratio);
  if (h > boxH) {
    h = boxH;
    w = Math.round(h * ratio);
  }
  return {
    x: boxX + Math.round((boxW - w) / 2),
    y: boxY + Math.round((boxH - h) / 2),
    w: Math.max(24, w),
    h: Math.max(24, h),
  };
}
