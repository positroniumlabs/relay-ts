import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, StreamerSchema } from '../src/core/config/schema.js';
import { ChatService, type ChatMessage } from '../src/core/overlays/chat-service.js';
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
});
