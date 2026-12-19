import type {
  PauseSituationConfig,
  PauseSituationKey,
  Settings,
  SettingsUpdate,
} from '../api/types.js';

export type EditableSettingsSectionId =
  | 'delay'
  | 'video'
  | 'audio'
  | 'watchdog'
  | 'refresh'
  | 'startup'
  | 'pause'
  | 'monitor'
  | 'earnings'
  | 'blizzard'
  | 'chat'
  | 'title'
  | 'webhooks'
  | 'mcp'
  | 'rtmp_ingest';

export type SettingsSectionId =
  | EditableSettingsSectionId
  | 'tiktok_accounts'
  | 'totp'
  | 'sessions'
  | 'appearance';

export type SettingsGroupTabId = 'pipeline' | 'integrations' | 'security' | 'appearance';

export interface SettingsSectionMeta {
  id: SettingsSectionId;
  domId: string;
  label: string;
  editable: boolean;
  restartRequired?: boolean;
  /** Target route and optional `?view=` query parameter where this section now lives. */
  route: '/settings' | '/screens' | '/output' | '/youtube';
  view?: string;
  settingsTab?: SettingsGroupTabId;
}

export const SETTINGS_SECTIONS: readonly SettingsSectionMeta[] = [
  { id: 'delay', domId: 'settings-delay', label: 'Verzögerung', editable: true, restartRequired: true, route: '/settings', view: 'pipeline', settingsTab: 'pipeline' },
  { id: 'video', domId: 'settings-video', label: 'Video', editable: true, restartRequired: true, route: '/settings', view: 'pipeline', settingsTab: 'pipeline' },
  { id: 'audio', domId: 'settings-audio', label: 'Audio & Mixer-Pipeline', editable: true, restartRequired: true, route: '/screens', view: 'audio' },
  { id: 'watchdog', domId: 'settings-watchdog', label: 'Watchdog', editable: true, route: '/settings', view: 'pipeline', settingsTab: 'pipeline' },
  { id: 'refresh', domId: 'settings-refresh', label: 'Auto-Refresh', editable: true, route: '/settings', view: 'pipeline', settingsTab: 'pipeline' },
  { id: 'startup', domId: 'settings-startup', label: 'Startbildschirm', editable: true, route: '/screens', view: 'screens' },
  { id: 'pause', domId: 'settings-pause', label: 'Pausenscreen', editable: true, route: '/screens', view: 'screens' },
  { id: 'monitor', domId: 'settings-monitor', label: 'Online-Monitor', editable: true, route: '/settings', view: 'integrations', settingsTab: 'integrations' },
  { id: 'earnings', domId: 'settings-earnings', label: 'Einnahmen', editable: true, route: '/settings', view: 'integrations', settingsTab: 'integrations' },
  { id: 'blizzard', domId: 'settings-blizzard', label: 'Blizzard API (WoW Forever)', editable: true, route: '/settings', view: 'integrations', settingsTab: 'integrations' },
  { id: 'chat', domId: 'settings-chat', label: 'Chat-Overlay', editable: true, route: '/settings', view: 'integrations', settingsTab: 'integrations' },
  { id: 'title', domId: 'settings-title', label: 'YouTube-Key & Ingest', editable: true, route: '/youtube', view: 'connection' },
  { id: 'webhooks', domId: 'settings-webhooks', label: 'Webhooks', editable: true, route: '/settings', view: 'integrations', settingsTab: 'integrations' },
  { id: 'mcp', domId: 'settings-mcp', label: 'MCP-Server & KI-Agenten', editable: true, route: '/settings', view: 'integrations', settingsTab: 'integrations' },
  { id: 'rtmp_ingest', domId: 'settings-rtmp-ingest', label: 'RTMP Ingest (Gaming)', editable: true, route: '/output' },
  { id: 'tiktok_accounts', domId: 'settings-tiktok-accounts', label: 'TikTok-Konten', editable: false, route: '/settings', view: 'security', settingsTab: 'security' },
  { id: 'appearance', domId: 'settings-appearance', label: 'Erscheinungsbild', editable: false, route: '/settings', view: 'appearance', settingsTab: 'appearance' },
  { id: 'totp', domId: 'settings-totp', label: '2FA (TOTP)', editable: false, route: '/settings', view: 'security', settingsTab: 'security' },
  { id: 'sessions', domId: 'settings-sessions', label: 'Sessions', editable: false, route: '/settings', view: 'security', settingsTab: 'security' },
];

export const EDITABLE_SETTINGS_SECTIONS: readonly EditableSettingsSectionId[] = [
  'delay',
  'video',
  'audio',
  'watchdog',
  'refresh',
  'startup',
  'pause',
  'monitor',
  'earnings',
  'blizzard',
  'chat',
  'title',
  'webhooks',
  'mcp',
];

/** Subset of editable sections hosted directly inside `SettingsView`. */
export const SETTINGS_VIEW_EDITABLE_SECTIONS: readonly EditableSettingsSectionId[] = [
  'delay',
  'video',
  'watchdog',
  'refresh',
  'monitor',
  'earnings',
  'blizzard',
  'chat',
  'webhooks',
  'mcp',
];

export interface SettingsSecretsDraft {
  onlineApiKey: string;
  chatApiKey: string;
  earningsApiKey: string;
  blizzardClientSecret?: string;
  globalYoutubeKey?: string;
  clearGlobalYoutubeKey?: boolean;
  webhookUrl?: string;
  webhookSecret?: string;
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function toNumber(value: unknown, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function serializePauseSituation(
  sit: PauseSituationConfig | undefined,
  fallbackText: string,
  fallbackSubtext: string,
): PauseSituationConfig {
  return {
    text: sit?.text ?? fallbackText,
    subtext: sit?.subtext ?? fallbackSubtext,
    background: (sit?.background ?? '').trim(),
    text_color: (sit?.text_color ?? '').trim(),
    color: (sit?.color ?? '').trim(),
    ...(sit?.fit ? { fit: sit.fit } : {}),
  };
}

function serializePauseSituations(
  situations: Record<PauseSituationKey, PauseSituationConfig> | undefined,
): Record<PauseSituationKey, PauseSituationConfig> | undefined {
  if (!situations) return undefined;
  return {
    disconnect: serializePauseSituation(
      situations.disconnect,
      'Verbindung unterbrochen',
      'Stream wird gleich fortgesetzt…',
    ),
    offline: serializePauseSituation(
      situations.offline,
      'Streamer ist offline',
      'Gleich geht es weiter.',
    ),
    manual: serializePauseSituation(
      situations.manual,
      'Stream pausiert',
      'Wir sind gleich zurück.',
    ),
  };
}

/** Build the partial `PUT /api/settings` payload for a single settings card. */
export function buildSectionPayload(
  section: EditableSettingsSectionId,
  current: Settings,
  secrets: SettingsSecretsDraft,
): Partial<SettingsUpdate> {
  switch (section) {
    case 'delay':
      return {
        delay_buffer: {
          enabled: current.delay_buffer.enabled,
          compositor_max_mib: current.delay_buffer.compositor_max_mib,
          size: toNumber(current.delay_buffer.size, 30),
          catchup_rate: toNumber(current.delay_buffer.catchup_rate, 1.01),
        },
      };
    case 'video':
      return {
        video: {
          resolution: current.video.resolution,
          fps: toNumber(current.video.fps, 30),
          video_bitrate: toNumber(current.video.video_bitrate, 4000),
          audio_bitrate: toNumber(current.video.audio_bitrate, 128),
          preset: current.video.preset,
          tune: current.video.tune,
          encoder: current.video.encoder,
        },
        source: {
          reencode: current.source.reencode,
          uri_cache_minutes: toNumber(current.source.uri_cache_minutes, 3),
          cookie_mode: current.source.cookie_mode ?? 'fallback',
        },
      };
    case 'audio': {
      const audio = current.audio ?? {
        normalize: 'off',
        target_lufs: -16,
        gain_db: 0,
        silence_detect: false,
        silence_threshold_db: -50,
        silence_seconds: 15,
      };
      const sb = current.soundboard ?? {
        enabled: false,
        ducking: true,
        duck_db: -12,
        master_gain_db: 0,
        sfx_gain_db: 0,
        music_gain_db: 0,
        max_concurrent: 4,
        cache_mb: 128,
      };
      return {
        audio: {
          normalize: audio.normalize,
          target_lufs: toNumber(audio.target_lufs, -16),
          gain_db: toNumber(audio.gain_db, 0),
          silence_detect: audio.silence_detect,
          silence_threshold_db: toNumber(audio.silence_threshold_db, -50),
          silence_seconds: toNumber(audio.silence_seconds, 15),
        },
        soundboard: {
          enabled: sb.enabled,
          ducking: sb.ducking,
          duck_db: toNumber(sb.duck_db, -12),
          master_gain_db: toNumber(sb.master_gain_db, 0),
          sfx_gain_db: toNumber(sb.sfx_gain_db, 0),
          music_gain_db: toNumber(sb.music_gain_db, 0),
          max_concurrent: toNumber(sb.max_concurrent, 4),
          cache_mb: toNumber(sb.cache_mb, 128),
        },
      };
    }
    case 'watchdog':
      return {
        watchdog: {
          stall_timeout: toNumber(current.watchdog.stall_timeout, 30),
          min_bitrate: toNumber(current.watchdog.min_bitrate, 500),
          min_source_rate_percent: toNumber(current.watchdog.min_source_rate_percent, 85),
          interval: toNumber(current.watchdog.interval, 5),
          auto_reconnect: current.watchdog.auto_reconnect,
        },
        sink: {
          rw_timeout_seconds: toNumber(current.sink?.rw_timeout_seconds, 15),
        },
      };
    case 'refresh':
      return {
        auto_refresh: {
          enabled: current.auto_refresh.enabled,
          interval: toNumber(current.auto_refresh.interval, 20),
        },
      };
    case 'startup':
      return {
        startup: {
          enabled: current.startup.enabled,
          duration_seconds: toNumber(current.startup.duration_seconds, 10),
          text: current.startup.text,
          subtext: current.startup.subtext,
          color: current.startup.color,
          background: current.startup.background.trim(),
          font: current.startup.font.trim(),
          text_color: current.startup.text_color.trim() || 'white',
          fit: current.startup.fit,
        },
      };
    case 'pause': {
      const situations = serializePauseSituations(current.pause.situations);
      return {
        pause: {
          enabled: current.pause.enabled,
          text: current.pause.text,
          subtext: current.pause.subtext,
          max_minutes: toNumber(current.pause.max_minutes, 15),
          grace_seconds: toNumber(current.pause.grace_seconds, 2),
          disconnect_max_minutes: toNumber(current.pause.disconnect_max_minutes, 0),
          disconnect_asset: (current.pause.disconnect_asset ?? '').trim(),
          color: current.pause.color,
          background: current.pause.background.trim(),
          font: current.pause.font.trim(),
          text_color: current.pause.text_color.trim() || 'white',
          fit: current.pause.fit,
          ...(situations ? { situations } : {}),
        },
      };
    }
    case 'monitor':
      return {
        online: {
          enabled: current.online.enabled,
          provider: current.online.provider,
          account_id: current.online.account_id.trim(),
          source_url: current.online.source_url.trim(),
          interval: toNumber(current.online.interval, 30),
          ...(secrets.onlineApiKey.trim() ? { api_key: secrets.onlineApiKey.trim() } : {}),
        },
      };
    case 'earnings':
      return {
        earnings: {
          enabled: current.earnings.enabled,
          source_url: current.earnings.source_url.trim(),
          gift_source_url: (current.earnings.gift_source_url ?? '').trim(),
          gift_poll_interval: toNumber(current.earnings.gift_poll_interval ?? 4, 4),
          interval: toNumber(current.earnings.interval, 300),
          period: current.earnings.period,
          view: current.earnings.view,
          overlay_enabled: current.earnings.overlay_enabled,
          overlay_position: current.earnings.overlay_position,
          overlay_template: current.earnings.overlay_template,
          overlay_font_size: toNumber(current.earnings.overlay_font_size, 22),
          overlay_margin: toNumber(current.earnings.overlay_margin, 32),
          overlay_offset_x: toNumber(current.earnings.overlay_offset_x, 0),
          overlay_offset_y: toNumber(current.earnings.overlay_offset_y, 0),
          overlay_font_color: current.earnings.overlay_font_color,
          overlay_box_color: current.earnings.overlay_box_color,
          overlay_show_box: current.earnings.overlay_show_box,
          ...(secrets.earningsApiKey.trim() ? { api_key: secrets.earningsApiKey.trim() } : {}),
        },
      };
    case 'blizzard': {
      const blizz = current.blizzard ?? {
        enabled: false,
        client_id: '',
        region: 'eu' as const,
        namespace: '',
        character_name: '',
        character_surname: '',
        interval: 120,
      };
      const nextSecret = secrets.blizzardClientSecret?.trim() ?? '';
      return {
        blizzard: {
          enabled: Boolean(blizz.enabled),
          client_id: blizz.client_id.trim(),
          region: blizz.region,
          namespace: blizz.namespace.trim(),
          character_name: blizz.character_name.trim(),
          character_surname: blizz.character_surname.trim(),
          interval: toNumber(blizz.interval, 120),
          ...(nextSecret ? { client_secret: nextSecret } : {}),
        },
      };
    }
    case 'chat':
      return {
        chat: {
          api_url: current.chat.api_url.trim(),
          ...(secrets.chatApiKey.trim() ? { api_key: secrets.chatApiKey.trim() } : {}),
        },
      };
    case 'title': {
      const nextGlobalKey = secrets.globalYoutubeKey?.trim() ?? '';
      return {
        streaming: {
          title_template: current.streaming.title_template,
          global_key_enabled: Boolean(current.streaming.global_key_enabled),
          ...(secrets.clearGlobalYoutubeKey
            ? { global_youtube_key: '' }
            : nextGlobalKey
              ? { global_youtube_key: nextGlobalKey }
              : {}),
        },
        youtube: {
          rtmp_url: (current.youtube?.rtmp_url ?? '').trim(),
        },
      };
    }
    case 'webhooks': {
      const hooks = current.webhooks ?? {
        enabled: false,
        url_set: false,
        url_host: '',
        format: 'generic',
        secret_set: false,
        cooldown_seconds: 60,
        events: ['stream_error', 'pause_limit', 'reconnect_failed', 'youtube_auth_required', 'disk_warning'],
      };
      const nextUrl = secrets.webhookUrl?.trim() ?? '';
      const nextSecret = secrets.webhookSecret?.trim() ?? '';
      return {
        webhooks: {
          enabled: hooks.enabled,
          format: hooks.format,
          cooldown_seconds: toNumber(hooks.cooldown_seconds, 60),
          events: clone(hooks.events),
          ...(nextUrl ? { url: nextUrl } : {}),
          ...(nextSecret ? { secret: nextSecret } : {}),
        },
      };
    }
    case 'mcp': {
      const mcp = current.mcp ?? {
        enabled: false,
        allow_destructive: false,
        require_auth: true,
        server_name: 'relay-mcp-server',
      };
      return {
        mcp: {
          enabled: mcp.enabled,
          allow_destructive: mcp.allow_destructive,
          require_auth: mcp.require_auth,
          server_name: mcp.server_name.trim() || 'relay-mcp-server',
        },
      };
    }
    case 'rtmp_ingest': {
      const rtmp = current.rtmp_ingest ?? {
        enabled: false,
        port: 1935,
        stream_key: '',
        stream_key_set: false,
        auto_takeover: true,
      };
      return {
        rtmp_ingest: {
          enabled: rtmp.enabled,
          port: toNumber(rtmp.port, 1935),
          // Empty means "keep the stored key" (server-side merge rule).
          stream_key: (rtmp.stream_key ?? '').trim(),
          auto_takeover: Boolean(rtmp.auto_takeover),
        },
      };
    }
  }
}

/** Build the complete `PUT /api/settings` payload across all editable cards. */
export function buildAllSectionsPayload(
  current: Settings,
  secrets: SettingsSecretsDraft,
): SettingsUpdate {
  const combined: Partial<SettingsUpdate> = {};
  for (const section of EDITABLE_SETTINGS_SECTIONS) {
    Object.assign(combined, buildSectionPayload(section, current, secrets));
  }
  return combined as SettingsUpdate;
}

/** Determine whether a single settings card has unsaved changes compared to `baseline`. */
export function isSectionDirty(
  section: EditableSettingsSectionId,
  current: Settings,
  baseline: Settings,
  secrets: SettingsSecretsDraft,
): boolean {
  switch (section) {
    case 'delay':
      return JSON.stringify(current.delay_buffer) !== JSON.stringify(baseline.delay_buffer);
    case 'video':
      return (
        JSON.stringify(current.video) !== JSON.stringify(baseline.video) ||
        JSON.stringify(current.source) !== JSON.stringify(baseline.source)
      );
    case 'audio':
      return JSON.stringify(current.audio ?? null) !== JSON.stringify(baseline.audio ?? null);
    case 'watchdog':
      return (
        JSON.stringify(current.watchdog) !== JSON.stringify(baseline.watchdog) ||
        JSON.stringify(current.sink) !== JSON.stringify(baseline.sink)
      );
    case 'refresh':
      return JSON.stringify(current.auto_refresh) !== JSON.stringify(baseline.auto_refresh);
    case 'startup':
      return JSON.stringify(current.startup) !== JSON.stringify(baseline.startup);
    case 'pause':
      return JSON.stringify(current.pause) !== JSON.stringify(baseline.pause);
    case 'monitor':
      return (
        secrets.onlineApiKey.length > 0 ||
        JSON.stringify(current.online) !== JSON.stringify(baseline.online)
      );
    case 'earnings':
      return (
        secrets.earningsApiKey.length > 0 ||
        JSON.stringify(current.earnings) !== JSON.stringify(baseline.earnings)
      );
    case 'blizzard':
      return (
        (secrets.blizzardClientSecret?.length ?? 0) > 0 ||
        JSON.stringify(current.blizzard ?? null) !== JSON.stringify(baseline.blizzard ?? null)
      );
    case 'chat':
      return (
        secrets.chatApiKey.length > 0 ||
        JSON.stringify(current.chat) !== JSON.stringify(baseline.chat)
      );
    case 'title':
      return (
        (secrets.globalYoutubeKey?.trim().length ?? 0) > 0 ||
        Boolean(secrets.clearGlobalYoutubeKey) ||
        JSON.stringify(current.streaming) !== JSON.stringify(baseline.streaming) ||
        (current.youtube?.rtmp_url ?? '') !== (baseline.youtube?.rtmp_url ?? '')
      );
    case 'webhooks':
      return (
        (secrets.webhookUrl?.length ?? 0) > 0 ||
        (secrets.webhookSecret?.length ?? 0) > 0 ||
        JSON.stringify(current.webhooks ?? null) !== JSON.stringify(baseline.webhooks ?? null)
      );
    case 'mcp':
      return JSON.stringify(current.mcp ?? null) !== JSON.stringify(baseline.mcp ?? null);
    case 'rtmp_ingest':
      return JSON.stringify(current.rtmp_ingest ?? null) !== JSON.stringify(baseline.rtmp_ingest ?? null);
  }
}

/** Copy the server-confirmed values for a single section into `target` without touching other cards. */
export function applySavedSection(
  section: EditableSettingsSectionId,
  target: Settings,
  saved: Settings,
): void {
  switch (section) {
    case 'delay':
      target.delay_buffer = clone(saved.delay_buffer);
      return;
    case 'video':
      target.video = clone(saved.video);
      target.source = clone(saved.source);
      return;
    case 'audio':
      if (saved.audio) target.audio = clone(saved.audio);
      return;
    case 'watchdog':
      target.watchdog = clone(saved.watchdog);
      if (saved.sink) target.sink = clone(saved.sink);
      return;
    case 'refresh':
      target.auto_refresh = clone(saved.auto_refresh);
      return;
    case 'startup':
      target.startup = clone(saved.startup);
      return;
    case 'pause':
      target.pause = clone(saved.pause);
      return;
    case 'monitor':
      target.online = clone(saved.online);
      return;
    case 'earnings':
      target.earnings = clone(saved.earnings);
      return;
    case 'blizzard':
      if (saved.blizzard) target.blizzard = clone(saved.blizzard);
      return;
    case 'chat':
      target.chat = clone(saved.chat);
      return;
    case 'title':
      target.streaming = clone(saved.streaming);
      if (saved.youtube) target.youtube = clone(saved.youtube);
      return;
    case 'webhooks':
      if (saved.webhooks) target.webhooks = clone(saved.webhooks);
      return;
    case 'mcp':
      if (saved.mcp) target.mcp = clone(saved.mcp);
      return;
    case 'rtmp_ingest':
      if (saved.rtmp_ingest) target.rtmp_ingest = clone(saved.rtmp_ingest);
      return;
  }
}
