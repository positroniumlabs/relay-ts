import type { NotifyCategory } from './notify-store.js';

export type TelegramTopicKey =
  | 'status'
  | 'control'
  | 'alerts'
  | 'online'
  | 'youtube'
  | 'media';

export interface TelegramTopicSpec {
  key: TelegramTopicKey;
  name: string;
  /** Official Telegram Bot API RGB icon_color constant. */
  iconColor: number;
  description: string;
}

export const TELEGRAM_TOPICS: readonly TelegramTopicSpec[] = [
  {
    key: 'status',
    name: '📊 Live-Status',
    iconColor: 0x6fb9f0,
    description: 'Angepinnte Live-Karte, Stream-Start/Ende & Szenen',
  },
  {
    key: 'control',
    name: '🎛 Steuerung',
    iconColor: 0x8eee98,
    description: 'Hauptmenü, Streamer, Playlists, Queue, Screens & Soundboard',
  },
  {
    key: 'alerts',
    name: '🚨 Alerts & Fehler',
    iconColor: 0xfb6f5f,
    description: 'Sink-/Watchdog-Fehler, Reconnects, Pause & Audio-Stille',
  },
  {
    key: 'online',
    name: '📡 Online-Radar',
    iconColor: 0xffd67e,
    description: 'TikTok Live/Offline-Meldungen mit Schnellstart-Buttons',
  },
  {
    key: 'youtube',
    name: '📺 YouTube & AutoLive',
    iconColor: 0xff93b2,
    description: 'AutoLive-Übergänge, Broadcasts & Assist-Hinweise',
  },
  {
    key: 'media',
    name: '⏺ Aufnahmen & Gifts',
    iconColor: 0xcb86db,
    description: 'Aufnahme-Status, Disk-Warnungen & TikTok-Gift-Alerts',
  },
];

export const TELEGRAM_TOPIC_KEYS: readonly TelegramTopicKey[] = TELEGRAM_TOPICS.map((t) => t.key);

export function isTelegramTopicKey(value: string): value is TelegramTopicKey {
  return (TELEGRAM_TOPIC_KEYS as readonly string[]).includes(value);
}

export function topicSpec(key: TelegramTopicKey): TelegramTopicSpec {
  return TELEGRAM_TOPICS.find((t) => t.key === key) ?? TELEGRAM_TOPICS[0]!;
}

export function topicForNotifyCategory(category: NotifyCategory): TelegramTopicKey {
  switch (category) {
    case 'live':
    case 'scene_playlist':
      return 'status';
    case 'error':
    case 'reconnect':
    case 'silence':
      return 'alerts';
    case 'streamer_online':
      return 'online';
    case 'youtube':
      return 'youtube';
    case 'recording':
    case 'gifts_earnings':
      return 'media';
  }
}

export function topicDeepLink(botUsername: string | undefined, threadId: number): string | null {
  const clean = (botUsername ?? '').replace(/^@+/, '').trim();
  if (!clean || !Number.isFinite(threadId) || threadId <= 0) return null;
  return `https://t.me/${clean}/${threadId}`;
}
