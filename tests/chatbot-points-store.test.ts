import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { describe, expect, it } from 'vitest';
import { ChatbotPointsStore } from '../src/core/chatbot/points-store.js';
import { isAdminCommandAllowed, isChannelAllowed, isChannelBlacklisted } from '../src/core/chatbot/types.js';

const logger = pino({ level: 'silent' });

describe('ChatbotPointsStore', () => {
  it('persists records with mode 0600, keys by channelId, and coalesces rapid writes without data loss', async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'relay-chatbot-store-')), 'points.json');
    const store = new ChatbotPointsStore(path, logger);

    store.setPoints('UC_A', 'Alice', 100, 1000);
    store.adjustPoints('UC_A', 'AliceRenamed', 50, 2000);
    store.setPoints('UC_B', 'Bob', 25, 3000);
    await store.flush();

    expect(statSync(path).mode & 0o777).toBe(0o600);
    const disk = JSON.parse(readFileSync(path, 'utf8'));
    expect(disk.users).toHaveLength(2);

    const reloaded = new ChatbotPointsStore(path, logger);
    expect(reloaded.get('UC_A')).toMatchObject({
      channel_id: 'UC_A',
      display_name: 'AliceRenamed',
      points: 150,
    });
    expect(reloaded.leaderboard(2).map((u) => u.channel_id)).toEqual(['UC_A', 'UC_B']);
    expect(reloaded.leaderboard(5, 'bob').map((u) => u.channel_id)).toEqual(['UC_B']);
    expect(reloaded.findByIdentifier('@alicerenamed')?.channel_id).toBe('UC_A');
  });

  it('awards interval and optional per-message points with multiplier and tracks game stats', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'relay-chatbot-store-')), 'points.json');
    const store = new ChatbotPointsStore(path, logger);

    const first = store.recordActivity('UC_1', 'Tester', {
      nowMs: 100_000,
      intervalMs: 300_000,
      pointsPerInterval: 10,
      pointsPerMessage: 2,
      messageAwardCooldownMs: 60_000,
      multiplier: 1.5,
    });
    // First message earns both interval (15) and message (3) bonus.
    expect(first).toBe(18);

    // Immediate second message earns 0.
    const second = store.recordActivity('UC_1', 'Tester', {
      nowMs: 120_000,
      intervalMs: 300_000,
      pointsPerInterval: 10,
      pointsPerMessage: 2,
      messageAwardCooldownMs: 60_000,
      multiplier: 1.5,
    });
    expect(second).toBe(0);

    // After message cooldown (60s) but before interval (300s).
    const third = store.recordActivity('UC_1', 'Tester', {
      nowMs: 170_000,
      intervalMs: 300_000,
      pointsPerInterval: 10,
      pointsPerMessage: 2,
      messageAwardCooldownMs: 60_000,
      multiplier: 1.5,
    });
    expect(third).toBe(3);

    const afterWin = store.recordGameResult('UC_1', 'Tester', 10, 10, 180_000);
    expect(afterWin).toMatchObject({ points: 31, games_played: 1, wins: 1, losses: 0, total_wagered: 10 });

    const afterBigLoss = store.recordGameResult('UC_1', 'Tester', 50, -50, 190_000);
    expect(afterBigLoss).toMatchObject({ points: 0, games_played: 2, wins: 1, losses: 1, total_wagered: 60 });
  });

  it('restores a pending reward after a restart without refunding it twice', async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'relay-chatbot-store-')), 'points.json');
    const store = new ChatbotPointsStore(path, logger);
    store.setPoints('UC_A', 'Alice', 100, 1000);
    store.reserveReward([{ channelId: 'UC_A', displayName: 'Alice', amount: 40 }], 'shop', 2000);
    await store.flush();
    expect(store.getPoints('UC_A')).toBe(60);

    const restarted = new ChatbotPointsStore(path, logger);
    expect(restarted.getPoints('UC_A')).toBe(100);
    expect(restarted.pointHistory('UC_A').map(({ delta, reason }) => [delta, reason]))
      .toEqual([[40, 'refund'], [-40, 'shop'], [100, 'setpoints']]);
    await restarted.flush();
    expect(new ChatbotPointsStore(path, logger).getPoints('UC_A')).toBe(100);
  });

  it('handles corrupt JSON gracefully', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'relay-chatbot-store-')), 'points.json');
    writeFileSync(path, '{bad-json');
    const store = new ChatbotPointsStore(path, logger);
    expect(store.size()).toBe(0);
  });

  it('transfers points only to existing users and emits balance change notifications', async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'relay-chatbot-store-')), 'points.json');
    let changes = 0;
    const store = new ChatbotPointsStore(path, logger, {
      onBalanceChange: () => {
        changes += 1;
      },
    });

    store.setPoints('UC_A', 'Alice', 200, 1000);
    store.setPoints('UC_B', 'Bob', 50, 1000);
    expect(changes).toBe(2);

    // Unknown recipient is rejected without creating a record.
    expect(store.transferPoints('UC_A', 'Alice', 'UC_MISSING', 25, 2000)).toEqual({
      ok: false,
      reason: 'not_found',
      balance: 200,
    });
    expect(store.get('UC_MISSING')).toBeUndefined();
    expect(changes).toBe(2);

    // Self transfer and insufficient balance are rejected.
    expect(store.transferPoints('UC_A', 'Alice', 'UC_A', 25, 2000)).toEqual({
      ok: false,
      reason: 'self',
      balance: 200,
    });
    expect(store.transferPoints('UC_A', 'Alice', 'UC_B', 250, 2000)).toEqual({
      ok: false,
      reason: 'insufficient_funds',
      balance: 200,
    });
    expect(changes).toBe(2);

    // Valid transfer updates both balances once and logs history.
    const ok = store.transferPoints('UC_A', 'Alice', 'UC_B', 75, 3000);
    expect(ok.ok).toBe(true);
    expect(store.getPoints('UC_A')).toBe(125);
    expect(store.getPoints('UC_B')).toBe(125);
    expect(changes).toBe(3);
    expect(store.pointHistory('UC_A')[0]).toMatchObject({ delta: -75, balance: 125, reason: 'give_out' });
    expect(store.pointHistory('UC_B')[0]).toMatchObject({ delta: 75, balance: 125, reason: 'give_in' });

    // Ambiguous display names are reported explicitly.
    store.setPoints('UC_C', 'Bob', 10, 4000);
    expect(store.lookupIdentifier('bob').status).toBe('ambiguous');
    expect(store.lookupIdentifier('unknown').status).toBe('not_found');
    expect(store.lookupIdentifier('@alice').status).toBe('found');

    await store.flush();
  });
});

describe('isChannelAllowed', () => {
  it('allows everyone when allowlist is disabled', () => {
    expect(
      isChannelAllowed(
        { allowlistEnabled: false, allowlistChannels: [] },
        { channelId: 'UC_ANY', displayName: 'Anyone' },
      ),
    ).toBe(true);
  });

  it('restricts to matching channel IDs or handles when allowlist is enabled', () => {
    const cfg = { allowlistEnabled: true, allowlistChannels: ['UC_ALLOWED', '@Tester'] };
    expect(isChannelAllowed(cfg, { channelId: 'UC_ALLOWED', displayName: 'Other' })).toBe(true);
    expect(isChannelAllowed(cfg, { channelId: 'uc_allowed', displayName: 'Other' })).toBe(true);
    expect(isChannelAllowed(cfg, { channelId: 'UC_OTHER', displayName: 'tester' })).toBe(true);
    expect(isChannelAllowed(cfg, { channelId: 'UC_BLOCKED', displayName: 'Stranger' })).toBe(false);
    expect(
      isChannelAllowed(
        { allowlistEnabled: true, allowlistChannels: [] },
        { channelId: 'UC_ALLOWED', displayName: 'Tester' },
      ),
    ).toBe(false);
  });

  it('always blocks blacklisted channel IDs or handles even when allowlist is disabled or matched', () => {
    const cfg = {
      allowlistEnabled: false,
      allowlistChannels: ['UC_BOT'],
      blacklistChannels: ['UC_BOT', '@Nightbot'],
    };
    expect(isChannelBlacklisted(cfg, { channelId: 'UC_BOT', displayName: 'Bot' })).toBe(true);
    expect(isChannelBlacklisted(cfg, { channelId: 'UC_OTHER', displayName: 'Nightbot' })).toBe(true);
    expect(isChannelAllowed(cfg, { channelId: 'UC_BOT', displayName: 'Bot' })).toBe(false);
    expect(isChannelAllowed({ ...cfg, allowlistEnabled: true }, { channelId: 'UC_BOT', displayName: 'Bot' })).toBe(false);
    expect(isChannelAllowed(cfg, { channelId: 'UC_OTHER', displayName: 'Nightbot' })).toBe(false);
    expect(isChannelAllowed(cfg, { channelId: 'UC_VIEWER', displayName: 'Viewer' })).toBe(true);
  });
});

describe('isAdminCommandAllowed', () => {
  it('allows owner, moderators, and listed admin channels when admin allowlist restriction is off', () => {
    const cfg = {
      adminAllowlistEnabled: false,
      adminAllowlistChannels: ['UC_COADMIN', '@Helper'],
      blacklistChannels: ['UC_BLOCKED'],
    };
    expect(
      isAdminCommandAllowed(cfg, { channelId: 'UC_OWNER', displayName: 'Owner', isOwner: true, isModerator: false }),
    ).toBe(true);
    expect(
      isAdminCommandAllowed(cfg, { channelId: 'UC_MOD', displayName: 'Mod', isOwner: false, isModerator: true }),
    ).toBe(true);
    expect(
      isAdminCommandAllowed(cfg, { channelId: 'UC_COADMIN', displayName: 'CoAdmin', isOwner: false, isModerator: false }),
    ).toBe(true);
    expect(
      isAdminCommandAllowed(cfg, { channelId: 'UC_OTHER', displayName: 'helper', isOwner: false, isModerator: false }),
    ).toBe(true);
    expect(
      isAdminCommandAllowed(cfg, { channelId: 'UC_USER', displayName: 'User', isOwner: false, isModerator: false }),
    ).toBe(false);
    expect(
      isAdminCommandAllowed(cfg, { channelId: 'UC_BLOCKED', displayName: 'Blocked', isOwner: false, isModerator: true }),
    ).toBe(false);
  });

  it('restricts admin commands to owner and adminAllowlistChannels when enabled (denying unlisted moderators)', () => {
    const cfg = {
      adminAllowlistEnabled: true,
      adminAllowlistChannels: ['UC_TRUSTED_MOD', '@Trusted'],
      blacklistChannels: ['UC_BLOCKED'],
    };
    expect(
      isAdminCommandAllowed(cfg, { channelId: 'UC_OWNER', displayName: 'Owner', isOwner: true, isModerator: false }),
    ).toBe(true);
    expect(
      isAdminCommandAllowed(cfg, { channelId: 'UC_TRUSTED_MOD', displayName: 'Mod1', isOwner: false, isModerator: true }),
    ).toBe(true);
    expect(
      isAdminCommandAllowed(cfg, { channelId: 'UC_OTHER', displayName: 'Trusted', isOwner: false, isModerator: false }),
    ).toBe(true);
    expect(
      isAdminCommandAllowed(cfg, { channelId: 'UC_UNLISTED_MOD', displayName: 'RandomMod', isOwner: false, isModerator: true }),
    ).toBe(false);
    expect(
      isAdminCommandAllowed(cfg, { channelId: 'UC_BLOCKED', displayName: 'Trusted', isOwner: true, isModerator: true }),
    ).toBe(false);
  });
});
