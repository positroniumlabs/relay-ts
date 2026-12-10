import { describe, expect, it } from 'vitest';
import type { Settings } from '../src/web/src/api/types.js';
import {
  SETTINGS_SECTIONS,
  SETTINGS_VIEW_EDITABLE_SECTIONS,
  applySavedSection,
  buildAllSectionsPayload,
  buildSectionPayload,
  isSectionDirty,
  type SettingsSecretsDraft,
} from '../src/web/src/utils/settings-sections.js';

function makeSettings(): Settings {
  return {
    delay_buffer: { enabled: true, size: 30 },
    video: {
      resolution: '720x1280',
      fps: 30,
      video_bitrate: 4000,
      audio_bitrate: 128,
      preset: 'veryfast',
      tune: 'zerolatency',
      encoder: 'auto',
      layout: { enabled: false, scale: 100, position_x: 50, position_y: 50 },
    },
    source: { reencode: 'on_reconnect' },
    watchdog: {
      stall_timeout: 30,
      min_bitrate: 500,
      min_source_rate_percent: 85,
      interval: 5,
      auto_reconnect: true,
    },
    auto_refresh: { enabled: true, interval: 20 },
    pause: {
      enabled: true,
      text: 'Stream pausiert',
      subtext: 'Gleich zurück',
      max_minutes: 15,
      grace_seconds: 2,
      color: '0x101820',
      background: '',
      font: '',
      text_color: 'white',
      fit: 'cover',
    },
    startup: {
      enabled: false,
      duration_seconds: 10,
      text: 'Gleich geht es los',
      subtext: '',
      color: '0x101820',
      background: '',
      font: '',
      text_color: 'white',
      fit: 'cover',
    },
    online: {
      enabled: false,
      provider: 'external',
      account_id: '',
      source_url: 'https://example.test/online',
      api_key_set: true,
      interval: 30,
      auto_switch_preferred: false,
    },
    chat: {
      api_url: 'https://example.test/chat',
      api_key_set: false,
    },
    streaming: {
      title_template: '{name} live',
      global_key_enabled: false,
      global_youtube_key_set: false,
    },
    youtube: {
      rtmp_url: '',
    },
    audio: {
      normalize: 'off',
      target_lufs: -14,
      gain_db: 0,
      silence_detect: false,
      silence_threshold_db: -50,
      silence_seconds: 10,
    },
    webhooks: {
      enabled: false,
      url_set: false,
      url_host: '',
      format: 'generic',
      secret_set: false,
      events: ['stream_error', 'reconnect_failed', 'pause_limit'],
      cooldown_seconds: 300,
    },
    earnings: {
      enabled: false,
      source_url: 'https://example.test/earnings',
      api_key_set: true,
      interval: 300,
      period: 'today',
      view: 'standard',
      overlay_enabled: false,
      overlay_position: 'top-right',
      overlay_template: '{net} €',
      overlay_font_size: 22,
      overlay_margin: 32,
      overlay_offset_x: 0,
      overlay_offset_y: 0,
      overlay_font_color: '#ffffff',
      overlay_box_color: 'rgba(0,0,0,0.5)',
      overlay_show_box: true,
    },
    overlays: {
      chat: {
        enabled: false,
        engine: 'canvas',
        style: 'bubbles',
        api_url: '',
        api_key_set: false,
        poll_interval: 2,
        delay: 0,
        max_lines: 8,
        max_messages: 30,
        max_age_seconds: 0,
        panel_width: 0,
        panel_height: 0,
        render_fps: 10,
        bubble_opacity: 0.7,
        position: 'bottom-left',
        font_size: 20,
        font_color: '#ffffff',
        box_color: 'rgba(0,0,0,0.5)',
        show_timestamps: false,
        show_badges: true,
        show_tiers: true,
        show_stats: false,
        queue_enabled: false,
        queue_max_entries: 5,
        queue_font_size: 0,
        queue_font_color: '#ffffff',
        queue_active_color: '#00f0ff',
        queue_box_color: 'rgba(0,0,0,0.5)',
        queue_show_box: true,
        queue_offset_x: 0,
        queue_offset_y: 0,
        name_colors: true,
        offset_x: 0,
        offset_y: 0,
      },
      clock: {
        enabled: false,
        format: '%H:%M',
        position: 'top-left',
        font_size: 24,
        margin: 32,
        font_color: '#ffffff',
        box_color: 'rgba(0,0,0,0.5)',
        show_box: true,
        offset_x: 0,
        offset_y: 0,
      },
      text: {
        enabled: false,
        text: '',
        position: 'bottom-left',
        font_size: 24,
        margin: 32,
        marquee: false,
        speed: 80,
        font_color: '#ffffff',
        box_color: 'rgba(0,0,0,0.5)',
        show_box: true,
        offset_x: 0,
        offset_y: 0,
      },
      logo: {
        enabled: false,
        position: 'top-left',
        width: 160,
        opacity: 1,
        margin: 32,
        offset_x: 0,
        offset_y: 0,
      },
    },
    mcp: {
      enabled: true,
      allow_destructive: true,
      require_auth: false,
      server_name: 'relay-mcp-server',
    },
  };
}

const emptySecrets: SettingsSecretsDraft = {
  onlineApiKey: '',
  chatApiKey: '',
  earningsApiKey: '',
  webhookUrl: '',
  webhookSecret: '',
};

describe('settings sections partial updates', () => {
  it('builds isolated payloads containing only the target section keys', () => {
    const settings = makeSettings();

    const delayPayload = buildSectionPayload('delay', settings, emptySecrets);
    expect(delayPayload.delay_buffer).toEqual({
      enabled: true,
      size: 30,
      catchup_rate: 1.01,
    });

    const watchdogPayload = buildSectionPayload('watchdog', settings, emptySecrets);
    expect(Object.keys(watchdogPayload).sort()).toEqual(['sink', 'watchdog']);

    const videoPayload = buildSectionPayload('video', settings, emptySecrets);
    expect(Object.keys(videoPayload).sort()).toEqual(['source', 'video']);
    expect(videoPayload.video?.tune).toBe('zerolatency');

    const titlePayload = buildSectionPayload('title', settings, emptySecrets);
    expect(Object.keys(titlePayload).sort()).toEqual(['streaming', 'youtube']);
    expect(titlePayload.youtube).toEqual({ rtmp_url: '' });
    expect(titlePayload.streaming).toEqual({
      title_template: '{name} live',
      global_key_enabled: false,
    });

    const titleWithGlobalKey = buildSectionPayload('title', settings, {
      ...emptySecrets,
      globalYoutubeKey: '  global-yt-key-123  ',
    });
    expect(titleWithGlobalKey.streaming).toEqual({
      title_template: '{name} live',
      global_key_enabled: false,
      global_youtube_key: 'global-yt-key-123',
    });

    const titleClearedKey = buildSectionPayload('title', settings, {
      ...emptySecrets,
      clearGlobalYoutubeKey: true,
    });
    expect(titleClearedKey.streaming).toEqual({
      title_template: '{name} live',
      global_key_enabled: false,
      global_youtube_key: '',
    });
  });

  it('includes secrets only when non-empty', () => {
    const settings = makeSettings();

    const withoutSecrets = buildSectionPayload('monitor', settings, emptySecrets);
    expect(withoutSecrets.online).not.toHaveProperty('api_key');

    const withOnlineSecret = buildSectionPayload('monitor', settings, {
      ...emptySecrets,
      onlineApiKey: '  new-secret  ',
    });
    expect(withOnlineSecret.online?.api_key).toBe('new-secret');

    const withChatSecret = buildSectionPayload('chat', settings, {
      ...emptySecrets,
      chatApiKey: 'chat-secret',
    });
    expect(withChatSecret.chat?.api_key).toBe('chat-secret');

    const withEarningsSecret = buildSectionPayload('earnings', settings, {
      ...emptySecrets,
      earningsApiKey: 'earnings-secret',
    });
    expect(withEarningsSecret.earnings?.api_key).toBe('earnings-secret');

    const audioPayload = buildSectionPayload('audio', settings, emptySecrets);
    expect(audioPayload.audio).toEqual(settings.audio);

    const webhooksPayload = buildSectionPayload('webhooks', settings, {
      ...emptySecrets,
      webhookUrl: ' https://hooks.example.test/relay ',
      webhookSecret: ' top-secret ',
    });
    expect(webhooksPayload.webhooks).toEqual({
      enabled: false,
      format: 'generic',
      events: ['stream_error', 'reconnect_failed', 'pause_limit'],
      cooldown_seconds: 300,
      url: 'https://hooks.example.test/relay',
      secret: 'top-secret',
    });

    const withSituations = makeSettings();
    withSituations.pause = {
      ...withSituations.pause,
      disconnect_max_minutes: 5,
      disconnect_asset: ' /app/data/pause/dc.png ',
      situations: {
        disconnect: {
          text: 'Getrennt',
          subtext: 'Gleich zurück',
          background: ' /app/data/pause/dc.png ',
          text_color: ' #ffffff ',
          color: ' 0x101820 ',
        },
        offline: {
          text: 'Offline',
          subtext: 'Später wieder da',
          background: '',
          text_color: '',
          color: '',
        },
        manual: {
          text: 'Manuell pausiert',
          subtext: 'Kurze Pause',
          background: ' /app/data/pause/manual.png ',
          text_color: '',
          color: '',
          fit: 'contain',
        },
      },
    };
    const pausePayload = buildSectionPayload('pause', withSituations, emptySecrets);
    expect(pausePayload.pause).toMatchObject({
      disconnect_max_minutes: 5,
      disconnect_asset: '/app/data/pause/dc.png',
      situations: {
        disconnect: {
          text: 'Getrennt',
          subtext: 'Gleich zurück',
          background: '/app/data/pause/dc.png',
          text_color: '#ffffff',
          color: '0x101820',
        },
        offline: {
          text: 'Offline',
          subtext: 'Später wieder da',
          background: '',
          text_color: '',
          color: '',
        },
        manual: {
          text: 'Manuell pausiert',
          subtext: 'Kurze Pause',
          background: '/app/data/pause/manual.png',
          text_color: '',
          color: '',
          fit: 'contain',
        },
      },
    });
  });

  it('tracks dirty state per section independently', () => {
    const baseline = makeSettings();
    const current = makeSettings();
    current.watchdog.stall_timeout = 45;
    current.source.reencode = 'always';

    expect(isSectionDirty('watchdog', current, baseline, emptySecrets)).toBe(true);
    expect(isSectionDirty('video', current, baseline, emptySecrets)).toBe(true);
    expect(isSectionDirty('delay', current, baseline, emptySecrets)).toBe(false);
    expect(isSectionDirty('title', current, baseline, emptySecrets)).toBe(false);
    expect(
      isSectionDirty('monitor', current, baseline, {
        ...emptySecrets,
        onlineApiKey: 'typed-key',
      }),
    ).toBe(true);
    expect(
      isSectionDirty('webhooks', current, baseline, {
        ...emptySecrets,
        webhookUrl: 'https://hooks.example.test/relay',
      }),
    ).toBe(true);
  });

  it('applies a saved section without overwriting unsaved edits in other sections', () => {
    const form = makeSettings();
    const saved = makeSettings();

    form.watchdog.stall_timeout = 55;
    form.streaming.title_template = 'Unsaved Title';
    saved.watchdog.stall_timeout = 55;
    saved.streaming.title_template = '{name} live';

    applySavedSection('watchdog', form, saved);

    expect(form.watchdog.stall_timeout).toBe(55);
    expect(form.streaming.title_template).toBe('Unsaved Title');
  });

  it('combines all editable sections for global save', () => {
    const settings = makeSettings();
    const payload = buildAllSectionsPayload(settings, emptySecrets);
    expect(Object.keys(payload).sort()).toEqual([
      'audio',
      'auto_refresh',
      'chat',
      'delay_buffer',
      'earnings',
      'mcp',
      'online',
      'pause',
      'sink',
      'soundboard',
      'source',
      'startup',
      'streaming',
      'video',
      'watchdog',
      'webhooks',
      'youtube',
    ]);
  });

  it('treats a changed YouTube RTMP endpoint as a dirty title section', () => {
    const current = makeSettings();
    const youtube = current.youtube;
    if (!youtube) throw new Error('fixture is missing youtube settings');
    youtube.rtmp_url = 'rtmp://b.rtmp.youtube.com/live2';

    expect(isSectionDirty('title', current, makeSettings(), emptySecrets)).toBe(true);
    expect(isSectionDirty('title', makeSettings(), makeSettings(), emptySecrets)).toBe(false);
  });

  it('routes moved settings cards to their single-source-of-truth destinations', () => {
    const byId = new Map(SETTINGS_SECTIONS.map((s) => [s.id, s]));
    expect(byId.get('pause')?.route).toBe('/screens');
    expect(byId.get('startup')?.route).toBe('/screens');
    expect(byId.get('audio')?.route).toBe('/screens');
    expect(byId.get('rtmp_ingest')?.route).toBe('/output');
    expect(byId.get('title')?.route).toBe('/youtube');
    expect(SETTINGS_VIEW_EDITABLE_SECTIONS).not.toContain('title');
    expect(SETTINGS_VIEW_EDITABLE_SECTIONS).not.toContain('pause');
    expect(SETTINGS_VIEW_EDITABLE_SECTIONS).not.toContain('audio');
  });
});
