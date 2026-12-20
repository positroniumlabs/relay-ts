import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { describe, expect, it, vi } from 'vitest';
import { ChatBotService } from '../src/core/chatbot/service.js';
import type { ChatbotToastInput } from '../src/core/chatbot/types.js';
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
});
