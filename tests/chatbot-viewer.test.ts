import Fastify from 'fastify';
import { expect, it, vi } from 'vitest';
import { registerChatbotRoutes } from '../src/api/routes/chatbot.js';
import type { ApiContext } from '../src/api/context.js';
import { ChatbotSettingsSchema } from '../src/core/config/schema.js';
import type { SoundboardState } from '../src/core/soundboard/types.js';
import { setup } from './chatbot-fixture.js';

it('lists only playable shop sounds, follows aliases and reports music status', () => {
  const board = {
    enabled: true,
    attached: true,
    sounds: [{ id: 'bell' }, { id: 'gong' }],
    music: { name: 'Abendrot', paused: false, position: 63.6, duration: 245 },
  } as SoundboardState;
  const { settings, say, toasts, bot } = setup(() => board);
  settings.command_aliases = { sfx: 'klang', einloesen: 'kauf' };
  settings.viewer.sfx = settings.viewer.song = true;
  settings.viewer.sfx_page_size = 1;
  settings.community.shop = ['bell', 'deleted', 'gong'].map((id) => ({
    target_id: id,
    alias: id,
    name: 'Sound ' + id,
    price: 50,
    kind: 'sound',
    cooldown_seconds: 10,
  }));
  say('?klang');
  expect(toasts.at(-1)?.text).toContain('?kauf');
  expect(toasts.at(-1)?.text).toContain('[bell] (50)');
  expect(toasts.at(-1)?.text).toContain('?klang 2');
  say('?klang 2');
  expect(toasts.at(-1)?.text).toContain('[gong] (50)');
  say('?song');
  expect(toasts.at(-1)?.text).toContain('Abendrot · 1:03 / 4:05');
  board.music!.paused = true;
  settings.viewer.song_time = false;
  say('?song');
  expect(toasts.at(-1)?.text).toBe('Pausiert: Abendrot');
  board.attached = false;
  say('?klang');
  expect(toasts.at(-1)?.text).toContain('nicht aktiv');
  expect(bot.sender.getStats().dry_run_count).toBe(0);
});

it('paginates enabled viewer commands without leaking moderator commands', () => {
  const { settings, say, bot } = setup();
  settings.viewer.help = true;
  settings.command_aliases.help = 'hilfe';
  settings.gamble.enabled = false;
  settings.output_mode = 'chat';
  settings.community.commands = Array.from({ length: 30 }, (_, i) => ({
    name: 'langeskommando' + i,
    text: 'Hallo',
    output: 'default',
  }));
  say('?hilfe');
  const first = bot.sender.getLogs()[0]!.text;
  expect(first).toContain('?boss');
  expect(first).toContain('?hilfe 2');
  const pages = Number(first.match(/\(1\/(\d+)\)/)?.[1]);
  expect(pages).toBeGreaterThan(1);
  for (let i = 2; i <= pages; i++) say('?hilfe ' + i);
  const logs = bot.sender.getLogs();
  expect(logs.every((entry) => entry.text.length <= 200 && !entry.text.endsWith('…'))).toBe(true);
  const text = logs.map((entry) => entry.text).join(' ');
  expect(text).toContain('?langeskommando29');
  expect(text).not.toMatch(
    /\?(addpoints|raid|gamble|song|wunsch|antwort|schätzenstart|claim|help)\b/,
  );
  expect(bot.sender.getStats().quota_used_today).toBe(0);
});

it('only charges valid unique requests and persists the original cost until moderation', async () => {
  const { settings, say, bot, create } = setup();
  settings.viewer.wunsch = true;
  bot.setUserPoints('a', 'a', 250);
  bot.setUserPoints('b', 'b', 250);
  say('?wunsch bad/url');
  say('?wunsch @abc', 'empty');
  expect(bot.status().wishes).toEqual([]);
  say('?wunsch @Test.Name');
  say('?wunsch test.name', 'b');
  say('?wunsch another');
  expect(bot.status().wishes).toHaveLength(1);
  expect(bot.store.getPoints('a')).toBe(150);
  expect(bot.store.getPoints('b')).toBe(250);
  await bot.shutdown();
  const next = create();
  settings.viewer.wish_price = 200;
  const [wish] = next.bot.status().wishes;
  expect(wish).toMatchObject({ handle: 'test.name', amount: 100 });
  expect(wish).not.toHaveProperty('channelId');
  vi.useRealTimers();
  const app = Fastify();
  await registerChatbotRoutes(app, { chatbot: next.bot } as ApiContext);
  const decide = (decision: string) =>
    app.inject({ method: 'POST', url: '/api/chatbot/wishes/' + wish!.id, payload: { decision } });
  try {
    expect((await decide('invalid')).statusCode).toBe(400);
    expect((await decide('reject')).statusCode).toBe(200);
    expect((await decide('reject')).statusCode).toBe(404);
    expect(next.bot.store.getPoints('a')).toBe(250);
    next.say('?wunsch test.name');
    const id = next.bot.status().wishes[0]!.id;
    expect(next.bot.store.resolveWish(id, 'accept')).toBe(true);
    expect(next.bot.store.getPoints('a')).toBe(50);
    expect(next.bot.status().wishes).toEqual([]);
  } finally {
    await app.close();
  }
});

it('keeps old aliases and custom commands while optional viewer features are disabled', () => {
  const legacy = {
    command_aliases: { points: 'song' },
    community: { commands: [{ name: 'help', text: 'Hi' }] },
  };
  expect(ChatbotSettingsSchema.safeParse(legacy).success).toBe(true);
  for (const viewer of [{ song: true }, { help: true }])
    expect(ChatbotSettingsSchema.safeParse({ ...legacy, viewer }).success).toBe(false);
  const { settings, say, toasts } = setup(() => {
    throw new Error('board unavailable');
  });
  settings.viewer.song = settings.viewer.help = true;
  say('?song');
  say('?help');
  expect(toasts.at(-1)?.text).toContain('?points');
});
