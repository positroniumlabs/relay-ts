import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChatbotCommunity, type CommunityRewardRunner } from '../src/core/chatbot/community.js';
import { ChatbotPointsStore } from '../src/core/chatbot/points-store.js';
import { DEFAULT_CHATBOT_CONFIG, type YouTubeInnerTubeMessage } from '../src/core/chatbot/types.js';
import { ChatbotCommunitySettingsSchema, ChatbotSettingsSchema } from '../src/core/config/schema.js';
import type { ChatbotCommunitySettings } from '../src/core/config/schema.js';
import type { OutboundReply } from '../src/core/chatbot/games.js';

const cleanup: Array<() => Promise<void>> = [];

function setup(config = DEFAULT_CHATBOT_CONFIG, shop?: ChatbotCommunitySettings['shop'], publicShopUrl?: string) {
  vi.useFakeTimers();
  const dir = mkdtempSync(join(tmpdir(), 'relay-community-'));
  const store = new ChatbotPointsStore(join(dir, 'points.json'), pino({ level: 'silent' }));
  const replies: OutboundReply[] = [];
  const settings = ChatbotCommunitySettingsSchema.parse({
    shop: shop ?? [
      { kind: 'sound', name: 'applaus', target_id: 'sound-1', price: 30 },
      { kind: 'sound', name: 'Lücker Laugh!', alias: 'LL', target_id: 'sound-2', price: 20 },
    ],
    commands: [{ name: 'regeln', text: 'Fair bleiben', output: 'both' }],
    timers: [{ text: 'Willkommen', interval_minutes: 1 }],
  });
  const runReward = vi.fn<CommunityRewardRunner>(async () => {});
  const bot = new ChatbotCommunity({
    store,
    getConfig: () => config,
    getSettings: () => settings,
    publicShopUrl,
    emitReply: (reply) => replies.push(reply),
    runReward,
    now: Date.now,
    random: () => 0.5,
  });
  cleanup.push(async () => {
    await bot.stop();
    await store.flush();
    rmSync(dir, { recursive: true, force: true });
  });
  function say(name: string, text: string, isModerator = false) {
    return bot.handleMessage({
      id: name + text,
      kind: 'text',
      channelId: name,
      displayName: name,
      text,
      isModerator,
      isOwner: false,
      isSponsor: false,
      publishedAtMs: Date.now(),
    } satisfies YouTubeInnerTubeMessage);
  }
  return { bot, say, store, replies, runReward };
}

afterEach(async () => {
  for (const dispose of cleanup.splice(0)) await dispose();
  vi.useRealTimers();
});

describe('Chatbot community', () => {
  it('limits entries to one per viewer and resolves guessing, quizzes and raffles', async () => {
    const { bot, say, store } = setup();
    expect(say('Alice', '!schätzenstart 5 10 1 9')).toBe(false);
    say('Mod', '!schätzenstart 5 10 1 9', true);
    say('Alice', '!tipp 5');
    say('Alice', '!tipp 9');
    say('Bob', '!tipp 4');
    expect(bot.status().round?.participants).toBe(2);
    await vi.advanceTimersByTimeAsync(5000);
    expect(store.getPoints('Alice')).toBe(10);
    expect(store.pointHistory('Alice')[0]).toMatchObject({ delta: 10, reason: 'schätzen' });

    bot.startQuiz({ seconds: 5, prize: 15, fastestBonus: 5, answer: 'B', question: 'Welche Farbe?', choices: ['Rot', 'Blau', 'Grün'] });
    say('Alice', '!antwort B');
    say('Bob', '!antwort C');
    await vi.advanceTimersByTimeAsync(5000);
    expect(store.getPoints('Alice')).toBe(30);
    expect(store.getPoints('Bob')).toBe(10);

    say('Mod', '!verlosungstart 5 20', true);
    say('Bob', '!los');
    await vi.advanceTimersByTimeAsync(5000);
    expect(store.getPoints('Bob')).toBe(30);
  });

  it('settles duels only on acceptance and books a goal only once it is funded', () => {
    const { bot, say, store } = setup();
    store.setPoints('Alice', 'Alice', 100);
    store.setPoints('Bob', 'Bob', 100);
    say('Alice', '!duell @Bob 25');
    expect(store.getPoints('Alice')).toBe(100);
    say('Eve', '!annehmen');
    say('Bob', '!annehmen');
    say('Bob', '!annehmen');
    expect(store.getPoints('Alice')).toBe(75);
    expect(store.getPoints('Bob')).toBe(125);

    say('Mod', '!zielstart 50', true);
    say('Alice', '!spenden 20');
    expect(store.getPoints('Alice')).toBe(75);
    say('Bob', '!spenden 50');
    expect(store.getPoints('Alice')).toBe(55);
    expect(store.getPoints('Bob')).toBe(95);
    expect(bot.status().goal).toBeNull();
  });

  it.each([['youtube_api', 200], ['nightbot', 400]] as const)(
    'searches and paginates large shops within the %s message limit',
    async (chatProvider, limit) => {
      const shop = Array.from({ length: 42 }, (_, index) => ({
        kind: 'sound' as const,
        name: `Lücker Soundeffekt ${index + 1}`,
        alias: `sound-${index + 1}`,
        target_id: 'sound-1',
        price: 100,
        cooldown_seconds: 30,
      }));
      const url = 'https://relay.example.com/shop';
      const { say, replies } = setup({ ...DEFAULT_CHATBOT_CONFIG, chatProvider }, shop, url);
      say('Alice', '!shop');
      expect(Array.from(replies.at(-1)!.text).length).toBeLessThanOrEqual(limit);
      expect(replies.at(-1)?.text).toContain('!shop 2');
      expect(replies.at(-1)?.text).toMatch(/https:\/\/relay\.example\.com\/shop$/);
      await vi.advanceTimersByTimeAsync(5000);
      say('Alice', '!shop LU\u0308CKER  SOUNDEFFEKT 42');
      expect(replies.at(-1)?.text).toContain('Lücker Soundeffekt 42 [sound-42] (100)');
      await vi.advanceTimersByTimeAsync(5000);
      say('Alice', '!shop 2 sound');
      expect(Array.from(replies.at(-1)!.text).length).toBeLessThanOrEqual(limit);
      expect(replies.at(-1)?.text).toMatch(/\(2\/\d+\).*<Suche>/);
    },
  );

  it('lists display names as entered and redeems Unicode names with spaces case-insensitively', async () => {
    const { say, store, replies, runReward } = setup();
    store.setPoints('Alice', 'Alice', 100);
    say('Alice', '!shop');
    expect(replies.at(-1)?.text).toContain('Lücker Laugh!');
    say('Alice', '!einlösen LU\u0308CKER   LAUGH!');
    await vi.advanceTimersByTimeAsync(0);
    expect(runReward).toHaveBeenCalledWith(expect.objectContaining({ target_id: 'sound-2' }), expect.any(AbortSignal), expect.any(Function));
    expect(store.getPoints('Alice')).toBe(80);

    const article = { kind: 'sound', target_id: 'sound-2', price: 20 };
    expect(ChatbotCommunitySettingsSchema.safeParse({
      shop: [{ ...article, name: 'Lücker Laugh!' }, { ...article, name: 'lücker  laugh!' }],
    }).success).toBe(false);
  });

  it('lists optional aliases and shares the cooldown with the full article name', async () => {
    const { say, store, replies, runReward } = setup();
    store.setPoints('Alice', 'Alice', 100);
    say('Alice', '!shop');
    expect(replies.at(-1)?.text).toContain('Lücker Laugh! [ll]');
    say('Alice', '!einlösen LL');
    await vi.advanceTimersByTimeAsync(2000);
    say('Alice', '!einlösen Lücker Laugh!');
    await vi.advanceTimersByTimeAsync(0);
    expect(runReward).toHaveBeenCalledTimes(1);
    expect(store.getPoints('Alice')).toBe(80);

    const article = { kind: 'sound', target_id: 'sound-2', price: 20 };
    expect(ChatbotCommunitySettingsSchema.safeParse({
      shop: [{ ...article, name: 'LL' }, { ...article, name: 'Lücker Laugh!', alias: ' ll ' }],
    }).success).toBe(false);
  });

  it('acknowledges concurrent redemptions before completion and refunds interrupted playback once', async () => {
    const { say, store, replies, runReward } = setup();
    for (const name of ['Alice', 'Bob', 'Cara']) store.setPoints(name, name, 100);
    let finish!: () => void;
    let interrupt!: () => void;
    runReward
      .mockImplementationOnce((_reward, _signal, accepted) => new Promise<void>((resolve) => {
        finish = resolve;
        accepted?.(0);
      }))
      .mockImplementationOnce((_reward, _signal, accepted) => new Promise<void>((_resolve, reject) => {
        interrupt = () => reject(new Error('Stopped'));
        accepted?.(1);
      }));
    say('Alice', '!einlösen applaus');
    say('Alice', '!einlösen LL');
    say('Bob', '!einloesen LL');
    say('Cara', '!einlösen Lücker Laugh!');
    expect(runReward).toHaveBeenCalledTimes(2);
    expect(replies).toHaveLength(3);
    expect(replies[0]).toMatchObject({ triggeredBy: 'Alice', priority: 'reward' });
    expect(replies[1]?.text).toContain('Platz 2');
    expect(replies[1]?.isCurrent?.()).toBe(true);
    expect(replies[2]?.text).toContain('30 s');
    expect(store.getPoints('Alice')).toBe(70);
    expect(store.getPoints('Bob')).toBe(80);
    expect(store.getPoints('Cara')).toBe(100);

    finish();
    interrupt();
    await vi.advanceTimersByTimeAsync(0);
    expect(replies).toHaveLength(4);
    expect(replies[0]?.isCurrent?.()).toBe(true);
    expect(replies[1]?.isCurrent?.()).toBe(false);
    expect(replies[3]?.text).toContain('erstattet');
    expect(store.getPoints('Alice')).toBe(70);
    expect(store.getPoints('Bob')).toBe(100);
  });

  it('refunds failed rewards and starts timers only during an active connection', async () => {
    const { bot, say, store, replies, runReward } = setup();
    store.setPoints('Alice', 'Alice', 100);
    runReward.mockRejectedValueOnce(new Error('Kein Sound'));
    say('Alice', '!einlösen applaus');
    await vi.advanceTimersByTimeAsync(0);
    expect(store.getPoints('Alice')).toBe(100);
    expect(store.pointHistory('Alice').slice(0, 2).map(({ reason }) => reason)).toEqual(['refund', 'shop']);
    await vi.advanceTimersByTimeAsync(2000);
    say('Alice', '!einlösen applaus');
    await vi.advanceTimersByTimeAsync(0);
    expect(store.getPoints('Alice')).toBe(70);

    say('Alice', '!regeln');
    expect(replies.at(-1)).toMatchObject({ text: 'Fair bleiben', outputMode: 'both' });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(replies.some(({ command }) => command === 'timer')).toBe(false);
    bot.updateTimers(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(replies.at(-1)?.text).toBe('Willkommen');
    await bot.stop();
    const length = replies.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(replies).toHaveLength(length);
  });

  it('supports renamed community commands and validates alias conflicts in ChatbotSettingsSchema', () => {
    const dir = mkdtempSync(join(tmpdir(), 'relay-community-alias-'));
    const store = new ChatbotPointsStore(join(dir, 'points.json'), pino({ level: 'silent' }));
    const replies: OutboundReply[] = [];
    const settings = ChatbotSettingsSchema.parse({
      command_aliases: {
        duell: 'kampf',
        annehmen: 'ok',
        shop: 'laden',
        einloesen: 'kaufen',
      },
      community: {
        commands: [{ name: 'duell', text: 'Neuer Custom-Command auf altem Namen' }],
        shop: [{ kind: 'sound', name: 'horn', target_id: 's1', price: 10 }],
      },
    });
    const bot = new ChatbotCommunity({
      store,
      getConfig: () => ({
        ...DEFAULT_CHATBOT_CONFIG,
        commandAliases: settings.command_aliases,
      }),
      getSettings: () => settings.community,
      emitReply: (r) => replies.push(r),
      runReward: async () => {},
      now: Date.now,
      random: () => 0.2,
    });
    cleanup.push(async () => {
      await bot.stop();
      await store.flush();
      rmSync(dir, { recursive: true, force: true });
    });

    store.setPoints('UC_A', 'Alice', 100);
    store.setPoints('UC_B', 'Bob', 100);

    // Custom command can reuse old built-in name once renamed
    expect(bot.handleMessage({
      id: 'm1', kind: 'text', channelId: 'UC_A', displayName: 'Alice',
      text: '!duell', isModerator: false, isOwner: false, isSponsor: false, publishedAtMs: Date.now(),
    })).toBe(true);
    expect(replies.at(-1)?.text).toBe('Neuer Custom-Command auf altem Namen');

    // Renamed duel & accept commands work and mention renamed accept command
    expect(bot.handleMessage({
      id: 'm2', kind: 'text', channelId: 'UC_A', displayName: 'Alice',
      text: '!kampf Bob 25', isModerator: false, isOwner: false, isSponsor: false, publishedAtMs: Date.now(),
    })).toBe(true);
    expect(replies.at(-1)?.text).toContain('!ok');
    expect(bot.handleMessage({
      id: 'm3', kind: 'text', channelId: 'UC_B', displayName: 'Bob',
      text: '!ok', isModerator: false, isOwner: false, isSponsor: false, publishedAtMs: Date.now(),
    })).toBe(true);
    expect(store.getPoints('UC_A')).toBe(125);
    expect(store.getPoints('UC_B')).toBe(75);

    // Duplicate or colliding aliases are rejected by schema
    expect(ChatbotSettingsSchema.safeParse({
      command_aliases: { gamble: 'spiel', slots: 'spiel' },
    }).success).toBe(false);
    expect(ChatbotSettingsSchema.safeParse({
      command_aliases: { shop: 'laden' },
      community: { commands: [{ name: 'laden', text: 'x' }] },
    }).success).toBe(false);
  });

  it('enforces adminAllowlistEnabled and adminAllowlistChannels on community admin commands', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'relay-community-admin-'));
    const store = new ChatbotPointsStore(join(dir, 'points.json'), pino({ level: 'silent' }));
    const replies: OutboundReply[] = [];
    const bot = new ChatbotCommunity({
      store,
      getConfig: () => ({
        ...DEFAULT_CHATBOT_CONFIG,
        adminAllowlistEnabled: true,
        adminAllowlistChannels: ['UC_TRUSTED_ADMIN'],
      }),
      getSettings: () => ChatbotCommunitySettingsSchema.parse({}),
      emitReply: (r) => replies.push(r),
      runReward: async () => {},
      now: Date.now,
      random: () => 0.5,
    });
    cleanup.push(async () => {
      await bot.stop();
      await store.flush();
      rmSync(dir, { recursive: true, force: true });
    });

    // Unlisted YouTube moderator cannot start raffle or goal
    expect(
      bot.handleMessage({
        id: 'a1', kind: 'text', channelId: 'UC_MOD', displayName: 'Mod',
        text: '!verlosungstart 10 50', isModerator: true, isOwner: false, isSponsor: false, publishedAtMs: Date.now(),
      }),
    ).toBe(false);
    expect(
      bot.handleMessage({
        id: 'a2', kind: 'text', channelId: 'UC_MOD', displayName: 'Mod',
        text: '!zielstart 100', isModerator: true, isOwner: false, isSponsor: false, publishedAtMs: Date.now(),
      }),
    ).toBe(false);
    expect(bot.status().round).toBeNull();
    expect(bot.status().goal).toBeNull();

    // Listed admin can start and cancel round/goal even without YouTube mod badge
    expect(
      bot.handleMessage({
        id: 'a3', kind: 'text', channelId: 'UC_TRUSTED_ADMIN', displayName: 'Admin',
        text: '!verlosungstart 10 50', isModerator: false, isOwner: false, isSponsor: false, publishedAtMs: Date.now(),
      }),
    ).toBe(true);
    expect(bot.status().round?.kind).toBe('verlosung');
    expect(
      bot.handleMessage({
        id: 'a4', kind: 'text', channelId: 'UC_TRUSTED_ADMIN', displayName: 'Admin',
        text: '!rundeabbruch', isModerator: false, isOwner: false, isSponsor: false, publishedAtMs: Date.now(),
      }),
    ).toBe(true);
    expect(bot.status().round).toBeNull();

    expect(
      bot.handleMessage({
        id: 'a5', kind: 'text', channelId: 'UC_TRUSTED_ADMIN', displayName: 'Admin',
        text: '!zielstart 100', isModerator: false, isOwner: false, isSponsor: false, publishedAtMs: Date.now(),
      }),
    ).toBe(true);
    expect(bot.status().goal).toEqual({ target: 100, pledged: 0 });
    expect(
      bot.handleMessage({
        id: 'a6', kind: 'text', channelId: 'UC_TRUSTED_ADMIN', displayName: 'Admin',
        text: '!zielabbruch', isModerator: false, isOwner: false, isSponsor: false, publishedAtMs: Date.now(),
      }),
    ).toBe(true);
    expect(bot.status().goal).toBeNull();
  });
});
