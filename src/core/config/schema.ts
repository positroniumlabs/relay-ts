import { DEFAULT_CHATBOT_POINTS_PER_INTERVAL, MAX_CHATBOT_BET, MAX_CHATBOT_POINTS_PER_INTERVAL } from '../../shared/chatbot-points.js';
import { longBetSettings } from '../../shared/longbets.js';
import {
  CHATBOT_BUILT_IN_COMMANDS,
  CHATBOT_COMMAND_NAME_REGEX,
  getBuiltInCommandTriggers,
  type ChatbotBuiltInCommandId,
} from '../../shared/chatbot-commands.js';
import {
  CHATBOT_MESSAGE_TEMPLATES,
  type ChatbotMessageTemplateId,
} from '../../shared/chatbot-templates.js';
import { chatbotShopNameKey, MAX_CHATBOT_SHOP_ALIAS_LENGTH, MAX_CHATBOT_SHOP_ITEMS, MAX_CHATBOT_SHOP_NAME_LENGTH } from '../../shared/chatbot-shop.js';
import { DEFAULT_DELAY_MIB, requiredDelayMiB } from '../../shared/compositor-budget.js';
import { z } from 'zod';

export const POSITIONS = ['top-left', 'top-right', 'bottom-left', 'bottom-right'] as const;
export const QUALITIES = ['best', '1080p', '720p', '480p', '360p'] as const;
export const RESOLUTIONS = [
  '720x1280',
  '1280x720',
  '1080x1920',
  '1920x1080',
  '1600x900',
] as const;
export const PRESETS = ['ultrafast', 'veryfast', 'faster', 'fast', 'medium'] as const;
export const VIDEO_TUNES = ['zerolatency', 'film', 'animation', 'off'] as const;
/** Video encoders selectable in the dashboard; `auto` probes at startup. */
export const VIDEO_ENCODERS = ['auto', 'libx264', 'h264_qsv', 'h264_nvenc', 'h264_amf'] as const;

export type VideoPreset = (typeof PRESETS)[number];
export type VideoTuneSetting = (typeof VIDEO_TUNES)[number];
export type VideoEncoderSetting = (typeof VIDEO_ENCODERS)[number];

const PositionSchema = z.enum(POSITIONS);
const ColorSchema = z
  .string()
  .regex(/^(#?[0-9a-fA-F]{6}(@[0-9.]+)?|[a-zA-Z]+(@[0-9.]+)?)$/, 'Ungültige Farbe');

/** @deprecated Visual chat fields migrated to Ebenen Pro (`kind: 'chat'`, HUD layers). Connection settings remain active. */
export const ChatOverlaySchema = z.object({
  enabled: z.boolean().default(false),
  engine: z.preprocess((val) => (val === 'drawtext' ? 'canvas' : val), z.enum(['canvas']).default('canvas')),
  position: PositionSchema.default('bottom-left'),
  style: z.enum(['bubbles', 'panel', 'minimal']).default('bubbles'),
  layout_mode: z.preprocess(
    (val) => (val === 'pillar_monitor' || val === 'starship_cockpit' ? 'glass_minimal' : val),
    z.enum(['standard', 'glass_minimal', 'ultra_clean']).default('standard'),
  ),
  top_banner_enabled: z.boolean().default(true),
  status_position: PositionSchema.default('top-left'),
  status_offset_x: z.number().int().min(-1920).max(1920).default(0),
  status_offset_y: z.number().int().min(-1080).max(1080).default(0),
  status_font_size: z.number().int().min(0).max(72).default(0),
  chat_monitor_enabled: z.boolean().default(true),
  banner_show_stats: z.boolean().default(true),
  banner_show_goal: z.boolean().default(true),
  earnings_hud_position: PositionSchema.default('top-right'),
  earnings_hud_offset_x: z.number().int().min(-1920).max(1920).default(0),
  earnings_hud_offset_y: z.number().int().min(-1080).max(1080).default(0),
  earnings_hud_font_size: z.number().int().min(0).max(72).default(0),
  music_overlay_enabled: z.boolean().default(true),
  music_position: PositionSchema.default('top-right'),
  music_offset_x: z.number().int().min(-1920).max(1920).default(0),
  music_offset_y: z.number().int().min(-1080).max(1080).default(54),
  music_font_size: z.number().int().min(0).max(72).default(0),
  max_lines: z.number().int().min(1).max(30).default(8),
  max_messages: z.number().int().min(1).max(100).default(30),
  max_age_seconds: z.number().int().min(0).max(3600).default(0),
  panel_height: z.number().int().min(0).max(1920).default(0),
  font_size: z.number().int().min(8).max(96).default(22),
  font_color: ColorSchema.default('white'),
  box_color: ColorSchema.default('black@0.45'),
  bubble_opacity: z.number().min(0).max(1).default(1),
  panel_width: z.number().int().min(0).max(1920).default(0),
  render_fps: z.number().int().min(1).max(30).default(10),
  show_timestamps: z.boolean().default(false),
  show_badges: z.boolean().default(true),
  show_tiers: z.boolean().default(true),
  show_stats: z.boolean().default(false),
  /** Regie queue in the chat overlay, below the chat or centered in pillar mode (#97). */
  queue_enabled: z.boolean().default(false),
  queue_position: PositionSchema.default('bottom-right'),
  queue_width: z.number().int().min(0).max(1920).default(0),
  queue_max_entries: z.number().int().min(1).max(10).default(5),
  queue_font_size: z.number().int().min(0).max(72).default(0),
  queue_font_color: ColorSchema.default('white'),
  queue_active_color: ColorSchema.default('#00f0ff'),
  queue_box_color: ColorSchema.default('black@0.45'),
  queue_show_box: z.boolean().default(true),
  queue_offset_x: z.number().int().min(-1920).max(1920).default(0),
  queue_offset_y: z.number().int().min(-1080).max(1080).default(0),
  show_earnings_card: z.boolean().default(false),
  earnings_card_interval_seconds: z.number().int().min(10).max(3600).default(120),
  name_colors: z.boolean().default(true),
  offset_x: z.number().int().min(-1920).max(1920).default(0),
  offset_y: z.number().int().min(-1080).max(1080).default(0),
  api_url: z.string().default(''),
  api_key: z.string().default(''),
  poll_interval: z.number().min(1).max(60).default(3),
  delay: z.number().min(0).max(300).default(0),
});

export const OverlayLayerKindSchema = z.enum([
  'video',
  'card',
  'text',
  'ticker',
  'progress_bar',
  'countdown',
  'video_frame',
  'media',
  'status_hud',
  'autolive_hud',
  'shutdown_countdown',
  'earnings_hud',
  'music_hud',
  'queue_hud',
  'match_hud',
  'chat',
  'chatbot',
  'chatbot_longbets',
  'chatbot_leaderboard',
  'gift_alerts',
  'silvester_effects',
  'silvester_countdown',
]);

export const OverlayLayerSilvesterEffectSchema = z.enum([
  'fireworks',
  'confetti',
  'sparkles',
  'mixed',
]);
export const OverlayLayerSilvesterIntensitySchema = z.enum(['low', 'medium', 'high']);

export const OverlayLayerMediaFitSchema = z.enum(['contain', 'cover', 'fill']);
export const OverlayLayerWowMediaVariantSchema = z.enum(['render', 'bust', 'avatar']);
export const OverlayLayerVideoSourceSchema = z.enum(['primary', 'pip']);
export const OverlayLayerVideoCropSchema = z.object({
  top: z.number().min(0).max(45).default(0),
  right: z.number().min(0).max(45).default(0),
  bottom: z.number().min(0).max(45).default(0),
  left: z.number().min(0).max(45).default(0),
});

export const OverlayLayerFrameStyleSchema = z.enum([
  'solid',
  'gradient',
  'corners',
  'double',
  'neon_pulse',
]);

export const OverlayLayerVisibilitySchema = z.enum([
  'always',
  'live',
  'paused',
  'disconnect',
  'offline',
  'manual_pause',
  'media_playing',
  'music_playing',
  'music_paused',
  'soundboard_active',
  'queue_active',
  'chat_active',
  'recording',
  'gift_received',
  'earnings_available',
  'streamer_selected',
  'auto_live_enabled',
  'shutdown_countdown_active',
  'in_match',
]);

export const OverlayLayerAlignSchema = z.enum(['left', 'center', 'right']);
export const OverlayLayerEnterSchema = z.enum([
  'none',
  'fade',
  'slide_left',
  'slide_right',
  'slide_up',
  'slide_down',
  'scale',
]);
export const OverlayLayerLoopSchema = z.enum(['none', 'pulse', 'glow']);
export const OverlayLayerGoalSourceSchema = z.enum([
  'manual',
  'coins',
  'net',
  'viewers',
  'gifts',
  'followers',
  'session_coins',
  'peak_viewers',
  'chat_messages',
  'unique_chatters',
  'silvester_raketen',
]);
export const OverlayLayerCountdownModeSchema = z.enum(['duration', 'until', 'session_uptime']);

export const OverlayLayerStyleSchema = z.object({
  bg_color: z.string().max(64).default('rgba(15,23,42,0.82)'),
  bg_gradient_end: z.string().max(64).default(''),
  bg_gradient_direction: z.enum(['diagonal', 'horizontal', 'vertical']).default('diagonal'),
  border_color: z.string().max(64).default('rgba(59,130,246,0.45)'),
  border_width: z.number().min(0).max(32).default(1),
  border_radius: z.number().min(0).max(200).default(8),
  glow_color: z.string().max(64).default(''),
  accent_bar: z.enum(['none', 'left', 'top', 'right', 'bottom']).default('none'),
  accent_bar_width: z.number().int().min(1).max(32).default(5),
  text_color: z.string().max(64).default('#ffffff'),
  subtext_color: z.string().max(64).default('rgba(226,232,240,0.78)'),
  accent_color: z.string().max(64).default('#3b82f6'),
  track_color: z.string().max(64).default('rgba(255,255,255,0.14)'),
  font_size: z.number().int().min(8).max(160).default(24),
  subtext_size: z.number().int().min(8).max(120).default(16),
  font_weight: z.enum(['normal', 'bold']).default('bold'),
  align: OverlayLayerAlignSchema.default('left'),
  vertical_align: z.enum(['top', 'middle', 'bottom']).default('middle'),
  line_gap: z.number().int().min(0).max(40).default(4),
  text_shadow: z.boolean().default(false),
  padding: z.number().int().min(0).max(80).default(14),
});

export const OverlayLayerAnimationSchema = z.object({
  enter: OverlayLayerEnterSchema.default('fade'),
  enter_ms: z.number().int().min(0).max(3000).default(250),
  loop: OverlayLayerLoopSchema.default('none'),
});

export const OverlayLayerSchema = z.object({
  id: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[a-zA-Z0-9_-]+$/, 'Layer-ID darf nur Buchstaben, Zahlen, _ und - enthalten'),
  name: z.string().min(1).max(80).default('Ebene'),
  kind: OverlayLayerKindSchema.default('text'),
  enabled: z.boolean().default(true),
  locked: z.boolean().default(false),
  visible_when: OverlayLayerVisibilitySchema.default('always'),
  z_index: z.number().int().min(0).max(500).default(10),
  x: z.number().min(0).max(100).default(4),
  y: z.number().min(0).max(100).default(4),
  width: z.number().min(2).max(100).default(36),
  height: z.number().min(2).max(100).default(10),
  opacity: z.number().min(0).max(1).default(1),
  text: z.string().max(4000).default(''),
  subtext: z.string().max(500).default(''),
  speed: z.number().min(10).max(800).default(90),
  separator: z.string().max(40).default('   •   '),
  goal_source: OverlayLayerGoalSourceSchema.default('coins'),
  goal_target: z.number().min(1).max(1_000_000_000).default(10000),
  goal_value: z.number().min(0).max(1_000_000_000).default(0),
  goal_unit: z.string().max(32).default('Coins'),
  show_percent: z.boolean().default(true),
  show_goal_bar: z.boolean().default(false),
  queue_max_entries: z.number().int().min(1).max(10).default(5),
  leaderboard_max_entries: z.number().int().min(1).max(10).default(10),
  chat_style: z.enum(['bubbles', 'panel', 'minimal']).default('bubbles'),
  chat_max_lines: z.number().int().min(1).max(30).default(8),
  chat_show_timestamps: z.boolean().default(false),
  chat_show_tiers: z.boolean().default(true),
  chat_show_stats: z.boolean().default(false),
  chat_name_colors: z.boolean().default(true),
  gift_min_coins: z.number().int().min(1).max(1_000_000).default(1),
  gift_duration_ms: z.number().int().min(1000).max(30_000).default(4500),
  gift_combo_window_ms: z.number().int().min(0).max(15_000).default(3000),
  gift_show_icon: z.boolean().default(true),
  gift_match_all_streamers: z.boolean().default(false),
  gift_soundboard_sound_id: z.string().max(64).default(''),
  gift_animation: z.enum(['fade', 'slide_up', 'scale']).default('slide_up'),
  countdown_mode: OverlayLayerCountdownModeSchema.default('duration'),
  countdown_seconds: z.number().int().min(0).max(86400).default(300),
  countdown_started_at: z.string().max(64).default(''),
  countdown_until: z.string().max(64).default(''),
  frame_style: OverlayLayerFrameStyleSchema.default('solid'),
  frame_follow_video: z.boolean().default(true),
  frame_padding: z.number().int().min(-40).max(80).default(0),
  media_id: z.string().max(64).default(''),
  media_fit: OverlayLayerMediaFitSchema.default('contain'),
  video_source: OverlayLayerVideoSourceSchema.default('primary'),
  video_fit: OverlayLayerMediaFitSchema.default('contain'),
  video_crop: OverlayLayerVideoCropSchema.default({ top: 0, right: 0, bottom: 0, left: 0 }),
  video_aspect_lock: z.boolean().default(true),
  avoid_video: z.boolean().default(false),
  wow_media_variant: OverlayLayerWowMediaVariantSchema.default('render'),
  wow_flip_x: z.boolean().default(false),
  wow_show_portrait: z.boolean().default(true),
  wow_show_extra: z.boolean().default(true),
  match_source_mode: z.preprocess((value) => value === 'toktracker' ? 'external' : value,
    z.enum(['auto', 'external', 'webcast']).default('auto')),
  silvester_effect: OverlayLayerSilvesterEffectSchema.default('fireworks'),
  silvester_intensity: OverlayLayerSilvesterIntensitySchema.default('medium'),
  silvester_target: z.string().max(64).default(''),
  silvester_celebration_seconds: z.number().int().min(10).max(600).default(120),
  silvester_gift_fireworks: z.boolean().default(true),
  silvester_gift_min_coins: z.number().int().min(1).max(1_000_000).default(50),
  style: OverlayLayerStyleSchema.default(OverlayLayerStyleSchema.parse({})),
  animation: OverlayLayerAnimationSchema.default(OverlayLayerAnimationSchema.parse({})),
});

export type OverlayLayer = z.infer<typeof OverlayLayerSchema>;
export type OverlayLayerKind = z.infer<typeof OverlayLayerKindSchema>;
export type OverlayLayerVisibility = z.infer<typeof OverlayLayerVisibilitySchema>;

export function createDefaultPrimaryVideoLayer(): OverlayLayer {
  return OverlayLayerSchema.parse({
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
    video_source: 'primary',
    video_fit: 'contain',
    video_crop: { top: 0, right: 0, bottom: 0, left: 0 },
    video_aspect_lock: true,
    style: {
      bg_color: 'rgba(0,0,0,0)',
      bg_gradient_end: '',
      border_color: '#3b82f6@0.8',
      border_width: 0,
      border_radius: 0,
      glow_color: '',
      padding: 0,
    },
    animation: { enter: 'none', enter_ms: 0, loop: 'none' },
  });
}

export const OverlaysSchema = z.object({
  version: z.literal(2).optional(),
  chat: ChatOverlaySchema.optional(),
  layers: z.array(OverlayLayerSchema).max(40).optional(),
});

export const OverlaysSettingsSchema = z.object({
  version: z.literal(2).default(2),
  chat: ChatOverlaySchema.default(ChatOverlaySchema.parse({})),
  layers: z.array(OverlayLayerSchema).max(40).default(() => [createDefaultPrimaryVideoLayer()]),
});

export const StreamerFieldsSchema = z
  .object({
    id: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[a-z0-9][a-z0-9_-]*$/, 'ID darf nur a-z, 0-9, _ und - enthalten'),
    name: z.string().min(1).max(120),
    tiktok: z.string().min(1).max(300),
    youtube_key: z.string().max(300).optional(),
    youtube_key_env: z.string().max(120).optional(),
    quality: z.enum(QUALITIES).default('best'),
    auto_start: z.boolean().default(false),
    preferred: z.boolean().default(false),
    /** Explicitly monitored in the OnlineMonitor paced check pool. */
    monitored: z.boolean().default(false),
    /** Lower values win for auto-start and preferred-streamer takeover. */
    priority: z.number().int().min(0).max(999).default(0),
    enabled: z.boolean().default(true),
    own_stream: z.boolean().default(false),
    group: z.string().trim().max(64).default(''),
    /** TikTok account whose session is used for this streamer ('' = active account). */
    tiktok_account: z.string().trim().max(64).default(''),
    youtube_title_template: z.string().max(200).optional(),
    youtube_description_note: z.string().max(2000).optional(),
    source: z.enum(['manual', 'discovery']).optional(),
    // Kept for compatibility with the Python restreamer configuration.
    video_mode: z.enum(['copy', 'reencode']).default('copy'),
  })
  .passthrough();

export const StreamerSchema = StreamerFieldsSchema;

export const StreamerUpdateSchema = z
  .object({
    name: z.string().min(1).max(120).optional(),
    tiktok: z.string().min(1).max(300).optional(),
    youtube_key: z.string().max(300).optional(),
    youtube_key_env: z.string().max(120).optional(),
    quality: z.enum(QUALITIES).optional(),
    auto_start: z.boolean().optional(),
    preferred: z.boolean().optional(),
    monitored: z.boolean().optional(),
    priority: z.number().int().min(0).max(999).optional(),
    enabled: z.boolean().optional(),
    own_stream: z.boolean().optional(),
    group: z.string().trim().max(64).optional(),
    tiktok_account: z.string().trim().max(64).optional(),
    youtube_title_template: z.string().max(200).optional(),
    youtube_description_note: z.string().max(2000).optional(),
    source: z.enum(['manual', 'discovery']).optional(),
    video_mode: z.enum(['copy', 'reencode']).optional(),
  })
  .passthrough();

export const PlaylistSchema = z
  .object({
    id: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[a-z0-9][a-z0-9_-]*$/, 'Playlist-ID darf nur a-z, 0-9, _ und - enthalten'),
    name: z.string().min(1).max(120),
    channels: z.array(z.string().min(1)).min(1),
    auto_advance: z.boolean().default(true),
    wrap: z.boolean().default(false),
    advance_delay_seconds: z.number().min(0).max(600).default(5),
    end_after_minutes: z.number().min(1).max(1440).nullable().optional(),
    end_time: z
      .string()
      .regex(/^([01]?\d|2[0-3]):[0-5]\d$/, 'Uhrzeit muss HH:MM sein')
      .nullable()
      .optional(),
    youtube_key: z.string().max(300).optional(),
    youtube_key_env: z.string().max(120).optional(),
  })
  .passthrough();

export const PlaylistUpdateSchema = z
  .object({
    name: z.string().min(1).max(120).optional(),
    channels: z.array(z.string().min(1)).min(1).optional(),
    auto_advance: z.boolean().optional(),
    wrap: z.boolean().optional(),
    advance_delay_seconds: z.number().min(0).max(600).optional(),
    end_after_minutes: z.number().min(1).max(1440).nullable().optional(),
    end_time: z
      .string()
      .regex(/^([01]?\d|2[0-3]):[0-5]\d$/, 'Uhrzeit muss HH:MM sein')
      .nullable()
      .optional(),
    youtube_key: z.string().max(300).optional(),
    youtube_key_env: z.string().max(120).optional(),
  })
  .passthrough();

export const DelayBufferSettingsSchema = z.object({
  enabled: z.boolean().default(true),
  size: z.number().min(0).max(300).default(30),
  compositor_max_mib: z.number().int().min(1).max(65536).default(DEFAULT_DELAY_MIB),
  max_bytes: z.number().int().min(1).max(512).default(32),
  catchup_rate: z.number().min(1).max(1.1).default(1.01),
});

export const SOURCE_COOKIE_MODES = ['fallback', 'always', 'never'] as const;
export type SourceCookieMode = (typeof SOURCE_COOKIE_MODES)[number];

export const SourceSettingsSchema = z.object({
  // `on_reconnect` keeps the cheap `-c copy` for the initial pull and only
  // re-encodes once the source had to reconnect, so the relay always carries a
  // clean, keyframe-aligned stream and the sink does not stutter on mid-GOP
  // decode errors.
  reencode: z.enum(['off', 'always', 'on_reconnect']).default('on_reconnect'),
  // Cache resolved TikTok Live stream URIs for fast channel switching without
  // re-scraping TikTok on every switch (0 = off, default 3, max 30 minutes).
  uri_cache_minutes: z.number().int().min(0).max(30).default(3),
  // Controls whether TikTok session cookies are sent during stream resolution
  // and Webcast connections:
  // - `fallback`: Anonymous-first; only send cookies when required (e.g. 18+ / auth error).
  // - `always`: Legacy behavior; always attach the configured session cookie.
  // - `never`: Never send session cookies (18+ / login-only streams will fail).
  cookie_mode: z.enum(SOURCE_COOKIE_MODES).default('fallback'),
});

export const VideoSettingsSchema = z.object({
  resolution: z.enum(RESOLUTIONS).default('720x1280'),
  fps: z.number().int().min(1).max(60).default(25),
  video_bitrate: z.number().int().min(500).max(50_000).default(4000),
  audio_bitrate: z.number().int().min(32).max(320).default(128),
  preset: z.enum(PRESETS).default('veryfast'),
  tune: z.enum(VIDEO_TUNES).default('zerolatency'),
  encoder: z.enum(VIDEO_ENCODERS).default('auto'),
});

export const WatchdogSettingsSchema = z.object({
  stall_timeout: z.number().int().min(5).max(600).default(30),
  disconnect_stall_seconds: z.number().int().min(0).max(60).default(4),
  min_bitrate: z.number().int().min(0).max(100_000).default(500),
  min_source_rate_percent: z.number().int().min(0).max(200).default(85),
  interval: z.number().int().min(1).max(60).default(5),
  auto_reconnect: z.boolean().default(true),
  max_reconnect_delay: z.number().int().min(2).max(300).default(60),
});

export const AutoRefreshSettingsSchema = z.object({
  enabled: z.boolean().default(true),
  interval: z.number().int().min(1).max(720).default(20),
});

export const PauseSituationSchema = z.object({
  text: z.string().max(200).default(''),
  subtext: z.string().max(200).default(''),
  background: z.string().max(500).default(''),
  text_color: z.string().max(64).default(''),
  color: z
    .string()
    .regex(/^(0x[0-9a-fA-F]{6}|#[0-9a-fA-F]{6})$/, 'Farbe muss 0xRRGGBB oder #RRGGBB sein')
    .or(z.literal(''))
    .default(''),
  fit: z.enum(['cover', 'contain', 'stretch']).optional(),
});

export type PauseSituationKey = 'disconnect' | 'offline' | 'manual';

export const PauseSettingsSchema = z.object({
  enabled: z.boolean().default(true),
  text: z.string().max(200).default('Stream pausiert'),
  subtext: z.string().max(200).default('Gleich geht es weiter'),
  color: z
    .string()
    .regex(/^(0x[0-9a-fA-F]{6}|#[0-9a-fA-F]{6})$/, 'Farbe muss 0xRRGGBB oder #RRGGBB sein')
    .default('0x101820'),
  max_minutes: z.number().int().min(0).max(1440).default(15),
  grace_seconds: z.number().int().min(0).max(60).default(2),
  background: z.string().max(500).default(''),
  font: z.string().max(500).default(''),
  text_color: z.string().max(64).default('white'),
  fit: z.enum(['cover', 'contain', 'stretch']).default('cover'),
  disconnect_asset: z.string().max(500).default(''),
  disconnect_max_minutes: z.number().int().min(0).max(1440).default(5),
  situations: z
    .object({
      disconnect: PauseSituationSchema.default({
        text: 'Verbindung unterbrochen',
        subtext: 'Neuverbindung läuft – gleich geht es weiter.',
        background: '',
        text_color: '',
        color: '',
      }),
      offline: PauseSituationSchema.default({
        text: 'Streamer ist offline',
        subtext: 'Wir warten, bis der Stream wieder startet.',
        background: '',
        text_color: '',
        color: '',
      }),
      manual: PauseSituationSchema.default({
        text: 'Stream pausiert',
        subtext: 'Gleich geht es weiter.',
        background: '',
        text_color: '',
        color: '',
      }),
    })
    .default({
      disconnect: {
        text: 'Verbindung unterbrochen',
        subtext: 'Neuverbindung läuft – gleich geht es weiter.',
        background: '',
        text_color: '',
        color: '',
      },
      offline: {
        text: 'Streamer ist offline',
        subtext: 'Wir warten, bis der Stream wieder startet.',
        background: '',
        text_color: '',
        color: '',
      },
      manual: {
        text: 'Stream pausiert',
        subtext: 'Gleich geht es weiter.',
        background: '',
        text_color: '',
        color: '',
      },
    }),
});

export const StartupSettingsSchema = z.object({
  enabled: z.boolean().default(false),
  duration_seconds: z.number().int().min(0).max(300).default(10),
  text: z.string().max(200).default('Gleich geht’s los.'),
  subtext: z.string().max(200).default('Der Stream startet in wenigen Minuten.'),
  color: z
    .string()
    .regex(/^(0x[0-9a-fA-F]{6}|#[0-9a-fA-F]{6})$/, 'Farbe muss 0xRRGGBB oder #RRGGBB sein')
    .default('0x101820'),
  background: z.string().max(500).default(''),
  font: z.string().max(500).default(''),
  text_color: z.string().max(64).default('white'),
  fit: z.enum(['cover', 'contain', 'stretch']).default('cover'),
});

export const OnlineSettingsSchema = z.object({
  enabled: z.boolean().default(false),
  // Orion first, with direct TikTok checks for unknown handles.
  provider: z.preprocess((value) => value === 'toktracker' ? 'orion' : value,
    z.enum(['orion', 'external', 'tiktok']).default('orion')),
  // TikTok account for direct and fallback checks ('' = the active account).

  account_id: z.string().max(64).default(''),
  source_url: z.string().default(''),
  api_key: z.string().default(''),
  interval: z.number().int().min(10).max(3600).default(60),
  /** Max number of explicitly monitored streamers polled in the paced TikTok pool. */
  monitored_limit: z.number().int().min(1).max(500).default(50),
  /** Target full-cycle duration (minutes) for polling monitored uncached streamers. */
  monitored_cycle_minutes: z.number().int().min(1).max(120).default(10),
  auto_switch_preferred: z.boolean().default(false),
  preferred_auto_mode: z
    .preprocess(
      (val) => (val === 'idle_only' ? 'semi' : val === 'takeover' ? 'full' : val),
      z.enum(['off', 'assist', 'semi', 'full']),
    )
    .default('off'),
  /** Allow higher-priority preferred streamers to preempt an active preferred stream. */
  preempt_higher_priority: z.boolean().default(true),
  /** Legacy field kept optional for backwards-compatible YAML/API parsing. */
  assist_fallback_mode: z.enum(['off', 'idle_only', 'takeover', 'semi', 'full']).default('off'),
  /** Legacy field kept optional for backwards-compatible YAML/API parsing. */
  assist_fallback_offline_minutes: z.number().int().min(0).max(1440).default(0),
  /** Allow `semi`/`full` AutoLive to start a preferred streamer even when only a manual screen/pause is showing. */
  idle_allow_while_screen: z.boolean().default(false),
  /** Grace period (seconds) before a `full` AutoLive stream switches/stops after disconnect (0 = immediate). */
  autolive_disconnect_grace_seconds: z.number().int().min(0).max(300).default(45),
  /** Optional fallback channel (`"queue"` or `"playlist:<id>"`) when preferred streamers are offline in AutoLive. */
  offline_fallback_target: z.string().max(120).default(''),
});

export const ChatSettingsSchema = z.object({
  api_url: z.string().default(''),
  api_key: z.string().default(''),
});

export const StreamingSettingsSchema = z.object({
  title_template: z.string().max(200).default('{name} – LIVE'),
  global_key_enabled: z.boolean().default(false),
  global_youtube_key: z.string().max(300).default(''),
});

export const EarningsSettingsSchema = z.object({
  enabled: z.boolean().default(false),
  source_url: z.string().default(''),
  gift_source_url: z.string().default(''),
  api_key: z.string().default(''),
  interval: z.number().int().min(30).max(3600).default(300),
  gift_poll_interval: z.number().int().min(2).max(120).default(4),
  period: z.enum(['today', '24h', '7d', '30d', 'all']).default('today'),
  view: z.enum(['compact', 'standard', 'detailed']).default('standard'),
  overlay_enabled: z.boolean().default(false),
  overlay_position: PositionSchema.default('top-left'),
  overlay_template: z.string().max(2000).default('{net} € · {coins} Coins'),
  overlay_font_size: z.number().int().min(8).max(96).default(22),
  overlay_margin: z.number().int().min(0).max(200).default(32),
  overlay_offset_x: z.number().int().min(-1920).max(1920).default(0),
  overlay_offset_y: z.number().int().min(-1080).max(1080).default(0),
  overlay_font_color: ColorSchema.default('white'),
  overlay_box_color: ColorSchema.default('black@0.45'),
  overlay_show_box: z.boolean().default(true),
  goal_amount: z.number().min(0).max(1_000_000).default(0),
  goal_label: z.string().max(80).default('Tagesziel'),
  goal_bar_enabled: z.boolean().default(true),
});

export const TitleModuleSchema = z.object({
  id: z.string().trim().min(1).max(40),
  label: z.string().trim().min(1).max(60),
  enabled: z.boolean().default(true),
  value: z.string().max(120),
});

export const DescriptionModuleSchema = z.object({
  id: z.string().trim().min(1).max(40),
  label: z.string().trim().min(1).max(60),
  enabled: z.boolean().default(true),
  kind: z
    .enum(['intro', 'streamer_info', 'streamer_note', 'links', 'hashtags', 'custom'])
    .default('custom'),
  content: z.string().max(2000),
});

export const DEFAULT_TITLE_MODULES = [
  { id: 'streamer', label: 'Streamer-Name', enabled: true, value: '{streamer}' },
  { id: 'tiktok_title', label: 'TikTok-Titel', enabled: true, value: '{tiktok_title}' },
  { id: 'badge', label: 'LIVE-Tag', enabled: true, value: 'LIVE' },
  { id: 'date', label: 'Datum', enabled: false, value: '{date}' },
];

export const DEFAULT_DESCRIPTION_MODULES = [
  {
    id: 'intro',
    label: 'Einleitung',
    enabled: true,
    kind: 'intro' as const,
    content: 'Willkommen im Live-Restream von {streamer} (@{handle})!',
  },
  {
    id: 'streamer_info',
    label: 'Stream-Details',
    enabled: true,
    kind: 'streamer_info' as const,
    content: 'TikTok-Titel: {tiktok_title}\nKanal: {tiktok_url}\nGestartet am {date} um {time} Uhr',
  },
  {
    id: 'streamer_note',
    label: 'Streamer-Hinweis',
    enabled: true,
    kind: 'streamer_note' as const,
    content: '{streamer_note}',
  },
  {
    id: 'hashtags',
    label: 'Hashtags',
    enabled: true,
    kind: 'hashtags' as const,
    content: '#tiktoklive #livestream #{handle_clean}',
  },
];

export const BroadcastTemplateSchema = z.object({
  title_separator: z.string().max(12).default(' · '),
  title_modules: z.array(TitleModuleSchema).max(12).default(DEFAULT_TITLE_MODULES),
  description_modules: z.array(DescriptionModuleSchema).max(20).default(DEFAULT_DESCRIPTION_MODULES),
});

export function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export const AutoStartTimeWindowSchema = z.object({
  enabled: z.boolean().default(false),
  days: z.array(z.number().int().min(0).max(6)).min(1).max(7).default([0, 1, 2, 3, 4, 5, 6]),
  start_time: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Startzeit muss HH:MM sein')
    .default('18:00'),
  end_time: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Endzeit muss HH:MM sein')
    .default('23:00'),
  timezone: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .default('Europe/Berlin')
    .refine(isValidTimeZone, 'Ungültige Zeitzone'),
});

export const YouTubeAutomationSettingsSchema = z.object({
  auto_transition: z.boolean().default(true),
  auto_mode: z.enum(['off', 'relay_only', 'all']).default('relay_only'),
  auto_start: z.union([z.boolean(), z.enum(['off', 'always', 'window_only'])]).default(true),
  auto_stop: z.union([z.boolean(), z.enum(['off', 'always', 'idle_only'])]).default(true),
  auto_start_window_minutes: z.number().int().min(1).max(1440).default(30),
  auto_start_delay_seconds: z.number().int().min(0).max(3600).default(0),
  auto_stop_delay_seconds: z.number().int().min(0).max(3600).default(0),
  auto_stop_idle_minutes: z.number().int().min(0).max(1440).default(15),
  auto_transition_retries: z.number().int().min(0).max(10).default(2),
  auto_transition_backoff_seconds: z.number().int().min(1).max(60).default(3),
  auto_start_time_window: AutoStartTimeWindowSchema.default(AutoStartTimeWindowSchema.parse({})),
  /** Stop active AutoLive stream & complete broadcast when the Auto-Start time window ends. */
  auto_stop_on_window_end: z.boolean().default(false),
  auto_create_broadcast: z.boolean().default(false),
  /** Update broadcast title/description when active streamer changes (quota-guarded). */
  auto_update_metadata: z.boolean().default(true),
  /** When automatic metadata updates may trigger: only on real streamer change, on start+change, or off. */
  metadata_update_mode: z.enum(['on_streamer_change', 'always_on_start', 'off']).default('on_streamer_change'),
  /** Anchor `{time}`/`{date}` placeholders to broadcast start time or update on streamer switch. */
  metadata_time_mode: z.enum(['broadcast_start', 'switch_time']).default('broadcast_start'),
  /** Skip overwriting metadata when reconnecting/re-attaching to an already-live broadcast of the same streamer. */
  metadata_preserve_live_on_reconnect: z.boolean().default(true),
  /** Minimum interval in seconds between automatic metadata updates on the same broadcast. */
  metadata_update_cooldown_seconds: z.number().int().min(30).max(3600).default(120),
  /** Automatically render and upload an AUTOLIVE slate thumbnail on auto-created broadcasts. */
  auto_thumbnail: z.boolean().default(true),
  /** Also re-upload the AUTOLIVE slate thumbnail when switching streamers (+50 credits). */
  auto_thumbnail_on_switch: z.boolean().default(false),
  /** Daily YouTube Data API credit budget reserved for automatic metadata/thumbnail updates (0 = no cap). */
  metadata_daily_credit_limit: z.number().int().min(0).max(10000).default(2000),
  default_privacy: z.enum(['public', 'unlisted', 'private']).default('unlisted'),
  default_dvr: z.boolean().default(true),
  /**
   * Selected YouTube ingest (RTMP) endpoint for the sink. Empty keeps the
   * environment default (`media.youtubeRtmpUrl`); non-empty values must be
   * full rtmp:// or rtmps:// URLs.
   */
  rtmp_url: z
    .string()
    .max(500)
    .default('')
    .refine((value) => !value.trim() || /^rtmps?:\/\//i.test(value.trim()), {
      message: 'RTMP-Endpoint muss mit rtmp:// oder rtmps:// beginnen',
    }),
  broadcast_template: BroadcastTemplateSchema.default(BroadcastTemplateSchema.parse({})),
});

export const SecondarySinkSettingsSchema = z.object({
  enabled: z.boolean().default(false),
  provider: z.enum(['twitch', 'kick', 'custom']).default('twitch'),
  rtmp_url: z.string().max(500).default('rtmp://live.twitch.tv/app'),
  stream_key: z.string().max(300).default(''),
  mode: z.enum(['copy', 'reencode']).default('reencode'),
});

export const RecordingSettingsSchema = z.object({
  enabled: z.boolean().default(false),
  max_total_mb: z.number().int().min(0).max(1_000_000).default(10_240),
  min_free_mb: z.number().int().min(0).max(500_000).default(1024),
  auto_delete: z.boolean().default(false),
});

export const AudioSettingsSchema = z.object({
  normalize: z.enum(['off', 'loudnorm', 'dynaudnorm']).default('off'),
  target_lufs: z.number().min(-30).max(-6).default(-16),
  gain_db: z.number().min(-24).max(24).default(0),
  silence_detect: z.boolean().default(false),
  silence_threshold_db: z.number().min(-80).max(-10).default(-50),
  silence_seconds: z.number().int().min(2).max(300).default(15),
});

export const WEBHOOK_EVENTS = [
  'stream_error',
  'pause_limit',
  'reconnect_failed',
  'youtube_auth_required',
  'disk_warning',
  'audio_silence',
  'countdown_ended',
] as const;

export type WebhookEventType = (typeof WEBHOOK_EVENTS)[number];

export const WebhooksSettingsSchema = z.object({
  enabled: z.boolean().default(false),
  url: z.string().max(1000).default(''),
  format: z.enum(['generic', 'discord', 'slack']).default('generic'),
  secret: z.string().max(256).default(''),
  cooldown_seconds: z.number().int().min(0).max(3600).default(60),
  events: z
    .array(z.enum(WEBHOOK_EVENTS))
    .default(['stream_error', 'pause_limit', 'reconnect_failed', 'youtube_auth_required', 'disk_warning']),
});

export const LoggingSettingsSchema = z.object({
  log_level: z.enum(['debug', 'info', 'warn', 'error', 'silent']).default('info'),
  log_file_mb: z.number().int().min(1).max(1000).default(20),
  log_files: z.number().int().min(1).max(50).default(5),
});

export const DISCOVERY_PROVIDERS = ['live_page', 'room_info', 'search_api'] as const;
export type DiscoveryProviderName = (typeof DISCOVERY_PROVIDERS)[number];

export const DiscoverySettingsSchema = z.object({
  enabled: z.boolean().default(true),
  providers: z
    .array(z.enum(DISCOVERY_PROVIDERS))
    .default(['live_page', 'room_info', 'search_api']),
  cache_seconds: z.number().int().min(15).max(600).default(90),
  region: z.string().min(2).max(8).default('DE'),
  language: z.string().min(2).max(8).default('de'),
});

export const McpSettingsSchema = z.object({
  enabled: z.boolean().default(false),
  allow_destructive: z.boolean().default(false),
  require_auth: z.boolean().default(true),
  server_name: z.string().min(1).max(64).default('relay-mcp-server'),
});

export const RtmpIngestSettingsSchema = z.object({
  enabled: z.boolean().default(false),
  port: z.number().int().min(1).max(65535).default(1935),
  stream_key: z.string().max(256).default('gaming-live'),
  auto_takeover: z.boolean().default(true),
});

export const SinkSettingsSchema = z.object({
  /** How long the YouTube sink waits for a blocked RTMP write before it
   * aborts. Congestion windows of a few seconds are survived instead of
   * killing the stream. */
  rw_timeout_seconds: z.number().int().min(5).max(300).default(15),
});

export const SoundboardSettingsSchema = z.object({
  enabled: z.boolean().default(false),
  ducking: z.boolean().default(true),
  duck_db: z.number().min(-30).max(-3).default(-12),
  master_gain_db: z.number().min(-40).max(12).default(0),
  sfx_gain_db: z.number().min(-40).max(12).default(0),
  music_gain_db: z.number().min(-40).max(12).default(0),
  max_concurrent: z.number().int().min(1).max(16).default(4),
  cache_mb: z.number().int().min(16).max(1024).default(128),
});

export const MultiViewSettingsSchema = z.object({
  max_slots: z.number().int().min(1).max(4).default(4),
  keep_pip_on_switch: z.boolean().default(true),
});

export const ChatbotGambleSettingsSchema = z.object({
  enabled: z.boolean().default(true),
  min_bet: z.number().int().min(1).max(MAX_CHATBOT_BET).default(10),
  max_bet: z.number().int().min(1).max(MAX_CHATBOT_BET).default(10_000),
  win_chance_percent: z.number().int().min(1).max(100).default(48),
  jackpot_chance_percent: z.number().int().min(0).max(50).default(2),
});

export const ChatbotSlotsSettingsSchema = z.object({
  enabled: z.boolean().default(true),
  min_bet: z.number().int().min(1).max(MAX_CHATBOT_BET).default(10),
  max_bet: z.number().int().min(1).max(MAX_CHATBOT_BET).default(10_000),
  symbols: z.array(z.string().min(1).max(16)).min(2).max(12).default(['🍒', '🍋', '🔔', '⭐', '💎']),
  two_of_kind_multiplier: z.number().min(1).max(100).default(1.5),
  three_of_kind_multiplier: z.number().min(1).max(500).default(5),
  jackpot_symbol: z.string().min(1).max(16).default('💎'),
  jackpot_multiplier: z.number().min(1).max(1000).default(10),
});

export const ChatbotHeistSettingsSchema = z.object({
  enabled: z.boolean().default(true),
  min_bet: z.number().int().min(1).max(MAX_CHATBOT_BET).default(50),
  max_bet: z.number().int().min(1).max(MAX_CHATBOT_BET).default(5_000),
  join_seconds: z.number().int().min(5).max(300).default(60),
  cooldown_seconds: z.number().int().min(0).max(3600).default(300),
  success_chance_percent: z.number().int().min(1).max(100).default(55),
  payout_multiplier: z.number().min(1).max(100).default(2),
});

const ChatbotMessageModeSchema = z.enum(['default', 'overlay', 'chat', 'both']);
export const ChatbotChatProviderSchema = z.enum(['youtube_api', 'nightbot']);
export const ChatbotNightbotSettingsSchema = z.object({
  client_id: z.string().trim().max(256).default(''),
  client_secret: z.string().trim().max(512).default(''),
  redirect_uri: z.string().trim().max(512).default(''),
  chat_id: z.string().trim().max(128).default(''),
});
const ChatbotCommandNameSchema = z.string().trim().toLowerCase().regex(CHATBOT_COMMAND_NAME_REGEX);
const ChatbotRewardSchema = z.object({
  kind: z.enum(['sound', 'alert', 'scene']),
  target_id: z.string().trim().min(1).max(128),
});

const ChatbotAliasValueSchema = z
  .string()
  .trim()
  .toLowerCase()
  .refine(
    (val) => val === '' || CHATBOT_COMMAND_NAME_REGEX.test(val),
    'Befehlsname darf nur Kleinbuchstaben (inkl. äöüß), Ziffern, _ und - enthalten (max. 24 Zeichen).',
  );
const ChatbotCommandAliasesShape = Object.fromEntries(
  CHATBOT_BUILT_IN_COMMANDS.map((c) => [c.id, ChatbotAliasValueSchema.optional()]),
) as Record<ChatbotBuiltInCommandId, z.ZodOptional<typeof ChatbotAliasValueSchema>>;
export const ChatbotCommandAliasesSchema = z.object(ChatbotCommandAliasesShape).default({});

const ChatbotTemplateValueSchema = z.string().trim().max(240);
const ChatbotCommandTemplatesShape = Object.fromEntries(
  CHATBOT_MESSAGE_TEMPLATES.map((t) => [t.id, ChatbotTemplateValueSchema.optional()]),
) as Record<ChatbotMessageTemplateId, z.ZodOptional<typeof ChatbotTemplateValueSchema>>;
export const ChatbotCommandTemplatesSchema = z.object(ChatbotCommandTemplatesShape).default({});

export const ChatbotCommunitySettingsSchema = z.object({
  commands: z.array(z.object({
    name: ChatbotCommandNameSchema,
    text: z.string().trim().min(1).max(300),
    output: ChatbotMessageModeSchema.default('default'),
  })).max(30).default([]),
  timers: z.array(z.object({
    text: z.string().trim().min(1).max(300),
    interval_minutes: z.number().int().min(1).max(120),
    output: ChatbotMessageModeSchema.default('default'),
  })).max(12).default([]),
  shop: z.array(ChatbotRewardSchema.extend({
    kind: z.enum(['sound', 'alert']),
    name: z.string().trim().normalize()
      .min(1, 'Bitte gib einen Artikelnamen ein.')
      .max(MAX_CHATBOT_SHOP_NAME_LENGTH, `Artikelnamen dürfen höchstens ${MAX_CHATBOT_SHOP_NAME_LENGTH} Zeichen lang sein.`)
      .regex(/^[^\p{Cc}]+$/u, 'Der Artikelname muss in einer Zeile stehen.'),
    alias: z.string().trim().toLowerCase()
      .max(MAX_CHATBOT_SHOP_ALIAS_LENGTH, `Kürzel dürfen höchstens ${MAX_CHATBOT_SHOP_ALIAS_LENGTH} Zeichen lang sein.`)
      .regex(/^[a-z0-9_-]*$/, 'Kürzel dürfen nur A–Z, Ziffern, Bindestrich und Unterstrich enthalten.')
      .default(''),
    price: z.number().int().min(1).max(1_000_000),
    cooldown_seconds: z.number().int().min(5).max(3600).default(30),
  })).max(MAX_CHATBOT_SHOP_ITEMS).default([]),
  goal_reward: ChatbotRewardSchema.nullable().default(null),
}).refine(
  ({ commands }) => new Set(commands.map(({ name }) => name)).size === commands.length,
  { path: ['commands'], message: 'Befehlsnamen müssen eindeutig sein.' },
).refine(
  ({ shop }) => {
    const keys = shop.flatMap(({ name, alias }) => [chatbotShopNameKey(name), alias].filter(Boolean));
    return new Set(keys).size === keys.length;
  },
  { path: ['shop'], message: 'Artikelnamen und Kürzel müssen im Shop eindeutig sein und dürfen sich nicht überschneiden.' },
);

export type ChatbotCommunitySettings = z.infer<typeof ChatbotCommunitySettingsSchema>;

const ViewerCommandsSchema = z.object({
  sfx: z.boolean().default(false),
  sfx_page_size: z.number().int().min(1).max(5).default(3),
  song: z.boolean().default(false),
  song_time: z.boolean().default(true),
  wunsch: z.boolean().default(false),
  wish_price: z.number().int().min(1).max(1000000).default(100),
  help: z.boolean().default(false),
  help_custom: z.boolean().default(true),
});

const MinigamesSchema = z.object({
  raid: z.boolean().default(false),
  raid_hp: z.number().int().min(2).max(MAX_CHATBOT_BET).default(500),
  raid_max: z.number().int().min(1).max(MAX_CHATBOT_BET).default(200),
  raid_seconds: z.number().int().min(15).max(300).default(60),
  daily: z.boolean().default(false),
  streak: z.boolean().default(false),
  daily_points: z.number().int().min(1).max(100000).default(50),
  streak_bonus: z.number().int().min(0).max(10000).default(5),
  vote: z.boolean().default(false),
  vote_seconds: z.number().int().min(15).max(600).default(60),
  question: z.string().trim().min(1).max(50).default('Was spielen wir als Nächstes?'),
  choices: z.array(z.string().trim().min(1).max(20)).length(3)
    .refine(items => new Set(items.map(item => item.toLowerCase())).size === 3, 'Bitte drei unterschiedliche Antworten eingeben.')
    .default(['Musik', 'Quiz', 'Gaming']),
  wort: z.boolean().default(false),
  word_minutes: z.number().int().min(1).max(1440).default(15),
  word_seconds: z.number().int().min(10).max(120).default(30),
  word_points: z.number().int().min(1).max(100000).default(100),
  words: z.string().max(2000).trim().refine(value =>
    value.split(/[\s,]+/).every(word => /^[a-zäöüß]{3,24}$/i.test(word) && new Set(word.toLowerCase()).size > 1),
    'Bitte Wörter mit 3–24 Buchstaben und mindestens zwei verschiedenen Buchstaben eingeben.')
    .default('Kamera, Mikrofon, Mischpult, Sendung, Publikum, Aufnahme, Regie, Bildschirm'),
}).refine(data => !data.raid || data.raid_max < data.raid_hp, 'Der maximale Einsatz muss unter den Boss-HP liegen.');

const RestreamSchema = z.object({
  streamer: z.boolean().default(false),
  uptime: z.boolean().default(false),
  zuschauer: z.boolean().default(false),
  queue: z.boolean().default(false),
  next: z.boolean().default(false),
  wette: z.boolean().default(false),
  claim: z.boolean().default(false),
  announce: z.boolean().default(false),
  max_bet: z.number().int().min(1).max(MAX_CHATBOT_BET).default(5000),
  bet_cutoff_minutes: z.number().min(0).max(60).default(0),
  gift_coins: z.number().int().min(1).max(1000000).default(1000),
  claim_seconds: z.number().int().min(10).max(300).default(30),
  claim_points: z.number().int().min(1).max(100000).default(25),
});

const SilvesterGamesSchema = z.object({
  enabled: z.boolean().default(false),
  rakete: z.boolean().default(true),
  rakete_cost: z.number().int().min(0).max(100000).default(25),
  rakete_salvo_goal: z.number().int().min(2).max(100).default(10),
  rakete_salvo_bonus: z.number().int().min(0).max(100000).default(50),
  prost: z.boolean().default(true),
  prost_bonus: z.number().int().min(1).max(100000).default(50),
  prost_window_seconds: z.number().int().min(15).max(300).default(60),
  prost_midnight_auto: z.boolean().default(true),
  orakel: z.boolean().default(true),
  orakel_cooldown_minutes: z.number().int().min(1).max(180).default(10),
  orakel_max_bonus: z.number().int().min(0).max(10000).default(75),
  silvestertipp: z.boolean().default(true),
  tipp_prize: z.number().int().min(1).max(1000000).default(250),
});

export const ChatbotSettingsSchema = z.object({
  enabled: z.boolean().default(false),
  output_mode: z.enum(['overlay', 'chat', 'both']).default('overlay'),
  chat_provider: ChatbotChatProviderSchema.default('youtube_api'),
  nightbot: ChatbotNightbotSettingsSchema.default(ChatbotNightbotSettingsSchema.parse({})),
  overlay_duration_seconds: z.number().int().min(0).max(30).default(6),
  dry_run: z.boolean().default(false),
  allowlist_enabled: z.boolean().default(true),
  allowlist_channels: z.array(z.string().trim().min(1).max(128)).max(200).default([]),
  admin_allowlist_enabled: z.boolean().default(false),
  admin_allowlist_channels: z.array(z.string().trim().min(1).max(128)).max(200).default([]),
  blacklist_channels: z.array(z.string().trim().min(1).max(128)).max(200).default([]),
  leaderboard_blacklist: z.array(z.string().trim().min(1).max(128)).max(200).default([]),
  regie_chat: z.object({
    tiktok: z.boolean().default(false),
    youtube: z.boolean().default(false),
  }).default({ tiktok: false, youtube: false }),
  broadcast_id: z.string().trim().max(64).default(''),
  currency_name: z.string().trim().min(1).max(32).default('Coins'),
  command_prefix: z.string().trim().min(1).max(4).default('!'),
  viewer: ViewerCommandsSchema.default(ViewerCommandsSchema.parse({})),
  minigames: MinigamesSchema.default(MinigamesSchema.parse({})),
  longbets: longBetSettings.default(longBetSettings.parse({})),
  restream: RestreamSchema.default(RestreamSchema.parse({})),
  silvester: SilvesterGamesSchema.default(SilvesterGamesSchema.parse({})),
  command_aliases: ChatbotCommandAliasesSchema,
  command_templates: ChatbotCommandTemplatesSchema,
  daily_quota_budget: z.number().int().min(0).max(100_000).default(6_000),
  points_per_interval: z.number().int().min(0).max(MAX_CHATBOT_POINTS_PER_INTERVAL).default(DEFAULT_CHATBOT_POINTS_PER_INTERVAL),
  interval_minutes: z.number().int().min(1).max(120).default(5),
  points_per_message: z.number().int().min(0).max(1_000).default(0),
  message_award_cooldown_seconds: z.number().int().min(5).max(3600).default(60),
  subscriber_multiplier: z.number().min(1).max(10).default(1.5),
  user_cooldown_seconds: z.number().int().min(0).max(600).default(15),
  global_cooldown_seconds: z.number().int().min(0).max(60).default(2),
  chat_queue_overflow_threshold: z.number().int().min(0).max(50).default(3),
  gamble: ChatbotGambleSettingsSchema.default(ChatbotGambleSettingsSchema.parse({})),
  slots: ChatbotSlotsSettingsSchema.default(ChatbotSlotsSettingsSchema.parse({})),
  heist: ChatbotHeistSettingsSchema.default(ChatbotHeistSettingsSchema.parse({})),
  community: ChatbotCommunitySettingsSchema.default(ChatbotCommunitySettingsSchema.parse({})),
}).superRefine((data, ctx) => {
  const activeBuiltIns = new Set<string>();
  for (const def of CHATBOT_BUILT_IN_COMMANDS) {
    // Existing aliases precede the optional defaults added in later releases.
    if (!data.command_aliases[def.id] && activeBuiltIns.has(def.defaultName) &&
        ((def.group === 'longbets' && !data.longbets.enabled) ||
         (def.group === 'silvester' && (!data.silvester.enabled || !data.silvester[def.id])) ||
         (def.group === 'viewer' && !data.viewer[def.id]) ||
         (def.group === 'minigames' && !data.minigames[def.id]))) continue;
    for (const trigger of getBuiltInCommandTriggers(def.id, data.command_aliases)) {
      if (activeBuiltIns.has(trigger)) {
        ctx.addIssue({
          code: 'custom',
          path: ['command_aliases', def.id],
          message: `Befehlsname „${trigger}“ wird bereits von einem anderen System-Befehl verwendet.`,
        });
      }
      activeBuiltIns.add(trigger);
    }
  }
  for (let i = 0; i < data.community.commands.length; i += 1) {
    const custom = data.community.commands[i]!;
    const inactiveDefault = !Object.values(data.command_aliases).includes(custom.name) &&
      CHATBOT_BUILT_IN_COMMANDS.some((def) =>
        ((def.group === 'longbets' && !data.longbets.enabled) ||
         (def.group === 'silvester' && (!data.silvester.enabled || !data.silvester[def.id])) ||
         (def.group === 'restream' && !data.restream[def.id]) ||
         (def.group === 'minigames' && !data.minigames[def.id]) ||
         (def.group === 'viewer' && !data.viewer[def.id])) &&
        !data.command_aliases[def.id] && def.defaultName === custom.name);
    if (activeBuiltIns.has(custom.name) && !inactiveDefault) {
      ctx.addIssue({
        code: 'custom',
        path: ['community', 'commands', i, 'name'],
        message: `Der eigene Befehl „${custom.name}“ überschneidet sich mit einem System-Befehl.`,
      });
    }
  }
});

const SettingsFields = z.object({
  delay_buffer: DelayBufferSettingsSchema.default(DelayBufferSettingsSchema.parse({})),
  video: VideoSettingsSchema.default(VideoSettingsSchema.parse({})),
  sink: SinkSettingsSchema.default(SinkSettingsSchema.parse({})),
  audio: AudioSettingsSchema.default(AudioSettingsSchema.parse({})),
  soundboard: SoundboardSettingsSchema.default(SoundboardSettingsSchema.parse({})),
  source: SourceSettingsSchema.default(SourceSettingsSchema.parse({})),
  watchdog: WatchdogSettingsSchema.default(WatchdogSettingsSchema.parse({})),
  auto_refresh: AutoRefreshSettingsSchema.default(AutoRefreshSettingsSchema.parse({})),
  pause: PauseSettingsSchema.default(PauseSettingsSchema.parse({})),
  startup: StartupSettingsSchema.default(StartupSettingsSchema.parse({})),
  online: OnlineSettingsSchema.default(OnlineSettingsSchema.parse({})),
  chat: ChatSettingsSchema.default(ChatSettingsSchema.parse({})),
  chatbot: ChatbotSettingsSchema.default(ChatbotSettingsSchema.parse({})),
  streaming: StreamingSettingsSchema.default(StreamingSettingsSchema.parse({})),
  earnings: EarningsSettingsSchema.default(EarningsSettingsSchema.parse({})),
  overlays: OverlaysSettingsSchema.default(OverlaysSettingsSchema.parse({})),
  youtube: YouTubeAutomationSettingsSchema.default(YouTubeAutomationSettingsSchema.parse({})),
  secondary_sink: SecondarySinkSettingsSchema.default(SecondarySinkSettingsSchema.parse({})),
  recording: RecordingSettingsSchema.default(RecordingSettingsSchema.parse({})),
  webhooks: WebhooksSettingsSchema.default(WebhooksSettingsSchema.parse({})),
  logging: LoggingSettingsSchema.default(LoggingSettingsSchema.parse({})),
  discovery: DiscoverySettingsSchema.default(DiscoverySettingsSchema.parse({})),
  mcp: McpSettingsSchema.default(McpSettingsSchema.parse({})),
  rtmp_ingest: RtmpIngestSettingsSchema.default(RtmpIngestSettingsSchema.parse({})),
  multiview: MultiViewSettingsSchema.default(MultiViewSettingsSchema.parse({})),
});

export const SettingsUpdateSchema = SettingsFields.partial();
export const SettingsSchema = SettingsFields.superRefine(({ video, delay_buffer }, ctx) => {
  const required = requiredDelayMiB(video, delay_buffer);
  if (required > delay_buffer.compositor_max_mib) {
    ctx.addIssue({
      code: 'custom',
      path: ['delay_buffer', 'compositor_max_mib'],
      message: `Compositor benötigt ${required} MiB (Budget ${delay_buffer.compositor_max_mib} MiB). Verzögerung, FPS oder Auflösung reduzieren oder das Budget erhöhen.`,
    });
  }
});

export const StreamersFileSchema = z
  .object({
    streamers: z.array(StreamerSchema).default([]),
    playlists: z.array(PlaylistSchema).default([]),
    settings: z.record(z.string(), z.unknown()).optional(),
  })
  .passthrough();

export type StreamerConfig = z.infer<typeof StreamerSchema>;
export type SoundboardSettings = z.infer<typeof SoundboardSettingsSchema>;
export type ChatbotSettings = z.infer<typeof ChatbotSettingsSchema>;
export type PlaylistConfig = z.infer<typeof PlaylistSchema>;
export type Settings = z.infer<typeof SettingsSchema>;
export type SinkSettings = z.infer<typeof SinkSettingsSchema>;
export type AudioSettings = z.infer<typeof AudioSettingsSchema>;
export type WebhooksSettings = z.infer<typeof WebhooksSettingsSchema>;
export type YouTubeAutomationSettings = z.infer<typeof YouTubeAutomationSettingsSchema>;
export type BroadcastTemplateSettings = z.infer<typeof BroadcastTemplateSchema>;
export type TitleModuleConfig = z.infer<typeof TitleModuleSchema>;
export type DescriptionModuleConfig = z.infer<typeof DescriptionModuleSchema>;
export type AutoLiveMode = 'off' | 'assist' | 'semi' | 'full';
export type PreferredAutoMode = AutoLiveMode;
export type AssistFallbackMode = 'off' | 'idle_only' | 'takeover' | 'semi' | 'full';
export type YouTubeAutoStartMode = 'off' | 'always' | 'window_only';
export type YouTubeAutoStopMode = 'off' | 'always' | 'idle_only';
export type AutoStartTimeWindow = z.infer<typeof AutoStartTimeWindowSchema>;

export function normalizeAutoLiveMode(value: unknown): AutoLiveMode {
  if (value === 'assist' || value === 'semi' || value === 'full') return value;
  if (value === 'idle_only') return 'semi';
  if (value === 'takeover') return 'full';
  return 'off';
}

export function resolveYouTubeAutoStartMode(
  value: boolean | YouTubeAutoStartMode | undefined,
): YouTubeAutoStartMode {
  if (value === false || value === 'off') return 'off';
  if (value === 'window_only') return 'window_only';
  return 'always';
}

export function resolveYouTubeAutoStopMode(
  value: boolean | YouTubeAutoStopMode | undefined,
): YouTubeAutoStopMode {
  if (value === false || value === 'off') return 'off';
  if (value === 'idle_only') return 'idle_only';
  return 'always';
}

/**
 * Resolves the effective preferred-streamer automation mode while keeping
 * backwards compatibility with the legacy `auto_switch_preferred` boolean.
 */
export function resolvePreferredAutoMode(
  online: Pick<Settings['online'], 'auto_switch_preferred' | 'preferred_auto_mode'>,
): AutoLiveMode {
  const normalized = normalizeAutoLiveMode(online.preferred_auto_mode);
  if (normalized !== 'off') {
    return normalized;
  }
  return online.auto_switch_preferred ? 'semi' : 'off';
}

export function resolveAutoLiveMode(
  settings: Pick<Settings, 'online' | 'youtube'>,
): AutoLiveMode {
  if (!settings.online.enabled) return 'off';
  return resolvePreferredAutoMode(settings.online);
}

export function isAutoLiveEnabled(settings: Pick<Settings, 'online' | 'youtube'>): boolean {
  return resolveAutoLiveMode(settings) !== 'off';
}

/**
 * Builds a consistent settings patch for switching AutoLive to `mode` without
 * leaving partial/split-brain flags between `online` and `youtube`.
 */
export function buildAutoLiveSettingsPatch(
  current: Settings,
  rawMode: AutoLiveMode | 'idle_only' | 'takeover',
): {
  online: Settings['online'];
  youtube: Settings['youtube'];
  switchedMonitorProvider: boolean;
} {
  const mode = normalizeAutoLiveMode(rawMode);
  if (mode === 'off') {
    return {
      online: {
        ...current.online,
        preferred_auto_mode: 'off',
        auto_switch_preferred: false,
      },
      youtube: {
        ...current.youtube,
        auto_create_broadcast: false,
      },
      switchedMonitorProvider: false,
    };
  }
  const needsOrionProvider =
    current.online.provider === 'external' && !current.online.source_url.trim();
  const nextAutoStart =
    mode === 'assist'
      ? current.youtube.auto_start
      : current.youtube.auto_start === false || current.youtube.auto_start === 'off'
        ? true
        : current.youtube.auto_start;
  const nextAutoStop =
    mode === 'full'
      ? current.youtube.auto_stop === false || current.youtube.auto_stop === 'off'
        ? true
        : current.youtube.auto_stop
      : current.youtube.auto_stop;
  return {
    online: {
      ...current.online,
      enabled: true,
      provider: needsOrionProvider ? 'orion' : current.online.provider,
      preferred_auto_mode: mode,
      auto_switch_preferred: mode === 'semi' || mode === 'full',
    },
    youtube: {
      ...current.youtube,
      auto_transition: true,
      auto_start: nextAutoStart,
      auto_stop: nextAutoStop,
      auto_create_broadcast:
        mode === 'assist' ? current.youtube.auto_create_broadcast : true,
    },
    switchedMonitorProvider: needsOrionProvider,
  };
}
export type SecondarySinkSettings = z.infer<typeof SecondarySinkSettingsSchema>;
export type RecordingSettings = z.infer<typeof RecordingSettingsSchema>;
export type LoggingSettings = z.infer<typeof LoggingSettingsSchema>;
export type DiscoverySettings = z.infer<typeof DiscoverySettingsSchema>;
export type McpSettings = z.infer<typeof McpSettingsSchema>;
export type RtmpIngestSettings = z.infer<typeof RtmpIngestSettingsSchema>;
export type ChatOverlayConfig = z.infer<typeof ChatOverlaySchema>;
export type SourceSettings = z.infer<typeof SourceSettingsSchema>;

export const DEFAULT_SETTINGS: Settings = SettingsSchema.parse({});

export function formatZodError(error: z.ZodError): string {
  return error.issues
    .map((issue) => {
      const path = issue.path.length ? issue.path.join('.') : 'root';
      return `${path}: ${issue.message}`;
    })
    .join('; ');
}

export type StreamKeySource = 'global' | 'streamer' | 'env' | 'none';

export interface GlobalStreamKeyOverride {
  enabled: boolean;
  key: string;
}

let globalKeyOverride: GlobalStreamKeyOverride = { enabled: false, key: '' };

export function setGlobalStreamKeyOverride(override: GlobalStreamKeyOverride): void {
  globalKeyOverride = {
    enabled: Boolean(override.enabled),
    key: (override.key ?? '').trim(),
  };
}

export function getGlobalStreamKeyOverride(): GlobalStreamKeyOverride {
  return { ...globalKeyOverride };
}

/** Resolve the effective YouTube stream key for a streamer. */
export function resolveStreamKey(
  streamer: Pick<StreamerConfig, 'youtube_key' | 'youtube_key_env'>,
  env: NodeJS.ProcessEnv = process.env,
): { key: string; source: StreamKeySource } {
  if (globalKeyOverride.enabled && globalKeyOverride.key) {
    return { key: globalKeyOverride.key, source: 'global' };
  }
  if (streamer.youtube_key && streamer.youtube_key.trim()) {
    return { key: streamer.youtube_key.trim(), source: 'streamer' };
  }
  const envName = streamer.youtube_key_env?.trim();
  if (envName && env[envName]?.trim()) {
    return { key: env[envName]!.trim(), source: 'env' };
  }
  if (globalKeyOverride.key) {
    return { key: globalKeyOverride.key, source: 'global' };
  }
  if (env.YOUTUBE_STREAM_KEY?.trim()) {
    return { key: env.YOUTUBE_STREAM_KEY.trim(), source: 'env' };
  }
  return { key: '', source: 'none' };
}
