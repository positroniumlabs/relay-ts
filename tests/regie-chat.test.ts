import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { expect, it, vi } from 'vitest';
import { EventBus } from '../src/core/events.js';
import { RegieChat } from '../src/core/regie-chat.js';
import { ChatBotService } from '../src/core/chatbot/service.js';
import { ChatbotSettingsSchema } from '../src/core/config/schema.js';
import { YouTubeQuotaTracker } from '../src/core/youtube/quota-tracker.js';
import { CHAT_LIMIT } from '../src/shared/regie-chat.js';

it('merges enabled sources in timestamp order, deduplicates and clears disabled history', () => {
  const bus = new EventBus();
  const events = vi.fn();
  bus.observe().subscribe(events);
  const chat = new RegieChat(bus);
  const tt = { id: '1', username: 'Alice', text: 'Hallo', receivedAt: new Date(200) };
  chat.tiktok('a', tt);
  expect(events).not.toHaveBeenCalled();
  chat.configure({ tiktok: true, youtube: true }, 'connected');
  chat.tiktok('a', tt);
  chat.tiktok('a', tt);
  chat.youtube('vid', {
    id: '1', kind: 'text', displayName: 'Bob', channelId: 'private-id', text: 'Hi',
    isModerator: true, isSponsor: false, isOwner: false, publishedAtMs: 100,
  });
  expect(events).toHaveBeenCalledTimes(3);
  expect(chat.snapshot().messages.map(m => m.author)).toEqual(['Bob', 'Alice']);
  expect(chat.snapshot().messages[0]?.badges).toEqual(['Mod']);
  expect(JSON.stringify(chat.snapshot())).not.toContain('private-id');
  chat.configure({ tiktok: true, youtube: false }, 'connected');
  expect(chat.snapshot().messages.map(m => m.author)).toEqual(['Alice']);
  for (let i = 0; i < CHAT_LIMIT; i++) chat.tiktok('b', { ...tt, id: String(i) });
  expect(chat.snapshot().messages).toHaveLength(CHAT_LIMIT);
  expect(chat.snapshot().messages[0]?.source).toBe('b');
});

it('reads without bot side effects and shares one InnerTube loop across cockpit and bot toggles', async () => {
  const settings = ChatbotSettingsSchema.parse({ enabled: false, broadcast_id: 'vid-abc' });
  expect(settings.regie_chat).toEqual({ tiktok: false, youtube: false });
  const chat = new RegieChat(new EventBus());
  const html = `<script>{"INNERTUBE_API_KEY":"API_K","INNERTUBE_CLIENT_VERSION":"2.1"}</script>
    <script>window["ytInitialData"] = {"contents":{"liveChatRenderer":{"continuations":[{"timedContinuationData":{"continuation":"C1","timeoutMs":10}}]}}};</script>`;
  const poll = { continuationContents: { liveChatContinuation: {
    continuations: [{ timedContinuationData: { continuation: 'C2', timeoutMs: 30000 } }],
    actions: [{ addChatItemAction: { item: { liveChatTextMessageRenderer: {
      id: '1', timestampUsec: '1766268001000000', authorExternalChannelId: 'UC_TESTER',
      authorName: { simpleText: 'Tester' }, message: { runs: [{ text: '!points' }] },
    } } } }],
  } } };
  const fetchImpl = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(new Response(html))
    .mockResolvedValueOnce(new Response(JSON.stringify(poll)));
  const service = new ChatBotService({
    regieChat: chat, getSettings: () => settings, logger: pino({ level: 'silent' }),
    quotaTracker: new YouTubeQuotaTracker({ now: Date.now, dailyCreditLimit: () => 0 }),
    pointsPath: join(mkdtempSync(join(tmpdir(), 'regie-chat-')), 'points.json'),
    now: () => 1766268000000, fetchImpl,
  });
  try {
    await service.applySettings();
    expect(fetchImpl).not.toHaveBeenCalled();
    settings.regie_chat.youtube = true;
    await service.applyRegieSettings();
    await vi.waitFor(() => expect(chat.snapshot().messages[0]?.text).toBe('!points'));
    expect(service.store.get('UC_TESTER')).toBeUndefined();
    expect(service.status().commands_handled).toBe(0);
    settings.enabled = true;
    await service.applySettings();
    settings.regie_chat.youtube = false;
    await service.applyRegieSettings();
    expect(chat.snapshot().messages).toEqual([]);
    expect(service.status().reader_state).toBe('connected');
    settings.regie_chat.youtube = true;
    await service.applyRegieSettings();
    await service.stop();
    expect(service.status().reader_state).toBe('stopped');
    expect(chat.snapshot().youtubeState).toBe('connected');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    settings.regie_chat.youtube = false;
    await service.applyRegieSettings();
    expect(chat.snapshot().youtubeState).toBe('stopped');
  } finally {
    await service.shutdown();
  }
});
