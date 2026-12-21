import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { afterEach, vi } from 'vitest';
import { ChatBotService } from '../src/core/chatbot/service.js';
import type { ChatbotToastInput } from '../src/core/chatbot/types.js';
import { ChatbotSettingsSchema } from '../src/core/config/schema.js';
import { YouTubeQuotaTracker } from '../src/core/youtube/quota-tracker.js';

const bots: ChatBotService[] = [];
const dirs: string[] = [];
afterEach(async () => {
  for (const bot of bots.splice(0)) await bot.shutdown();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  vi.useRealTimers();
});

export function setup(
  soundboard?: import('../src/core/chatbot/service.js').ChatBotServiceOptions['soundboard'],
) {
  vi.useFakeTimers();
  const dir = mkdtempSync(join(tmpdir(), 'relay-games-'));
  dirs.push(dir);
  const settings = ChatbotSettingsSchema.parse({
    enabled: true,
    allowlist_enabled: false,
    points_per_interval: 0,
    command_prefix: '?',
    command_aliases: { raid: 'boss', vote: 'wahl' },
    chat_provider: 'nightbot',
    dry_run: true,
    user_cooldown_seconds: 0,
    minigames: {
      raid: true,
      raid_hp: 100,
      raid_max: 60,
      daily: true,
      streak: true,
      vote: true,
      wort: true,
      word_minutes: 1,
      words: 'Kamera',
    },
  });
  const toasts: ChatbotToastInput[] = [];
  function create() {
    const bot = new ChatBotService({
      soundboard,
      logger: pino({ level: 'silent' }),
      pointsPath: join(dir, 'points.json'),
      getSettings: () => settings,
      quotaTracker: new YouTubeQuotaTracker({ now: Date.now, dailyCreditLimit: () => 0 }),
      emitOverlayToast: (t) => toasts.push(t),
    });
    bots.push(bot);
    Object.assign(bot, { activeVideoId: 'video', readerState: 'connected' });
    const say = (text: string, channelId = 'a') =>
      bot['handleIncomingMessage']({
        text,
        channelId,
        displayName: channelId,
        id: text,
        kind: 'text',
        isModerator: false,
        isOwner: false,
        isSponsor: false,
        publishedAtMs: Date.now(),
      });
    return { bot, say };
  }
  return { ...create(), create, settings, toasts };
}
