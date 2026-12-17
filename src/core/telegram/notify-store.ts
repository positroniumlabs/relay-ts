import type { Logger } from 'pino';
import { existsSync } from 'node:fs';
import { readJsonFile, writeJsonFile } from '../../utils/fs.js';

export interface TelegramNotifySettings {
  enabled: boolean;
  /** Stream gestartet / beendet / Streamer-Wechsel */
  live: boolean;
  /** Reconnect, Pause & Disconnect-Protection */
  reconnect: boolean;
  /** Watchdog-, Sink- & DTS-Fehler */
  error: boolean;
  /** Bevorzugte / beobachtete Streamer gehen auf TikTok live oder offline */
  streamer_online: boolean;
  /** YouTube AutoLive (Broadcast erstellt, Go-Live, beendet, Fehler) */
  youtube: boolean;
  /** Aufnahme-Start/-Stopp, Speicherwarnungen & Fehler */
  recording: boolean;
  /** Audio-Stille-Erkennung (Silence Detect) */
  silence: boolean;
  /** Szenenwechsel & Playlist-/Media-Fortschritt */
  scene_playlist: boolean;
  /** Eingehende High-Value-Gifts / Einnahmen-Alerts */
  gifts_earnings: boolean;
  /** Alle Benachrichtigungen lautlos (ohne Push-Ton) zustellen */
  silent_all: boolean;
  /** Mindestabstand pro Kategorie in Sekunden */
  cooldown_seconds: number;
}

export type NotifyCategory =
  | 'live'
  | 'reconnect'
  | 'error'
  | 'streamer_online'
  | 'youtube'
  | 'recording'
  | 'silence'
  | 'scene_playlist'
  | 'gifts_earnings';

export interface NotifyCategoryMeta {
  key: NotifyCategory;
  label: string;
  shortLabel: string;
  description: string;
}

export const NOTIFY_CATEGORIES: readonly NotifyCategoryMeta[] = [
  { key: 'live', label: 'Stream Live / Ende', shortLabel: 'LIVE', description: 'Start, Ende & Wechsel (still)' },
  { key: 'reconnect', label: 'Pause / Reconnect', shortLabel: 'Reconnect', description: 'Reconnect, Pause & Disconnect-Schutz' },
  { key: 'error', label: 'Fehler & Stalls', shortLabel: 'Fehler', description: 'Watchdog-, Sink- & DTS-Fehler' },
  { key: 'streamer_online', label: 'TikTok Online-Radar', shortLabel: 'Online', description: 'Streamer geht auf TikTok live/offline' },
  { key: 'youtube', label: 'YouTube AutoLive', shortLabel: 'YouTube', description: 'Broadcasts, Go-Live & Sync' },
  { key: 'recording', label: 'Aufnahmen & Disk', shortLabel: 'Aufnahme', description: 'Start/Stopp & Speicherwarnungen' },
  { key: 'silence', label: 'Audio-Stille', shortLabel: 'Stille', description: 'Silence-Detect Auslösung & Ende' },
  { key: 'scene_playlist', label: 'Szenen & Playlists', shortLabel: 'Szenen', description: 'Szenenwechsel & Playlist-Sprünge' },
  { key: 'gifts_earnings', label: 'Gifts & Alerts', shortLabel: 'Gifts', description: 'TikTok-Gift-Events im Stream' },
];

export const NOTIFY_CATEGORY_KEYS: readonly NotifyCategory[] = NOTIFY_CATEGORIES.map((c) => c.key);

export type NotifyPreset = 'default' | 'alerts' | 'all';

export function isNotifyCategory(value: string): value is NotifyCategory {
  return (NOTIFY_CATEGORY_KEYS as readonly string[]).includes(value);
}

export const DEFAULT_NOTIFY_SETTINGS: TelegramNotifySettings = {
  enabled: true,
  live: true,
  reconnect: true,
  error: true,
  streamer_online: true,
  youtube: true,
  recording: true,
  silence: true,
  scene_playlist: false,
  gifts_earnings: false,
  silent_all: false,
  cooldown_seconds: 10,
};

/** Persisted per-category notification switches for the Telegram bot. */
export class TelegramNotifyStore {
  private readonly path: string | null;
  private readonly logger: Logger;
  private settings: TelegramNotifySettings;
  private loaded = false;

  constructor(
    path: string | null,
    initial: Partial<TelegramNotifySettings>,
    logger: Logger,
  ) {
    this.path = path;
    this.settings = { ...DEFAULT_NOTIFY_SETTINGS, ...initial };
    this.logger = logger;
  }

  get(): TelegramNotifySettings {
    this.load();
    return { ...this.settings };
  }

  update(patch: Partial<TelegramNotifySettings>): TelegramNotifySettings {
    this.load();
    const next: TelegramNotifySettings = { ...this.settings, ...patch };
    if (typeof next.cooldown_seconds !== 'number' || !Number.isFinite(next.cooldown_seconds)) {
      next.cooldown_seconds = DEFAULT_NOTIFY_SETTINGS.cooldown_seconds;
    } else {
      next.cooldown_seconds = Math.max(0, Math.min(300, Math.round(next.cooldown_seconds)));
    }
    this.settings = next;
    this.persist();
    return this.get();
  }

  applyPreset(preset: NotifyPreset): TelegramNotifySettings {
    if (preset === 'alerts') {
      return this.update({
        enabled: true,
        live: false,
        reconnect: true,
        error: true,
        streamer_online: false,
        youtube: false,
        recording: false,
        silence: true,
        scene_playlist: false,
        gifts_earnings: false,
      });
    }
    if (preset === 'all') {
      return this.update({
        enabled: true,
        live: true,
        reconnect: true,
        error: true,
        streamer_online: true,
        youtube: true,
        recording: true,
        silence: true,
        scene_playlist: true,
        gifts_earnings: true,
      });
    }
    return this.update({
      enabled: true,
      live: true,
      reconnect: true,
      error: true,
      streamer_online: true,
      youtube: true,
      recording: true,
      silence: true,
      scene_playlist: false,
      gifts_earnings: false,
    });
  }

  private load(): void {
    if (this.loaded) return;
    this.loaded = true;
    if (!this.path || !existsSync(this.path)) return;
    const raw = readJsonFile<Partial<TelegramNotifySettings> | null>(this.path, null);
    if (!raw || typeof raw !== 'object') return;
    const booleanKeys = ['enabled', 'silent_all', ...NOTIFY_CATEGORY_KEYS] as const;
    for (const key of booleanKeys) {
      if (typeof raw[key] === 'boolean') {
        this.settings[key] = raw[key];
      }
    }
    if (typeof raw.cooldown_seconds === 'number' && Number.isFinite(raw.cooldown_seconds)) {
      this.settings.cooldown_seconds = Math.max(0, Math.min(300, Math.round(raw.cooldown_seconds)));
    }
  }

  private persist(): void {
    if (!this.path) return;
    try {
      writeJsonFile(this.path, this.settings);
    } catch (error) {
      this.logger.warn(
        { err: error instanceof Error ? error.message : String(error) },
        'Telegram-Benachrichtigungen konnten nicht gespeichert werden',
      );
    }
  }
}
