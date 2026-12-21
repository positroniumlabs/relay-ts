import { mkdtempSync } from 'node:fs';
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
    expect(svcWithReader.store.get('UC_TESTER')?.points).toBe(10);
    expect(resolveTarget).not.toHaveBeenCalled();
    expect(quota.status().used_today).toBe(0);
    expect(toasts.at(-1)?.text).toContain('Du hast 10 Coins');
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
                    message: { runs: [{ text: '@Alice Du hast 10 Coins.' }] },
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
});
