import pino from 'pino';
import { describe, expect, it, vi } from 'vitest';
import { ChatBotSender, truncateChatMessage } from '../src/core/chatbot/sender.js';
import { NightbotApiError } from '../src/core/chatbot/nightbot.js';
import { DEFAULT_CHATBOT_CONFIG, type ChatbotConfig } from '../src/core/chatbot/types.js';
import { YouTubeApiError } from '../src/core/youtube/client.js';
import { YouTubeQuotaTracker } from '../src/core/youtube/quota-tracker.js';

const logger = pino({ level: 'silent' });

describe('truncateChatMessage', () => {
  it('truncates by Unicode codepoints without splitting emoji surrogate pairs', () => {
    const text = '💎'.repeat(210);
    const out = truncateChatMessage(text, 200);
    expect(Array.from(out).length).toBe(200);
    expect(out.endsWith('…')).toBe(true);
  });
});

describe('ChatBotSender', () => {
  it('groups queued Nightbot long bet receipts and sends the result first', async () => {
    const send = vi.fn(async () => {});
    const sender = new ChatBotSender({
      logger,
      quotaTracker: new YouTubeQuotaTracker({ now: Date.now, dailyCreditLimit: () => 0 }),
      getConfig: () => ({ ...DEFAULT_CHATBOT_CONFIG, chatProvider: 'nightbot', dryRun: false }),
      getTarget: async () => null,
      sendNightbotMessage: send,
    });
    for (const text of ['Anna #1', 'Tom #2']) {
      sender.enqueue({ text, priority: 'game', command: 'longbet_join', triggeredBy: text });
    }
    sender.enqueue({ text: 'Ergebnis', priority: 'mod', command: 'wettadmin', triggeredBy: 'Regie' });
    await sender.flush();
    expect(send.mock.calls.map(args => (args as unknown[])[0])).toEqual(['Ergebnis', 'Anna #1 · Tom #2']);
  });

  it('prioritizes receipts, discards refunded ones on retry and respects Nightbot backoff', async () => {
    vi.useFakeTimers();
    const sent: string[] = [];
    let refunded = false;
    const sender = new ChatBotSender({
      logger,
      quotaTracker: new YouTubeQuotaTracker({ now: Date.now, dailyCreditLimit: () => 0 }),
      getConfig: () => ({ ...DEFAULT_CHATBOT_CONFIG, chatProvider: 'nightbot', dryRun: false }),
      getTarget: async () => null,
      sendNightbotMessage: async (text) => {
        sent.push(text);
        if (sent.length === 1) throw new NightbotApiError(429, 'Busy', 7000, 'nightbot_rate_limited');
      },
    });
    try {
      sender.enqueue({ text: 'Slots', command: 'slots', priority: 'game', triggeredBy: 'Cara' });
      for (const name of ['Alice', 'Bob']) {
        sender.enqueue({ text: name, command: 'shop_redeem', priority: 'reward', triggeredBy: name,
          isCurrent: () => name !== 'Bob' || !refunded });
      }
      await vi.advanceTimersByTimeAsync(0);
      expect(sent).toEqual(['Alice · Bob']);
      refunded = true;
      expect(sender.queueDepth()).toBe(2);
      await vi.advanceTimersByTimeAsync(6999);
      expect(sent).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(sent.at(-1)).toBe('Alice');
      await vi.advanceTimersByTimeAsync(5000);
      expect(sent.at(-1)).toBe('Slots');
    } finally {
      sender.stop();
      vi.useRealTimers();
    }
  });

  it('logs replies in dry_run mode without consuming quota or calling API', async () => {
    const nowMs = Date.UTC(2026, 11, 20, 12, 0, 0);
    const tracker = new YouTubeQuotaTracker({ now: () => nowMs, dailyCreditLimit: () => 0 });
    const insertMock = vi.fn();

    const sender = new ChatBotSender({
      logger,
      quotaTracker: tracker,
      getConfig: () => ({ ...DEFAULT_CHATBOT_CONFIG, dryRun: true, dailyQuotaBudget: 40 }),
      getTarget: async () => ({ accessToken: 'tok', liveChatId: 'chat-1' }),
      insertMessageImpl: insertMock,
      now: () => nowMs,
    });

    sender.enqueue({ text: 'Hallo Test', priority: 'game', command: 'gamble', triggeredBy: 'Alice' });
    await sender.flush();

    expect(insertMock).not.toHaveBeenCalled();
    expect(tracker.status().used_today).toBe(0);
    expect(sender.getStats().dry_run_count).toBe(1);
    expect(sender.getLogs(1)[0]?.direction).toBe('dry_run');
  });

  it('sends highest priority first, tracks sent message IDs, and enforces daily_quota_budget', async () => {
    const nowMs = Date.UTC(2026, 11, 20, 12, 0, 0);
    const tracker = new YouTubeQuotaTracker({ now: () => nowMs, dailyCreditLimit: () => 0 });
    const sent: string[] = [];
    const seenIds: string[] = [];

    const insertMock = vi.fn(async (_t: string, _c: string, text: string) => {
      sent.push(text);
      return { id: `yt-msg-${sent.length}`, publishedAt: null };
    });

    const config: ChatbotConfig = {
      ...DEFAULT_CHATBOT_CONFIG,
      dryRun: false,
      globalCooldownSeconds: 0,
      dailyQuotaBudget: 40, // allows exactly 2 messages (2 x 20 units)
    };

    const sender = new ChatBotSender({
      logger,
      quotaTracker: tracker,
      getConfig: () => config,
      getTarget: async () => ({ accessToken: 'tok', liveChatId: 'chat-1' }),
      insertMessageImpl: insertMock,
      onSentMessageId: (id) => seenIds.push(id),
      now: () => nowMs,
    });

    sender.enqueue({ text: 'low-info', priority: 'info', command: 'points', triggeredBy: 'A' });
    sender.enqueue({ text: 'mid-game', priority: 'game', command: 'slots', triggeredBy: 'B' });
    sender.enqueue({ text: 'top-heist', priority: 'heist_result', command: 'heist_result', triggeredBy: 'heist' });
    await sender.flush();

    expect(sent).toEqual(['top-heist', 'mid-game']);
    expect(seenIds).toEqual(['yt-msg-1', 'yt-msg-2']);
    expect(sender.wasSentByBot('yt-msg-1')).toBe(true);
    expect(tracker.status().used_today).toBe(40);
    expect(sender.getStats()).toMatchObject({
      sent_today: 2,
      quota_used_today: 40,
      dropped_budget: 1,
    });
  });

  it('halts sends after YouTube returns quota_exceeded', async () => {
    const nowMs = Date.UTC(2026, 11, 20, 12, 0, 0);
    const tracker = new YouTubeQuotaTracker({ now: () => nowMs, dailyCreditLimit: () => 0 });
    const insertMock = vi.fn(async () => {
      throw new YouTubeApiError('Limit erreicht', 'quota_exceeded', 429);
    });

    const sender = new ChatBotSender({
      logger,
      quotaTracker: tracker,
      getConfig: () => ({ ...DEFAULT_CHATBOT_CONFIG, dryRun: false, globalCooldownSeconds: 0, dailyQuotaBudget: 6000 }),
      getTarget: async () => ({ accessToken: 'tok', liveChatId: 'chat-1' }),
      insertMessageImpl: insertMock,
      now: () => nowMs,
    });

    sender.enqueue({ text: 'msg-1', priority: 'game', command: 'gamble', triggeredBy: 'A' });
    sender.enqueue({ text: 'msg-2', priority: 'game', command: 'gamble', triggeredBy: 'B' });
    await sender.flush();

    expect(insertMock).toHaveBeenCalledTimes(1);
    expect(tracker.status().exhausted).toBe(true);
    expect(sender.getStats().dropped_budget).toBe(1);
  });

  it('dispatches a full shop page via Nightbot with 0 YouTube quota units and retries once on 429', async () => {
    const nowMs = Date.UTC(2026, 11, 20, 12, 0, 0);
    const tracker = new YouTubeQuotaTracker({ now: () => nowMs, dailyCreditLimit: () => 0 });
    const insertMock = vi.fn();
    const sent: Array<{ text: string; chatId?: string }> = [];
    let attempt = 0;

    const sendNightbot = vi.fn(async (text: string, chatId?: string) => {
      attempt += 1;
      if (attempt === 1) {
        throw new NightbotApiError(429, 'Rate limit', 5000, 'nightbot_rate_limited');
      }
      sent.push({ text, chatId });
    });

    const sender = new ChatBotSender({
      logger,
      quotaTracker: tracker,
      getConfig: () => ({
        ...DEFAULT_CHATBOT_CONFIG,
        chatProvider: 'nightbot',
        nightbot: { ...DEFAULT_CHATBOT_CONFIG.nightbot, chatId: 'yt-room-9' },
        dryRun: false,
        globalCooldownSeconds: 0,
        dailyQuotaBudget: 0,
      }),
      getTarget: async () => null,
      insertMessageImpl: insertMock,
      sendNightbotMessage: sendNightbot,
      now: () => nowMs,
    });

    const shopPage = 'Shop: ' + 'Soundeffekt (100), '.repeat(15).trimEnd() + ' (1/3) · !shop 2';
    sender.enqueue({ text: shopPage, priority: 'game', command: 'shop', triggeredBy: 'Alice' });
    await sender.flush();

    expect(insertMock).not.toHaveBeenCalled();
    expect(sendNightbot).toHaveBeenCalledTimes(2);
    expect(sent).toEqual([{ text: shopPage, chatId: 'yt-room-9' }]);
    expect(tracker.status().used_today).toBe(0);
    expect(sender.getStats()).toMatchObject({ sent_today: 1, quota_used_today: 0 });
  });

  it.each(['heist_join', 'raid_join'])('bundles current Nightbot %s and skips stale ones without delaying results', async (command) => {
    const sent: string[] = [];
    const sender = new ChatBotSender({
      logger,
      quotaTracker: new YouTubeQuotaTracker({ now: Date.now, dailyCreditLimit: () => 0 }),
      getConfig: () => ({ ...DEFAULT_CHATBOT_CONFIG, chatProvider: 'nightbot' }),
      getTarget: async () => null,
      sendNightbotMessage: async (text) => { sent.push(text); },
    });
    for (const name of ['Old', 'Alice', 'Bob']) {
      sender.enqueue({ command, priority: 'game', triggeredBy: name,
        text: '@' + name, isCurrent: () => name !== 'Old' });
    }
    sender.enqueue({ command: 'heist_result', priority: 'heist_result', triggeredBy: 'heist', text: 'Result' });
    await sender.flush();
    expect(sent).toEqual(['Result', '@Alice · @Bob']);
  });

  it('coalesces consecutive info messages up to 200 chars in Nightbot mode', async () => {
    const nowMs = Date.UTC(2026, 11, 20, 12, 0, 0);
    const tracker = new YouTubeQuotaTracker({ now: () => nowMs, dailyCreditLimit: () => 0 });
    const sent: string[] = [];
    const seenBeforeSend: string[] = [];

    const sender = new ChatBotSender({
      logger,
      quotaTracker: tracker,
      getConfig: () => ({
        ...DEFAULT_CHATBOT_CONFIG,
        chatProvider: 'nightbot',
        dryRun: false,
        globalCooldownSeconds: 0,
      }),
      getTarget: async () => null,
      onBeforeSend: (text) => seenBeforeSend.push(text),
      sendNightbotMessage: async (text) => {
        sent.push(text);
      },
      now: () => nowMs,
    });

    sender.enqueue({ text: '@Alice Du hast 100 Coins.', priority: 'info', command: 'points', triggeredBy: 'Alice' });
    sender.enqueue({ text: '@Bob Du hast 50 Coins.', priority: 'info', command: 'points', triggeredBy: 'Bob' });
    sender.enqueue({ text: '@Cara [🎲 70] Gewonnen!', priority: 'game', command: 'gamble', triggeredBy: 'Cara' });
    await sender.flush();

    expect(sent).toEqual([
      '@Cara [🎲 70] Gewonnen!',
      '@Alice Du hast 100 Coins. · @Bob Du hast 50 Coins.',
    ]);
    expect(seenBeforeSend).toEqual(sent);
    expect(sender.getLogs(1)[0]?.reason).toBe('bundled:2');
  });
});
