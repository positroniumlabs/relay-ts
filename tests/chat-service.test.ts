import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS, StreamerSchema } from '../src/core/config/schema.js';
import { ChatService, extractMessages, type ChatMessage } from '../src/core/overlays/chat-service.js';
import { readCookieSession } from '../src/core/source/resolver.js';

const logger = pino({ level: 'silent' });
const streamer = StreamerSchema.parse({
  id: 'chat-test',
  name: 'Chat Test',
  tiktok: 'chat_test',
});

describe('ChatService', () => {
  it('keeps the last overlay messages when stopped without clearing', () => {
    const updates: ChatMessage[][] = [];
    const service = new ChatService({
      streamer,
      chat: DEFAULT_SETTINGS.overlays.chat,
      settings: DEFAULT_SETTINGS,
      logger,
      onMessages: (messages) => updates.push(messages),
    });
    service.injectMessage('viewer', 'Hallo');
    expect(updates.at(-1)).toHaveLength(1);

    service.stop(false);
    expect(updates.at(-1)).toHaveLength(1);

    service.stop();
    expect(updates.at(-1)).toEqual([]);
  });

  it('deduplicates identical messages arriving via different IDs or channels', () => {
    const updates: ChatMessage[][] = [];
    const service = new ChatService({
      streamer,
      chat: DEFAULT_SETTINGS.overlays.chat,
      settings: DEFAULT_SETTINGS,
      logger,
      onMessages: (messages) => updates.push(messages),
    });

    service.injectMessage('user1', 'Hallo Welt');
    expect(updates.at(-1)).toHaveLength(1);

    // Incoming duplicate via different ID, nickname vs username, and 15s poll skew
    (service as any).addIncomingMessage({
      id: 'webcast-msg-123',
      username: 'User One',
      displayName: 'user1',
      text: 'Hallo Welt',
      receivedAt: new Date(Date.now() + 15_000),
      timestamp: new Date(Date.now() - 15_000),
    });

    // Should remain 1 because it is deduplicated
    expect(updates.at(-1)).toHaveLength(1);

    // Different message should be added
    const delayMs = (service as any).delayMilliseconds();
    (service as any).addIncomingMessage({
      id: 'webcast-msg-456',
      username: 'user2',
      text: 'Zweite Nachricht',
      receivedAt: new Date(Date.now() - delayMs - 1000),
    });
    expect(updates.at(-1)).toHaveLength(2);

    service.stop();
  });

  it('pumps delayed Webcast messages even without an external chat api_url and parses cookie sessions', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'relay-chat-'));
    try {
      const cookiePath = join(dir, 'cookies.txt');
      writeFileSync(
        cookiePath,
        [
          '# Netscape HTTP Cookie File',
          '#HttpOnly_.tiktok.com\tTRUE\t/\tTRUE\t0\tsessionid\tabc123',
          '.tiktok.com\tTRUE\t/\tTRUE\t0\ttt-target-idc\teuseast2a',
        ].join('\n'),
      );
      expect(readCookieSession(cookiePath)).toEqual({
        sessionId: 'abc123',
        ttTargetIdc: 'euseast2a',
      });

      const updates: ChatMessage[][] = [];
      const settings = structuredClone(DEFAULT_SETTINGS);
      settings.overlays.chat.enabled = true;
      settings.overlays.chat.api_url = '';
      settings.overlays.chat.delay = 1;
      settings.chat.api_url = '';

      const service = new ChatService({
        streamer,
        chat: settings.overlays.chat,
        settings,
        logger,
        cookiesFile: cookiePath,
        onMessages: (messages) => updates.push(messages),
      });
      service.start();
      // Delayed message is held briefly and then released by the 1s pump timer
      (service as any).addIncomingMessage({
        id: 'delayed-1',
        username: 'delayuser',
        text: 'Hallo verzögert',
        receivedAt: new Date(Date.now() - 200),
      });
      expect(updates).toHaveLength(0);

      await new Promise((r) => setTimeout(r, 1150));
      service.stop(false);
      expect(updates.at(-1)?.some((m) => m.id === 'delayed-1')).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('extractMessages parses ISO created_at timestamps cleanly', () => {
    const parsed = extractMessages([
      {
        id: 2852542,
        created_at: '2026-12-12T19:47:59',
        username: 'lachs_army',
        nickname: 'Lachs Leader',
        comment: 'Guten Abend Oli',
      },
    ]);
    expect(parsed).toHaveLength(1);
    expect(parsed[0]).toMatchObject({
      id: '2852542',
      user: 'lachs_army',
      displayName: 'Lachs Leader',
      text: 'Guten Abend Oli',
      timestamp: Date.UTC(2026, 11, 12, 19, 47, 59),
    });
  });

  it('prevents overlapping Chat-API polls and backs off after failures', async () => {
    const settings = structuredClone(DEFAULT_SETTINGS);
    settings.overlays.chat.enabled = true;
    settings.overlays.chat.api_url = 'https://chat.invalid/api/{handle}';
    settings.chat.api_url = 'https://chat.invalid/api/{handle}';

    let rejectFetch!: (err: Error) => void;
    const fetchMock = vi.fn(
      () =>
        new Promise((_, reject) => {
          rejectFetch = reject;
        }),
    );
    vi.stubGlobal('fetch', fetchMock);
    try {
      const service = new ChatService({
        streamer,
        chat: settings.overlays.chat,
        settings,
        logger,
        onMessages: () => {},
      });
      const first = (service as unknown as { poll: () => Promise<void> }).poll();
      const second = (service as unknown as { poll: () => Promise<void> }).poll();
      expect(fetchMock).toHaveBeenCalledTimes(1);

      rejectFetch(new Error('timeout'));
      await Promise.all([first, second]);

      // Subsequent poll during backoff window is skipped
      await (service as unknown as { poll: () => Promise<void> }).poll();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      service.stop();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

it('seeds the overlay with recent history without replaying it to live subscribers', () => {
  const onIncoming = vi.fn();
  const onMessages = vi.fn();
  const service = new ChatService({
    streamer, settings: DEFAULT_SETTINGS, logger, onIncoming, onMessages,
    chat: { ...DEFAULT_SETTINGS.overlays.chat, delay: 12, max_age_seconds: 120 },
  });
  const entry = (id: string, seconds: number) => ({
    id, username: 'viewer', text: id, receivedAt: new Date(),
    timestamp: new Date(Date.now() - seconds * 1000),
  });
  service['addHistory'](entry('old', 130));
  service['addHistory'](entry('recent', 30));
  service['addHistory'](entry('recent', 30));
  service['addHistory'](entry('earlier', 90));
  service['addHistory'](entry('delayed', 2));
  service['publish']();
  expect(onMessages.mock.calls[0]?.[0].map((m: ChatMessage) => m.id)).toEqual(['earlier', 'recent']);
  expect(onIncoming).not.toHaveBeenCalled();
  service['addIncomingMessage'](entry('live', 0));
  expect(onIncoming).toHaveBeenCalledTimes(1);
});
