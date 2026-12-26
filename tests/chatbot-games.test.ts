import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { describe, expect, it } from 'vitest';
import {
  ChatBotGameEngine,
  parseBetAmount,
  type OutboundReply,
} from '../src/core/chatbot/games.js';
import { ChatbotPointsStore } from '../src/core/chatbot/points-store.js';
import { DEFAULT_CHATBOT_CONFIG, type ChatbotConfig, type YouTubeInnerTubeMessage } from '../src/core/chatbot/types.js';

const logger = pino({ level: 'silent' });

function makeConfig(overrides: Partial<ChatbotConfig> = {}): ChatbotConfig {
  return {
    ...DEFAULT_CHATBOT_CONFIG,
    enabled: true,
    dryRun: true,
    allowlistEnabled: false,
    userCooldownSeconds: 0,
    ...overrides,
  };
}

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

function createHarness(rngValues: number[], configOverrides: Partial<ChatbotConfig> = {}) {
  const path = join(mkdtempSync(join(tmpdir(), 'relay-chatbot-games-')), 'points.json');
  const store = new ChatbotPointsStore(path, logger);
  const replies: OutboundReply[] = [];
  let rngIdx = 0;
  let clockMs = 1_000_000;
  const config = makeConfig(configOverrides);

  const engine = new ChatBotGameEngine({
    store,
    getConfig: () => config,
    emitReply: (r) => replies.push(r),
    random: () => rngValues[rngIdx++ % rngValues.length] ?? 0,
    now: () => clockMs,
  });

  return {
    store,
    replies,
    engine,
    config,
    advanceMs: (ms: number) => {
      clockMs += ms;
    },
  };
}

describe('parseBetAmount', () => {
  it('supports integers, all, half, and percentages', () => {
    expect(parseBetAmount('100', 500, 10, 1000, 'Coins')).toEqual({ ok: true, amount: 100 });
    expect(parseBetAmount('all', 500, 10, 1000, 'Coins')).toEqual({ ok: true, amount: 500 });
    expect(parseBetAmount('all', 2000, 10, 1000, 'Coins')).toEqual({ ok: true, amount: 1000 });
    expect(parseBetAmount('half', 500, 10, 1000, 'Coins')).toEqual({ ok: true, amount: 250 });
    expect(parseBetAmount('50%', 400, 10, 1000, 'Coins')).toEqual({ ok: true, amount: 200 });
    expect(parseBetAmount('5', 500, 10, 1000, 'Coins').ok).toBe(false);
    expect(parseBetAmount('900', 500, 10, 1000, 'Coins').ok).toBe(false);
  });
});

describe('ChatBotGameEngine', () => {
  it('handles !gamble loss, win, and jackpot deterministically', () => {
    // roll = floor(rng * 100) + 1 => 0.1 -> 11 (loss), 0.7 -> 71 (win), 0.99 -> 100 (jackpot)
    const h = createHarness([0.1, 0.7, 0.99], { currencyName: 'Sterne' });
    h.store.setPoints('UC_ALICE', 'Alice', 100);

    h.engine.handleMessage(makeMsg('!gamble 50'));
    expect(h.store.getPoints('UC_ALICE')).toBe(50);
    expect(h.replies.at(-1)?.text).toContain('Verloren');
    expect(h.replies.at(-1)?.text).toContain('Sterne');

    h.engine.handleMessage(makeMsg('!roulette 50'));
    expect(h.store.getPoints('UC_ALICE')).toBe(100);
    expect(h.replies.at(-1)?.text).toContain('Gewonnen');

    h.engine.handleMessage(makeMsg('!gamble 50'));
    expect(h.store.getPoints('UC_ALICE')).toBe(200);
    expect(h.replies.at(-1)?.text).toContain('JACKPOT');
  });

  it('handles !slots for 2-of-a-kind, 3-of-a-kind, jackpot, and loss', () => {
    // symbols: ['🍒', '🍋', '🔔', '⭐', '💎'] (len 5)
    // indices: [0,0,1] -> 2-kind (1.5x); [4,4,4] -> jackpot (10x); [0,1,2] -> loss
    const h = createHarness([0.0, 0.0, 0.25, 0.99, 0.99, 0.99, 0.0, 0.25, 0.5]);
    h.store.setPoints('UC_ALICE', 'Alice', 100);

    h.engine.handleMessage(makeMsg('!slots 20'));
    expect(h.store.getPoints('UC_ALICE')).toBe(110);
    expect(h.replies.at(-1)?.text).toContain('2 Gleiche');

    h.engine.handleMessage(makeMsg('!slots 10'));
    expect(h.store.getPoints('UC_ALICE')).toBe(200);
    expect(h.replies.at(-1)?.text).toContain('JACKPOT');

    h.engine.handleMessage(makeMsg('!slots 50'));
    expect(h.store.getPoints('UC_ALICE')).toBe(150);
    expect(h.replies.at(-1)?.text).toContain('Leider nichts');
  });

  it('confirms each accepted Nightbot join once and expires the ACK at resolution', () => {
    const h = createHarness([0.1], {
      chatProvider: 'nightbot', outputMode: 'chat', commandAliases: { heist: 'raub' },
    });
    h.store.setPoints('UC_ALICE', 'Alice', 200);
    h.store.setPoints('UC_BOB', '@Bob', 300);
    h.engine.handleMessage(makeMsg('!raub 100'));
    const bob = { channelId: 'UC_BOB', displayName: '@Bob' };
    h.engine.handleMessage(makeMsg('!raub half', bob));
    h.engine.handleMessage(makeMsg('!raub 200', bob));
    expect(h.replies).toHaveLength(2);
    expect(h.replies[0]?.text).toContain('!raub');
    const ack = h.replies[1]!;
    expect(ack).toMatchObject({
      command: 'heist_join', outputMode: 'chat', text: '@Bob beim Heist dabei mit 150 Coins!',
    });
    expect(ack.isCurrent?.()).toBe(true);
    h.engine.resolveHeistNow();
    expect(ack.isCurrent?.()).toBe(false);
  });

  it('keeps direct YouTube joins silent, emits one result and enforces cooldown', () => {
    // Bob wins (0.1 < 0.55), Alice loses (0.9 >= 0.55)
    const h = createHarness([0.9, 0.1], { outputMode: 'chat' });
    h.store.setPoints('UC_ALICE', 'Alice', 200);
    h.store.setPoints('UC_BOB', 'Bob', 200);

    h.engine.handleMessage(makeMsg('!heist 100', { channelId: 'UC_ALICE', displayName: 'Alice' }));
    h.engine.handleMessage(makeMsg('!heist 100', { channelId: 'UC_BOB', displayName: 'Bob' }));
    // Only 1 announcement sent during recruiting (Bob joined silently).
    expect(h.replies).toHaveLength(1);
    expect(h.engine.getHeistSnapshot()).toMatchObject({ phase: 'recruiting', participants: 2, totalPool: 200 });

    // Points are not deducted yet.
    expect(h.store.getPoints('UC_ALICE')).toBe(200);
    expect(h.store.getPoints('UC_BOB')).toBe(200);

    h.engine.resolveHeistNow();
    expect(h.replies).toHaveLength(2);
    expect(h.replies[1]?.text).toContain('1/2 geschafft');
    expect(h.replies[1]?.text).toContain('Bob +100');
    expect(h.store.getPoints('UC_ALICE')).toBe(100);
    expect(h.store.getPoints('UC_BOB')).toBe(300);
    expect(h.engine.getHeistSnapshot().phase).toBe('cooldown');

    // During cooldown, new heist is blocked.
    h.engine.handleMessage(makeMsg('!heist 100', { channelId: 'UC_BOB', displayName: 'Bob' }));
    expect(h.replies[2]?.text).toContain('Nächster Heist');

    // Shutdown during recruiting leaves balances untouched.
    h.advanceMs(400_000);
    h.engine.handleMessage(makeMsg('!heist 100', { channelId: 'UC_BOB', displayName: 'Bob' }));
    expect(h.engine.getHeistSnapshot().phase).toBe('recruiting');
    h.engine.shutdown();
    expect(h.engine.getHeistSnapshot().phase).toBe('idle');
    expect(h.store.getPoints('UC_BOB')).toBe(300);
  });

  it('restricts !addpoints and !setpoints to owner/moderator', () => {
    const h = createHarness([0.5]);
    h.store.setPoints('UC_ALICE', 'Alice', 50);

    // Regular user ignored.
    expect(h.engine.handleMessage(makeMsg('!addpoints Alice 100'))).toBe(false);
    expect(h.store.getPoints('UC_ALICE')).toBe(50);

    // Mod allowed.
    expect(
      h.engine.handleMessage(
        makeMsg('!addpoints Alice 100', { channelId: 'UC_MOD', displayName: 'Mod', isModerator: true }),
      ),
    ).toBe(true);
    expect(h.store.getPoints('UC_ALICE')).toBe(150);

    expect(
      h.engine.handleMessage(
        makeMsg('!setpoints Alice 20', { channelId: 'UC_OWNER', displayName: 'Owner', isOwner: true }),
      ),
    ).toBe(true);
    expect(h.store.getPoints('UC_ALICE')).toBe(20);
  });
  it('credits new channel IDs and rejects ambiguous names and invalid amounts', () => {
    const h = createHarness([]);
    const mod = { channelId: 'UC_MOD', displayName: 'Mod', isModerator: true };
    const newChannel = 'UC' + 'a'.repeat(22);

    expect(h.engine.handleMessage(makeMsg(`!addpoints ${newChannel} 125`))).toBe(false);
    expect(h.store.get(newChannel)).toBeUndefined();
    expect(h.engine.handleMessage(makeMsg(`!addpoints ${newChannel} +125`, mod))).toBe(true);
    expect(h.store.getPoints(newChannel)).toBe(125);

    h.store.setPoints('UC_ALICE', 'Alice Live', 50);
    h.engine.handleMessage(makeMsg('!punktegeben @Alice Live 25', mod));
    expect(h.store.getPoints('UC_ALICE')).toBe(75);

    h.store.setPoints('UC_OTHER', 'Alice Live', 10);
    h.engine.handleMessage(makeMsg('!addpoints Alice Live 200', mod));
    h.engine.handleMessage(makeMsg(`!addpoints ${newChannel} 1000000001`, mod));
    expect(h.store.getPoints('UC_ALICE')).toBe(75);
    expect(h.store.getPoints('UC_OTHER')).toBe(10);
    expect(h.store.getPoints(newChannel)).toBe(125);
  });

  it('handles !give transfers and rejects unknown, self, invalid, or insufficient transfers', () => {
    const h = createHarness([], { currencyName: 'Sterne' });
    h.store.setPoints('UC_ALICE', 'Alice', 120);
    h.store.setPoints('UC_BOB', 'Bob Live', 30);

    // Valid transfer by @name and multi-word name.
    expect(h.engine.handleMessage(makeMsg('!give @Bob Live 45', { channelId: 'UC_ALICE', displayName: 'Alice' }))).toBe(true);
    expect(h.store.getPoints('UC_ALICE')).toBe(75);
    expect(h.store.getPoints('UC_BOB')).toBe(75);
    expect(h.replies.at(-1)?.text).toContain('45 Sterne');
    expect(h.replies.at(-1)?.text).toContain('Bob Live');

    // Unknown recipient (even if formatted like a channel ID) is rejected and not created.
    const missingChannel = 'UC' + 'z'.repeat(22);
    expect(h.engine.handleMessage(makeMsg('!give Niemand 10', { channelId: 'UC_ALICE', displayName: 'Alice' }))).toBe(true);
    expect(h.replies.at(-1)?.text).toContain('nicht in der Datenbank');
    expect(h.engine.handleMessage(makeMsg(`!give ${missingChannel} 10`, { channelId: 'UC_ALICE', displayName: 'Alice' }))).toBe(true);
    expect(h.replies.at(-1)?.text).toContain('nicht in der Datenbank');
    expect(h.store.get(missingChannel)).toBeUndefined();

    // Self transfer rejected.
    expect(h.engine.handleMessage(makeMsg('!give Alice 10', { channelId: 'UC_ALICE', displayName: 'Alice' }))).toBe(true);
    expect(h.replies.at(-1)?.text).toContain('dir selbst');
    expect(h.store.getPoints('UC_ALICE')).toBe(75);

    // Insufficient balance rejected.
    expect(h.engine.handleMessage(makeMsg('!give Bob Live 100', { channelId: 'UC_ALICE', displayName: 'Alice' }))).toBe(true);
    expect(h.replies.at(-1)?.text).toContain('Zu wenig Sterne');
    expect(h.store.getPoints('UC_ALICE')).toBe(75);
    expect(h.store.getPoints('UC_BOB')).toBe(75);

    // Invalid syntax / non-positive amounts rejected.
    expect(h.engine.handleMessage(makeMsg('!give Bob Live 0', { channelId: 'UC_ALICE', displayName: 'Alice' }))).toBe(true);
    expect(h.replies.at(-1)?.text).toContain('Nutzung:');
    expect(h.engine.handleMessage(makeMsg('!give Bob Live -5', { channelId: 'UC_ALICE', displayName: 'Alice' }))).toBe(true);
    expect(h.replies.at(-1)?.text).toContain('Nutzung:');

    // Ambiguous display name rejected cleanly.
    h.store.setPoints('UC_BOB_2', 'Bob Live', 5);
    expect(h.engine.handleMessage(makeMsg('!give Bob Live 10', { channelId: 'UC_ALICE', displayName: 'Alice' }))).toBe(true);
    expect(h.replies.at(-1)?.text).toContain('mehrdeutig');
    expect(h.store.getPoints('UC_ALICE')).toBe(75);
  });

  it('avoids double @@ when YouTube display names already start with @', () => {
    const h = createHarness([0.7]);
    h.store.setPoints('UC_HANDLE', '@MaxHandle', 100);
    h.store.setPoints('UC_TARGET', '@AnnaHandle', 20);

    h.engine.handleMessage(makeMsg('!points', { channelId: 'UC_HANDLE', displayName: '@MaxHandle' }));
    expect(h.replies.at(-1)?.text.startsWith('@MaxHandle ')).toBe(true);
    expect(h.replies.at(-1)?.text).not.toContain('@@');

    h.engine.handleMessage(makeMsg('!gamble 20', { channelId: 'UC_HANDLE', displayName: '@MaxHandle' }));
    expect(h.replies.at(-1)?.text.startsWith('@MaxHandle ')).toBe(true);
    expect(h.replies.at(-1)?.text).not.toContain('@@');

    h.engine.handleMessage(makeMsg('!give AnnaHandle 10', { channelId: 'UC_HANDLE', displayName: '@MaxHandle' }));
    expect(h.replies.at(-1)?.text).toContain('@MaxHandle gibt 10 Coins an @AnnaHandle');
    expect(h.replies.at(-1)?.text).not.toContain('@@');
  });

  it('supports renamed commands and uses the configured name in usage hints', () => {
    const h = createHarness([0.7], {
      commandAliases: { gamble: 'zocken', give: 'schenken', heist: 'raub' },
    });
    h.store.setPoints('UC_ALICE', 'Alice', 200);
    h.store.setPoints('UC_BOB', 'Bob', 50);

    // Old names stop matching once renamed
    expect(h.engine.handleMessage(makeMsg('!gamble 20'))).toBe(false);
    expect(h.engine.handleMessage(makeMsg('!roulette 20'))).toBe(false);
    expect(h.engine.handleMessage(makeMsg('!give Bob 10'))).toBe(false);

    // Renamed commands work and usage hints use the renamed command
    expect(h.engine.handleMessage(makeMsg('!zocken 20'))).toBe(true);
    expect(h.store.getPoints('UC_ALICE')).toBe(220);

    expect(h.engine.handleMessage(makeMsg('!schenken Bob'))).toBe(true);
    expect(h.replies.at(-1)?.text).toContain('Nutzung: !schenken');

    expect(h.engine.handleMessage(makeMsg('!schenken Bob 20'))).toBe(true);
    expect(h.store.getPoints('UC_ALICE')).toBe(200);
    expect(h.store.getPoints('UC_BOB')).toBe(70);

    expect(h.engine.handleMessage(makeMsg('!raub 50'))).toBe(true);
    expect(h.replies.at(-1)?.text).toContain('!raub <Einsatz>');
    h.engine.shutdown();
  });

  it('enforces adminAllowlistEnabled and adminAllowlistChannels for !addpoints and !setpoints', () => {
    const h = createHarness([0.5], {
      adminAllowlistEnabled: true,
      adminAllowlistChannels: ['UC_TRUSTED'],
    });
    h.store.setPoints('UC_ALICE', 'Alice', 50);

    // Unlisted YouTube moderator is blocked when adminAllowlistEnabled is true
    expect(
      h.engine.handleMessage(
        makeMsg('!addpoints Alice 100', { channelId: 'UC_RANDOM_MOD', displayName: 'Mod', isModerator: true }),
      ),
    ).toBe(false);
    expect(h.store.getPoints('UC_ALICE')).toBe(50);

    // Listed admin (even without YouTube mod badge) is allowed
    expect(
      h.engine.handleMessage(
        makeMsg('!addpoints Alice 100', { channelId: 'UC_TRUSTED', displayName: 'TrustedAdmin', isModerator: false }),
      ),
    ).toBe(true);
    expect(h.store.getPoints('UC_ALICE')).toBe(150);

    // Channel owner remains allowed
    expect(
      h.engine.handleMessage(
        makeMsg('!setpoints Alice 75', { channelId: 'UC_OWNER', displayName: 'Owner', isOwner: true }),
      ),
    ).toBe(true);
    expect(h.store.getPoints('UC_ALICE')).toBe(75);
  });
});
