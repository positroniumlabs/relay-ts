import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChatbotSettingsSchema, type ChatbotSettings } from '../src/core/config/schema.js';
import type { OutboundReply } from '../src/core/chatbot/games.js';
import { ChatbotPointsStore } from '../src/core/chatbot/points-store.js';
import { SilvesterGames } from '../src/core/chatbot/silvester.js';
import type { ChatbotToastInput, YouTubeInnerTubeMessage } from '../src/core/chatbot/types.js';
import type { StatusSnapshot } from '../src/core/events.js';
import type { SilvesterBurstEvent } from '../src/core/overlays/silvester-renderer.js';

const logger = pino({ level: 'silent' });

function makeMsg(
  text: string,
  overrides: Partial<YouTubeInnerTubeMessage> = {},
): YouTubeInnerTubeMessage {
  return {
    id: `m-${Math.random()}`,
    kind: 'text',
    channelId: 'UC_ALICE',
    displayName: 'Alice',
    text,
    isOwner: false,
    isModerator: false,
    isSponsor: false,
    publishedAtMs: 1_000_000,
    ...overrides,
  };
}

function createHarness(options?: {
  silvester?: Partial<ChatbotSettings['silvester']>;
  viewers?: number | null;
  streamerName?: string;
  rng?: () => number;
}) {
  const dir = mkdtempSync(join(tmpdir(), 'relay-silvester-'));
  const store = new ChatbotPointsStore(join(dir, 'points.json'), logger);
  const settings = ChatbotSettingsSchema.parse({
    enabled: true,
    output_mode: 'both',
    user_cooldown_seconds: 0,
    silvester: {
      enabled: true,
      rakete: true,
      rakete_cost: 20,
      rakete_salvo_goal: 2,
      rakete_salvo_bonus: 50,
      prost: true,
      prost_bonus: 40,
      prost_window_seconds: 30,
      orakel: true,
      orakel_cooldown_minutes: 5,
      orakel_max_bonus: 60,
      silvestertipp: true,
      tipp_prize: 200,
      ...options?.silvester,
    },
  });

  const replies: OutboundReply[] = [];
  const bursts: SilvesterBurstEvent[] = [];
  const barometers: Array<{ count: number; goal: number; giftRushActive?: boolean }> = [];
  const toasts: ChatbotToastInput[] = [];
  let nowMs = Date.parse('2026-12-31T23:40:00.000Z');
  let viewers: number | null = options?.viewers ?? 250;

  const games = new SilvesterGames(
    {
      pointsPath: join(dir, 'points.json'),
      logger,
      quotaTracker: {} as never,
      getSettings: () => settings,
      emitOverlayToast: (toast) => toasts.push(toast),
      emitSilvesterBurst: (burst) => bursts.push(burst),
      emitSilvesterBarometer: (barometer) => barometers.push(barometer),
      relayStatus: () =>
        ({
          active_streamer_id: 's1',
          active_streamer_name: options?.streamerName ?? 'DemoCreator',
          chat: { viewers },
        }) as unknown as StatusSnapshot,
    },
    store,
    () => true,
    (reply) => replies.push(reply),
    () => nowMs,
    options?.rng ?? (() => 0.99),
  );

  return {
    store,
    settings,
    replies,
    bursts,
    barometers,
    toasts,
    games,
    setNow: (ms: number) => {
      nowMs = ms;
    },
    setViewers: (count: number | null) => {
      viewers = count;
    },
  };
}

describe('SilvesterGames', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('launches !rakete bursts, activates Gift-Rush on TikTok gifts, and pays out Mega-Salve at goal', () => {
    const h = createHarness({ rng: () => 0.2 }); // < 0.25 (rush) but > 0.12 (normal)
    h.store.setPoints('UC_ALICE', 'Alice', 100);
    h.store.setPoints('UC_BOB', 'Bob', 100);

    // First rocket (normal luck 12%, rng 0.2 -> no lucky bonus)
    expect(h.games.handleMessage(makeMsg('!rakete Frohes Neues!'))).toBe(true);
    expect(h.store.getPoints('UC_ALICE')).toBe(80);
    expect(h.bursts).toHaveLength(1);
    expect(h.bursts[0]!.kind).toBe('firework');
    expect(h.bursts[0]!.label).toContain('Frohes Neues!');

    // Incoming TikTok gift activates Gift-Rush (doubles luck chance to 25% -> rng 0.2 hits!)
    h.games.onGift({ id: 'g1', coins: 100, count: 1, is_test: false });
    expect(h.games.status().gift_rush_active).toBe(true);

    // Second rocket by Bob hits salvo goal (2/2) -> lucky bonus + mega-salvo payout to Alice & Bob!
    expect(
      h.games.handleMessage(makeMsg('!rakete', { channelId: 'UC_BOB', displayName: 'Bob' })),
    ).toBe(true);
    // Alice: 80 + 50 salvo = 130
    expect(h.store.getPoints('UC_ALICE')).toBe(130);
    // Bob: 100 - 20 cost + 40 lucky (2x cost) + 50 salvo = 170
    expect(h.store.getPoints('UC_BOB')).toBe(170);
    expect(h.bursts.some((b) => b.kind === 'mega_salvo')).toBe(true);
    expect(h.games.status().rakete_count).toBe(0);
    expect(h.barometers).toEqual([
      { count: 1, goal: 2, giftRushActive: false },
      { count: 1, goal: 2, giftRushActive: true },
      { count: 0, goal: 2, giftRushActive: true },
    ]);
  });

  it('runs a !prost round with live-room viewer bonus scaling', () => {
    vi.useFakeTimers();
    const h = createHarness({ viewers: 250 }); // 250 / 25 = +10 viewer bonus -> 40 + 10 = 50
    expect(h.games.startProst({ title: 'Countdown-Prost', seconds: 30, bonus: 40 })).toBe(true);
    expect(h.games.handleMessage(makeMsg('!prost'))).toBe(true);
    expect(h.games.handleMessage(makeMsg('!prost'))).toBe(true); // duplicate ignored
    expect(h.games.status().prost?.participants).toBe(1);

    vi.advanceTimersByTime(30_000);
    expect(h.games.status().prost).toBeNull();
    expect(h.store.getPoints('UC_ALICE')).toBe(50);
    expect(h.bursts.some((b) => b.kind === 'champagne')).toBe(true);
    expect(h.bursts.some((b) => b.kind === 'mega_salvo')).toBe(true);
  });

  it('draws a live-room-aware !orakel / !bleigießen fortune with luck bonus and cooldown', () => {
    const h = createHarness({ streamerName: 'PartyHost', rng: () => 0.0 });
    expect(h.games.handleMessage(makeMsg('!bleigießen'))).toBe(true);
    expect(h.replies).toHaveLength(1);
    expect(h.replies[0]!.text).toContain('Krone');
    expect(h.replies[0]!.text).toContain('PartyHost');
    expect(h.store.getPoints('UC_ALICE')).toBeGreaterThan(0);

    // Cooldown prevents immediate repeat
    expect(h.games.handleMessage(makeMsg('!orakel'))).toBe(true);
    expect(h.replies).toHaveLength(1);
  });

  it('resolves !silvestertipp against live TikTok viewer count and gift count', () => {
    vi.useFakeTimers();
    const h = createHarness({ viewers: 300 });
    expect(h.games.startTipp({ metric: 'viewers', mode: 'duration', seconds: 60, prize: 200 })).toBe(true);
    h.games.handleMessage(makeMsg('!silvestertipp 410', { channelId: 'UC_ALICE', displayName: 'Alice' }));
    h.games.handleMessage(makeMsg('!silvestertipp 380', { channelId: 'UC_BOB', displayName: 'Bob' }));

    // Live room viewers rise to 405 before resolution
    h.setViewers(405);
    expect(h.games.stopTipp(true)).toBe(true);
    expect(h.store.getPoints('UC_ALICE')).toBe(200);
    expect(h.store.getPoints('UC_BOB')).toBe(0);
    expect(h.replies.at(-1)?.text).toContain('405');

    // Now test gift count metric
    expect(h.games.startTipp({ metric: 'gifts', mode: 'duration', seconds: 60, prize: 150 })).toBe(true);
    h.games.handleMessage(makeMsg('!silvestertipp 5', { channelId: 'UC_BOB', displayName: 'Bob' }));
    h.games.onGift({ id: 'g-10', coins: 20, count: 3, is_test: false });
    h.games.onGift({ id: 'g-11', coins: 50, count: 2, is_test: false });
    expect(h.games.status().tipp?.current_value).toBe(5);
    expect(h.games.stopTipp(true)).toBe(true);
    expect(h.store.getPoints('UC_BOB')).toBe(150);
  });
});
