import type {
  OverlayLayer,
  OverlayLayerKind,
  Settings,
  StreamerOverlays,
} from '@/src/api/types';

export type QuickPresetKind = 'clock' | 'logo' | 'earnings';

export function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export function makeLayerDefaults(kind: OverlayLayerKind): Omit<OverlayLayer, 'id' | 'z_index'> {
  const names: Record<OverlayLayerKind, string> = {
    video: 'Video',
    card: 'Info-Karte',
    text: 'Text-Ebene',
    ticker: 'Stream-Ticker',
    progress_bar: 'Ziel-Balken',
    countdown: 'Countdown',
    video_frame: 'Video-Rahmen',
    media: 'Medien',
    status_hud: 'Status-HUD',
    autolive_hud: 'AutoLive-Indikator',
    shutdown_countdown: 'Stream-Ende Countdown',
    earnings_hud: 'Einnahmen-HUD',
    orion_stats: 'Orion-Live-Statistik',
    music_hud: 'Musik-HUD',
    queue_hud: 'Regie-Queue',
    match_hud: 'Match-HUD',
    chat: 'Live-Chat',
    chatbot: 'Chatbot',
    chatbot_longbets: 'Langzeitwetten',
    chatbot_leaderboard: 'Punkte-Rangliste',
    gift_alerts: 'Gift-Alerts',
  };
  if (kind === 'orion_stats') {
    const base = makeLayerDefaults('card');
    return {
      ...base,
      name: names[kind],
      kind,
      visible_when: 'live',
      x: 70,
      y: 2,
      width: 28,
      height: 20,
      text: '',
      subtext: '',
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
      style: {
        ...base.style,
        bg_color: '#0c111b@0.94',
        border_color: '#a8bed9@0.32',
        border_radius: 3,
        accent_color: '#69abff',
        subtext_color: '#c4d1e4',
        font_size: 30,
        subtext_size: 16,
        align: 'center',
        padding: 16,
      },
    };
  }
  const isVideo = kind === 'video';
  const isVideoFrame = kind === 'video_frame';
  const isMedia = kind === 'media';
  const isChat = kind === 'chat';
  const isChatbot = kind === 'chatbot';
  const isLongBets = kind === 'chatbot_longbets';
  const isLeaderboard = kind === 'chatbot_leaderboard' || isLongBets;
  const isGiftAlert = kind === 'gift_alerts';
  const isHud =
    kind === 'status_hud' ||
    kind === 'autolive_hud' ||
    kind === 'shutdown_countdown' ||
    kind === 'earnings_hud' ||
    kind === 'match_hud' ||kind === 'music_hud' ||
    kind === 'queue_hud';
  return {
    name: names[kind],
    kind,
    enabled: true,
    locked: false,
    visible_when:
      kind === 'autolive_hud'
        ? 'auto_live_enabled'
        : kind === 'shutdown_countdown'
          ? 'shutdown_countdown_active'
          : kind === 'music_hud'
            ? 'music_playing'
            : kind === 'queue_hud'
              ? 'queue_active'
              : kind === 'earnings_hud'
                ? 'earnings_available'
                : kind === 'match_hud'
                  ? 'in_match'
                  : 'always',
    x:
      isVideo || isMedia || kind === 'ticker'
        ? 0
        : isVideoFrame
          ? 10
          : isChat
            ? 3
            : isChatbot
              ? 62
              : isLeaderboard
                ? (isLongBets ? 60 : 75)
                : isGiftAlert
                  ? 63
              : kind === 'status_hud' || kind === 'autolive_hud' || kind === 'shutdown_countdown'
                ? 2
                : kind === 'earnings_hud' || kind === 'music_hud'
                  ? 74
                      : kind === 'queue_hud'
                    ? 72
                    : 6,
    y:
      isVideo || isMedia
        ? 0
        : kind === 'ticker'
          ? 93
          : isVideoFrame
            ? 5
            : isChat
              ? 44
              : isChatbot
                ? 66
                : isLeaderboard
                  ? 26
                  : isGiftAlert
                    ? 8
                : kind === 'status_hud' || kind === 'earnings_hud'
                  ? 2
                  : kind === 'autolive_hud'
                    ? 8
                    : kind === 'shutdown_countdown'
                      ? 15
                      : kind === 'music_hud'
                        ? 10
                            : kind === 'queue_hud'
                          ? 88
                          : 10,
    width:
      isVideo || isMedia || kind === 'ticker'
        ? 100
        : isVideoFrame
          ? 80
          : kind === 'progress_bar'
            ? 42
            : isChat || isGiftAlert
              ? 34
              : isChatbot
                ? 35
                : isLeaderboard
                  ? (isLongBets ? 37 : 22)
              : kind === 'shutdown_countdown'
                ? 28
                  : kind === 'status_hud' || kind === 'queue_hud'
                  ? 26
                  : kind === 'earnings_hud' || kind === 'music_hud'
                    ? 24
                    : kind === 'autolive_hud'
                      ? 24
                      : 34,
    height:
      isVideo || isMedia
        ? 100
        : kind === 'ticker'
          ? 7
          : isVideoFrame
            ? 90
            : isChat
              ? 50
              : isChatbot
                ? 30
                : isLeaderboard
                  ? 34
                  : isGiftAlert
                    ? 10
                : kind === 'progress_bar'
                  ? 12
                  : kind === 'shutdown_countdown'
                    ? 10
                    : kind === 'status_hud' || kind === 'autolive_hud' || kind === 'music_hud'
                      ? 5
                      : kind === 'earnings_hud'
                        ? 6
                            : kind === 'queue_hud'
                          ? 8
                          : 10,
    opacity: 1,
    text:
      kind === 'progress_bar'
        ? 'Ziel'
        : isChatbot
          ? 'Chatbot'
          : isLeaderboard
            ? (isLongBets ? names[kind] : 'Top 10 Rangliste')
            : isGiftAlert
          ? '{{user}} · {{count}}× {{gift}} (+{{coins}} Coins)'
          : kind === 'ticker'
            ? 'Willkommen im Stream · {{streamer}} · Live: {{viewers}} Zuschauer'
            : kind === 'countdown' || isVideo || isVideoFrame || isMedia || isHud || isChat
              ? ''
              : kind === 'card'
                ? '{{streamer}}'
                : 'Live: {{viewers}} Zuschauer',
    subtext: kind === 'card' ? '{{title}}' : '',
    speed: 90,
    separator: '   •   ',
    goal_source: kind === 'earnings_hud' ? 'net' : 'coins',
    goal_target: kind === 'earnings_hud' ? 250 : 10000,
    goal_value: 0,
    goal_unit: kind === 'earnings_hud' ? '€' : 'Coins',
    show_percent: true,
    show_goal_bar: kind === 'earnings_hud',
    queue_max_entries: 5,
    leaderboard_max_entries: 10,
    chat_style: 'bubbles',
    chat_max_lines: isChatbot ? 4 : 8,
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
    frame_style: isVideoFrame ? 'neon_pulse' : 'solid',
    frame_follow_video: true,
    frame_padding: 0,
    media_id: '',
    media_fit: 'contain',
    video_source: 'primary',
    video_fit: 'contain',
    video_crop: { top: 0, right: 0, bottom: 0, left: 0 },
    video_aspect_lock: true,
    avoid_video: false,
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
    style: {
      bg_color:
        isVideo || isVideoFrame || isMedia
          ? 'rgba(0,0,0,0)'
          : isChat
            ? 'black@0.45'
            : isGiftAlert
              ? 'rgba(15,23,42,0.92)'
              : isHud
                ? 'rgba(12,15,22,0.64)'
                : isChatbot || isLeaderboard ? '#0d1119@0.92' : '#0f172a@0.82',
      bg_gradient_end: '',
      bg_gradient_direction: 'diagonal',
      border_color: isVideoFrame || isVideo
        ? '#3b82f6'
        : isMedia || isChat
          ? 'rgba(0,0,0,0)'
          : isGiftAlert
            ? 'rgba(59,130,246,0.7)'
            : kind === 'autolive_hud'
              ? 'rgba(34,197,94,0.5)'
              : kind === 'shutdown_countdown'
                ? 'rgba(245,158,11,0.55)'
                : isHud
                  ? 'rgba(255,255,255,0.12)'
                  : '#3b82f6@0.45',
      border_width: isVideoFrame ? 5 : isVideo || isMedia || isChat ? 0 : isGiftAlert ? 1.5 : 1,
      border_radius:
        isVideo || kind === 'ticker'
          ? 0
          : isChatbot || isLeaderboard
            ? 3
            : isVideoFrame ||
              kind === 'earnings_hud' ||
    kind === 'match_hud' ||kind === 'queue_hud' ||
              kind === 'shutdown_countdown'
            ? 14
            : isGiftAlert
              ? 12
              : kind === 'status_hud' || kind === 'autolive_hud' || kind === 'music_hud'
                ? 18
                : isMedia || isChat
                  ? 10
                  : 8,
      glow_color: isVideoFrame ? '#3b82f6@0.75' : isGiftAlert ? '#3b82f6@0.55' : '',
      accent_bar: 'none',
      accent_bar_width: 5,
      text_color: '#ffffff',
      subtext_color: '#e2e8f0@0.8',
      accent_color: isVideoFrame
        ? '#38bdf8'
        : isGiftAlert || kind === 'shutdown_countdown'
          ? '#f59e0b'
          : kind === 'autolive_hud'
            ? '#22c55e'
            : isHud
              ? '#22d3ee'
              : '#3b82f6',
      track_color: '#ffffff@0.14',
      font_size:
        kind === 'shutdown_countdown'
          ? 24
          : isLeaderboard
            ? 14
            : isVideoFrame || isMedia || isHud || isChatbot
              ? 16
              : isGiftAlert
                ? 22
                : isChat
                  ? 20
                  : 24,
      subtext_size: isLeaderboard ? 11 : isChatbot ? 12 : 16,
      font_weight: 'bold',
      align: 'left',
      vertical_align: 'middle',
      line_gap: 4,
      text_shadow: false,
      padding: isVideo || isMedia ? 0 : isLeaderboard ? 8 : isChat || isChatbot ? 12 : 14,
    },
    animation: {
      enter: isVideo || isChat || isChatbot || isLeaderboard || isGiftAlert ? 'none' : 'fade',
      enter_ms: isVideo || isChat || isChatbot || isLeaderboard || isGiftAlert ? 0 : 250,
      loop: 'none',
    },
  };
}

export function buildQuickPresetTemplate(preset: QuickPresetKind): Omit<OverlayLayer, 'id' | 'z_index'> {
  if (preset === 'clock') {
    const base = makeLayerDefaults('text');
    return {
      ...base,
      name: 'Uhrzeit',
      x: 78,
      y: 4,
      width: 18,
      height: 8,
      text: '{{time}}',
      subtext: '{{date}}',
      style: {
        ...base.style,
        font_size: 26,
        subtext_size: 13,
        align: 'right',
        padding: 10,
      },
    };
  }
  if (preset === 'logo') {
    const base = makeLayerDefaults('media');
    return {
      ...base,
      name: 'Logo',
      x: 4,
      y: 4,
      width: 12,
      height: 16,
      media_id: 'logo.png',
      media_fit: 'contain',
      style: {
        ...base.style,
        border_radius: 0,
      },
    };
  }
  const base = makeLayerDefaults('text');
  return {
    ...base,
    name: 'Einnahmen-Text',
    x: 4,
    y: 4,
    width: 34,
    height: 11,
    text: '{{net}} € · {{coins}} Coins',
    subtext: '{{earnings_period}} · {{viewers}} Zuschauer',
    goal_source: 'net',
    goal_target: 250,
    goal_unit: '€',
    style: {
      ...base.style,
      font_size: 22,
      subtext_size: 14,
      padding: 10,
    },
  };
}

export function normalizeOverlays(
  value: StreamerOverlays,
  _settings: Settings | null = null,
): StreamerOverlays {
  const result = clone(value);
  result.version = 2;
  result.layers ??= [];
  if (!result.layers.some((layer) => layer.kind === 'video')) {
    const baseVideo = makeLayerDefaults('video');
    result.layers.unshift({
      ...baseVideo,
      id: 'video-main',
      name: 'Hauptvideo',
      z_index: 10,
    });
  }
  return result;
}
