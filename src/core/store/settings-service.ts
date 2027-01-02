import type { Logger } from 'pino';
import {
  SettingsSchema,
  formatZodError,
  normalizeAutoLiveMode,
  setGlobalStreamKeyOverride,
  type Settings,
} from '../config/schema.js';
import { ValidationError } from '../../utils/errors.js';
import { readYamlFile, writeYamlFile } from '../../utils/fs.js';
import { deepMerge } from '../../utils/format.js';
import { upgradeRawSettingsToV2 } from '../overlays/overlay-v2-upgrade.js';
import { rescaleSettingsForResolution } from '../overlays/resolution-scale.js';

export type SanitizedChatbotSettings = Omit<Settings['chatbot'], 'nightbot'> & {
  nightbot: Omit<Settings['chatbot']['nightbot'], 'client_secret'> & {
    client_secret_set: boolean;
  };
};

export type SanitizedSettings = Omit<
  Settings,
  | 'online'
  | 'chat'
  | 'earnings'
  | 'overlays'
  | 'secondary_sink'
  | 'rtmp_ingest'
  | 'webhooks'
  | 'streaming'
  | 'chatbot'
> & {
  online: Omit<Settings['online'], 'api_key'> & { api_key_set: boolean };
  chat: Omit<Settings['chat'], 'api_key'> & { api_key_set: boolean };
  earnings: Omit<Settings['earnings'], 'api_key'> & { api_key_set: boolean };
  overlays: Omit<Settings['overlays'], 'chat'> & {
    chat: Omit<Settings['overlays']['chat'], 'api_key'> & { api_key_set: boolean };
  };
  secondary_sink: Omit<Settings['secondary_sink'], 'stream_key'> & { stream_key_set: boolean };
  rtmp_ingest: Omit<Settings['rtmp_ingest'], 'stream_key'> & { stream_key_set: boolean };
  streaming: Omit<Settings['streaming'], 'global_youtube_key'> & { global_youtube_key_set: boolean };
  webhooks: Omit<Settings['webhooks'], 'url' | 'secret'> & {
    url_set: boolean;
    url_host: string;
    secret_set: boolean;
  };
  chatbot: SanitizedChatbotSettings;
};

function safeUrlHost(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return '';
  try {
    return new URL(trimmed).host;
  } catch {
    return '';
  }
}

export class SettingsService {
  private readonly path: string;
  private readonly logger: Logger;
  private current: Settings;

  constructor(path: string, initial: Settings, logger: Logger) {
    this.path = path;
    this.current = structuredClone(initial);
    this.logger = logger;
    setGlobalStreamKeyOverride({
      enabled: this.current.streaming.global_key_enabled,
      key: this.current.streaming.global_youtube_key,
    });
  }

  get(): Settings {
    return structuredClone(this.current);
  }

  /** Give a long-lived bot its own snapshot, refreshed on settings replacement. */
  createChatbotSettingsReader(): () => Settings['chatbot'] {
    let source: Settings['chatbot'];
    let snapshot: Settings['chatbot'];
    return () => {
      if (source !== this.current.chatbot) {
        source = this.current.chatbot;
        snapshot = structuredClone(source);
      }
      return snapshot;
    };
  }

  /** Reloads settings from disk (e.g. after a backup restore). */
  reload(): Settings {
    const raw = readYamlFile(this.path);
    const upgraded = upgradeRawSettingsToV2(raw ?? {});
    const parsed = SettingsSchema.safeParse(upgraded.settings);
    if (parsed.success) {
      let pauseMigrated = false;
      const legacyDisconnect = parsed.data.pause.disconnect_asset.trim();
      if (legacyDisconnect && !parsed.data.pause.situations.disconnect.background.trim()) {
        parsed.data.pause.situations.disconnect.background = legacyDisconnect;
        pauseMigrated = true;
      }
      this.current = parsed.data;
      if (upgraded.changed || pauseMigrated) {
        this.persist();
      }
      setGlobalStreamKeyOverride({
        enabled: this.current.streaming.global_key_enabled,
        key: this.current.streaming.global_youtube_key,
      });
    }
    return this.get();
  }

  /** Settings safe for the API/UI: secrets are replaced by *_set flags. */
  sanitized(): SanitizedSettings {
    const settings = this.get();
    return {
      ...settings,
      online: { ...settings.online, api_key: undefined, api_key_set: Boolean(settings.online.api_key) },
      chat: { ...settings.chat, api_key: undefined, api_key_set: Boolean(settings.chat.api_key) },
      earnings: {
        ...settings.earnings,
        api_key: undefined,
        api_key_set: Boolean(settings.earnings.api_key),
      },
      overlays: {
        ...settings.overlays,
        chat: {
          ...settings.overlays.chat,
          api_key: undefined,
          api_key_set: Boolean(settings.overlays.chat.api_key),
        },
      },
      secondary_sink: {
        ...settings.secondary_sink,
        stream_key: undefined,
        stream_key_set: Boolean(settings.secondary_sink.stream_key),
      },
      rtmp_ingest: {
        ...settings.rtmp_ingest,
        stream_key: undefined,
        stream_key_set: Boolean(settings.rtmp_ingest.stream_key),
      },
      streaming: {
        ...settings.streaming,
        global_youtube_key: undefined,
        global_youtube_key_set: Boolean(settings.streaming.global_youtube_key),
      },
      webhooks: {
        ...settings.webhooks,
        url: undefined,
        secret: undefined,
        url_set: Boolean(settings.webhooks.url),
        url_host: safeUrlHost(settings.webhooks.url),
        secret_set: Boolean(settings.webhooks.secret),
      },
      chatbot: {
        ...settings.chatbot,
        nightbot: {
          ...settings.chatbot.nightbot,
          client_secret: undefined,
          client_secret_set: Boolean(settings.chatbot.nightbot.client_secret),
        },
      },
    } as SanitizedSettings;
  }

  update(patch: unknown): { previous: Settings; next: Settings } {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      throw new ValidationError('Einstellungen müssen ein Objekt sein');
    }
    const clean = stripSecretFlags(patch as Record<string, unknown>);
    const merged = deepMerge(this.get(), clean);
    // An empty/absent api_key keeps the stored secret. Explicit null clears it.
    const raw = patch as Record<string, Record<string, unknown>>;
    if (raw.online) {
      if (!('api_key' in raw.online)) merged.online.api_key = this.current.online.api_key;
      if ('preferred_auto_mode' in raw.online && !('auto_switch_preferred' in raw.online)) {
        const normalized = normalizeAutoLiveMode(raw.online.preferred_auto_mode);
        merged.online.preferred_auto_mode = normalized;
        merged.online.auto_switch_preferred = normalized === 'semi' || normalized === 'full';
      } else if ('auto_switch_preferred' in raw.online && !('preferred_auto_mode' in raw.online)) {
        merged.online.preferred_auto_mode = raw.online.auto_switch_preferred ? 'semi' : 'off';
      }
    }
    if (raw.chat && !('api_key' in raw.chat)) merged.chat.api_key = this.current.chat.api_key;
    if (raw.earnings && !('api_key' in raw.earnings)) {
      merged.earnings.api_key = this.current.earnings.api_key;
    }
    if (raw.secondary_sink && !('stream_key' in raw.secondary_sink)) {
      merged.secondary_sink.stream_key = this.current.secondary_sink.stream_key;
    }
    if (raw.chatbot && typeof raw.chatbot === 'object') {
      const cleanChatbot = (clean as { chatbot?: Record<string, unknown> }).chatbot;
      if ('command_templates' in raw.chatbot && cleanChatbot) {
        merged.chatbot.command_templates =
          (cleanChatbot.command_templates as Settings['chatbot']['command_templates']) ?? {};
      }
      if ('command_aliases' in raw.chatbot && cleanChatbot) {
        merged.chatbot.command_aliases =
          (cleanChatbot.command_aliases as Settings['chatbot']['command_aliases']) ?? {};
      }
    }
    if (raw.rtmp_ingest) {
      // An absent or empty stream_key keeps the stored secret.
      if (!('stream_key' in raw.rtmp_ingest) || !String(raw.rtmp_ingest.stream_key ?? '').trim()) {
        merged.rtmp_ingest.stream_key = this.current.rtmp_ingest.stream_key;
      }
    }
    if (raw.streaming && !('global_youtube_key' in raw.streaming)) {
      merged.streaming.global_youtube_key = this.current.streaming.global_youtube_key;
    }
    if (raw.webhooks) {
      if (!('url' in raw.webhooks)) merged.webhooks.url = this.current.webhooks.url;
      if (!('secret' in raw.webhooks)) merged.webhooks.secret = this.current.webhooks.secret;
    }
    if (raw.chatbot && typeof raw.chatbot === 'object') {
      const rawNightbot = (raw.chatbot as Record<string, unknown>).nightbot;
      if (rawNightbot && typeof rawNightbot === 'object' && !Array.isArray(rawNightbot)) {
        const secretVal = (rawNightbot as Record<string, unknown>).client_secret;
        if (secretVal === null) {
          merged.chatbot.nightbot.client_secret = '';
        } else if (!('client_secret' in rawNightbot) || !String(secretVal ?? '').trim()) {
          merged.chatbot.nightbot.client_secret = this.current.chatbot.nightbot.client_secret;
        }
      }
    }
    const upgraded = upgradeRawSettingsToV2(merged);
    const parsed = SettingsSchema.safeParse(upgraded.settings);
    if (!parsed.success) {
      throw new ValidationError(`Ungültige Einstellungen: ${formatZodError(parsed.error)}`, parsed.error.issues);
    }
    const previous = this.current;
    let nextSettings = parsed.data;
    if (previous.video.resolution !== nextSettings.video.resolution) {
      const earningsGeometryUntouched =
        !raw.earnings ||
        ((raw.earnings.overlay_font_size === undefined ||
          raw.earnings.overlay_font_size === previous.earnings.overlay_font_size) &&
          (raw.earnings.overlay_margin === undefined ||
            raw.earnings.overlay_margin === previous.earnings.overlay_margin) &&
          (raw.earnings.overlay_offset_x === undefined ||
            raw.earnings.overlay_offset_x === previous.earnings.overlay_offset_x) &&
          (raw.earnings.overlay_offset_y === undefined ||
            raw.earnings.overlay_offset_y === previous.earnings.overlay_offset_y));
      nextSettings = SettingsSchema.parse(
        rescaleSettingsForResolution(nextSettings, previous.video.resolution, nextSettings.video.resolution, {
          scaleOverlays: !('overlays' in raw),
          scaleEarningsOverlay: earningsGeometryUntouched,
        }),
      );
    }
    this.current = nextSettings;
    setGlobalStreamKeyOverride({
      enabled: this.current.streaming.global_key_enabled,
      key: this.current.streaming.global_youtube_key,
    });
    this.persist();
    return { previous, next: this.get() };
  }

  private persist(): void {
    writeYamlFile(this.path, this.current);
    this.logger.info({ file: this.path }, 'Einstellungen gespeichert');
  }
}

function stripSecretFlags(input: Record<string, unknown>): Record<string, unknown> {
  const result = structuredClone(input);
  for (const section of ['online', 'chat', 'earnings']) {
    const value = result[section];
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      delete (value as Record<string, unknown>).api_key_set;
    }
  }
  const overlays = result.overlays;
  if (overlays && typeof overlays === 'object' && !Array.isArray(overlays)) {
    const chat = (overlays as Record<string, unknown>).chat;
    if (chat && typeof chat === 'object' && !Array.isArray(chat)) {
      delete (chat as Record<string, unknown>).api_key_set;
    }
  }
  const secondary = result.secondary_sink;
  if (secondary && typeof secondary === 'object' && !Array.isArray(secondary)) {
    delete (secondary as Record<string, unknown>).stream_key_set;
  }
  const rtmpIngest = result.rtmp_ingest;
  if (rtmpIngest && typeof rtmpIngest === 'object' && !Array.isArray(rtmpIngest)) {
    delete (rtmpIngest as Record<string, unknown>).stream_key_set;
  }
  const streaming = result.streaming;
  if (streaming && typeof streaming === 'object' && !Array.isArray(streaming)) {
    delete (streaming as Record<string, unknown>).global_youtube_key_set;
  }
  const webhooks = result.webhooks;
  if (webhooks && typeof webhooks === 'object' && !Array.isArray(webhooks)) {
    delete (webhooks as Record<string, unknown>).url_set;
    delete (webhooks as Record<string, unknown>).url_host;
    delete (webhooks as Record<string, unknown>).secret_set;
  }
  const chatbot = result.chatbot;
  if (chatbot && typeof chatbot === 'object' && !Array.isArray(chatbot)) {
    const nightbot = (chatbot as Record<string, unknown>).nightbot;
    if (nightbot && typeof nightbot === 'object' && !Array.isArray(nightbot)) {
      delete (nightbot as Record<string, unknown>).client_secret_set;
    }
  }
  return result;
}

export function readSettingsFile(path: string): unknown {
  return readYamlFile(path);
}
