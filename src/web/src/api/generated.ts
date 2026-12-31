/* eslint-disable */
// Auto-generated from docs/openapi.json (v0.81.0) via npm run api:types.
// Do not edit manually.

export type ApiSchema_Error = {
  error: {
    code: string;
    message: string;
    details?: Array<unknown>;
  };
};

export type ApiSchema_Ok = {
  ok?: boolean;
};

export type ApiSchema_Status = {
  state: "idle" | "starting" | "live" | "reconnecting" | "paused" | "stopping" | "error";
  active_streamer_id?: string | null;
  active_streamer_name?: string | null;
  active_scene_id?: string | null;
  active_scene_name?: string | null;
  manual_screen?: "startup" | "pause" | null;
  uptime_seconds?: number;
  started_at?: string | null;
  source?: Record<string, unknown>;
  relay?: Record<string, unknown>;
  sink?: Record<string, unknown>;
  watchdog?: Record<string, unknown>;
  auto_refresh?: Record<string, unknown>;
  chat?: Record<string, unknown>;
  media?: Record<string, unknown> | null;
  replay_chat?: Record<string, unknown> | null;
  countdown?: Record<string, unknown> | null;
  version: string;
};

export type ApiSchema_StatusEnvelope = {
  ok: boolean;
  status: ApiSchema_Status;
};

export type ApiSchema_Queue = {
  entries: Array<{
    id: string;
    channel: string;
    kind: "file" | "streamer" | "screen";
    label: string;
  }>;
  playing: boolean;
  index?: number | null;
};

export type ApiSchema_QueueResponse = {
  queue: ApiSchema_Queue;
};

export type ApiSchema_QueueEnvelope = {
  ok: boolean;
  status: ApiSchema_Status;
  queue: ApiSchema_Queue;
};

export type ApiSchema_Health = {
  status: string;
  version: string;
  uptime_seconds?: number;
  state: "idle" | "starting" | "live" | "reconnecting" | "paused" | "stopping" | "error";
  source?: Record<string, unknown>;
  relay?: Record<string, unknown>;
  sink?: Record<string, unknown>;
  pause?: Record<string, unknown>;
};

export type ApiSchema_AuthMethods = {
  auth_required?: boolean;
  password_auth?: boolean;
  totp_enabled?: boolean;
  telegram_auth?: boolean;
  telegram_bot_username?: string;
};

export type ApiSchema_TotpStatus = {
  enabled?: boolean;
  enabled_at?: string | null;
  recovery_codes_remaining?: number;
  pending_setup?: boolean;
  password_configured?: boolean;
};

export type ApiSchema_AuthMe = {
  authenticated?: boolean;
  auth_required?: boolean;
  version?: string;
  user?: string | null;
};

export type ApiSchema_TelegramLoginRequest = {
  token?: string;
  bot_username?: string;
  deep_link?: string;
  expires_in?: number;
};

export type ApiSchema_Streamer = {
  id: string;
  name: string;
  tiktok: string;
  youtube_key?: string;
  youtube_key_env?: string;
  quality?: "best" | "1080p" | "720p" | "480p" | "360p";
  auto_start?: boolean;
  preferred?: boolean;
  monitored?: boolean;
  priority?: number;
  enabled?: boolean;
  own_stream?: boolean;
  group?: string;
  tiktok_account?: string;
  youtube_title_template?: string;
  youtube_description_note?: string;
  source?: "manual" | "discovery";
  video_mode?: "copy" | "reencode";
};

export type ApiSchema_DiscoveryHit = {
  handle: string;
  display_name: string;
  avatar_url?: string | null;
  cover_url?: string | null;
  bio?: string | null;
  title?: string | null;
  live: boolean;
  viewers?: number | null;
  age_restricted?: boolean;
  source: string;
  fetched_at: string;
};

export type ApiSchema_DiscoveryProviderStatus = {
  name: string;
  status: "online" | "offline" | "rate_limited";
  last_error?: string | null;
  last_ok_at?: string | null;
};

export type ApiSchema_DiscoveryResponse = {
  hits: Array<ApiSchema_DiscoveryHit>;
  providers: Array<ApiSchema_DiscoveryProviderStatus>;
  fetched_at: string;
};

export type ApiSchema_StreamerUpdate = {
  name?: string;
  tiktok?: string;
  youtube_key?: string;
  youtube_key_env?: string;
  quality?: "best" | "1080p" | "720p" | "480p" | "360p";
  auto_start?: boolean;
  preferred?: boolean;
  monitored?: boolean;
  priority?: number;
  enabled?: boolean;
  own_stream?: boolean;
  group?: string;
  tiktok_account?: string;
  youtube_title_template?: string;
  youtube_description_note?: string;
  source?: "manual" | "discovery";
  video_mode?: "copy" | "reencode";
};

export type ApiSchema_StreamerList = {
  streamers: Array<ApiSchema_Streamer>;
};

export type ApiSchema_StreamerEnvelope = {
  streamer: ApiSchema_Streamer;
};

export type ApiSchema_Playlist = {
  id: string;
  name: string;
  channels: Array<string>;
  auto_advance?: boolean;
  wrap?: boolean;
  advance_delay_seconds?: number;
  end_after_minutes?: number | null;
  end_time?: string | null;
  youtube_key?: string;
  youtube_key_env?: string;
};

export type ApiSchema_PlaylistUpdate = {
  name?: string;
  channels?: Array<string>;
  auto_advance?: boolean;
  wrap?: boolean;
  advance_delay_seconds?: number;
  end_after_minutes?: number | null;
  end_time?: string | null;
  youtube_key?: string;
  youtube_key_env?: string;
};

export type ApiSchema_PlaylistList = {
  playlists: Array<ApiSchema_Playlist>;
};

export type ApiSchema_PlaylistEnvelope = {
  playlist: ApiSchema_Playlist;
};

export type ApiSchema_Settings = {
  delay_buffer?: {
    enabled?: boolean;
    size?: number;
    compositor_max_mib?: number;
    max_bytes?: number;
    catchup_rate?: number;
  };
  video?: {
    resolution?: "720x1280" | "1280x720" | "1080x1920" | "1920x1080" | "1600x900";
    fps?: number;
    video_bitrate?: number;
    audio_bitrate?: number;
    preset?: "ultrafast" | "veryfast" | "faster" | "fast" | "medium";
    tune?: "zerolatency" | "film" | "animation" | "off";
    encoder?: "auto" | "libx264" | "h264_qsv" | "h264_nvenc" | "h264_amf";
  };
  sink?: {
    rw_timeout_seconds?: number;
  };
  audio?: {
    normalize?: "off" | "loudnorm" | "dynaudnorm";
    target_lufs?: number;
    gain_db?: number;
    silence_detect?: boolean;
    silence_threshold_db?: number;
    silence_seconds?: number;
  };
  soundboard?: {
    enabled?: boolean;
    ducking?: boolean;
    duck_db?: number;
    master_gain_db?: number;
    sfx_gain_db?: number;
    music_gain_db?: number;
    max_concurrent?: number;
    cache_mb?: number;
  };
  source?: {
    reencode?: "off" | "always" | "on_reconnect";
    uri_cache_minutes?: number;
    cookie_mode?: "fallback" | "always" | "never";
  };
  watchdog?: {
    stall_timeout?: number;
    disconnect_stall_seconds?: number;
    min_bitrate?: number;
    min_source_rate_percent?: number;
    interval?: number;
    auto_reconnect?: boolean;
    max_reconnect_delay?: number;
  };
  auto_refresh?: {
    enabled?: boolean;
    interval?: number;
  };
  pause?: {
    enabled?: boolean;
    text?: string;
    subtext?: string;
    color?: string;
    max_minutes?: number;
    grace_seconds?: number;
    background?: string;
    font?: string;
    text_color?: string;
    fit?: "cover" | "contain" | "stretch";
    disconnect_asset?: string;
    disconnect_max_minutes?: number;
    situations?: {
      disconnect?: {
        text?: string;
        subtext?: string;
        background?: string;
        text_color?: string;
        color?: string | string;
        fit?: "cover" | "contain" | "stretch";
      };
      offline?: {
        text?: string;
        subtext?: string;
        background?: string;
        text_color?: string;
        color?: string | string;
        fit?: "cover" | "contain" | "stretch";
      };
      manual?: {
        text?: string;
        subtext?: string;
        background?: string;
        text_color?: string;
        color?: string | string;
        fit?: "cover" | "contain" | "stretch";
      };
    };
  };
  startup?: {
    enabled?: boolean;
    duration_seconds?: number;
    text?: string;
    subtext?: string;
    color?: string;
    background?: string;
    font?: string;
    text_color?: string;
    fit?: "cover" | "contain" | "stretch";
  };
  online?: {
    enabled?: boolean;
    provider?: "orion" | "external" | "tiktok";
    account_id?: string;
    source_url?: string;
    api_key?: string;
    interval?: number;
    monitored_limit?: number;
    monitored_cycle_minutes?: number;
    auto_switch_preferred?: boolean;
    preferred_auto_mode?: "off" | "assist" | "semi" | "full";
    preempt_higher_priority?: boolean;
    assist_fallback_mode?: "off" | "idle_only" | "takeover" | "semi" | "full";
    assist_fallback_offline_minutes?: number;
    idle_allow_while_screen?: boolean;
    autolive_disconnect_grace_seconds?: number;
    offline_fallback_target?: string;
  };
  chat?: {
    api_url?: string;
    api_key?: string;
  };
  chatbot?: {
    enabled?: boolean;
    output_mode?: "overlay" | "chat" | "both";
    chat_provider?: "youtube_api" | "nightbot";
    nightbot?: {
      client_id?: string;
      client_secret?: string;
      redirect_uri?: string;
      chat_id?: string;
    };
    overlay_duration_seconds?: number;
    dry_run?: boolean;
    allowlist_enabled?: boolean;
    allowlist_channels?: Array<string>;
    admin_allowlist_enabled?: boolean;
    admin_allowlist_channels?: Array<string>;
    blacklist_channels?: Array<string>;
    leaderboard_blacklist?: Array<string>;
    regie_chat?: {
      tiktok?: boolean;
      youtube?: boolean;
    };
    broadcast_id?: string;
    currency_name?: string;
    command_prefix?: string;
    viewer?: {
      sfx?: boolean;
      sfx_page_size?: number;
      song?: boolean;
      song_time?: boolean;
      wunsch?: boolean;
      wish_price?: number;
      help?: boolean;
      help_custom?: boolean;
    };
    minigames?: {
      raid?: boolean;
      raid_hp?: number;
      raid_max?: number;
      raid_seconds?: number;
      daily?: boolean;
      streak?: boolean;
      daily_points?: number;
      streak_bonus?: number;
      vote?: boolean;
      vote_seconds?: number;
      question?: string;
      choices?: Array<string>;
      wort?: boolean;
      word_minutes?: number;
      word_seconds?: number;
      word_points?: number;
      words?: string;
    };
    longbets?: {
      enabled?: boolean;
      max_active?: number;
      output_mode?: "inherit" | "overlay" | "chat" | "both";
      min?: number;
      max?: number;
    };
    restream?: {
      streamer?: boolean;
      uptime?: boolean;
      zuschauer?: boolean;
      queue?: boolean;
      next?: boolean;
      wette?: boolean;
      claim?: boolean;
      announce?: boolean;
      max_bet?: number;
      bet_cutoff_minutes?: number;
      gift_coins?: number;
      claim_seconds?: number;
      claim_points?: number;
    };
    silvester?: {
      enabled?: boolean;
      rakete?: boolean;
      rakete_cost?: number;
      rakete_salvo_goal?: number;
      rakete_salvo_bonus?: number;
      prost?: boolean;
      prost_bonus?: number;
      prost_window_seconds?: number;
      prost_midnight_auto?: boolean;
      orakel?: boolean;
      orakel_cooldown_minutes?: number;
      orakel_max_bonus?: number;
      silvestertipp?: boolean;
      tipp_prize?: number;
    };
    command_aliases?: {
      points?: string;
      top?: string;
      give?: string;
      gamble?: string;
      slots?: string;
      heist?: string;
      addpoints?: string;
      setpoints?: string;
      airdrop?: string;
      schaetzenstart?: string;
      tipp?: string;
      verlosungstart?: string;
      los?: string;
      antwort?: string;
      rundeabbruch?: string;
      duell?: string;
      annehmen?: string;
      zielstart?: string;
      zielabbruch?: string;
      spenden?: string;
      ziel?: string;
      shop?: string;
      einloesen?: string;
      streamer?: string;
      uptime?: string;
      zuschauer?: string;
      queue?: string;
      next?: string;
      wette?: string;
      claim?: string;
      raid?: string;
      daily?: string;
      streak?: string;
      vote?: string;
      wort?: string;
      sfx?: string;
      song?: string;
      wunsch?: string;
      help?: string;
      langwette?: string;
      langwetten?: string;
      meinewetten?: string;
      wettadmin?: string;
      rakete?: string;
      prost?: string;
      orakel?: string;
      silvestertipp?: string;
    };
    command_templates?: {
      points?: string;
      top?: string;
      top_empty?: string;
      give?: string;
      addpoints?: string;
      setpoints?: string;
      gamble_win?: string;
      gamble_jackpot?: string;
      gamble_loss?: string;
      slots_win?: string;
      slots_loss?: string;
      heist_start?: string;
      heist_join?: string;
      heist_win?: string;
      heist_fail?: string;
      heist_cooldown?: string;
      raid_status?: string;
      raid_join?: string;
      raid_win?: string;
      raid_loss?: string;
      daily?: string;
      daily_claimed?: string;
      streak?: string;
      vote_open?: string;
      vote_result?: string;
      wort_open?: string;
      wort_win?: string;
      wort_timeout?: string;
      streamer?: string;
      streamer_announce?: string;
      next?: string;
      queue?: string;
      uptime?: string;
      zuschauer?: string;
      wette_open?: string;
      wette_placed?: string;
      wette_cutoff?: string;
      wette_win?: string;
      wette_refund?: string;
      wette_cancelled?: string;
      claim_open?: string;
      claim_end?: string;
      sfx_header?: string;
      sfx_empty?: string;
      song_playing?: string;
      song_paused?: string;
      song_empty?: string;
      wunsch_submitted?: string;
      help_prefix?: string;
      schaetzen_open?: string;
      verlosung_open?: string;
      quiz_open?: string;
      runde_cancelled?: string;
      duell_challenge?: string;
      duell_win?: string;
      ziel_open?: string;
      ziel_cancelled?: string;
      ziel_status?: string;
      ziel_empty?: string;
      ziel_reached?: string;
      ziel_reward?: string;
      shop_list?: string;
      shop_empty?: string;
      shop_redeem?: string;
      langwette_joined?: string;
      langwetten_empty?: string;
      meinewetten_empty?: string;
      wettadmin_created?: string;
      wettadmin_locked?: string;
      wettadmin_resolved?: string;
      wettadmin_refunded?: string;
      silvester_rakete?: string;
      silvester_salvo?: string;
      silvester_prost_open?: string;
      silvester_prost_end?: string;
      silvester_orakel?: string;
      silvester_tipp_open?: string;
      silvester_tipp_win?: string;
      silvester_tipp_empty?: string;
    };
    daily_quota_budget?: number;
    points_per_interval?: number;
    interval_minutes?: number;
    points_per_message?: number;
    message_award_cooldown_seconds?: number;
    subscriber_multiplier?: number;
    user_cooldown_seconds?: number;
    global_cooldown_seconds?: number;
    chat_queue_overflow_threshold?: number;
    gamble?: {
      enabled?: boolean;
      min_bet?: number;
      max_bet?: number;
      win_chance_percent?: number;
      jackpot_chance_percent?: number;
    };
    slots?: {
      enabled?: boolean;
      min_bet?: number;
      max_bet?: number;
      symbols?: Array<string>;
      two_of_kind_multiplier?: number;
      three_of_kind_multiplier?: number;
      jackpot_symbol?: string;
      jackpot_multiplier?: number;
    };
    heist?: {
      enabled?: boolean;
      min_bet?: number;
      max_bet?: number;
      join_seconds?: number;
      cooldown_seconds?: number;
      success_chance_percent?: number;
      payout_multiplier?: number;
    };
    community?: {
      commands?: Array<{
        name: string;
        text: string;
        output?: "default" | "overlay" | "chat" | "both";
      }>;
      timers?: Array<{
        text: string;
        interval_minutes: number;
        output?: "default" | "overlay" | "chat" | "both";
      }>;
      shop?: Array<{
        kind: "sound" | "alert";
        target_id: string;
        name: string;
        alias?: string;
        price: number;
        cooldown_seconds?: number;
      }>;
      goal_reward?: {
        kind: "sound" | "alert" | "scene";
        target_id: string;
      } | null;
    };
  };
  streaming?: {
    title_template?: string;
    global_key_enabled?: boolean;
    global_youtube_key?: string;
  };
  earnings?: {
    enabled?: boolean;
    source_url?: string;
    gift_source_url?: string;
    api_key?: string;
    interval?: number;
    gift_poll_interval?: number;
    period?: "today" | "24h" | "7d" | "30d" | "all";
    view?: "compact" | "standard" | "detailed";
    overlay_enabled?: boolean;
    overlay_position?: "top-left" | "top-right" | "bottom-left" | "bottom-right";
    overlay_template?: string;
    overlay_font_size?: number;
    overlay_margin?: number;
    overlay_offset_x?: number;
    overlay_offset_y?: number;
    overlay_font_color?: string;
    overlay_box_color?: string;
    overlay_show_box?: boolean;
    goal_amount?: number;
    goal_label?: string;
    goal_bar_enabled?: boolean;
  };
  overlays?: {
    version?: number;
    chat?: {
      enabled?: boolean;
      engine?: "canvas";
      position?: "top-left" | "top-right" | "bottom-left" | "bottom-right";
      style?: "bubbles" | "panel" | "minimal";
      layout_mode?: "standard" | "glass_minimal" | "ultra_clean";
      top_banner_enabled?: boolean;
      status_position?: "top-left" | "top-right" | "bottom-left" | "bottom-right";
      status_offset_x?: number;
      status_offset_y?: number;
      status_font_size?: number;
      chat_monitor_enabled?: boolean;
      banner_show_stats?: boolean;
      banner_show_goal?: boolean;
      earnings_hud_position?: "top-left" | "top-right" | "bottom-left" | "bottom-right";
      earnings_hud_offset_x?: number;
      earnings_hud_offset_y?: number;
      earnings_hud_font_size?: number;
      music_overlay_enabled?: boolean;
      music_position?: "top-left" | "top-right" | "bottom-left" | "bottom-right";
      music_offset_x?: number;
      music_offset_y?: number;
      music_font_size?: number;
      max_lines?: number;
      max_messages?: number;
      max_age_seconds?: number;
      panel_height?: number;
      font_size?: number;
      font_color?: string;
      box_color?: string;
      bubble_opacity?: number;
      panel_width?: number;
      render_fps?: number;
      show_timestamps?: boolean;
      show_badges?: boolean;
      show_tiers?: boolean;
      show_stats?: boolean;
      queue_enabled?: boolean;
      queue_position?: "top-left" | "top-right" | "bottom-left" | "bottom-right";
      queue_width?: number;
      queue_max_entries?: number;
      queue_font_size?: number;
      queue_font_color?: string;
      queue_active_color?: string;
      queue_box_color?: string;
      queue_show_box?: boolean;
      queue_offset_x?: number;
      queue_offset_y?: number;
      show_earnings_card?: boolean;
      earnings_card_interval_seconds?: number;
      name_colors?: boolean;
      offset_x?: number;
      offset_y?: number;
      api_url?: string;
      api_key?: string;
      poll_interval?: number;
      delay?: number;
    };
    layers?: Array<{
      id: string;
      name?: string;
      kind?: "video" | "card" | "text" | "ticker" | "progress_bar" | "countdown" | "video_frame" | "media" | "status_hud" | "autolive_hud" | "shutdown_countdown" | "earnings_hud" | "music_hud" | "queue_hud" | "match_hud" | "chat" | "chatbot" | "chatbot_longbets" | "chatbot_leaderboard" | "gift_alerts" | "silvester_effects" | "silvester_countdown";
      enabled?: boolean;
      locked?: boolean;
      visible_when?: "always" | "live" | "paused" | "disconnect" | "offline" | "manual_pause" | "media_playing" | "music_playing" | "music_paused" | "soundboard_active" | "queue_active" | "chat_active" | "recording" | "gift_received" | "earnings_available" | "streamer_selected" | "auto_live_enabled" | "shutdown_countdown_active" | "in_match";
      z_index?: number;
      x?: number;
      y?: number;
      width?: number;
      height?: number;
      opacity?: number;
      text?: string;
      subtext?: string;
      speed?: number;
      separator?: string;
      goal_source?: "manual" | "coins" | "net" | "viewers" | "gifts" | "followers" | "session_coins" | "peak_viewers" | "chat_messages" | "unique_chatters" | "silvester_raketen";
      goal_target?: number;
      goal_value?: number;
      goal_unit?: string;
      show_percent?: boolean;
      show_goal_bar?: boolean;
      queue_max_entries?: number;
      leaderboard_max_entries?: number;
      chat_style?: "bubbles" | "panel" | "minimal";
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
      gift_animation?: "fade" | "slide_up" | "scale";
      countdown_mode?: "duration" | "until" | "session_uptime";
      countdown_seconds?: number;
      countdown_started_at?: string;
      countdown_until?: string;
      frame_style?: "solid" | "gradient" | "corners" | "double" | "neon_pulse";
      frame_follow_video?: boolean;
      frame_padding?: number;
      media_id?: string;
      media_fit?: "contain" | "cover" | "fill";
      video_source?: "primary" | "pip";
      video_fit?: "contain" | "cover" | "fill";
      video_crop?: {
        top?: number;
        right?: number;
        bottom?: number;
        left?: number;
      };
      video_aspect_lock?: boolean;
      avoid_video?: boolean;
      wow_media_variant?: "render" | "bust" | "avatar";
      wow_flip_x?: boolean;
      wow_show_portrait?: boolean;
      wow_show_extra?: boolean;
      match_source_mode?: "auto" | "external" | "webcast";
      silvester_effect?: "fireworks" | "confetti" | "sparkles" | "mixed";
      silvester_intensity?: "low" | "medium" | "high";
      silvester_target?: string;
      silvester_celebration_seconds?: number;
      silvester_gift_fireworks?: boolean;
      silvester_gift_min_coins?: number;
      style?: {
        bg_color?: string;
        bg_gradient_end?: string;
        bg_gradient_direction?: "diagonal" | "horizontal" | "vertical";
        border_color?: string;
        border_width?: number;
        border_radius?: number;
        glow_color?: string;
        accent_bar?: "none" | "left" | "top" | "right" | "bottom";
        accent_bar_width?: number;
        text_color?: string;
        subtext_color?: string;
        accent_color?: string;
        track_color?: string;
        font_size?: number;
        subtext_size?: number;
        font_weight?: "normal" | "bold";
        align?: "left" | "center" | "right";
        vertical_align?: "top" | "middle" | "bottom";
        line_gap?: number;
        text_shadow?: boolean;
        padding?: number;
      };
      animation?: {
        enter?: "none" | "fade" | "slide_left" | "slide_right" | "slide_up" | "slide_down" | "scale";
        enter_ms?: number;
        loop?: "none" | "pulse" | "glow";
      };
    }>;
  };
  youtube?: {
    auto_transition?: boolean;
    auto_mode?: "off" | "relay_only" | "all";
    auto_start?: boolean | "off" | "always" | "window_only";
    auto_stop?: boolean | "off" | "always" | "idle_only";
    auto_start_window_minutes?: number;
    auto_start_delay_seconds?: number;
    auto_stop_delay_seconds?: number;
    auto_stop_idle_minutes?: number;
    auto_transition_retries?: number;
    auto_transition_backoff_seconds?: number;
    auto_start_time_window?: {
      enabled?: boolean;
      days?: Array<number>;
      start_time?: string;
      end_time?: string;
      timezone?: string;
    };
    auto_stop_on_window_end?: boolean;
    auto_create_broadcast?: boolean;
    auto_update_metadata?: boolean;
    metadata_update_mode?: "on_streamer_change" | "always_on_start" | "off";
    metadata_time_mode?: "broadcast_start" | "switch_time";
    metadata_preserve_live_on_reconnect?: boolean;
    metadata_update_cooldown_seconds?: number;
    auto_thumbnail?: boolean;
    auto_thumbnail_on_switch?: boolean;
    metadata_daily_credit_limit?: number;
    default_privacy?: "public" | "unlisted" | "private";
    default_dvr?: boolean;
    rtmp_url?: string;
    broadcast_template?: {
      title_separator?: string;
      title_modules?: Array<{
        id: string;
        label: string;
        enabled?: boolean;
        value: string;
      }>;
      description_modules?: Array<{
        id: string;
        label: string;
        enabled?: boolean;
        kind?: "intro" | "streamer_info" | "streamer_note" | "links" | "hashtags" | "custom";
        content: string;
      }>;
    };
  };
  secondary_sink?: {
    enabled?: boolean;
    provider?: "twitch" | "kick" | "custom";
    rtmp_url?: string;
    stream_key?: string;
    mode?: "copy" | "reencode";
  };
  recording?: {
    enabled?: boolean;
    max_total_mb?: number;
    min_free_mb?: number;
    auto_delete?: boolean;
  };
  webhooks?: {
    enabled?: boolean;
    url?: string;
    format?: "generic" | "discord" | "slack";
    secret?: string;
    cooldown_seconds?: number;
    events?: Array<"stream_error" | "pause_limit" | "reconnect_failed" | "youtube_auth_required" | "disk_warning" | "audio_silence" | "countdown_ended">;
  };
  logging?: {
    log_level?: "debug" | "info" | "warn" | "error" | "silent";
    log_file_mb?: number;
    log_files?: number;
  };
  discovery?: {
    enabled?: boolean;
    providers?: Array<"live_page" | "room_info" | "search_api">;
    cache_seconds?: number;
    region?: string;
    language?: string;
  };
  mcp?: {
    enabled?: boolean;
    allow_destructive?: boolean;
    require_auth?: boolean;
    server_name?: string;
  };
  rtmp_ingest?: {
    enabled?: boolean;
    port?: number;
    stream_key?: string;
    auto_takeover?: boolean;
  };
  multiview?: {
    max_slots?: number;
    keep_pip_on_switch?: boolean;
  };
};

export type ApiSchema_SettingsUpdate = {
  delay_buffer?: {
    enabled?: boolean;
    size?: number;
    compositor_max_mib?: number;
    max_bytes?: number;
    catchup_rate?: number;
  };
  video?: {
    resolution?: "720x1280" | "1280x720" | "1080x1920" | "1920x1080" | "1600x900";
    fps?: number;
    video_bitrate?: number;
    audio_bitrate?: number;
    preset?: "ultrafast" | "veryfast" | "faster" | "fast" | "medium";
    tune?: "zerolatency" | "film" | "animation" | "off";
    encoder?: "auto" | "libx264" | "h264_qsv" | "h264_nvenc" | "h264_amf";
  };
  sink?: {
    rw_timeout_seconds?: number;
  };
  audio?: {
    normalize?: "off" | "loudnorm" | "dynaudnorm";
    target_lufs?: number;
    gain_db?: number;
    silence_detect?: boolean;
    silence_threshold_db?: number;
    silence_seconds?: number;
  };
  soundboard?: {
    enabled?: boolean;
    ducking?: boolean;
    duck_db?: number;
    master_gain_db?: number;
    sfx_gain_db?: number;
    music_gain_db?: number;
    max_concurrent?: number;
    cache_mb?: number;
  };
  source?: {
    reencode?: "off" | "always" | "on_reconnect";
    uri_cache_minutes?: number;
    cookie_mode?: "fallback" | "always" | "never";
  };
  watchdog?: {
    stall_timeout?: number;
    disconnect_stall_seconds?: number;
    min_bitrate?: number;
    min_source_rate_percent?: number;
    interval?: number;
    auto_reconnect?: boolean;
    max_reconnect_delay?: number;
  };
  auto_refresh?: {
    enabled?: boolean;
    interval?: number;
  };
  pause?: {
    enabled?: boolean;
    text?: string;
    subtext?: string;
    color?: string;
    max_minutes?: number;
    grace_seconds?: number;
    background?: string;
    font?: string;
    text_color?: string;
    fit?: "cover" | "contain" | "stretch";
    disconnect_asset?: string;
    disconnect_max_minutes?: number;
    situations?: {
      disconnect?: {
        text?: string;
        subtext?: string;
        background?: string;
        text_color?: string;
        color?: string | string;
        fit?: "cover" | "contain" | "stretch";
      };
      offline?: {
        text?: string;
        subtext?: string;
        background?: string;
        text_color?: string;
        color?: string | string;
        fit?: "cover" | "contain" | "stretch";
      };
      manual?: {
        text?: string;
        subtext?: string;
        background?: string;
        text_color?: string;
        color?: string | string;
        fit?: "cover" | "contain" | "stretch";
      };
    };
  };
  startup?: {
    enabled?: boolean;
    duration_seconds?: number;
    text?: string;
    subtext?: string;
    color?: string;
    background?: string;
    font?: string;
    text_color?: string;
    fit?: "cover" | "contain" | "stretch";
  };
  online?: {
    enabled?: boolean;
    provider?: "orion" | "external" | "tiktok";
    account_id?: string;
    source_url?: string;
    api_key?: string;
    interval?: number;
    monitored_limit?: number;
    monitored_cycle_minutes?: number;
    auto_switch_preferred?: boolean;
    preferred_auto_mode?: "off" | "assist" | "semi" | "full";
    preempt_higher_priority?: boolean;
    assist_fallback_mode?: "off" | "idle_only" | "takeover" | "semi" | "full";
    assist_fallback_offline_minutes?: number;
    idle_allow_while_screen?: boolean;
    autolive_disconnect_grace_seconds?: number;
    offline_fallback_target?: string;
  };
  chat?: {
    api_url?: string;
    api_key?: string;
  };
  chatbot?: {
    enabled?: boolean;
    output_mode?: "overlay" | "chat" | "both";
    chat_provider?: "youtube_api" | "nightbot";
    nightbot?: {
      client_id?: string;
      client_secret?: string;
      redirect_uri?: string;
      chat_id?: string;
    };
    overlay_duration_seconds?: number;
    dry_run?: boolean;
    allowlist_enabled?: boolean;
    allowlist_channels?: Array<string>;
    admin_allowlist_enabled?: boolean;
    admin_allowlist_channels?: Array<string>;
    blacklist_channels?: Array<string>;
    leaderboard_blacklist?: Array<string>;
    regie_chat?: {
      tiktok?: boolean;
      youtube?: boolean;
    };
    broadcast_id?: string;
    currency_name?: string;
    command_prefix?: string;
    viewer?: {
      sfx?: boolean;
      sfx_page_size?: number;
      song?: boolean;
      song_time?: boolean;
      wunsch?: boolean;
      wish_price?: number;
      help?: boolean;
      help_custom?: boolean;
    };
    minigames?: {
      raid?: boolean;
      raid_hp?: number;
      raid_max?: number;
      raid_seconds?: number;
      daily?: boolean;
      streak?: boolean;
      daily_points?: number;
      streak_bonus?: number;
      vote?: boolean;
      vote_seconds?: number;
      question?: string;
      choices?: Array<string>;
      wort?: boolean;
      word_minutes?: number;
      word_seconds?: number;
      word_points?: number;
      words?: string;
    };
    longbets?: {
      enabled?: boolean;
      max_active?: number;
      output_mode?: "inherit" | "overlay" | "chat" | "both";
      min?: number;
      max?: number;
    };
    restream?: {
      streamer?: boolean;
      uptime?: boolean;
      zuschauer?: boolean;
      queue?: boolean;
      next?: boolean;
      wette?: boolean;
      claim?: boolean;
      announce?: boolean;
      max_bet?: number;
      bet_cutoff_minutes?: number;
      gift_coins?: number;
      claim_seconds?: number;
      claim_points?: number;
    };
    silvester?: {
      enabled?: boolean;
      rakete?: boolean;
      rakete_cost?: number;
      rakete_salvo_goal?: number;
      rakete_salvo_bonus?: number;
      prost?: boolean;
      prost_bonus?: number;
      prost_window_seconds?: number;
      prost_midnight_auto?: boolean;
      orakel?: boolean;
      orakel_cooldown_minutes?: number;
      orakel_max_bonus?: number;
      silvestertipp?: boolean;
      tipp_prize?: number;
    };
    command_aliases?: {
      points?: string;
      top?: string;
      give?: string;
      gamble?: string;
      slots?: string;
      heist?: string;
      addpoints?: string;
      setpoints?: string;
      airdrop?: string;
      schaetzenstart?: string;
      tipp?: string;
      verlosungstart?: string;
      los?: string;
      antwort?: string;
      rundeabbruch?: string;
      duell?: string;
      annehmen?: string;
      zielstart?: string;
      zielabbruch?: string;
      spenden?: string;
      ziel?: string;
      shop?: string;
      einloesen?: string;
      streamer?: string;
      uptime?: string;
      zuschauer?: string;
      queue?: string;
      next?: string;
      wette?: string;
      claim?: string;
      raid?: string;
      daily?: string;
      streak?: string;
      vote?: string;
      wort?: string;
      sfx?: string;
      song?: string;
      wunsch?: string;
      help?: string;
      langwette?: string;
      langwetten?: string;
      meinewetten?: string;
      wettadmin?: string;
      rakete?: string;
      prost?: string;
      orakel?: string;
      silvestertipp?: string;
    };
    command_templates?: {
      points?: string;
      top?: string;
      top_empty?: string;
      give?: string;
      addpoints?: string;
      setpoints?: string;
      gamble_win?: string;
      gamble_jackpot?: string;
      gamble_loss?: string;
      slots_win?: string;
      slots_loss?: string;
      heist_start?: string;
      heist_join?: string;
      heist_win?: string;
      heist_fail?: string;
      heist_cooldown?: string;
      raid_status?: string;
      raid_join?: string;
      raid_win?: string;
      raid_loss?: string;
      daily?: string;
      daily_claimed?: string;
      streak?: string;
      vote_open?: string;
      vote_result?: string;
      wort_open?: string;
      wort_win?: string;
      wort_timeout?: string;
      streamer?: string;
      streamer_announce?: string;
      next?: string;
      queue?: string;
      uptime?: string;
      zuschauer?: string;
      wette_open?: string;
      wette_placed?: string;
      wette_cutoff?: string;
      wette_win?: string;
      wette_refund?: string;
      wette_cancelled?: string;
      claim_open?: string;
      claim_end?: string;
      sfx_header?: string;
      sfx_empty?: string;
      song_playing?: string;
      song_paused?: string;
      song_empty?: string;
      wunsch_submitted?: string;
      help_prefix?: string;
      schaetzen_open?: string;
      verlosung_open?: string;
      quiz_open?: string;
      runde_cancelled?: string;
      duell_challenge?: string;
      duell_win?: string;
      ziel_open?: string;
      ziel_cancelled?: string;
      ziel_status?: string;
      ziel_empty?: string;
      ziel_reached?: string;
      ziel_reward?: string;
      shop_list?: string;
      shop_empty?: string;
      shop_redeem?: string;
      langwette_joined?: string;
      langwetten_empty?: string;
      meinewetten_empty?: string;
      wettadmin_created?: string;
      wettadmin_locked?: string;
      wettadmin_resolved?: string;
      wettadmin_refunded?: string;
      silvester_rakete?: string;
      silvester_salvo?: string;
      silvester_prost_open?: string;
      silvester_prost_end?: string;
      silvester_orakel?: string;
      silvester_tipp_open?: string;
      silvester_tipp_win?: string;
      silvester_tipp_empty?: string;
    };
    daily_quota_budget?: number;
    points_per_interval?: number;
    interval_minutes?: number;
    points_per_message?: number;
    message_award_cooldown_seconds?: number;
    subscriber_multiplier?: number;
    user_cooldown_seconds?: number;
    global_cooldown_seconds?: number;
    chat_queue_overflow_threshold?: number;
    gamble?: {
      enabled?: boolean;
      min_bet?: number;
      max_bet?: number;
      win_chance_percent?: number;
      jackpot_chance_percent?: number;
    };
    slots?: {
      enabled?: boolean;
      min_bet?: number;
      max_bet?: number;
      symbols?: Array<string>;
      two_of_kind_multiplier?: number;
      three_of_kind_multiplier?: number;
      jackpot_symbol?: string;
      jackpot_multiplier?: number;
    };
    heist?: {
      enabled?: boolean;
      min_bet?: number;
      max_bet?: number;
      join_seconds?: number;
      cooldown_seconds?: number;
      success_chance_percent?: number;
      payout_multiplier?: number;
    };
    community?: {
      commands?: Array<{
        name: string;
        text: string;
        output?: "default" | "overlay" | "chat" | "both";
      }>;
      timers?: Array<{
        text: string;
        interval_minutes: number;
        output?: "default" | "overlay" | "chat" | "both";
      }>;
      shop?: Array<{
        kind: "sound" | "alert";
        target_id: string;
        name: string;
        alias?: string;
        price: number;
        cooldown_seconds?: number;
      }>;
      goal_reward?: {
        kind: "sound" | "alert" | "scene";
        target_id: string;
      } | null;
    };
  };
  streaming?: {
    title_template?: string;
    global_key_enabled?: boolean;
    global_youtube_key?: string;
  };
  earnings?: {
    enabled?: boolean;
    source_url?: string;
    gift_source_url?: string;
    api_key?: string;
    interval?: number;
    gift_poll_interval?: number;
    period?: "today" | "24h" | "7d" | "30d" | "all";
    view?: "compact" | "standard" | "detailed";
    overlay_enabled?: boolean;
    overlay_position?: "top-left" | "top-right" | "bottom-left" | "bottom-right";
    overlay_template?: string;
    overlay_font_size?: number;
    overlay_margin?: number;
    overlay_offset_x?: number;
    overlay_offset_y?: number;
    overlay_font_color?: string;
    overlay_box_color?: string;
    overlay_show_box?: boolean;
    goal_amount?: number;
    goal_label?: string;
    goal_bar_enabled?: boolean;
  };
  overlays?: {
    version?: number;
    chat?: {
      enabled?: boolean;
      engine?: "canvas";
      position?: "top-left" | "top-right" | "bottom-left" | "bottom-right";
      style?: "bubbles" | "panel" | "minimal";
      layout_mode?: "standard" | "glass_minimal" | "ultra_clean";
      top_banner_enabled?: boolean;
      status_position?: "top-left" | "top-right" | "bottom-left" | "bottom-right";
      status_offset_x?: number;
      status_offset_y?: number;
      status_font_size?: number;
      chat_monitor_enabled?: boolean;
      banner_show_stats?: boolean;
      banner_show_goal?: boolean;
      earnings_hud_position?: "top-left" | "top-right" | "bottom-left" | "bottom-right";
      earnings_hud_offset_x?: number;
      earnings_hud_offset_y?: number;
      earnings_hud_font_size?: number;
      music_overlay_enabled?: boolean;
      music_position?: "top-left" | "top-right" | "bottom-left" | "bottom-right";
      music_offset_x?: number;
      music_offset_y?: number;
      music_font_size?: number;
      max_lines?: number;
      max_messages?: number;
      max_age_seconds?: number;
      panel_height?: number;
      font_size?: number;
      font_color?: string;
      box_color?: string;
      bubble_opacity?: number;
      panel_width?: number;
      render_fps?: number;
      show_timestamps?: boolean;
      show_badges?: boolean;
      show_tiers?: boolean;
      show_stats?: boolean;
      queue_enabled?: boolean;
      queue_position?: "top-left" | "top-right" | "bottom-left" | "bottom-right";
      queue_width?: number;
      queue_max_entries?: number;
      queue_font_size?: number;
      queue_font_color?: string;
      queue_active_color?: string;
      queue_box_color?: string;
      queue_show_box?: boolean;
      queue_offset_x?: number;
      queue_offset_y?: number;
      show_earnings_card?: boolean;
      earnings_card_interval_seconds?: number;
      name_colors?: boolean;
      offset_x?: number;
      offset_y?: number;
      api_url?: string;
      api_key?: string;
      poll_interval?: number;
      delay?: number;
    };
    layers?: Array<{
      id: string;
      name?: string;
      kind?: "video" | "card" | "text" | "ticker" | "progress_bar" | "countdown" | "video_frame" | "media" | "status_hud" | "autolive_hud" | "shutdown_countdown" | "earnings_hud" | "music_hud" | "queue_hud" | "match_hud" | "chat" | "chatbot" | "chatbot_longbets" | "chatbot_leaderboard" | "gift_alerts" | "silvester_effects" | "silvester_countdown";
      enabled?: boolean;
      locked?: boolean;
      visible_when?: "always" | "live" | "paused" | "disconnect" | "offline" | "manual_pause" | "media_playing" | "music_playing" | "music_paused" | "soundboard_active" | "queue_active" | "chat_active" | "recording" | "gift_received" | "earnings_available" | "streamer_selected" | "auto_live_enabled" | "shutdown_countdown_active" | "in_match";
      z_index?: number;
      x?: number;
      y?: number;
      width?: number;
      height?: number;
      opacity?: number;
      text?: string;
      subtext?: string;
      speed?: number;
      separator?: string;
      goal_source?: "manual" | "coins" | "net" | "viewers" | "gifts" | "followers" | "session_coins" | "peak_viewers" | "chat_messages" | "unique_chatters" | "silvester_raketen";
      goal_target?: number;
      goal_value?: number;
      goal_unit?: string;
      show_percent?: boolean;
      show_goal_bar?: boolean;
      queue_max_entries?: number;
      leaderboard_max_entries?: number;
      chat_style?: "bubbles" | "panel" | "minimal";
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
      gift_animation?: "fade" | "slide_up" | "scale";
      countdown_mode?: "duration" | "until" | "session_uptime";
      countdown_seconds?: number;
      countdown_started_at?: string;
      countdown_until?: string;
      frame_style?: "solid" | "gradient" | "corners" | "double" | "neon_pulse";
      frame_follow_video?: boolean;
      frame_padding?: number;
      media_id?: string;
      media_fit?: "contain" | "cover" | "fill";
      video_source?: "primary" | "pip";
      video_fit?: "contain" | "cover" | "fill";
      video_crop?: {
        top?: number;
        right?: number;
        bottom?: number;
        left?: number;
      };
      video_aspect_lock?: boolean;
      avoid_video?: boolean;
      wow_media_variant?: "render" | "bust" | "avatar";
      wow_flip_x?: boolean;
      wow_show_portrait?: boolean;
      wow_show_extra?: boolean;
      match_source_mode?: "auto" | "external" | "webcast";
      silvester_effect?: "fireworks" | "confetti" | "sparkles" | "mixed";
      silvester_intensity?: "low" | "medium" | "high";
      silvester_target?: string;
      silvester_celebration_seconds?: number;
      silvester_gift_fireworks?: boolean;
      silvester_gift_min_coins?: number;
      style?: {
        bg_color?: string;
        bg_gradient_end?: string;
        bg_gradient_direction?: "diagonal" | "horizontal" | "vertical";
        border_color?: string;
        border_width?: number;
        border_radius?: number;
        glow_color?: string;
        accent_bar?: "none" | "left" | "top" | "right" | "bottom";
        accent_bar_width?: number;
        text_color?: string;
        subtext_color?: string;
        accent_color?: string;
        track_color?: string;
        font_size?: number;
        subtext_size?: number;
        font_weight?: "normal" | "bold";
        align?: "left" | "center" | "right";
        vertical_align?: "top" | "middle" | "bottom";
        line_gap?: number;
        text_shadow?: boolean;
        padding?: number;
      };
      animation?: {
        enter?: "none" | "fade" | "slide_left" | "slide_right" | "slide_up" | "slide_down" | "scale";
        enter_ms?: number;
        loop?: "none" | "pulse" | "glow";
      };
    }>;
  };
  youtube?: {
    auto_transition?: boolean;
    auto_mode?: "off" | "relay_only" | "all";
    auto_start?: boolean | "off" | "always" | "window_only";
    auto_stop?: boolean | "off" | "always" | "idle_only";
    auto_start_window_minutes?: number;
    auto_start_delay_seconds?: number;
    auto_stop_delay_seconds?: number;
    auto_stop_idle_minutes?: number;
    auto_transition_retries?: number;
    auto_transition_backoff_seconds?: number;
    auto_start_time_window?: {
      enabled?: boolean;
      days?: Array<number>;
      start_time?: string;
      end_time?: string;
      timezone?: string;
    };
    auto_stop_on_window_end?: boolean;
    auto_create_broadcast?: boolean;
    auto_update_metadata?: boolean;
    metadata_update_mode?: "on_streamer_change" | "always_on_start" | "off";
    metadata_time_mode?: "broadcast_start" | "switch_time";
    metadata_preserve_live_on_reconnect?: boolean;
    metadata_update_cooldown_seconds?: number;
    auto_thumbnail?: boolean;
    auto_thumbnail_on_switch?: boolean;
    metadata_daily_credit_limit?: number;
    default_privacy?: "public" | "unlisted" | "private";
    default_dvr?: boolean;
    rtmp_url?: string;
    broadcast_template?: {
      title_separator?: string;
      title_modules?: Array<{
        id: string;
        label: string;
        enabled?: boolean;
        value: string;
      }>;
      description_modules?: Array<{
        id: string;
        label: string;
        enabled?: boolean;
        kind?: "intro" | "streamer_info" | "streamer_note" | "links" | "hashtags" | "custom";
        content: string;
      }>;
    };
  };
  secondary_sink?: {
    enabled?: boolean;
    provider?: "twitch" | "kick" | "custom";
    rtmp_url?: string;
    stream_key?: string;
    mode?: "copy" | "reencode";
  };
  recording?: {
    enabled?: boolean;
    max_total_mb?: number;
    min_free_mb?: number;
    auto_delete?: boolean;
  };
  webhooks?: {
    enabled?: boolean;
    url?: string;
    format?: "generic" | "discord" | "slack";
    secret?: string;
    cooldown_seconds?: number;
    events?: Array<"stream_error" | "pause_limit" | "reconnect_failed" | "youtube_auth_required" | "disk_warning" | "audio_silence" | "countdown_ended">;
  };
  logging?: {
    log_level?: "debug" | "info" | "warn" | "error" | "silent";
    log_file_mb?: number;
    log_files?: number;
  };
  discovery?: {
    enabled?: boolean;
    providers?: Array<"live_page" | "room_info" | "search_api">;
    cache_seconds?: number;
    region?: string;
    language?: string;
  };
  mcp?: {
    enabled?: boolean;
    allow_destructive?: boolean;
    require_auth?: boolean;
    server_name?: string;
  };
  rtmp_ingest?: {
    enabled?: boolean;
    port?: number;
    stream_key?: string;
    auto_takeover?: boolean;
  };
  multiview?: {
    max_slots?: number;
    keep_pip_on_switch?: boolean;
  };
};

export type ApiSchema_Earnings = {
  enabled?: boolean;
  status?: string;
  net?: number | null;
  gross?: number | null;
  coins?: number | null;
  currency?: string;
};

export type ApiPath =
  | "/api/api-keys"
  | "/api/api-keys/:id"
  | "/api/api-keys/:id/revoke"
  | "/api/api-keys/scopes"
  | "/api/audit"
  | "/api/auth/login"
  | "/api/auth/logout"
  | "/api/auth/me"
  | "/api/auth/methods"
  | "/api/auth/sessions"
  | "/api/auth/sessions/:id/revoke"
  | "/api/auth/sessions/revoke-all"
  | "/api/auth/telegram/check"
  | "/api/auth/telegram/request"
  | "/api/auth/telegram/webapp"
  | "/api/auth/totp"
  | "/api/auth/totp/disable"
  | "/api/auth/totp/enable"
  | "/api/auth/totp/setup"
  | "/api/automations"
  | "/api/automations/:id"
  | "/api/automations/:id/duplicate"
  | "/api/automations/:id/execute"
  | "/api/automations/:id/webhook"
  | "/api/chat/analytics"
  | "/api/chat/test"
  | "/api/chatbot/leaderboard"
  | "/api/chatbot/logs"
  | "/api/chatbot/longbets"
  | "/api/chatbot/nightbot/disconnect"
  | "/api/chatbot/nightbot/oauth/callback"
  | "/api/chatbot/nightbot/oauth/start"
  | "/api/chatbot/nightbot/test"
  | "/api/chatbot/nightbot/token"
  | "/api/chatbot/poll"
  | "/api/chatbot/quiz"
  | "/api/chatbot/settings"
  | "/api/chatbot/silvester/prost"
  | "/api/chatbot/silvester/tipp/start"
  | "/api/chatbot/silvester/tipp/stop"
  | "/api/chatbot/start"
  | "/api/chatbot/status"
  | "/api/chatbot/stop"
  | "/api/chatbot/test-toast"
  | "/api/chatbot/users/:channelId"
  | "/api/chatbot/users/:channelId/history"
  | "/api/chatbot/wishes/:id"
  | "/api/countdown"
  | "/api/countdown/adjust"
  | "/api/countdown/cancel"
  | "/api/countdown/start"
  | "/api/countdown/trigger"
  | "/api/discovery/accounts"
  | "/api/discovery/accounts/:id"
  | "/api/discovery/accounts/:id/activate"
  | "/api/discovery/add"
  | "/api/discovery/following"
  | "/api/discovery/preview/:handle"
  | "/api/discovery/queue"
  | "/api/discovery/room/:handle"
  | "/api/discovery/search"
  | "/api/discovery/status"
  | "/api/discovery/suggest"
  | "/api/discovery/switch"
  | "/api/discovery/trending"
  | "/api/earnings"
  | "/api/earnings/history"
  | "/api/earnings/period"
  | "/api/earnings/refresh"
  | "/api/events"
  | "/api/logs"
  | "/api/logs/export"
  | "/api/mcp/message"
  | "/api/mcp/sse"
  | "/api/mcp/tools"
  | "/api/mcp/tools/:name"
  | "/api/media"
  | "/api/media/:filename"
  | "/api/media/:filename/chatlog"
  | "/api/media/:filename/chatlog/import"
  | "/api/media/:filename/thumbnail"
  | "/api/media/upload/:id"
  | "/api/media/upload/:id/chunk"
  | "/api/media/upload/:id/complete"
  | "/api/media/upload/init"
  | "/api/metrics"
  | "/api/multiview"
  | "/api/multiview/layout"
  | "/api/multiview/slots/:index"
  | "/api/multiview/slots/:index/audio"
  | "/api/multiview/swap"
  | "/api/online/check"
  | "/api/openapi.json"
  | "/api/orion/webhook"
  | "/api/overlays"
  | "/api/overlays/alerts"
  | "/api/overlays/alerts/:id"
  | "/api/overlays/alerts/:id/trigger"
  | "/api/overlays/alerts/stop"
  | "/api/overlays/gift-alert/test"
  | "/api/overlays/layers"
  | "/api/overlays/layers/:id"
  | "/api/overlays/layers/import"
  | "/api/overlays/layers/reorder"
  | "/api/overlays/media"
  | "/api/overlays/media/:id"
  | "/api/overlays/media/:id/file"
  | "/api/overlays/preview.png"
  | "/api/overlays/silvester/burst"
  | "/api/overlays/studio.png"
  | "/api/pause/assets"
  | "/api/pause/assets/:filename"
  | "/api/pause/preview.png"
  | "/api/pause/start"
  | "/api/pause/stop"
  | "/api/playback"
  | "/api/playback/enqueue"
  | "/api/playback/hold"
  | "/api/playback/loop"
  | "/api/playback/next"
  | "/api/playback/pause"
  | "/api/playback/play"
  | "/api/playback/previous"
  | "/api/playback/queue-from-playlist"
  | "/api/playback/queue-now"
  | "/api/playback/release"
  | "/api/playback/resume"
  | "/api/playback/seek"
  | "/api/playback/stop"
  | "/api/playlists"
  | "/api/playlists/:id"
  | "/api/playlists/:id/play"
  | "/api/playlists/:id/tune/:streamerId"
  | "/api/playlists/next"
  | "/api/playlists/previous"
  | "/api/playlists/stop"
  | "/api/preview.ts"
  | "/api/preview/program.ts"
  | "/api/program"
  | "/api/program/automation"
  | "/api/program/filler"
  | "/api/program/slots"
  | "/api/program/slots/:id"
  | "/api/queue"
  | "/api/queue/entries"
  | "/api/queue/entries/:id"
  | "/api/queue/entries/:id/duplicate"
  | "/api/queue/history"
  | "/api/queue/loop"
  | "/api/queue/move"
  | "/api/queue/next"
  | "/api/queue/now"
  | "/api/queue/play"
  | "/api/queue/previous"
  | "/api/queue/seek"
  | "/api/queue/stop"
  | "/api/quickstart"
  | "/api/recordings"
  | "/api/recordings/:filename"
  | "/api/recordings/:filename/clip"
  | "/api/recordings/:filename/markers"
  | "/api/recordings/:filename/markers/:id"
  | "/api/reload"
  | "/api/scenes"
  | "/api/scenes/:id"
  | "/api/scenes/:id/activate"
  | "/api/screens/:type/start"
  | "/api/screens/stop"
  | "/api/settings"
  | "/api/settings/rtmp-ingest/stream-key"
  | "/api/soundboard"
  | "/api/soundboard/music/loop"
  | "/api/soundboard/music/next"
  | "/api/soundboard/music/pause"
  | "/api/soundboard/play/:id"
  | "/api/soundboard/sounds"
  | "/api/soundboard/sounds/:id"
  | "/api/soundboard/stop"
  | "/api/soundboard/volume"
  | "/api/status"
  | "/api/streamers"
  | "/api/streamers/:id"
  | "/api/streamers/:id/start"
  | "/api/streamers/:id/stop"
  | "/api/streamers/:id/switch"
  | "/api/streamers/:id/title"
  | "/api/streamers/bulk"
  | "/api/system/backup"
  | "/api/system/diagnostics"
  | "/api/system/refresh"
  | "/api/system/restart-sink"
  | "/api/system/restore"
  | "/api/telegram/webhook"
  | "/api/webhooks/test"
  | "/api/youtube/automation"
  | "/api/youtube/automation/clear-cooldown"
  | "/api/youtube/automation/mode"
  | "/api/youtube/automation/recheck"
  | "/api/youtube/automation/state"
  | "/api/youtube/automation/sync-metadata"
  | "/api/youtube/broadcasts"
  | "/api/youtube/broadcasts/:id"
  | "/api/youtube/broadcasts/:id/assign"
  | "/api/youtube/broadcasts/:id/publish"
  | "/api/youtube/broadcasts/:id/thumbnail"
  | "/api/youtube/broadcasts/:id/thumbnail/slate"
  | "/api/youtube/broadcasts/:id/transition"
  | "/api/youtube/chat"
  | "/api/youtube/metadata/preview"
  | "/api/youtube/oauth/callback"
  | "/api/youtube/oauth/disconnect"
  | "/api/youtube/oauth/start"
  | "/api/youtube/status"
  | "/api/youtube/thumbnail/slate/preview"
  | "/health"
  | "/shop"
;

