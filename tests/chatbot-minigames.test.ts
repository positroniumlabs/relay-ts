import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { afterEach, expect, it, vi } from 'vitest';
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

function setup() {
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

it('reserves one stake per viewer, shows HP and pays a single raid result', () => {
  const { bot, say, toasts } = setup();
  for (const id of ['a', 'b']) bot.setUserPoints(id, id, 100);
  say('?raid 50');
  expect(toasts).toHaveLength(0);
  say('?boss 60');
  expect(bot.store.getPoints('a')).toBe(40);
  expect(toasts[0]?.text).toContain('40/100 HP');
  say('?boss 40', 'b');
  vi.advanceTimersByTime(60000);
  expect([bot.store.getPoints('a'), bot.store.getPoints('b')]).toEqual([160, 140]);
  expect(toasts.filter((t) => !t.live)).toHaveLength(1);
  expect(toasts[1]?.dismiss).toBe(true);
  expect(toasts.at(-1)?.text).toContain('@b besiegt');
  expect(bot.sender.getStats().dry_run_count).toBe(0);
});

it('loses stakes on timeout but refunds disabled and stopped raids', async () => {
  const { bot, say, settings } = setup();
  bot.setUserPoints('a', 'a', 100);
  say('?boss 10');
  vi.advanceTimersByTime(60000);
  expect(bot.store.getPoints('a')).toBe(90);
  say('?boss 10');
  settings.minigames.raid = false;
  await bot.applySettings();
  expect(bot.store.getPoints('a')).toBe(90);
  settings.minigames.raid = true;
  say('?boss 10');
  await bot.stop();
  expect(bot.store.getPoints('a')).toBe(90);
});

it('persists Berlin daily claims across restart, DST and missed days', async () => {
  const { bot, say, create, toasts } = setup();
  vi.setSystemTime(new Date('2026-03-28T22:59Z'));
  say('?daily');
  await bot.shutdown();
  const next = create();
  next.say('?daily');
  expect(next.bot.store.getPoints('a')).toBe(50);
  vi.setSystemTime(new Date('2026-03-28T23:00Z'));
  next.say('?daily');
  vi.setSystemTime(new Date('2026-03-29T22:00Z'));
  next.say('?daily');
  next.say('?streak');
  expect(toasts.at(-1)?.text).toContain('3 Tage');
  expect(next.bot.store.getPoints('a')).toBe(165);
  vi.setSystemTime(new Date('2026-04-01T22:00Z'));
  next.say('?daily');
  expect(next.bot.store.getPoints('a')).toBe(215);
});

it('uses only opening and closing Nightbot messages while votes update live', () => {
  const { bot, say, settings, toasts } = setup();
  settings.output_mode = 'both';
  expect(bot.minigames.startPoll()).toBe(true);
  expect(bot.minigames.startPoll()).toBe(false);
  say('?wahl 4');
  say('?wahl 1');
  say('?wahl 2');
  say('?wahl 1', 'b');
  expect(toasts.at(-1)?.text).toContain('Musik (2)');
  expect(toasts.at(-1)?.text).toContain('?wahl');
  vi.advanceTimersByTime(60000);
  expect(toasts.at(-1)?.text).toContain('Gewonnen: Musik');
  expect(bot.sender.getStats().dry_run_count).toBe(2);
});

it('awards only the first correct word and stops periodic puzzles on disconnect', async () => {
  const { bot, say, toasts } = setup();
  await bot.applySettings();
  vi.advanceTimersByTime(60000);
  expect(toasts.at(-1)?.text).toContain('Buchstabensalat');
  expect(toasts.at(-1)?.text).not.toContain('kamera');
  say('?wort falsch');
  say('?wort KAMERA');
  say('?wort kamera', 'b');
  expect(bot.store.getPoints('a')).toBe(100);
  expect(bot.store.getPoints('b')).toBe(0);
  vi.advanceTimersByTime(90000);
  expect(toasts.at(-1)?.text).toContain('Niemand');
  await bot.stop();
  const count = toasts.length;
  vi.advanceTimersByTime(120000);
  expect(toasts).toHaveLength(count);
});

it('keeps existing names until a conflicting game is activated', () => {
  const legacy = {
    command_aliases: { heist: 'raid' },
    community: { commands: [{ name: 'vote', text: 'Umfrage' }] },
  };
  expect(ChatbotSettingsSchema.safeParse(legacy).success).toBe(true);
  for (const minigames of [{ raid: true }, { vote: true }]) {
    expect(ChatbotSettingsSchema.safeParse({ ...legacy, minigames }).success).toBe(false);
  }
});

it('keeps chat-only results working without a live overlay and handles ties', () => {
  const { bot, say, settings, toasts } = setup();
  settings.output_mode = 'chat';
  bot.minigames.startPoll();
  say('?wahl 1');
  say('?wahl 2', 'b');
  vi.advanceTimersByTime(60000);
  expect(bot.sender.getLogs()[0]?.text).toContain('Gleichstand');
  expect(toasts).toHaveLength(0);
});

it('explains invalid stakes, accepts a correction and identifies duplicate joins', () => {
  const { bot, say, toasts, settings } = setup();
  settings.user_cooldown_seconds = 15;
  bot.setUserPoints('a', 'a', 100);
  bot.setUserPoints('b', 'b', 20);
  say('?boss 20');
  for (const text of ['?boss', '?boss 61', '?boss 10 extra']) say(text, 'b');
  expect(toasts).toHaveLength(2);
  expect(toasts.at(-1)?.text).toContain('@b Bitte Einsatz angeben (1–60), z. B. ?boss 10');
  say('?boss 50', 'b');
  expect(toasts.at(-1)?.text).toContain('Zu wenig Coins');
  say('?boss 10', 'b');
  expect(toasts.at(-1)?.text).toContain('70/100 HP');
  expect(toasts.at(-1)?.text).toContain('@b dabei');
  say('?boss 10', 'b');
  expect(toasts.at(-1)?.text).toContain('schon mit 10 Coins dabei');
  expect(bot.store.getPoints('b')).toBe(10);
});

it('confirms a second player in chat-only mode while the raid is open', () => {
  const { bot, say, settings, toasts } = setup();
  settings.output_mode = 'chat';
  for (const id of ['a', 'b']) bot.setUserPoints(id, id, 100);
  say('?boss 20');
  say('?boss', 'b');
  expect(bot.sender.getLogs()[0]?.text).toContain('?boss 10');
  say('?boss 10', 'b');
  expect(bot.sender.getLogs()[0]?.text).toContain('@b beim Raid dabei mit 10 Coins');
  expect(toasts).toHaveLength(0);
});
