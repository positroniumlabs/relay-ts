import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EventBus, type StatusSnapshot } from '../src/core/events.js';
import { TelegramAuthStore } from '../src/core/telegram/auth-store.js';
import { TelegramBot, type TelegramControl } from '../src/core/telegram/bot.js';
import { TelegramNotifyStore } from '../src/core/telegram/notify-store.js';
import { TelegramBotStateStore } from '../src/core/telegram/state.js';
import { TELEGRAM_TOPICS } from '../src/core/telegram/topics.js';

const logger = pino({ level: 'silent' });
const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'relay-tg-topics-'));
  tempDirs.push(dir);
  return dir;
}

function makeStatus(overrides: Partial<StatusSnapshot> = {}): StatusSnapshot {
  return {
    state: 'live',
    active_streamer_id: 'alpha',
    active_streamer_name: 'Alpha',
    active_playlist: null,
    active_scene_id: null,
    active_scene_name: null,
    manual_screen: null,
    started_at: '2026-12-17T10:00:00Z',
    uptime_seconds: 120,
    source: {
      online: true,
      resolving: false,
      connected: true,
      pid: 1,
      last_data_at: '2026-12-17T10:00:00Z',
      bitrate_kbps: 3000,
      reconnects: 0,
    },
    relay: {
      ingest_clients: 1,
      output_connected: true,
      buffer_seconds: 10,
      excess_seconds: 0,
      catching_up: false,
      pacing_multiplier: 1,
      buffered_bytes: 0,
      dropped_bytes: 0,
      delay_seconds: 20,
      pacing_kbps: 3000,
      total_bytes: 0,
    },
    sink: {
      running: true,
      pid: 2,
      bitrate_kbps: 3000,
      target_bitrate_kbps: 3000,
      fps: 30,
      dropped_frames: 0,
      speed: '1.0x',
      last_progress_at: '2026-12-17T10:00:00Z',
      restarts: 0,
      dts_errors: 0,
      silence_active: false,
      silence_since: null,
      last_error: null,
    },
    watchdog: {
      stall_timeout: 30,
      stall_count: 0,
      last_stall_at: null,
      last_error: null,
      reconnecting: false,
    },
    auto_refresh: { enabled: true, interval_minutes: 20, next_refresh_in_seconds: 600, last_refresh_at: null, count: 0 },
    chat: { enabled: true, engine: 'canvas', messages: 0, last_message_at: null, api_configured: false, canvas_active: true, viewers: 10 },
    media: null,
    version: '0.68.2',
    ...overrides,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('Telegram Private-Chat Topics', () => {
  it('auto-creates private topics on identity load, pins status card, and routes notifications per category', async () => {
    const dir = createTempDir();
    const stateFile = join(dir, 'telegram-state.json');
    const calls: Array<{ method: string; body: Record<string, unknown> }> = [];
    let threadSeq = 100;
    let msgSeq = 500;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        const method = url.split('/').pop() ?? '';
        if (method === 'getUpdates') {
          await new Promise<void>((resolve) => {
            if (init?.signal?.aborted) {
              resolve();
              return;
            }
            const t = setTimeout(resolve, 500);
            init?.signal?.addEventListener(
              'abort',
              () => {
                clearTimeout(t);
                resolve();
              },
              { once: true },
            );
          });
          return new Response(JSON.stringify({ ok: true, result: [] }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
        calls.push({ method, body });

        if (method === 'getMe') {
          return new Response(
            JSON.stringify({ ok: true, result: { id: 1, is_bot: true, username: 'relay_test_bot', has_topics_enabled: true } }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        if (method === 'createForumTopic') {
          const threadId = ++threadSeq;
          return new Response(
            JSON.stringify({
              ok: true,
              result: {
                message_thread_id: threadId,
                name: body.name,
                icon_color: body.icon_color,
              },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        if (method === 'sendMessage') {
          return new Response(
            JSON.stringify({
              ok: true,
              result: { message_id: ++msgSeq, chat: { id: body.chat_id, type: 'private' } },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        return new Response(JSON.stringify({ ok: true, result: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }),
    );

    const bus = new EventBus();
    const status = makeStatus({ state: 'live' });
    const control: TelegramControl = {
      status: () => status,
      streamers: () => [],
      playlists: () => [],
      start: async () => undefined,
      stop: async () => undefined,
      playlistNext: async () => undefined,
      playlistPrevious: async () => undefined,
      pause: async () => undefined,
      resume: async () => undefined,
      logs: () => [],
    };

    const bot = new TelegramBot({
      token: '123:abc',
      allowedUserIds: [42],
      auth: new TelegramAuthStore(),
      logger,
      control,
      bus,
      stateFile,
      notify: {
        chatId: null,
        store: new TelegramNotifyStore(
          null,
          {
            enabled: true,
            live: true,
            reconnect: true,
            error: true,
            streamer_online: true,
            youtube: true,
            recording: true,
            silence: true,
            gifts_earnings: true,
            cooldown_seconds: 0,
          },
          logger,
        ),
      },
    });

    // Subscribe to bus & initialize identity
    bot.start();
    await vi.waitFor(() => {
      expect(calls.filter((c) => c.method === 'createForumTopic')).toHaveLength(TELEGRAM_TOPICS.length);
    });
    await bot.stop();

    const store = new TelegramBotStateStore(stateFile, logger);
    const topics = store.getTopics(42);
    expect(topics.status).toBe(101);
    expect(topics.control).toBe(102);
    expect(topics.alerts).toBe(103);
    expect(topics.online).toBe(104);
    expect(topics.youtube).toBe(105);
    expect(topics.media).toBe(106);

    // Pinned dashboard card should have been posted into status topic (101)
    expect(store.getPinned()).toMatchObject({ chatId: 42, threadId: 101 });

    // Re-create bot (to test notifier routing directly on bus events)
    const bot2 = new TelegramBot({
      token: '123:abc',
      allowedUserIds: [42],
      auth: new TelegramAuthStore(),
      logger,
      control,
      bus,
      stateFile,
      notify: {
        chatId: null,
        store: new TelegramNotifyStore(
          null,
          {
            enabled: true,
            live: true,
            reconnect: true,
            error: true,
            streamer_online: true,
            youtube: true,
            recording: true,
            silence: true,
            gifts_earnings: true,
            cooldown_seconds: 0,
          },
          logger,
        ),
      },
    });

    const handleEvent = (bot2 as unknown as { notifier: { handleSystemEvent: (e: unknown) => void } }).notifier;
    calls.length = 0;

    // Baseline status + error transition -> alerts topic (103)
    handleEvent.handleSystemEvent({ type: 'status', data: makeStatus({ state: 'live' }) });
    handleEvent.handleSystemEvent({
      type: 'status',
      data: makeStatus({
        state: 'error',
        watchdog: { stall_timeout: 30, stall_count: 1, last_stall_at: null, last_error: 'Sink boom', reconnecting: false },
      }),
    });

    // YouTube automation event -> youtube topic (105)
    handleEvent.handleSystemEvent({
      type: 'youtube_automation',
      data: {
        event: {
          id: 'e1',
          timestamp: new Date().toISOString(),
          kind: 'transition_live',
          broadcast_id: 'bc1',
          broadcast_title: 'Test Live',
          streamer_id: 'alpha',
          reason: 'auto',
          message: 'Broadcast live',
          delay_seconds: 0,
          attempts: 1,
          status: 'ok',
        },
        state: {} as never,
      },
    });

    // Gift alert -> media topic (106)
    handleEvent.handleSystemEvent({
      type: 'gift_alert',
      data: { user: 'fan', display_name: 'Fan', gift: 'Rose', count: 5, coins: 500, is_test: false },
    });

    await vi.waitFor(() => {
      const sent = calls.filter((c) => c.method === 'sendMessage');
      expect(sent.some((c) => c.body.message_thread_id === 103 && String(c.body.text).includes('FEHLER'))).toBe(true);
      expect(sent.some((c) => c.body.message_thread_id === 105 && String(c.body.text).includes('YOUTUBE AUTOLIVE'))).toBe(true);
      expect(sent.some((c) => c.body.message_thread_id === 106 && String(c.body.text).includes('GIFT-ALERT'))).toBe(true);
    });
  });

  it('preserves incoming message_thread_id on command replies and invalidates deleted threads gracefully', async () => {
    const dir = createTempDir();
    const stateFile = join(dir, 'telegram-state.json');
    const store = new TelegramBotStateStore(stateFile, logger);
    store.setTopicThreadId(42, 'alerts', 999);

    const calls: Array<{ method: string; body: Record<string, unknown> }> = [];
    let failDeletedThreadOnce = true;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        const method = url.split('/').pop() ?? '';
        if (method === 'getUpdates') {
          await new Promise<void>((resolve) => {
            if (init?.signal?.aborted) {
              resolve();
              return;
            }
            const t = setTimeout(resolve, 500);
            init?.signal?.addEventListener(
              'abort',
              () => {
                clearTimeout(t);
                resolve();
              },
              { once: true },
            );
          });
          return new Response(JSON.stringify({ ok: true, result: [] }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
        calls.push({ method, body });

        if (method === 'sendMessage' && body.message_thread_id === 999 && failDeletedThreadOnce) {
          failDeletedThreadOnce = false;
          return new Response(
            JSON.stringify({ ok: false, error_code: 400, description: 'Bad Request: message thread not found' }),
            { status: 400, headers: { 'content-type': 'application/json' } },
          );
        }
        return new Response(
          JSON.stringify({ ok: true, result: { message_id: 1, chat: { id: body.chat_id, type: 'private' } } }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }),
    );

    const bot = new TelegramBot({
      token: '123:abc',
      allowedUserIds: [42],
      auth: new TelegramAuthStore(),
      logger,
      stateFile,
      control: {
        status: () => makeStatus(),
        streamers: () => [],
        playlists: () => [],
        start: async () => undefined,
        stop: async () => undefined,
        playlistNext: async () => undefined,
        playlistPrevious: async () => undefined,
        pause: async () => undefined,
        resume: async () => undefined,
        logs: () => [],
      },
    });

    const update = (bot as unknown as { handleUpdate: (u: unknown) => Promise<void> }).handleUpdate.bind(bot);

    // 1. Command in thread 777 replies in thread 777
    await update({
      update_id: 1,
      message: {
        message_id: 10,
        message_thread_id: 777,
        is_topic_message: true,
        chat: { id: 42, type: 'private' },
        from: { id: 42, first_name: 'Admin' },
        text: '/status',
      },
    });
    expect(calls.some((c) => c.method === 'sendMessage' && c.body.message_thread_id === 777)).toBe(true);

    // 2. /topics bind online inside thread 888 binds online -> 888
    await update({
      update_id: 2,
      message: {
        message_id: 11,
        message_thread_id: 888,
        is_topic_message: true,
        chat: { id: 42, type: 'private' },
        from: { id: 42, first_name: 'Admin' },
        text: '/topics bind online',
      },
    });
    expect(new TelegramBotStateStore(stateFile, logger).getTopicThreadId(42, 'online')).toBe(888);

    // 3. Sending to deleted thread 999 invalidates mapping and retries without thread_id
    const ctx = (bot as unknown as { ctx: { sendMessage: (c: number, t: string, m?: unknown, o?: { threadId?: number }) => Promise<unknown> } }).ctx;
    await ctx.sendMessage(42, 'Fallback alert', undefined, { threadId: 999 });
    expect(new TelegramBotStateStore(stateFile, logger).getTopicThreadId(42, 'alerts')).toBeUndefined();
    expect(
      calls.some(
        (c) =>
          c.method === 'sendMessage' &&
          c.body.text === 'Fallback alert' &&
          c.body.message_thread_id === undefined,
      ),
    ).toBe(true);
  });
});
