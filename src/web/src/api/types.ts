export type OverlayPosition = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';

export type StreamQuality = 'best' | '1080p' | '720p' | '480p' | '360p';

export type StreamState =
  | 'idle'
  | 'starting'
  | 'live'
  | 'reconnecting'
  | 'paused'
  | 'stopping'
  | 'error';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export type VideoPreset = 'ultrafast' | 'veryfast' | 'faster' | 'fast' | 'medium';
export type VideoTuneSetting = 'zerolatency' | 'film' | 'animation' | 'off';

export type VideoEncoderSetting = 'auto' | 'libx264' | 'h264_qsv' | 'h264_nvenc' | 'h264_amf';

export interface ChatOverlay {
  enabled: boolean;
  engine: 'canvas';
  position: OverlayPosition;
  style: 'bubbles' | 'panel' | 'minimal';
  layout_mode?: 'standard' | 'glass_minimal' | 'ultra_clean';
  top_banner_enabled?: boolean;
  status_position?: OverlayPosition;
  status_offset_x?: number;
  status_offset_y?: number;
  status_font_size?: number;
  chat_monitor_enabled?: boolean;
  banner_show_stats?: boolean;
  banner_show_goal?: boolean;
  earnings_hud_position?: OverlayPosition;
  earnings_hud_offset_x?: number;
  earnings_hud_offset_y?: number;
  earnings_hud_font_size?: number;
  music_overlay_enabled?: boolean;
  music_position?: OverlayPosition;
  music_offset_x?: number;
  music_offset_y?: number;
  music_font_size?: number;
  max_lines: number;
  max_messages: number;
  max_age_seconds: number;
  panel_height: number;
  font_size: number;
  font_color: string;
  box_color: string;
  bubble_opacity: number;
  panel_width: number;
  render_fps: number;
  show_timestamps: boolean;
  show_badges: boolean;
  show_tiers: boolean;
  show_stats: boolean;
  queue_enabled: boolean;
  queue_position?: OverlayPosition;
  queue_width?: number;
  queue_max_entries: number;
  queue_font_size: number;
  queue_font_color: string;
  queue_active_color: string;
  queue_box_color: string;
  queue_show_box: boolean;
  queue_offset_x: number;
  queue_offset_y: number;
  show_earnings_card?: boolean;
  earnings_card_interval_seconds?: number;
  name_colors: boolean;
  offset_x: number;
  offset_y: number;
  api_url: string;
  api_key_set: boolean;
  poll_interval: number;
  delay: number;
}

export interface ClockOverlay {
  enabled: boolean;
  position: OverlayPosition;
  format: string;
  font_size: number;
  font_color: string;
  box_color: string;
  show_box: boolean;
  margin: number;
  offset_x: number;
  offset_y: number;
}

export interface TextOverlay {
  enabled: boolean;
  position: OverlayPosition;
  text: string;
  font_size: number;
  font_color: string;
  box_color: string;
  marquee: boolean;
  speed: number;
  show_box: boolean;
  margin: number;
  offset_x: number;
  offset_y: number;
}

export type GiftAlertAnimation = 'fade' | 'slide_up' | 'scale';

export interface GiftAlertOverlay {
  enabled: boolean;
  min_coins: number;
  duration_ms: number;
  combo_window_ms: number;
  position: OverlayPosition;
  offset_x: number;
  offset_y: number;
  width: number;
  font_size: number;
  margin: number;
  bg_color: string;
  border_color: string;
  accent_color: string;
  text_color: string;
  glow_color: string;
  show_icon: boolean;
  match_all_streamers: boolean;
  animation: GiftAlertAnimation;
  template: string;
  soundboard_sound_id: string;
}

export type OverlayLayerKind =
  | 'video'
  | 'card'
  | 'text'
  | 'ticker'
  | 'progress_bar'
  | 'countdown'
  | 'video_frame'
  | 'media'
  | 'status_hud'
  | 'autolive_hud'
  | 'shutdown_countdown'
  | 'earnings_hud'
  | 'wow_hud'
  | 'wow_model'
  | 'music_hud'
  | 'queue_hud'
  | 'match_hud'
  | 'chat'
  | 'gift_alerts';
export type OverlayLayerVideoSource = 'primary' | 'pip';
export interface OverlayLayerVideoCrop {
  top: number;
  right: number;
  bottom: number;
  left: number;
}
export type OverlayLayerMediaFit = 'contain' | 'cover' | 'fill';
export type OverlayLayerWowMediaVariant = 'render' | 'bust' | 'avatar';
export type OverlayLayerFrameStyle = 'solid' | 'gradient' | 'corners' | 'double' | 'neon_pulse';
export type OverlayLayerVisibility =
  | 'always'
  | 'live'
  | 'paused'
  | 'disconnect'
  | 'offline'
  | 'manual_pause'
  | 'media_playing'
  | 'music_playing'
  | 'music_paused'
  | 'soundboard_active'
  | 'queue_active'
  | 'chat_active'
  | 'recording'
  | 'gift_received'
  | 'earnings_available'
  | 'wow_available'
  | 'streamer_selected'
  | 'auto_live_enabled'
  | 'shutdown_countdown_active'
  | 'in_match';
export type OverlayLayerAlign = 'left' | 'center' | 'right';
export type OverlayLayerEnter =
  | 'none'
  | 'fade'
  | 'slide_left'
  | 'slide_right'
  | 'slide_up'
  | 'slide_down'
  | 'scale';
export type OverlayLayerLoop = 'none' | 'pulse' | 'glow';
export type OverlayLayerGoalSource =
  | 'manual'
  | 'coins'
  | 'net'
  | 'viewers'
  | 'gifts'
  | 'followers'
  | 'session_coins'
  | 'peak_viewers'
  | 'chat_messages'
  | 'unique_chatters';
export type OverlayLayerCountdownMode = 'duration' | 'until' | 'session_uptime';

export interface OverlayLayerStyle {
  bg_color: string;
  bg_gradient_end: string;
  bg_gradient_direction?: 'diagonal' | 'horizontal' | 'vertical';
  border_color: string;
  border_width: number;
  border_radius: number;
  glow_color: string;
  accent_bar?: 'none' | 'left' | 'top' | 'right' | 'bottom';
  accent_bar_width?: number;
  text_color: string;
  subtext_color: string;
  accent_color: string;
  track_color: string;
  font_size: number;
  subtext_size: number;
  font_weight: 'normal' | 'bold';
  align: OverlayLayerAlign;
  vertical_align?: 'top' | 'middle' | 'bottom';
  line_gap?: number;
  text_shadow?: boolean;
  padding: number;
}

export interface OverlayLayerAnimation {
  enter: OverlayLayerEnter;
  enter_ms: number;
  loop: OverlayLayerLoop;
}

export interface OverlayLayer {
  id: string;
  name: string;
  kind: OverlayLayerKind;
  enabled: boolean;
  locked: boolean;
  visible_when: OverlayLayerVisibility;
  z_index: number;
  x: number;
  y: number;
  width: number;
  height: number;
  opacity: number;
  text: string;
  subtext: string;
  speed: number;
  separator: string;
  goal_source: OverlayLayerGoalSource;
  goal_target: number;
  goal_value: number;
  goal_unit: string;
  show_percent: boolean;
  show_goal_bar?: boolean;
  queue_max_entries?: number;
  chat_style?: 'bubbles' | 'panel' | 'minimal';
  chat_max_lines?: number;
  chat_show_timestamps?: boolean;
  chat_show_tiers?: boolean;
  chat_show_stats?: boolean;
  chat_name_colors?: boolean;
  gift_min_coins?: number;
  gift_duration_ms?: number;
  gift_combo_window_ms?: number;
  gift_show_icon?: boolean;
  gift_match_all_streamers?: boolean;
  gift_soundboard_sound_id?: string;
  gift_animation?: 'fade' | 'slide_up' | 'scale';
  countdown_mode: OverlayLayerCountdownMode;
  countdown_seconds: number;
  countdown_started_at: string;
  countdown_until: string;
  frame_style?: OverlayLayerFrameStyle;
  frame_follow_video?: boolean;
  frame_padding?: number;
  media_id?: string;
  media_fit?: OverlayLayerMediaFit;
  video_source?: OverlayLayerVideoSource;
  video_fit?: OverlayLayerMediaFit;
  video_crop?: OverlayLayerVideoCrop;
  video_aspect_lock?: boolean;
  avoid_video?: boolean;
  wow_media_variant?: OverlayLayerWowMediaVariant;
  wow_flip_x?: boolean;
  wow_show_portrait?: boolean;
  wow_show_extra?: boolean;
  match_source_mode?: 'auto' | 'toktracker' | 'webcast';
  style: OverlayLayerStyle;
  animation: OverlayLayerAnimation;
}

export interface OverlayLayerStats {
  activeLayers: number;
  renderedLayers: number;
  cachedLayers: number;
  lastRenderMs: number;
}

export interface StreamerOverlays {
  version?: 2;
  chat: ChatOverlay;
  layers?: OverlayLayer[];
}

export interface LogoOverlay {
  enabled: boolean;
  position: OverlayPosition;
  width: number;
  opacity: number;
  margin: number;
  offset_x: number;
  offset_y: number;
}

export interface Streamer {
  id: string;
  name: string;
  tiktok: string;
  youtube_key_set: boolean;
  youtube_key_source: 'global' | 'streamer' | 'env' | 'none';
  quality: StreamQuality;
  auto_start: boolean;
  preferred: boolean;
  priority: number;
  enabled: boolean;
  own_stream: boolean;
  group?: string;
  /** Pinned TikTok account ('' = active account, #95). */
  tiktok_account: string;
  tiktok_account_label: string;
  tiktok_account_missing: boolean;
  youtube_title_template?: string;
  youtube_description_note?: string;
  source?: 'manual' | 'discovery';
  video_mode: 'copy' | 'reencode';
  status: {
    online: boolean | null;
    active: boolean;
  };
}

export interface StreamSourceStatus {
  online: boolean | null;
  resolving: boolean;
  connected: boolean;
  pid: number | null;
  last_data_at: string | null;
  bitrate_kbps: number | null;
  reconnects: number;
}

export interface RelayStatus {
  ingest_clients: number;
  output_connected: boolean;
  buffer_seconds: number;
  excess_seconds?: number;
  catching_up?: boolean;
  pacing_multiplier?: number;
  buffered_bytes: number;
  dropped_bytes: number;
  delay_seconds: number;
  pacing_kbps: number | null;
  total_bytes: number;
}

export interface SinkStatus {
  running: boolean;
  pid: number | null;
  bitrate_kbps: number | null;
  target_bitrate_kbps: number | null;
  fps: number | null;
  dropped_frames: number;
  speed: string | null;
  last_progress_at: string | null;
  restarts: number;
  dts_errors?: number;
  silence_active?: boolean;
  silence_since?: string | null;
  last_error?: string | null;
}

export interface WatchdogStatus {
  stall_timeout: number;
  stall_count: number;
  last_stall_at: string | null;
  last_error: string | null;
  reconnecting: boolean;
}

export interface AutoRefreshStatus {
  enabled: boolean;
  interval_minutes: number;
  next_refresh_in_seconds: number | null;
  last_refresh_at: string | null;
  count: number;
}

export interface ActivePlaylist {
  id: string;
  name: string;
  index: number;
  total: number;
}

export interface StatusPayload {
  state: StreamState;
  active_streamer_id: string | null;
  active_streamer_name: string | null;
  active_playlist: ActivePlaylist | null;
  active_scene_id?: string | null;
  active_scene_name?: string | null;
  manual_screen: 'startup' | 'pause' | null;
  started_at: string | null;
  uptime_seconds: number;
  source: StreamSourceStatus;
  relay: RelayStatus;
  sink: SinkStatus;
  watchdog: WatchdogStatus;
  auto_refresh: AutoRefreshStatus;
  chat: ChatStatus;
  media: {
    file: string;
    duration_seconds: number;
    position_seconds: number;
  } | null;
  replay_chat?: ReplayChatStatus | null;
  countdown?: ShutdownCountdownSnapshot | null;
  autolive?: {
    configured_mode: PreferredAutoMode;
    effective_mode: PreferredAutoMode;
    active: boolean;
    partial: boolean;
    session_origin: 'manual' | 'autolive_assist' | 'autolive_semi' | 'autolive_full' | null;
    disconnect_grace_remaining_seconds: number | null;
    monitor_usable: boolean;
    monitor_provider: 'external' | 'tiktok';
    monitor_last_poll_at: string | null;
    last_decision?: string | null;
    last_decision_at?: string | null;
  };
  secondary_sink?: {
    enabled: boolean;
    provider: 'twitch' | 'kick' | 'custom';
    mode: 'copy' | 'reencode';
    running: boolean;
    pid: number | null;
    bitrate_kbps: number | null;
    fps: number | null;
    restarts: number;
    last_error: string | null;
  };
  recording?: {
    enabled: boolean;
    active: boolean;
    filename: string | null;
    started_at: string | null;
    bytes: number;
    disk_warning: string | null;
    last_error: string | null;
  };
  rtmp_ingest?: {
    enabled: boolean;
    running: boolean;
    port: number;
    active_client: boolean;
    client_ip: string | null;
    connected_at: string | null;
    ingest_url: string;
    stream_key_set: boolean;
  };
  disconnect_protection?: {
    active: boolean;
    events: number;
    started_at: string | null;
  };
  version: string;
}

export type QueueEntryKind = 'file' | 'streamer' | 'screen';

export interface QueueViewEntry {
  id: string;
  channel: string;
  kind: QueueEntryKind;
  label: string;
  duration_seconds?: number | null;
}

/** Unified playback view for the cockpit transport (#94). */
export interface PlaybackEntry {
  kind: 'file' | 'streamer' | 'screen';
  id: string;
  label: string;
  channel: string;
}

export type PlaybackSource = 'queue' | 'playlist' | 'streamer' | 'screen' | 'idle';
export type PlaybackLoop = 'off' | 'all' | 'one';

export interface PlaybackState {
  source: PlaybackSource;
  playing: boolean;
  paused: boolean;
  position_seconds: number | null;
  duration_seconds: number | null;
  current: PlaybackEntry | null;
  next: PlaybackEntry | null;
  loop: PlaybackLoop;
  queue_index: number | null;
  held: boolean;
  updated_at: string;
}

export interface QueueSnapshot {
  entries: QueueViewEntry[];
  playing: boolean;
  index: number | null;
  loop?: boolean;
  loop_mode?: PlaybackLoop;
}

export interface EarningsRates {
  usd_per_diamond: number | null;
  gross_usd_per_coin: number | null;
  usd_to_eur_rate: number | null;
}

export interface EarningsTopGift {
  name: string;
  coins: number | null;
  count: number | null;
}

export interface EarningsTopGifter {
  username: string;
  display_name: string | null;
  coins: number | null;
}

export interface EarningsSession {
  id: string | null;
  started_at: string | null;
  ended_at: string | null;
  status: string | null;
  peak_viewers: number | null;
  last_fan_tickets: number | null;
  coins: number | null;
  gifts: number | null;
  net: number | null;
  gross: number | null;
  currency: 'EUR' | 'USD';
}

export interface EarningsDiagnostics {
  state: string | null;
  is_running: boolean | null;
  connected_since: string | null;
  last_event_at: string | null;
  last_message: string | null;
  reconnect_attempts: number | null;
  current_viewers: number | null;
  peak_viewers: number | null;
  room_fan_tickets: number | null;
  gifts_received_session: number | null;
  coins_received_session: number | null;
  session_id: string | null;
}

export type EarningsStatus =
  | 'unconfigured'
  | 'disabled'
  | 'inactive'
  | 'checking'
  | 'missing'
  | 'error'
  | 'ok';

export interface EarningsDelta {
  net: number | null;
  gross: number | null;
  coins: number | null;
  since: string | null;
}

export type EarningsPeriod = 'today' | '24h' | '7d' | '30d' | 'all';

export interface EarningsHistoryPoint {
  at: string;
  streamer_id: string;
  period: EarningsPeriod;
  net: number | null;
  gross: number | null;
  coins: number | null;
  currency: 'EUR' | 'USD';
}

export interface EarningsSnapshot {
  enabled: boolean;
  configured: boolean;
  status: EarningsStatus;
  streamer_id: string | null;
  streamer_name: string | null;
  streamer_handle: string | null;
  display_name: string | null;
  avatar_url: string | null;
  room_id: string | null;
  is_live: boolean | null;
  period: string;
  period_label: string;
  view: 'compact' | 'standard' | 'detailed';
  interval_seconds: number;
  net: number | null;
  gross: number | null;
  coins: number | null;
  viewers: number | null;
  followers: number | null;
  gifts: number | null;
  gifts_sent: number | null;
  gifters: number | null;
  currency: 'EUR' | 'USD';
  session: EarningsSession | null;
  top_gift: EarningsTopGift | null;
  top_gifter: EarningsTopGifter | null;
  rates: EarningsRates | null;
  diagnostics: EarningsDiagnostics | null;
  delta: EarningsDelta | null;
  last_seen_at: string | null;
  source: string | null;
  updated_at: string | null;
  last_run_at: string | null;
  missing: boolean;
  error: string | null;
}

export interface ChatStatus {
  enabled: boolean;
  engine: 'canvas' | null;
  messages: number;
  last_message_at: string | null;
  api_configured: boolean;
  canvas_active: boolean;
  /** Live viewer count from the webcast socket; null when unknown. */
  viewers: number | null;
}

export interface TitlePreview {
  streamer_id: string;
  template: string;
  title: string;
}

export interface LogEntry {
  time: string;
  level: LogLevel;
  msg: string;
  [key: string]: unknown;
}

export interface DelayBufferSettings {
  compositor_max_mib?: number;
  enabled: boolean;
  size: number;
  catchup_rate?: number;
}

export interface VideoSettings {
  resolution: string;
  fps: number;
  video_bitrate: number;
  audio_bitrate: number;
  preset: VideoPreset;
  tune?: VideoTuneSetting;
  encoder: VideoEncoderSetting;
}

export interface AudioSettings {
  normalize: 'off' | 'loudnorm' | 'dynaudnorm';
  target_lufs: number;
  gain_db: number;
  silence_detect: boolean;
  silence_threshold_db: number;
  silence_seconds: number;
}

export interface SoundboardSettings {
  enabled: boolean;
  ducking: boolean;
  duck_db: number;
  master_gain_db: number;
  sfx_gain_db: number;
  music_gain_db: number;
  max_concurrent: number;
  cache_mb: number;
}

export type SoundKind = 'sfx' | 'music';
export type MusicLoopMode = 'off' | 'one' | 'all';

export interface SoundEntry {
  id: string;
  name: string;
  file: string;
  kind: SoundKind;
  duration: number;
  gain_db: number;
  color: string;
  hotkey: string;
  created_at: string;
}

export interface SoundboardState {
  enabled: boolean;
  attached: boolean;
  playing: Array<{
    id: string;
    name: string;
    kind: SoundKind;
    started_at: string;
    position: number;
    duration: number;
  }>;
  music: {
    id: string;
    name: string;
    paused: boolean;
    loop: MusicLoopMode;
    position: number;
    duration: number;
  } | null;
  master_gain_db: number;
  sfx_gain_db: number;
  music_gain_db: number;
  ducking: boolean;
  duck_db: number;
  sounds: SoundEntry[];
}

export type WebhookEventType =
  | 'stream_error'
  | 'pause_limit'
  | 'reconnect_failed'
  | 'youtube_auth_required'
  | 'disk_warning'
  | 'audio_silence'
  | 'countdown_ended';

export interface WebhooksSettings {
  enabled: boolean;
  url_set: boolean;
  url_host: string;
  format: 'generic' | 'discord' | 'slack';
  secret_set: boolean;
  cooldown_seconds: number;
  events: WebhookEventType[];
}

export interface OverlayScene {
  id: string;
  name: string;
  overlays: StreamerOverlays;
  updated_at: string;
}

export type ScheduleAction =
  | 'start_streamer'
  | 'start_playlist'
  | 'start_queue'
  | 'start_screen'
  | 'stop'
  /** Target-based playback (#94): queue, playlist:<id>, streamer:<id>, screen:<type>. */
  | 'playback';

export interface ScheduleRule {
  id: string;
  name: string;
  enabled: boolean;
  days: number[];
  time: string;
  timezone: string;
  action: ScheduleAction;
  target_id: string | null;
  last_run_at: string | null;
  last_run_key: string | null;
  last_error: string | null;
  next_run_at: string | null;
}

export interface ScheduleRuleInput {
  name: string;
  enabled: boolean;
  days: number[];
  time: string;
  timezone: string;
  action: ScheduleAction;
  target_id: string | null;
}

export type ProgramDay = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun';

export type ProgramSourceType =
  | 'streamer'
  | 'streamer_group'
  | 'playlist'
  | 'queue'
  | 'file'
  | 'screen';

export interface ProgramSlot {
  id: string;
  name: string;
  enabled: boolean;
  days: ProgramDay[];
  start_time: string;
  end_time: string;
  timezone: string;
  color: string;
  source_type: ProgramSourceType;
  source_target: string;
  fallback_targets: string[];
  scene_id?: string;
  filler_enabled: boolean;
  notes?: string;
}

export interface ProgramSlotInput {
  name: string;
  enabled: boolean;
  days: ProgramDay[];
  start_time: string;
  end_time: string;
  timezone: string;
  color: string;
  source_type: ProgramSourceType;
  source_target: string;
  fallback_targets: string[];
  scene_id?: string;
  filler_enabled: boolean;
  notes?: string;
}

export interface ProgramFillerConfig {
  enabled: boolean;
  mode: 'single' | 'rotate' | 'random';
  videos: string[];
  music_track?: string;
  screen: 'pause' | 'startup' | 'none';
  scene_id?: string;
  wait_seconds_before_filler: number;
}

export interface ProgramPlan {
  auto_enabled: boolean;
  slots: ProgramSlot[];
  filler: ProgramFillerConfig;
  updated_at: string;
}

export type ProgramControllerMode =
  | 'disabled'
  | 'manual_hold'
  | 'slot'
  | 'fallback'
  | 'filler'
  | 'idle';

export interface ProgramControllerState {
  enabled: boolean;
  mode: ProgramControllerMode;
  current_slot_id: string | null;
  current_target: string | null;
  waiting_for_filler: boolean;
  last_tick_at: string | null;
  last_action_at: string | null;
  last_action: string | null;
  last_error: string | null;
}

export interface ProgramConflict {
  day: ProgramDay;
  slotA: string;
  slotB: string;
  overlapStart: string;
  overlapEnd: string;
}

export interface ProgramGap {
  day: ProgramDay;
  start: string;
  end: string;
  durationMinutes: number;
}

export interface ProgramEpgVariables {
  program_current: string;
  program_next: string;
  program_next_time: string;
  program_filler_active: string;
}

export interface ProgramResolution {
  activeSlot: ProgramSlot | null;
  nextSlot: ProgramSlot | null;
  nextSlotStartTime: string | null;
  selectedTarget: string | null;
  usedFallback: boolean;
  fillerActive: boolean;
  fillerVideo: string | null;
  conflicts: ProgramConflict[];
  gaps: ProgramGap[];
}

export interface ProgramPlanResponse {
  plan: ProgramPlan;
  state: ProgramResolution;
  controller: ProgramControllerState | null;
  conflicts: ProgramConflict[];
  gaps: ProgramGap[];
  epg: ProgramEpgVariables;
}

export interface WatchdogSettings {
  stall_timeout: number;
  disconnect_stall_seconds?: number;
  min_bitrate: number;
  min_source_rate_percent: number;
  interval: number;
  auto_reconnect: boolean;
}

export interface AutoRefreshSettings {
  enabled: boolean;
  interval: number;
}

export type PauseSituationKey = 'disconnect' | 'offline' | 'manual';

export interface PauseSituationConfig {
  text: string;
  subtext: string;
  background: string;
  text_color: string;
  color: string;
  fit?: 'cover' | 'contain' | 'stretch';
}

export interface PauseSettings {
  enabled: boolean;
  text: string;
  subtext: string;
  max_minutes: number;
  grace_seconds: number;
  disconnect_asset?: string;
  disconnect_max_minutes?: number;
  color: string;
  background: string;
  font: string;
  text_color: string;
  fit: 'cover' | 'contain' | 'stretch';
  situations?: Record<PauseSituationKey, PauseSituationConfig>;
}

export interface StartupSettings {
  enabled: boolean;
  duration_seconds: number;
  text: string;
  subtext: string;
  color: string;
  background: string;
  font: string;
  text_color: string;
  fit: 'cover' | 'contain' | 'stretch';
}

export interface PausePreviewInput {
  screen?: 'pause' | 'startup';
  situation?: PauseSituationKey | 'default';
  text?: string;
  subtext?: string;
  color?: string;
  background?: string;
  font?: string;
  text_color?: string;
  fit?: 'cover' | 'contain' | 'stretch';
}

export interface PauseAsset {
  filename: string;
  path: string;
  size: number;
  kind: 'image' | 'video' | 'font';
  mime: string;
  animated: boolean;
  loopable: boolean;
  width: number | null;
  height: number | null;
  duration: number | null;
  warning: string | null;
}

export type PreferredAutoMode = 'off' | 'assist' | 'semi' | 'full';
export type AssistFallbackMode = 'off' | 'idle_only' | 'takeover' | 'semi' | 'full';
export type YouTubeAutoStartMode = 'off' | 'always' | 'window_only';
export type YouTubeAutoStopMode = 'off' | 'always' | 'idle_only';

export interface AutoStartTimeWindow {
  enabled: boolean;
  days: number[];
  start_time: string;
  end_time: string;
  timezone: string;
}

export interface OnlineSettings {
  enabled: boolean;
  provider: 'external' | 'tiktok';
  account_id: string;
  source_url: string;
  api_key_set: boolean;
  interval: number;
  auto_switch_preferred: boolean;
  preferred_auto_mode?: PreferredAutoMode;
  preempt_higher_priority?: boolean;
  assist_fallback_mode?: AssistFallbackMode;
  assist_fallback_offline_minutes?: number;
  idle_allow_while_screen?: boolean;
  autolive_disconnect_grace_seconds?: number;
  offline_fallback_target?: string;
}

export type ShutdownCountdownMode = 'relative' | 'datetime';

export interface ShutdownCountdownSnapshot {
  active: boolean;
  mode: ShutdownCountdownMode;
  label: string;
  target_at: string | null;
  remaining_seconds: number | null;
  total_seconds: number | null;
  timezone: string;
  complete_youtube_broadcast: boolean;
  disable_autolive: boolean;
}

export interface ShutdownCountdownStartInput {
  mode: ShutdownCountdownMode;
  duration_seconds?: number;
  target_at?: string;
  timezone?: string;
  label?: string;
  complete_youtube_broadcast?: boolean;
  disable_autolive?: boolean;
}

export type SourceCookieMode = 'fallback' | 'always' | 'never';

export interface SourceSettings {
  reencode: 'off' | 'always' | 'on_reconnect';
  uri_cache_minutes?: number;
  cookie_mode?: SourceCookieMode;
}

export interface SinkSettings {
  rw_timeout_seconds: number;
}

export interface SecondarySinkSettings {
  enabled: boolean;
  provider: 'twitch' | 'kick' | 'custom';
  rtmp_url: string;
  stream_key_set: boolean;
  mode: 'copy' | 'reencode';
}

export interface RecordingSettings {
  enabled: boolean;
  max_total_mb: number;
  min_free_mb: number;
  auto_delete: boolean;
}

export interface RecordingFile {
  filename: string;
  size: number;
  modified_at: string;
  active: boolean;
  markers_count?: number;
}

export interface RecordingMarker {
  id: string;
  timestamp: string;
  offset_seconds: number;
  label: string;
  source: 'manual' | 'streamdeck' | 'telegram' | 'chat_spike';
}

export interface RecordingMarkersResponse {
  markers: RecordingMarker[];
}

export interface RecordingMarkerCreateInput {
  label?: string;
  offset_seconds?: number;
  source?: 'manual' | 'streamdeck' | 'telegram' | 'chat_spike';
}

export interface RecordingClipInput {
  start_seconds: number;
  end_seconds?: number;
  target_filename?: string;
  to_media?: boolean;
}

export interface RecordingClipResponse {
  ok: boolean;
  clip: {
    filename: string;
    path: string;
    size: number;
    duration: number | null;
    to_media: boolean;
    media_file?: MediaFile;
  };
}

export interface RestoreResponse {
  ok: boolean;
  rollback_file: string;
  entries_count: number;
}

export interface RecordingsListResponse {
  files: RecordingFile[];
  storage: {
    total_bytes: number;
    file_count: number;
    max_total_mb: number;
    min_free_mb: number;
    disk_warning: string | null;
    filesystem: {
      total_bytes: number;
      free_bytes: number;
      available_bytes: number;
    } | null;
  };
  active: string | null;
}

export interface LoggingSettings {
  log_level: 'debug' | 'info' | 'warn' | 'error' | 'silent';
  log_file_mb: number;
  log_files: number;
}

export type DiscoveryProviderName = 'live_page' | 'room_info' | 'search_api';

export interface DiscoverySettings {
  enabled: boolean;
  providers: DiscoveryProviderName[];
  cache_seconds: number;
  region: string;
  language: string;
}

export type DiscoveryProviderState = 'online' | 'offline' | 'rate_limited';

export interface DiscoveryProviderStatus {
  name: string;
  status: DiscoveryProviderState;
  last_error: string | null;
  last_ok_at: string | null;
}

export interface DiscoveryHit {
  handle: string;
  display_name: string;
  avatar_url: string | null;
  cover_url?: string | null;
  bio: string | null;
  title: string | null;
  live: boolean;
  viewers: number | null;
  age_restricted?: boolean;
  source: string;
  fetched_at: string;
}

export type DiscoveryLiveState = 'live' | 'offline' | 'unknown';

export interface DiscoverySuggestion {
  handle: string;
  display_name: string;
  avatar_url: string | null;
}

export interface DiscoverySuggestResponse {
  suggestions: DiscoverySuggestion[];
  providers: DiscoveryProviderStatus[];
}

export interface DiscoveryStatusResponse {
  statuses: Record<string, DiscoveryLiveState>;
  checked_at: string;
}

export interface DiscoveryResponse {
  hits: DiscoveryHit[];
  providers: DiscoveryProviderStatus[];
  fetched_at: string;
}

export type BlizzardRegion = 'eu' | 'us' | 'kr' | 'tw';

export interface BlizzardSettings {
  enabled: boolean;
  client_id: string;
  client_secret?: string;
  client_secret_set?: boolean;
  region: BlizzardRegion;
  namespace: string;
  character_name: string;
  character_surname: string;
  interval: number;
}

export interface BlizzardCharacterStats {
  health: number | null;
  power: number | null;
  power_type: string | null;
  stamina: number | null;
  strength: number | null;
  agility: number | null;
  intellect: number | null;
  armor: number | null;
  crit_pct: number | null;
  haste_pct: number | null;
  mastery_pct: number | null;
  versatility_pct: number | null;
  attack_power: number | null;
  spell_power: number | null;
}

export interface BlizzardProfessionEntry {
  name: string;
  skill_points: number | null;
  max_skill_points: number | null;
  primary: boolean;
}

export interface BlizzardEquipmentItem {
  slot: string;
  slot_name: string | null;
  name: string;
  quality: string | null;
  item_level: number | null;
}

export interface BlizzardCharacterData {
  name: string;
  surname: string;
  full_name: string;
  level: number | null;
  race: string | null;
  class_name: string | null;
  class_id: number | null;
  spec: string | null;
  talents: string | null;
  guild: string | null;
  faction: string | null;
  ruleset: string | null;
  title: string | null;
  title_display: string | null;
  equipped_ilvl: number | null;
  average_ilvl: number | null;
  achievement_points: number | null;
  honorable_kills: number | null;
  professions: BlizzardProfessionEntry[];
  professions_summary: string | null;
  weapon: string | null;
  offhand: string | null;
  gear_summary: string | null;
  equipped_items: BlizzardEquipmentItem[];
  avatar_url: string | null;
  bust_url: string | null;
  render_url: string | null;
  last_login_at: string | null;
  stats: BlizzardCharacterStats;
}

export interface BlizzardCharacterSnapshot {
  status: 'disabled' | 'unconfigured' | 'ok' | 'not_found' | 'error';
  stale: boolean;
  region: BlizzardRegion;
  namespace: string;
  slug: string;
  fetched_at: string | null;
  error: string | null;
  character: BlizzardCharacterData | null;
}

export interface Settings {
  delay_buffer: DelayBufferSettings;
  video: VideoSettings;
  sink?: SinkSettings;
  audio?: AudioSettings;
  soundboard?: SoundboardSettings;
  source: SourceSettings;
  watchdog: WatchdogSettings;
  auto_refresh: AutoRefreshSettings;
  pause: PauseSettings;
  startup: StartupSettings;
  online: OnlineSettings;
  chat: ChatSettings;
  streaming: StreamingSettings;
  youtube?: YouTubeSettings;
  earnings: EarningsSettings;
  blizzard?: BlizzardSettings;
  overlays: StreamerOverlays;
  secondary_sink?: SecondarySinkSettings;
  recording?: RecordingSettings;
  webhooks?: WebhooksSettings;
  logging?: LoggingSettings;
  discovery?: DiscoverySettings;
  mcp: McpSettings;
  rtmp_ingest?: RtmpIngestSettings;
}

export interface RtmpIngestSettings {
  enabled: boolean;
  port: number;
  /** Sanitized: never returned by the API; a user-entered value is sent via PUT. */
  stream_key?: string;
  stream_key_set: boolean;
  auto_takeover: boolean;
}

export interface TitleModuleConfig {
  id: string;
  label: string;
  enabled: boolean;
  value: string;
}

export interface DescriptionModuleConfig {
  id: string;
  label: string;
  enabled: boolean;
  kind: 'intro' | 'streamer_info' | 'streamer_note' | 'links' | 'hashtags' | 'custom';
  content: string;
}

export interface BroadcastTemplateSettings {
  title_separator: string;
  title_modules: TitleModuleConfig[];
  description_modules: DescriptionModuleConfig[];
}

export interface YouTubeSettings {
  /** Dashboard-selected YouTube ingest (RTMP) endpoint; '' keeps the default. */
  rtmp_url: string;
  auto_transition?: boolean;
  auto_mode?: 'off' | 'relay_only' | 'all';
  auto_start?: boolean | YouTubeAutoStartMode;
  auto_stop?: boolean | YouTubeAutoStopMode;
  auto_start_window_minutes?: number;
  auto_start_delay_seconds?: number;
  auto_stop_delay_seconds?: number;
  auto_stop_idle_minutes?: number;
  auto_transition_retries?: number;
  auto_transition_backoff_seconds?: number;
  auto_start_time_window?: AutoStartTimeWindow;
  auto_create_broadcast?: boolean;
  auto_update_metadata?: boolean;
  metadata_update_mode?: 'on_streamer_change' | 'always_on_start' | 'off';
  metadata_time_mode?: 'broadcast_start' | 'switch_time';
  metadata_preserve_live_on_reconnect?: boolean;
  metadata_update_cooldown_seconds?: number;
  auto_thumbnail?: boolean;
  auto_thumbnail_on_switch?: boolean;
  metadata_daily_credit_limit?: number;
  default_privacy?: 'public' | 'unlisted' | 'private';
  default_dvr?: boolean;
  broadcast_template?: BroadcastTemplateSettings;
}

export interface McpSettings {
  enabled: boolean;
  allow_destructive: boolean;
  require_auth: boolean;
  server_name: string;
}

export interface StreamingSettings {
  title_template: string;
  global_key_enabled: boolean;
  global_youtube_key_set: boolean;
}

export interface YouTubeQuotaStatus {
  used_today: number;
  auto_update_used_today: number;
  auto_update_daily_limit: number;
  daily_quota_limit: number;
  exhausted: boolean;
  reset_date_pt: string;
}

export interface YouTubeAutomationStatus {
  mode: 'off' | 'relay_only' | 'all';
  auto_transition: boolean;
  auto_start: boolean;
  auto_stop: boolean;
  auto_start_mode: YouTubeAutoStartMode;
  auto_stop_mode: YouTubeAutoStopMode;
  auto_start_window_minutes: number;
  auto_start_delay_seconds: number;
  auto_stop_delay_seconds: number;
  auto_stop_idle_minutes: number;
  auto_transition_retries: number;
  auto_transition_backoff_seconds: number;
  auto_start_time_window: AutoStartTimeWindow;
  auto_stop_on_window_end?: boolean;
  auto_create_broadcast: boolean;
  auto_update_metadata: boolean;
  metadata_update_mode: 'on_streamer_change' | 'always_on_start' | 'off';
  metadata_time_mode: 'broadcast_start' | 'switch_time';
  metadata_preserve_live_on_reconnect: boolean;
  metadata_update_cooldown_seconds: number;
  auto_thumbnail: boolean;
  auto_thumbnail_on_switch: boolean;
  metadata_daily_credit_limit: number;
  default_privacy: 'public' | 'unlisted' | 'private';
  default_dvr: boolean;
  quota?: YouTubeQuotaStatus;
}

export type YouTubeAutomationEventKind =
  | 'broadcast_created'
  | 'transition_live'
  | 'transition_complete'
  | 'transition_failed'
  | 'metadata_updated'
  | 'thumbnail_updated'
  | 'auto_stop_scheduled'
  | 'auto_stop_cancelled'
  | 'assist_hint'
  | 'preferred_switch'
  | 'preferred_delay'
  | 'window_blocked';

export interface YouTubeAutomationHistoryEntry {
  id: string;
  timestamp: string;
  kind: YouTubeAutomationEventKind;
  broadcast_id: string | null;
  broadcast_title: string | null;
  streamer_id: string | null;
  reason: string;
  message: string;
  delay_seconds: number;
  attempts: number;
  status: 'ok' | 'pending' | 'warning' | 'error';
}

export interface YouTubeAssistHint {
  broadcast_id: string;
  broadcast_title: string;
  status: string;
  message: string;
  suggested_action: 'go_live';
  detected_at: string;
}

export interface YouTubePendingStartDelayView {
  streamer_id: string;
  streamer_name: string;
  ready_at: string;
  remaining_seconds: number;
}

export interface YouTubePendingStopTimerView {
  stream_key_masked: string;
  broadcast_id: string | null;
  execute_at: string;
  remaining_seconds: number;
  mode: 'delay' | 'idle_only';
}

export interface YouTubeSuppressedStreamerView {
  streamer_id: string;
  streamer_name: string;
  until: string;
  remaining_seconds: number;
}

export interface YouTubeAutomationRuntimeState {
  auto_live_mode: PreferredAutoMode;
  effective_mode: PreferredAutoMode;
  assist_active: boolean;
  assist_streamer_id: string | null;
  assist_fallback_active: boolean;
  assist_fallback_mode?: AssistFallbackMode;
  within_start_window: boolean;
  window_opens_at?: string | null;
  window_closes_at?: string | null;
  pending_start_delays: YouTubePendingStartDelayView[];
  pending_stop_timers: YouTubePendingStopTimerView[];
  suppressed_streamers?: YouTubeSuppressedStreamerView[];
  quota?: YouTubeQuotaStatus;
  assist_hint: YouTubeAssistHint | null;
  last_transition: YouTubeAutomationHistoryEntry | null;
  history: YouTubeAutomationHistoryEntry[];
}

export interface BroadcastMetadataPreview {
  title: string;
  description: string;
  title_length: number;
  description_length: number;
}

export interface YouTubeStatus {
  configured: boolean;
  connected: boolean;
  account: {
    channel_id: string;
    channel_title: string;
  };
  scopes: string[];
  connected_at: string | null;
  expires_at: string | null;
  automation: YouTubeAutomationStatus;
}

export interface YouTubeBroadcast {
  id: string;
  title: string;
  description: string;
  status: string;
  privacy: string;
  scheduled_start: string | null;
  actual_start: string | null;
  actual_end: string | null;
  bound_stream_id: string | null;
  stream_status: string | null;
  stream_health: string | null;
  thumbnail_url: string | null;
  watch_url: string;
  relay_managed: boolean;
}

export interface YouTubeBroadcastList {
  items: YouTubeBroadcast[];
  fetched_at: string;
}

export interface YouTubeBroadcastInput {
  title: string;
  description?: string;
  scheduled_start: string;
  privacy: 'public' | 'unlisted' | 'private';
  enable_dvr?: boolean;
  enable_auto_start?: boolean;
  enable_auto_stop?: boolean;
  streamer_id?: string;
}

export type YouTubeBroadcastUpdate = Partial<Omit<YouTubeBroadcastInput, 'streamer_id'>>;

export type YouTubeBroadcastTransition = 'testing' | 'live' | 'complete';

export interface YouTubeLiveChatMessage {
  id: string;
  author: string;
  avatar_url: string | null;
  is_moderator: boolean;
  is_owner: boolean;
  is_sponsor: boolean;
  text: string;
  published_at: string;
}

export interface YouTubeLiveChatPage {
  broadcast_id: string;
  live_chat_id: string | null;
  next_page_token: string | null;
  polling_interval_ms: number;
  offline: boolean;
  messages: YouTubeLiveChatMessage[];
}

export interface EarningsSettings {
  enabled: boolean;
  source_url: string;
  gift_source_url?: string;
  gift_poll_interval?: number;
  api_key_set: boolean;
  interval: number;
  period: 'today' | '24h' | '7d' | '30d' | 'all';
  view: 'compact' | 'standard' | 'detailed';
  overlay_enabled: boolean;
  overlay_position: OverlayPosition;
  overlay_template: string;
  overlay_font_size: number;
  overlay_margin: number;
  overlay_offset_x: number;
  overlay_offset_y: number;
  overlay_font_color: string;
  overlay_box_color: string;
  overlay_show_box: boolean;
  goal_amount?: number;
  goal_label?: string;
  goal_bar_enabled?: boolean;
}

export interface ChatAnalyticsSnapshot {
  window_minutes: number;
  total_messages: number;
  messages_per_minute: number;
  peak_per_minute: number;
  unique_chatters: number;
  series: number[];
  top_chatters: { username: string; count: number }[];
  top_badges: { badge: string; count: number }[];
}

export interface ChatSettings {
  api_url: string;
  api_key_set: boolean;
}

export interface SettingsUpdate {
  delay_buffer: DelayBufferSettings;
  video: VideoSettings;
  sink?: SinkSettings;
  audio?: AudioSettings;
  soundboard?: SoundboardSettings;
  source?: SourceSettings;
  watchdog: WatchdogSettings;
  auto_refresh: AutoRefreshSettings;
  pause: PauseSettings;
  startup: StartupSettings;
  online: {
    enabled: boolean;
    provider: 'external' | 'tiktok';
    account_id: string;
    source_url: string;
    interval: number;
    auto_switch_preferred?: boolean;
    preferred_auto_mode?: PreferredAutoMode;
    preempt_higher_priority?: boolean;
    assist_fallback_mode?: AssistFallbackMode;
    assist_fallback_offline_minutes?: number;
    idle_allow_while_screen?: boolean;
    autolive_disconnect_grace_seconds?: number;
    offline_fallback_target?: string;
    api_key?: string;
  };
  chat: {
    api_url: string;
    api_key?: string;
  };
  streaming: {
    title_template: string;
    global_key_enabled?: boolean;
    global_youtube_key?: string;
  };
  youtube?: Partial<YouTubeSettings>;
  overlays?: StreamerOverlaysInput;
  secondary_sink?: {
    enabled: boolean;
    provider: 'twitch' | 'kick' | 'custom';
    rtmp_url: string;
    stream_key?: string;
    mode: 'copy' | 'reencode';
  };
  recording?: RecordingSettings;
  webhooks?: {
    enabled: boolean;
    format: 'generic' | 'discord' | 'slack';
    cooldown_seconds: number;
    events: WebhookEventType[];
    url?: string;
    secret?: string;
  };
  earnings: {
    enabled: boolean;
    source_url: string;
    gift_source_url?: string;
    gift_poll_interval?: number;
    interval: number;
    view: 'compact' | 'standard' | 'detailed';
    overlay_enabled: boolean;
    overlay_position: OverlayPosition;
    overlay_template: string;
    overlay_font_size: number;
    overlay_margin: number;
    overlay_offset_x: number;
    overlay_offset_y: number;
    overlay_font_color: string;
    overlay_box_color: string;
    overlay_show_box: boolean;
    period: 'today' | '24h' | '7d' | '30d' | 'all';
    api_key?: string;
  };
  logging?: Partial<LoggingSettings>;
  mcp?: Partial<McpSettings>;
  rtmp_ingest?: Partial<RtmpIngestSettings>;
  blizzard?: Partial<BlizzardSettings>;
}

export type ChatlogAnchorMode = 'first_message' | 'custom';

export interface ReplayChatStatus {
  active: boolean;
  file: string;
  session_id: string | number | null;
  streamer_username: string | null;
  message_count: number;
  time_offset_seconds: number;
  anchor_mode: ChatlogAnchorMode;
}

export interface MediaChatlogBinding {
  filename: string;
  chatlog_id: string;
  enabled: boolean;
  streamer_username: string | null;
  session_id: string | number | null;
  anchor_mode: ChatlogAnchorMode;
  anchor_time: string;
  first_message_at: string;
  last_message_at: string;
  time_offset_seconds: number;
  message_count: number;
  duration_seconds: number;
  imported_at: string;
}

export interface MediaChatlogSampleMessage {
  id: string;
  t_seconds: number;
  username: string;
  display_name?: string;
  text: string;
  created_at: string;
  badges?: string[];
  tier?: string;
}

export interface MediaChatlogResponse {
  binding: MediaChatlogBinding | null;
  sample_messages: MediaChatlogSampleMessage[];
}

export interface MediaFile {
  filename: string;
  path: string;
  size: number;
  modified_at: string;
  duration?: number | null;
  width?: number | null;
  height?: number | null;
  is_h264?: boolean | null;
  codec?: string | null;
  thumbnail_url?: string;
  chatlog?: MediaChatlogBinding | null;
}

export interface MediaStorageSummary {
  total_bytes: number;
  file_count: number;
  max_upload_bytes?: number;
  filesystem: {
    total_bytes: number;
    free_bytes: number;
    available_bytes: number;
  } | null;
}

export interface MediaListResponse {
  files: MediaFile[];
  storage?: MediaStorageSummary;
}

export interface MediaUploadResult {
  file: {
    filename: string;
    size: number;
    modified_at: string;
    is_h264: boolean;
    codec?: string | null;
    width?: number | null;
    height: number | null;
    duration?: number | null;
  };
}

export interface Playlist {
  id: string;
  name: string;
  channels: string[];
  auto_advance: boolean;
  wrap: boolean;
  advance_delay_seconds: number;
  end_after_minutes?: number | null;
  end_time?: string | null;
  youtube_key_set: boolean;
  active?: boolean;
  index?: number | null;
}

export interface PlaylistInput {
  id?: string;
  name: string;
  channels: string[];
  auto_advance: boolean;
  wrap: boolean;
  advance_delay_seconds: number;
  end_after_minutes?: number | null;
  end_time?: string | null;
  youtube_key?: string;
}

export interface AuthMe {
  authenticated: boolean;
  auth_required: boolean;
}

export interface AuthSessionInfo {
  id: string;
  user: string;
  provider: 'password' | 'telegram';
  created_at: string;
  last_seen_at: string;
  expires_at: string;
  current: boolean;
}

export interface AuthMethods {
  auth_required: boolean;
  password_auth: boolean;
  totp_enabled: boolean;
  telegram_auth: boolean;
  telegram_bot_username: string;
}

export interface LoginResult {
  ok: true;
  auth_required?: boolean;
  recovery_code_used?: boolean;
  recovery_codes_remaining?: number;
}

export interface TotpStatus {
  enabled: boolean;
  enabled_at: string | null;
  recovery_codes_remaining: number;
  pending_setup: boolean;
  password_configured: boolean;
}

export interface TotpSetupResponse {
  secret: string;
  otpauth_url: string;
  qr_svg: string;
  expires_in: number;
}

export interface TotpEnableResponse {
  ok: true;
  status: TotpStatus;
  recovery_codes: string[];
}

export interface TelegramLoginRequest {
  token: string;
  bot_username: string;
  deep_link: string;
  expires_in: number;
}

export interface TelegramLoginStatus {
  status: 'pending' | 'approved' | 'denied' | 'expired';
  user?: string;
}

export interface StreamerOverlaysInput {
  version?: 2;
  chat: {
    enabled: boolean;
    engine: 'canvas';
    position: OverlayPosition;
    style: 'bubbles' | 'panel' | 'minimal';
    layout_mode?: 'standard' | 'glass_minimal' | 'ultra_clean';
    max_lines: number;
    font_size: number;
    font_color: string;
    box_color: string;
    bubble_opacity: number;
    panel_width: number;
    render_fps: number;
    show_timestamps: boolean;
    show_badges: boolean;
    api_url: string;
    poll_interval: number;
    delay: number;
    api_key?: string;
  };
  layers?: OverlayLayer[];
}

export interface StreamerInput {
  name: string;
  tiktok: string;
  youtube_key?: string;
  quality: StreamQuality;
  auto_start: boolean;
  preferred: boolean;
  priority: number;
  enabled: boolean;
  own_stream: boolean;
  group?: string;
  tiktok_account?: string;
  youtube_title_template?: string;
  youtube_description_note?: string;
}

export interface StudioPreviewInput {
  streamer_id?: string;
  overlays: StreamerOverlaysInput;
  earnings?: Partial<EarningsSettings>;
  video_aspect?: '9:16' | '16:9' | '1:1';
  sample?: boolean;
  max_dimension?: number;
}

export interface StreamerCreateInput extends StreamerInput {
  id: string;
}

export interface QuickStartInput {
  tiktok: string;
  youtube_key: string;
  name?: string;
}

export interface BulkAddInput {
  channels: string[];
  playlist_id?: string;
  group?: string;
  tiktok_account?: string;
  youtube_title_template?: string;
  youtube_description_note?: string;
}

export interface BulkAddResult {
  created: Streamer[];
  skipped: string[];
  playlist_id: string | null;
}

export interface LogsResponse {
  lines: LogEntry[];
  total?: number;
  offset?: number;
  limit?: number;
  has_more?: boolean;
}

export interface LogQueryParams {
  limit?: number;
  offset?: number;
  level?: LogLevel;
  q?: string;
  streamer?: string;
  since?: string;
  until?: string;
}

export interface LogPageResponse {
  lines: LogEntry[];
  total: number;
  offset: number;
  limit: number;
  has_more: boolean;
}

export type AuditSource = 'web' | 'api' | 'telegram' | 'system';

export interface AuditEntry {
  time: string;
  actor: string;
  source: AuditSource;
  action: string;
  target: string | null;
  result: 'ok' | 'error';
  detail?: string;
}

export interface AuditQueryParams {
  actor?: string;
  action?: string;
  source?: AuditSource;
  q?: string;
  limit?: number;
  offset?: number;
}

export interface AuditPageResponse {
  entries: AuditEntry[];
  total: number;
  offset: number;
  limit: number;
  has_more: boolean;
  actors: string[];
  actions: string[];
}

export interface DirectoryStorageStats {
  exists: boolean;
  bytes: number;
  files: number;
}

export interface SystemHardwareSpecs {
  cpu_model: string;
  cpu_cores: number;
  cpu_load_1m: number;
  cpu_load_5m: number;
  cpu_load_15m: number;
  total_memory_bytes: number;
  free_memory_bytes: number;
  used_memory_bytes: number;
}

export interface SystemRecommendation {
  id: string;
  level: 'info' | 'recommendation' | 'warning';
  title: string;
  message: string;
  action_url?: string;
}

export interface DiagnosticsSnapshot {
  collected_at: string;
  version: string;
  node_version: string;
  platform: string;
  pid: number;
  uptime_seconds: number;
  memory: {
    rss_bytes: number;
    heap_used_bytes: number;
    heap_total_bytes: number;
  };
  specs: SystemHardwareSpecs;
  recommendations: SystemRecommendation[];
  tools: {
    ffmpeg: string | null;
    ytdlp: string | null;
  };
  encoder: {
    active: string;
    available: string[];
  };
  ports: {
    http: number;
    relay_host: string;
    relay: number;
    playback: number;
  };
  storage: {
    media: DirectoryStorageStats;
    logs: DirectoryStorageStats;
    backups: DirectoryStorageStats;
    data: DirectoryStorageStats;
    filesystem: {
      total_bytes: number;
      free_bytes: number;
      available_bytes: number;
    } | null;
  };
  metrics: {
    runtime?: {
      event_loop_delay_p99_ms: number;
      compositor_frame_ms: number;
      compositor_av_skew_ms: number;
      compositor_delay_bytes: number;
      compositor_frames_dropped_total: number;
      compositor_frames_held_total: number;
      compositor_audio_underruns_total: number;
    };
    started_at: string;
    uptime_seconds: number;
    counters: Record<string, number>;
  };
  recent_errors: LogEntry[];
}

export interface TikTokAccountPublic {
  id: string;
  label: string;
  username: string;
  targetIdc: string;
  active: boolean;
  has_cookie: boolean;
  created_at: string;
  /** Streamers pinned to this session (#95). */
  streamer_count?: number;
}

export interface TikTokAccountsResponse {
  accounts: TikTokAccountPublic[];
  active: TikTokAccountPublic | null;
}

export interface StreamersResponse {
  streamers: Streamer[];
}

export interface PlaylistsResponse {
  playlists: Playlist[];
}

export type AutomationNodeType =
  | 'trigger_schedule'
  | 'trigger_stream_state'
  | 'trigger_streamer_status'
  | 'trigger_vital_threshold'
  | 'trigger_chat_event'
  | 'trigger_gift'
  | 'trigger_webhook'
  | 'flow_condition'
  | 'flow_delay'
  | 'flow_cooldown'
  | 'action_switch_streamer'
  | 'action_start_playlist'
  | 'action_queue_item'
  | 'action_screen'
  | 'action_overlay_scene'
  | 'action_overlay_layer'
  | 'action_send_chat'
  | 'action_telegram'
  | 'action_webhook'
  | 'action_restart_sink'
  | 'action_youtube_create_broadcast'
  | 'action_youtube_go_live';

export interface WorkflowPosition {
  x: number;
  y: number;
}

export interface AutomationNode {
  id: string;
  type: AutomationNodeType;
  name: string;
  position: WorkflowPosition;
  parameters: Record<string, unknown>;
}

export interface AutomationConnection {
  id: string;
  fromNode: string;
  fromOutput: string;
  toNode: string;
  toInput: string;
}

export interface WorkflowExecutionLog {
  id: string;
  workflowId: string;
  startedAt: string;
  finishedAt: string;
  status: 'success' | 'failed' | 'partial';
  triggerNodeId: string;
  executedNodeIds: string[];
  error?: string;
}

export interface AutomationWorkflow {
  id: string;
  name: string;
  description?: string;
  enabled: boolean;
  nodes: AutomationNode[];
  connections: AutomationConnection[];
  createdAt: string;
  updatedAt: string;
  lastExecutedAt?: string;
  executionCount: number;
  lastExecutionStatus?: 'success' | 'failed' | 'partial';
}

export interface AutomationsListResponse {
  workflows: AutomationWorkflow[];
  executions: WorkflowExecutionLog[];
}

export interface ApiKeyItem {
  id: string;
  name: string;
  prefix: string;
  scopes: string[];
  created_at: string;
  expires_at: string | null;
  last_used_at: string | null;
  last_used_ip: string | null;
  revoked: boolean;
  status: 'active' | 'expired' | 'revoked';
}

export interface ApiKeyScopeInfo {
  scope: string;
  label: string;
  description: string;
}

export interface CreateApiKeyResponse {
  key: string;
  record: ApiKeyItem;
}

export interface ApiErrorDetail {
  code: string;
  message: string;
}

export interface ApiErrorBody {
  error: ApiErrorDetail;
}

export interface OverlayMediaEntry {
  id: string;
  name: string;
  filename: string;
  mime: string;
  size: number;
  width: number;
  height: number;
  animated: boolean;
  frame_count: number;
  duration_ms: number;
  created_at: string;
}

export interface OverlayMediaPatch {
  name: string;
}

export interface OverlayMediaAssetUsage {
  layers: number;
  scenes: number;
  alerts: number;
}

export interface OverlayMediaLiveState {
  entries: OverlayMediaEntry[];
  usage?: Record<string, OverlayMediaAssetUsage>;
}

export interface MediaAlertEntry {
  id: string;
  name: string;
  asset_id: string;
  position_x: number;
  position_y: number;
  width_pct: number;
  opacity: number;
  duration_ms: number;
  loop_count: number;
  fade_ms: number;
  soundboard_pad_id: string | null;
  created_at: string;
}

export interface MediaAlertCreateInput {
  name?: string;
  asset_id: string;
  position_x?: number;
  position_y?: number;
  width_pct?: number;
  opacity?: number;
  duration_ms?: number;
  loop_count?: number;
  fade_ms?: number;
  soundboard_pad_id?: string | null;
}

export interface MediaAlertPatch {
  name?: string;
  asset_id?: string;
  position_x?: number;
  position_y?: number;
  width_pct?: number;
  opacity?: number;
  duration_ms?: number;
  loop_count?: number;
  fade_ms?: number;
  soundboard_pad_id?: string | null;
}

export interface OverlayMediaTriggerState {
  id: string;
  name: string;
  asset_id: string;
  started_at: string;
  ends_at: string;
}

export interface MediaAlertLiveState {
  alerts: MediaAlertEntry[];
  active_trigger: OverlayMediaTriggerState | null;
  queued_count: number;
}
