import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { describe, expect, it, vi } from 'vitest';
import { ChatBotService } from '../src/core/chatbot/service.js';
import type { ChatbotLeaderboardEntry, ChatbotToastInput } from '../src/core/chatbot/types.js';
import { ChatbotSettingsSchema, type ChatbotSettings } from '../src/core/config/schema.js';
import { YouTubeQuotaTracker } from '../src/core/youtube/quota-tracker.js';

const logger = pino({ level: 'silent' });

function makeSettings(overrides: Partial<ChatbotSettings> = {}): ChatbotSettings {
  return ChatbotSettingsSchema.parse({
    enabled: true,
    output_mode: 'overlay',
    allowlist_enabled: true,
    allowlist_channels: ['UC_TESTER'],
    currency_name: 'Coins',
    user_cooldown_seconds: 0,
    ...overrides,
  });
}

describe('ChatBotService', () => {
  it('defaults to overlay mode (0 YouTube API units) and enforces the test allowlist', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'relay-chatbot-svc-'));
    const toasts: ChatbotToastInput[] = [];
    const resolveTarget = vi.fn(async () => ({ accessToken: 'tok', liveChatId: 'lc-1' }));
    const quota = new YouTubeQuotaTracker({ now: () => 1_766_268_000_000, dailyCreditLimit: () => 0 });

    const settings = makeSettings();
    const svc = new ChatBotService({
      pointsPath: join(dir, 'points.json'),
      logger,
      quotaTracker: quota,
      getSettings: () => settings,
      resolveLiveChatTarget: resolveTarget,
      emitOverlayToast: (toast) => toasts.push(toast),
      now: () => 1_766_268_000_000,
    });

    // Trigger test toast and simulate messages directly via handler.
    svc.testToast('Hello Overlay');
    expect(toasts).toHaveLength(1);
    expect(resolveTarget).not.toHaveBeenCalled();
    expect(quota.status().used_today).toBe(0);

    // Feed bootstrap + one allowed and one disallowed message via InnerTube mock.
    const bootstrapHtml = `
      <script>{"INNERTUBE_API_KEY":"API_K","INNERTUBE_CLIENT_VERSION":"2.1"}</script>
      <script>window["ytInitialData"] = {"contents":{"liveChatRenderer":{"continuations":[{"timedContinuationData":{"continuation":"C1","timeoutMs":10}}]}}};</script>
    `;
    const poll = {
      continuationContents: {
        liveChatContinuation: {
          continuations: [],
          actions: [
            {
              addChatItemAction: {
                item: {
                  liveChatTextMessageRenderer: {
                    id: 'm-blocked',
                    timestampUsec: String(1_766_268_001_000 * 1000),
                    authorExternalChannelId: 'UC_STRANGER',
                    authorName: { simpleText: 'Stranger' },
                    message: { runs: [{ text: '!points' }] },
                  },
                },
              },
            },
            {
              addChatItemAction: {
                item: {
                  liveChatTextMessageRenderer: {
                    id: 'm-ok',
                    timestampUsec: String(1_766_268_002_000 * 1000),
                    authorExternalChannelId: 'UC_TESTER',
                    authorName: { simpleText: 'Tester' },
                    message: { runs: [{ text: '!points' }] },
                  },
                },
              },
            },
          ],
        },
      },
    };

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(bootstrapHtml, { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(poll), { status: 200 }));

    const svcWithReader = new ChatBotService({
      pointsPath: join(dir, 'points-2.json'),
      logger,
      quotaTracker: quota,
      getSettings: () => settings,
      resolveLiveChatTarget: resolveTarget,
      emitOverlayToast: (toast) => toasts.push(toast),
      now: () => 1_766_268_000_000,
      fetchImpl: fetchMock,
    });

    await svcWithReader.start('vid-abc');
    await vi.waitFor(() => {
      expect(svcWithReader.status().reader_state).toBe('ended');
    });
    await svcWithReader.shutdown();

    expect(svcWithReader.status().commands_handled).toBe(1);
    expect(svcWithReader.store.get('UC_STRANGER')).toBeUndefined();
    expect(svcWithReader.store.get('UC_TESTER')?.points).toBe(100);
    expect(resolveTarget).not.toHaveBeenCalled();
    expect(quota.status().used_today).toBe(0);
    expect(toasts.at(-1)?.text).toContain('Du hast 100 Coins');
  });

  it('routes a mixed chat poll once and publishes only the final ranking after sound reservations', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'relay-chatbot-burst-'));
    const settings = ChatbotSettingsSchema.parse({
      enabled: true, output_mode: 'overlay', allowlist_enabled: false, command_aliases: { einloesen: 'kauf' },
      community: { shop: [
        { kind: 'sound', name: 'Applaus', target_id: 'a', price: 30 },
        { kind: 'sound', name: 'Horn', target_id: 'b', price: 20 },
      ] },
    });
    const actions = ['Hallo!', '!kauf Applaus', '!KAUF Horn'].map((text, index) => ({
      addChatItemAction: { item: { liveChatTextMessageRenderer: {
        id: String(index), timestampUsec: String(1_766_268_001_000 * 1000),
        authorExternalChannelId: 'UC_' + index, authorName: { simpleText: 'Viewer' + index },
        message: { runs: [{ text }] },
      } } },
    }));
    const snapshots: ChatbotLeaderboardEntry[][] = [];
    const toasts: ChatbotToastInput[] = [];
    const service = new ChatBotService({
      logger, pointsPath: join(dir, 'points.json'), getSettings: () => settings,
      quotaTracker: new YouTubeQuotaTracker({ now: Date.now, dailyCreditLimit: () => 0 }),
      now: () => 1_766_268_000_000,
      emitLeaderboard: entries => snapshots.push(entries),
      emitOverlayToast: toast => toasts.push(toast),
      runCommunityReward: async (reward, _signal, accepted) => { accepted?.(reward.target_id === 'a' ? 0 : 1); },
      fetchImpl: async (_url, init) => init?.method === 'POST'
        ? Response.json({ continuationContents: { liveChatContinuation: { continuations: [], actions } } })
        : new Response(`
          <script>{"INNERTUBE_API_KEY":"API_K","INNERTUBE_CLIENT_VERSION":"2.1"}</script>
          <script>window["ytInitialData"] = {"contents":{"liveChatRenderer":{"continuations":[{"timedContinuationData":{"continuation":"C1"}}]}}};</script>
        `),
    });
    try {
      await service.start('mixed');
      await vi.waitFor(() => expect(service.status().reader_state).toBe('ended'));
      expect(service.status()).toMatchObject({ messages_read: 3, commands_handled: 2 });
      expect(snapshots.map(top => top.map(user => user.points))).toEqual([[100, 80, 70]]);
      expect(toasts.map(t => t.priority)).toEqual(['reward', 'reward']);
      expect(toasts[1]?.text).toContain('Platz 2');
    } finally {
      await service.shutdown();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('emits dynamic top-10 leaderboard snapshots when balances change and deduplicates unchanged tops', () => {
    const dir = mkdtempSync(join(tmpdir(), 'relay-chatbot-lb-'));
    const quota = new YouTubeQuotaTracker({ now: () => 1_766_268_000_000, dailyCreditLimit: () => 0 });
    const settings = makeSettings({ allowlist_enabled: false });
    const snapshots: ChatbotLeaderboardEntry[][] = [];

    const svc = new ChatBotService({
      pointsPath: join(dir, 'points.json'),
      logger,
      quotaTracker: quota,
      getSettings: () => settings,
      emitLeaderboard: (entries) => snapshots.push(entries),
      now: () => 1_766_268_000_000,
    });

    svc.publishLeaderboard(true);
    expect(snapshots).toHaveLength(1);
    expect(snapshots[0]).toEqual([]);

    // Populate 11 users; #11 changing below #10 does not re-emit top 10.
    for (let i = 1; i <= 11; i += 1) {
      svc.setUserPoints(`UC_U${i}`, `User${i}`, (12 - i) * 100);
    }
    const countAfterSetup = snapshots.length;
    expect(snapshots.at(-1)).toHaveLength(10);
    expect(snapshots.at(-1)?.[0]).toMatchObject({ display_name: 'User1', points: 1100 });

    svc.adjustUserPoints('UC_U11', 'User11', 10);
    expect(snapshots).toHaveLength(countAfterSetup);

    // !give updates leaderboard immediately when top-10 order/scores change.
    svc.games.handleMessage({
      id: 'give-1',
      kind: 'text',
      channelId: 'UC_U2',
      displayName: 'User2',
      text: '!give User3 200',
      isOwner: false,
      isModerator: false,
      isSponsor: false,
      publishedAtMs: 1_766_268_001_000,
    });
    expect(snapshots.length).toBe(countAfterSetup + 1);
    expect(snapshots.at(-1)?.[0]).toMatchObject({ display_name: 'User1', points: 1100 });
    expect(snapshots.at(-1)?.[1]).toMatchObject({ display_name: 'User3', points: 1100 });

    settings.leaderboard_blacklist = ['@uSeR1', 'UC_U3'];
    svc.publishLeaderboard();
    expect(svc.leaderboard(1)[0]?.display_name).toBe('User2');
    expect(svc.leaderboard(10, 'User3')).toEqual([]);
    expect(snapshots.at(-1)?.map((user) => user.channel_id)).not.toContain('UC_U1');
    expect(snapshots.at(-1)?.map((user) => user.channel_id)).not.toContain('UC_U3');
    expect(svc.store.get('UC_U1')?.points).toBe(1100);
  });

  it('ignores echoed Nightbot replies in InnerTube even when author is not channel owner', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'relay-chatbot-nb-echo-'));
    const quota = new YouTubeQuotaTracker({ now: () => 1_766_268_000_000, dailyCreditLimit: () => 0 });
    const settings = makeSettings({
      output_mode: 'chat',
      chat_provider: 'nightbot',
      allowlist_enabled: false,
    });

    const svc = new ChatBotService({
      pointsPath: join(dir, 'points.json'),
      logger,
      quotaTracker: quota,
      getSettings: () => settings,
      now: () => 1_766_268_000_000,
    });

    const bootstrapHtml = `
      <script>{"INNERTUBE_API_KEY":"API_K","INNERTUBE_CLIENT_VERSION":"2.1"}</script>
      <script>window["ytInitialData"] = {"contents":{"liveChatRenderer":{"continuations":[{"timedContinuationData":{"continuation":"C1","timeoutMs":10}}]}}};</script>
    `;
    const poll = {
      continuationContents: {
        liveChatContinuation: {
          continuations: [],
          actions: [
            {
              addChatItemAction: {
                item: {
                  liveChatTextMessageRenderer: {
                    id: 'm-user',
                    timestampUsec: String(1_766_268_001_000 * 1000),
                    authorExternalChannelId: 'UC_USER1',
                    authorName: { simpleText: 'Alice' },
                    message: { runs: [{ text: '!points' }] },
                  },
                },
              },
            },
            {
              addChatItemAction: {
                item: {
                  liveChatTextMessageRenderer: {
                    id: 'm-nightbot-echo',
                    timestampUsec: String(1_766_268_002_000 * 1000),
                    authorExternalChannelId: 'UC_NIGHTBOT',
                    authorName: { simpleText: 'Nightbot' },
                    message: { runs: [{ text: '@Alice Du hast 100 Coins.' }] },
                  },
                },
              },
            },
          ],
        },
      },
    };

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(bootstrapHtml, { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(poll), { status: 200 }));

    const svcWithReader = new ChatBotService({
      pointsPath: join(dir, 'points-2.json'),
      nightbotAuthPath: join(dir, 'nightbot-auth.json'),
      logger,
      quotaTracker: quota,
      getSettings: () => settings,
      now: () => 1_766_268_000_000,
      fetchImpl: fetchMock,
    });
    await svcWithReader.start('vid-nb');
    await vi.waitFor(() => {
      expect(svcWithReader.status().reader_state).toBe('ended');
    });
    await svcWithReader.shutdown();
    await svc.shutdown();

    expect(svcWithReader.status().messages_read).toBe(1);
    expect(svcWithReader.store.get('UC_NIGHTBOT')).toBeUndefined();
  });

  it('ignores blacklisted bot accounts for points, commands, and overlay top-10 leaderboard', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'relay-chatbot-blacklist-'));
    const quota = new YouTubeQuotaTracker({ now: () => 1_766_268_000_000, dailyCreditLimit: () => 0 });
    const settings = makeSettings({
      allowlist_enabled: false,
      blacklist_channels: ['UC_BOT', 'MyBot'],
      points_per_interval: 10,
      points_per_message: 5,
    });
    const toasts: ChatbotToastInput[] = [];
    const snapshots: ChatbotLeaderboardEntry[][] = [];

    const bootstrapHtml = `
      <script>{"INNERTUBE_API_KEY":"API_K","INNERTUBE_CLIENT_VERSION":"2.1"}</script>
      <script>window["ytInitialData"] = {"contents":{"liveChatRenderer":{"continuations":[{"timedContinuationData":{"continuation":"C1","timeoutMs":10}}]}}};</script>
    `;
    const poll = {
      continuationContents: {
        liveChatContinuation: {
          continuations: [],
          actions: [
            {
              addChatItemAction: {
                item: {
                  liveChatTextMessageRenderer: {
                    id: 'm-bot-id',
                    timestampUsec: String(1_766_268_001_000 * 1000),
                    authorExternalChannelId: 'UC_BOT',
                    authorName: { simpleText: 'RelayBot' },
                    message: { runs: [{ text: '!points' }] },
                  },
                },
              },
            },
            {
              addChatItemAction: {
                item: {
                  liveChatTextMessageRenderer: {
                    id: 'm-bot-name',
                    timestampUsec: String(1_766_268_002_000 * 1000),
                    authorExternalChannelId: 'UC_ANY',
                    authorName: { simpleText: 'MyBot' },
                    message: { runs: [{ text: '!points' }] },
                  },
                },
              },
            },
            {
              addChatItemAction: {
                item: {
                  liveChatTextMessageRenderer: {
                    id: 'm-viewer',
                    timestampUsec: String(1_766_268_003_000 * 1000),
                    authorExternalChannelId: 'UC_VIEWER',
                    authorName: { simpleText: 'Viewer1' },
                    message: { runs: [{ text: '!points' }] },
                  },
                },
              },
            },
          ],
        },
      },
    };
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(bootstrapHtml, { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(poll), { status: 200 }));

    const svc = new ChatBotService({
      pointsPath: join(dir, 'points.json'),
      logger,
      quotaTracker: quota,
      getSettings: () => settings,
      emitOverlayToast: (t) => toasts.push(t),
      emitLeaderboard: (entries) => snapshots.push(entries),
      now: () => 1_766_268_000_000,
      fetchImpl: fetchMock,
    });
    // Pre-existing points for a blacklisted bot should also stay hidden from overlay top-10.
    svc.setUserPoints('UC_BOT', 'RelayBot', 9999);

    await svc.start('vid-bl');
    await vi.waitFor(() => {
      expect(svc.status().reader_state).toBe('ended');
    });
    await svc.shutdown();

    expect(svc.store.get('UC_BOT')?.points).toBe(9999);
    expect(svc.store.get('UC_ANY')).toBeUndefined();
    expect(svc.store.get('UC_VIEWER')?.points).toBe(15);
    expect(svc.status().commands_handled).toBe(1);
    expect(svc.status().messages_read).toBe(1);
    expect(snapshots.at(-1)?.map((u) => u.channel_id)).toEqual(['UC_VIEWER']);
    expect(toasts).toHaveLength(1);
  });

  it('overflows info/game replies to the overlay when chat queue reaches threshold while keeping heist/mod in chat', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'relay-chatbot-overflow-'));
    const quota = new YouTubeQuotaTracker({ now: () => 1_766_268_000_000, dailyCreditLimit: () => 0 });
    const toasts: ChatbotToastInput[] = [];
    const settings = makeSettings({
      output_mode: 'chat',
      chat_provider: 'nightbot',
      allowlist_enabled: false,
      chat_queue_overflow_threshold: 2,
      global_cooldown_seconds: 5,
    });

    const svc = new ChatBotService({
      pointsPath: join(dir, 'points.json'),
      nightbotAuthPath: join(dir, 'nightbot-auth.json'),
      logger,
      quotaTracker: quota,
      getSettings: () => settings,
      emitOverlayToast: (t) => toasts.push(t),
      now: () => 1_766_268_000_000,
    });

    // Inject active video ID via reader start with no-op fetch
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 500 }));
    const svcWithFetch = new ChatBotService({
      pointsPath: join(dir, 'points-2.json'),
      nightbotAuthPath: join(dir, 'nightbot-auth.json'),
      logger,
      quotaTracker: quota,
      getSettings: () => settings,
      emitOverlayToast: (t) => toasts.push(t),
      now: () => 1_766_268_000_000,
      fetchImpl: fetchMock,
    });
    await svcWithFetch.start('vid-overflow');

    svcWithFetch.store.setPoints('UC_1', 'U1', 100);
    svcWithFetch.store.setPoints('UC_2', 'U2', 100);
    svcWithFetch.store.setPoints('UC_3', 'U3', 100);

    // First 2 info replies enter the chat queue
    svcWithFetch.games.handleMessage({
      id: 'q1', kind: 'text', channelId: 'UC_1', displayName: 'U1', text: '!points',
      isOwner: false, isModerator: false, isSponsor: false, publishedAtMs: 1_766_268_001_000,
    });
    svcWithFetch.games.handleMessage({
      id: 'q2', kind: 'text', channelId: 'UC_2', displayName: 'U2', text: '!points',
      isOwner: false, isModerator: false, isSponsor: false, publishedAtMs: 1_766_268_002_000,
    });
    expect(svcWithFetch.sender.queueDepth()).toBe(2);
    expect(toasts).toHaveLength(0);

    // 3rd info reply overflows to overlay with forceOverlay=true
    svcWithFetch.games.handleMessage({
      id: 'q3', kind: 'text', channelId: 'UC_3', displayName: 'U3', text: '!points',
      isOwner: false, isModerator: false, isSponsor: false, publishedAtMs: 1_766_268_003_000,
    });
    expect(svcWithFetch.sender.queueDepth()).toBe(2);
    expect(svcWithFetch.status().overflowed_to_overlay).toBe(1);
    expect(toasts).toHaveLength(1);
    expect(toasts[0]).toMatchObject({ forceOverlay: true, command: 'points' });

    // Mod command is NOT deferred to overlay even when queue is at threshold
    svcWithFetch.games.handleMessage({
      id: 'q4', kind: 'text', channelId: 'UC_MOD', displayName: 'Mod', text: '!addpoints U1 10',
      isOwner: false, isModerator: true, isSponsor: false, publishedAtMs: 1_766_268_004_000,
    });
    expect(svcWithFetch.sender.queueDepth()).toBe(3);
    expect(svcWithFetch.status().overflowed_to_overlay).toBe(1);

    await svcWithFetch.shutdown();
    await svc.shutdown();
  });
});
