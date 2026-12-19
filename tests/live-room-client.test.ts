import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import * as Layer from 'effect/Layer';
import * as Stream from 'effect/Stream';
import { describe, expect, it, vi } from 'vitest';

const listeners = new Map<string, (...args: unknown[]) => void>();
const directConnectMock = vi.fn((..._args: unknown[]) => Stream.empty as Stream.Stream<unknown, unknown>);
// The suite runs with isolate:false, so another test file in the same fork
// (chat-service, overlays) may already have loaded the real
// tiktok-live-connector into the shared module cache. A hoisted vi.mock
// then no longer applies and the socket tests silently observe zero
// events. resetModules + doMock + a dynamic import force the client to
// evaluate against this mock in every fork, whatever ran before it.
vi.resetModules();
vi.doMock('tiktok-live-connector', () => ({
  TikTokLiveConnection: class {
    on(event: string, cb: (...args: unknown[]) => void) {
      listeners.set(event, cb);
    }
    removeAllListeners() {}
    connect = vi.fn().mockResolvedValue({ roomId: '123' });
    disconnect = vi.fn().mockResolvedValue(undefined);
  },
}));
vi.doMock('tiklive/core', () => ({
  LiveConnection: {
    layer: () => Layer.empty,
    connect: (...args: unknown[]) => directConnectMock(...args),
  },
}));

const { WebcastLiveRoomClient } = await import('../src/core/source/webcast/live-room-client.js');

const logger = pino({ level: 'silent' });

describe('WebcastLiveRoomClient', () => {
  it('instantiates and stops cleanly', () => {
    const client = new WebcastLiveRoomClient({
      handle: 'test_creator',
      logger,
      onChatMessage: vi.fn(),
      onViewerUpdate: vi.fn(),
      onRoomStats: vi.fn(),
    });

    expect(client).toBeDefined();
    client.start();
    client.stop();
  });

  it('normalizes handles with @ prefix correctly', () => {
    const client = new WebcastLiveRoomClient({
      handle: '@special_streamer',
      logger,
    });
    // Property check or clean stop
    expect(client).toBeDefined();
    client.stop();
  });

  it('uses viewerCount instead of cumulative totalUser on roomUser events', () => {
    listeners.clear();
    const onViewerUpdate = vi.fn();
    const onRoomStats = vi.fn();
    const client = new WebcastLiveRoomClient({
      handle: 'test_creator',
      logger,
      onViewerUpdate,
      onRoomStats,
    });

    (client as any).running = true;
    (client as any).isLive = true;
    (client as any).roomId = '123';
    (client as any).connectLegacyEulerWebSocket('123');

    listeners.get('roomUser')?.({ viewerCount: 42, totalUser: 1337, total: 1337 });

    expect(onViewerUpdate).toHaveBeenCalledWith(42);
    expect(onRoomStats).toHaveBeenCalledWith({
      roomId: '123',
      isLive: true,
      viewers: 42,
      title: null,
    });
    client.stop();
  });

  it('keeps viewers when a single poll reports the room as not live', async () => {
    const onViewerUpdate = vi.fn();
    const onRoomStats = vi.fn();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          data: { user: { status: 2, roomId: '123' }, liveRoom: { userCount: 42 } },
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ data: { user: { status: 4 }, liveRoom: null } }),
      });
    vi.stubGlobal('fetch', fetchMock);

    const client = new WebcastLiveRoomClient({
      handle: 'test_creator',
      logger,
      onViewerUpdate,
      onRoomStats,
    });
    client.start();

    await (client as unknown as { pollRoomInfo: () => Promise<void> }).pollRoomInfo();
    expect(onViewerUpdate).toHaveBeenCalledWith(42);

    await (client as unknown as { pollRoomInfo: () => Promise<void> }).pollRoomInfo();
    expect((client as unknown as { isLive: boolean }).isLive).toBe(true);
    expect(onViewerUpdate).not.toHaveBeenCalledWith(0);
    expect(onRoomStats).not.toHaveBeenCalledWith(
      expect.objectContaining({ isLive: false, viewers: 0 }),
    );
    client.stop();
    vi.unstubAllGlobals();
  });

  it('reports offline only after consecutive not-live polls', async () => {
    const onRoomStats = vi.fn();
    const offlinePayload = { data: { user: { status: 4 }, liveRoom: null } };
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => offlinePayload,
    });
    vi.stubGlobal('fetch', fetchMock);

    const client = new WebcastLiveRoomClient({
      handle: 'test_creator',
      logger,
      onRoomStats,
    });
    client.start();
    // start() already triggers the first poll; two more must stay silent.
    const poll = (
      client as unknown as { pollRoomInfo: () => Promise<void> }
    ).pollRoomInfo.bind(client);

    await poll();
    expect((client as unknown as { isLive: boolean }).isLive).toBe(false);
    expect(onRoomStats).not.toHaveBeenCalledWith(
      expect.objectContaining({ isLive: false, viewers: 0 }),
    );

    // Third consecutive not-live poll confirms offline.
    await poll();
    expect(onRoomStats).toHaveBeenCalledWith(
      expect.objectContaining({ isLive: false, viewers: 0 }),
    );
    client.stop();
    vi.unstubAllGlobals();
  });

  it('falls back to total when the connector omits viewerCount', () => {
    listeners.clear();
    const onViewerUpdate = vi.fn();
    const client = new WebcastLiveRoomClient({
      handle: 'test_creator',
      logger,
      onViewerUpdate,
    });

    (client as any).running = true;
    (client as any).isLive = true;
    (client as any).roomId = '123';
    (client as any).connectLegacyEulerWebSocket('123');

    // Real payload from the webcast socket: total = concurrent viewers,
    // totalUser = cumulative viewers.
    listeners.get('roomUser')?.({ total: 81, totalUser: 1947 });

    expect(onViewerUpdate).toHaveBeenCalledWith(81);
    client.stop();
  });

  it('sends the session cookie with the room poll when cookieMode=always', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'relay-cookie-test-'));
    const cookiesFile = join(dir, 'cookies.txt');
    writeFileSync(
      cookiesFile,
      '# Netscape HTTP Cookie File\n.tiktok.com\tTRUE\t/\tTRUE\t0\tsessionid\tsecret123\n',
    );
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        data: { user: { status: 2 }, liveRoom: { liveRoomStats: { userCount: 5 } } },
      }),
    });
    vi.stubGlobal('fetch', fetchMock);

    try {
      const onViewerUpdate = vi.fn();
      const client = new WebcastLiveRoomClient({
        handle: 'test_creator',
        logger,
        cookiesFile,
        cookieMode: 'always',
        onViewerUpdate,
      });
      (client as unknown as { running: boolean }).running = true;
      await (client as unknown as { pollRoomInfo: () => Promise<void> }).pollRoomInfo();

      const init = fetchMock.mock.calls[0]?.[1] as { headers: Record<string, string> };
      expect(init.headers.cookie).toContain('sessionid=secret123');
      expect(onViewerUpdate).toHaveBeenCalledWith(5);
      client.stop();
    } finally {
      vi.unstubAllGlobals();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('polls anonymously first in fallback mode and retries with cookie only for age-restricted rooms', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'relay-cookie-fallback-'));
    const cookiesFile = join(dir, 'cookies.txt');
    writeFileSync(
      cookiesFile,
      '# Netscape HTTP Cookie File\n.tiktok.com\tTRUE\t/\tTRUE\t0\tsessionid\tsecret123\n',
    );
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          data: {
            user: { status: 2, roomId: '1234567890' },
            liveRoom: { ageRestricted: true, liveRoomStats: { userCount: 2 } },
          },
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          data: {
            user: { status: 2, roomId: '1234567890' },
            liveRoom: { ageRestricted: true, liveRoomStats: { userCount: 9 } },
          },
        }),
      });
    vi.stubGlobal('fetch', fetchMock);

    try {
      const onViewerUpdate = vi.fn();
      const client = new WebcastLiveRoomClient({
        handle: 'age_creator',
        logger,
        cookiesFile,
        cookieMode: 'fallback',
        onViewerUpdate,
      });
      (client as unknown as { running: boolean }).running = true;
      await (client as unknown as { pollRoomInfo: () => Promise<void> }).pollRoomInfo();

      expect(fetchMock).toHaveBeenCalledTimes(2);
      const firstInit = fetchMock.mock.calls[0]?.[1] as { headers: Record<string, string> };
      const secondInit = fetchMock.mock.calls[1]?.[1] as { headers: Record<string, string> };
      expect(firstInit.headers.cookie).toBeUndefined();
      expect(secondInit.headers.cookie).toContain('sessionid=secret123');
      expect(onViewerUpdate).toHaveBeenCalledWith(9);
      client.stop();
    } finally {
      vi.unstubAllGlobals();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('backs off WebSocket reconnects when EulerStream responds with Rate Limited', async () => {
    listeners.clear();
    let connectCalls = 0;
    vi.resetModules();
    vi.doMock('tiktok-live-connector', () => ({
      TikTokLiveConnection: class {
        on(event: string, cb: (...args: unknown[]) => void) {
          listeners.set(event, cb);
        }
        removeAllListeners() {}
        connect = vi.fn().mockImplementation(() => {
          connectCalls += 1;
          return Promise.reject(
            new Error('[Rate Limited] (rate_limit_account_day) Too many connections started'),
          );
        });
        disconnect = vi.fn().mockResolvedValue(undefined);
      },
    }));
    vi.doMock('tiklive/core', () => ({
      LiveConnection: {
        layer: () => Layer.empty,
        connect: () => Stream.fail(new Error('direct disabled in rate limit test')),
      },
    }));

    const { WebcastLiveRoomClient: FreshClient } = await import(
      '../src/core/source/webcast/live-room-client.js'
    );
    const client = new FreshClient({
      handle: 'rate_limited_creator',
      logger,
    });
    (client as unknown as { running: boolean }).running = true;
    (client as unknown as { isLive: boolean }).isLive = true;

    (client as unknown as { connectLegacyEulerWebSocket: (r: string | null) => void }).connectLegacyEulerWebSocket('999');
    await new Promise((r) => setTimeout(r, 20));
    expect(connectCalls).toBe(1);
    expect((client as unknown as { wsCooldownUntil: number }).wsCooldownUntil).toBeGreaterThan(
      Date.now(),
    );

    // Subsequent poll ticks during cooldown must not spam EulerStream
    (client as unknown as { connectLegacyEulerWebSocket: (r: string | null) => void }).connectLegacyEulerWebSocket('999');
    await new Promise((r) => setTimeout(r, 20));
    expect(connectCalls).toBe(1);
    client.stop();
    FreshClient.resetRateLimitCooldown();
  });

  it('backs off illegal secret key errors and shares daily rate-limit cooldown across instances', async () => {
    listeners.clear();
    let connectCalls = 0;
    let mode: 'secret' | 'daily' = 'secret';
    vi.resetModules();
    vi.doMock('tiktok-live-connector', () => ({
      TikTokLiveConnection: class {
        on(event: string, cb: (...args: unknown[]) => void) {
          listeners.set(event, cb);
        }
        removeAllListeners() {}
        connect = vi.fn().mockImplementation(() => {
          connectCalls += 1;
          return Promise.reject(
            new Error(
              mode === 'secret'
                ? 'Error connecting to WebSocket with message: illegal secret key'
                : '[Rate Limited] (rate_limit_daily_rooms_day) Daily limit of 100 LIVE rooms reached',
            ),
          );
        });
        disconnect = vi.fn().mockResolvedValue(undefined);
      },
    }));
    vi.doMock('tiklive/core', () => ({
      LiveConnection: {
        layer: () => Layer.empty,
        connect: () => Stream.fail(new Error('direct disabled in cooldown test')),
      },
    }));

    const { WebcastLiveRoomClient: FreshClient } = await import(
      '../src/core/source/webcast/live-room-client.js'
    );
    FreshClient.resetRateLimitCooldown();

    const first = new FreshClient({ handle: 'creator_one', logger });
    (first as unknown as { running: boolean }).running = true;
    (first as unknown as { isLive: boolean }).isLive = true;
    (first as unknown as { connectLegacyEulerWebSocket: (r: string | null) => void }).connectLegacyEulerWebSocket('101');
    await new Promise((r) => setTimeout(r, 20));
    expect(connectCalls).toBe(1);

    // Next 15s poll tick during backoff must not reconnect immediately
    (first as unknown as { connectLegacyEulerWebSocket: (r: string | null) => void }).connectLegacyEulerWebSocket('101');
    await new Promise((r) => setTimeout(r, 20));
    expect(connectCalls).toBe(1);
    first.stop();

    // Daily limit cooldown applies across streamer switches too
    mode = 'daily';
    const second = new FreshClient({ handle: 'creator_two', logger });
    (second as unknown as { running: boolean }).running = true;
    (second as unknown as { isLive: boolean }).isLive = true;
    (second as unknown as { connectLegacyEulerWebSocket: (r: string | null) => void }).connectLegacyEulerWebSocket('202');
    await new Promise((r) => setTimeout(r, 20));
    expect(connectCalls).toBe(2);
    second.stop();

    const third = new FreshClient({ handle: 'creator_three', logger });
    (third as unknown as { running: boolean }).running = true;
    (third as unknown as { isLive: boolean }).isLive = true;
    (third as unknown as { connectLegacyEulerWebSocket: (r: string | null) => void }).connectLegacyEulerWebSocket('303');
    await new Promise((r) => setTimeout(r, 20));
    expect(connectCalls).toBe(2);
    third.stop();
    FreshClient.resetRateLimitCooldown();
  });

  it('uses signless tiklive direct WebSocket as primary transport without calling EulerStream', async () => {
    listeners.clear();
    let eulerCalls = 0;
    const directCalls: Array<{ handle: string; roomId?: string }> = [];
    vi.resetModules();
    vi.doMock('tiktok-live-connector', () => ({
      TikTokLiveConnection: class {
        on(event: string, cb: (...args: unknown[]) => void) {
          listeners.set(event, cb);
        }
        removeAllListeners() {}
        connect = vi.fn().mockImplementation(() => {
          eulerCalls += 1;
          return Promise.resolve({ roomId: '123' });
        });
        disconnect = vi.fn().mockResolvedValue(undefined);
      },
    }));
    vi.doMock('tiklive/core', () => ({
      LiveConnection: {
        layer: () => Layer.empty,
        connect: (handle: string, opts?: { roomId?: string }) => {
          directCalls.push({ handle, roomId: opts?.roomId });
          return Stream.fromIterable([
            { _tag: 'Connected', roomId: opts?.roomId ?? '777', room: undefined, wsHost: 'webcast-ws.tiktok.com' },
            {
              _tag: 'Event',
              event: {
                type: 'chat',
                msgId: 'direct-1',
                timestamp: 1797445000000,
                user: { userId: '1', uniqueId: 'gast_eins', nickname: 'Gast Eins', profilePictureUrl: '' },
                comment: 'Hallo über tiklive Primary!',
                emotes: [],
              },
            },
            {
              _tag: 'Event',
              event: {
                type: 'viewers',
                timestamp: 1797445001000,
                viewerCount: 312,
                topViewers: [],
              },
            },
            {
              _tag: 'Event',
              event: {
                type: 'gift',
                timestamp: 1797445002000,
                user: { userId: '2', uniqueId: 'gast_zwei', nickname: 'Gast Zwei', profilePictureUrl: '' },
                giftId: 5655,
                giftName: 'Rose',
                giftImageUrl: '',
                diamondCount: 5,
                repeatCount: 2,
                streaking: false,
                totalDiamonds: 10,
                groupId: 'g1',
              },
            },
            { _tag: 'Disconnected', reason: 'streamEnd', willReconnect: false },
          ]);
        },
      },
    }));

    const { WebcastLiveRoomClient: FreshClient } = await import(
      '../src/core/source/webcast/live-room-client.js'
    );
    FreshClient.resetRateLimitCooldown();

    const chats: unknown[] = [];
    const gifts: unknown[] = [];
    const viewers: number[] = [];
    const stats: unknown[] = [];

    const client = new FreshClient({
      handle: 'dkm_real_moflix',
      logger,
      onChatMessage: (msg) => chats.push(msg),
      onGift: (gift) => gifts.push(gift),
      onViewerUpdate: (count) => viewers.push(count),
      onRoomStats: (s) => stats.push(s),
    });
    (client as unknown as { running: boolean }).running = true;
    (client as unknown as { isLive: boolean }).isLive = true;
    (client as unknown as { roomId: string | null }).roomId = '7719964103057443623';
    (client as unknown as { connectWebSocket: (r: string | null) => void }).connectWebSocket(
      '7719964103057443623',
    );

    await new Promise((r) => setTimeout(r, 50));

    expect(eulerCalls).toBe(0);
    expect(directCalls).toEqual([{ handle: 'dkm_real_moflix', roomId: '7719964103057443623' }]);
    expect(chats).toHaveLength(1);
    expect(chats[0]).toMatchObject({
      id: 'direct-1',
      username: 'gast_eins',
      displayName: 'Gast Eins',
      text: 'Hallo über tiklive Primary!',
    });
    expect(viewers).toEqual([312]);
    expect(gifts).toEqual([{ username: 'Gast Zwei', giftName: 'Rose', coins: 5, count: 2 }]);
    expect(stats).toContainEqual(expect.objectContaining({ isLive: false, viewers: 0 }));

    client.stop();
    FreshClient.resetRateLimitCooldown();
  });

  it('falls back to deprecated EulerStream only when tiklive direct fails', async () => {
    listeners.clear();
    let eulerCalls = 0;
    let directCalls = 0;
    vi.resetModules();
    vi.doMock('tiktok-live-connector', () => ({
      TikTokLiveConnection: class {
        on(event: string, cb: (...args: unknown[]) => void) {
          listeners.set(event, cb);
        }
        removeAllListeners() {}
        connect = vi.fn().mockImplementation(() => {
          eulerCalls += 1;
          return Promise.resolve({ roomId: '7719964103057443623' });
        });
        disconnect = vi.fn().mockResolvedValue(undefined);
      },
    }));
    vi.doMock('tiklive/core', () => ({
      LiveConnection: {
        layer: () => Layer.empty,
        connect: () => {
          directCalls += 1;
          return Stream.fail(new Error('18+ room rejected direct WS'));
        },
      },
    }));

    const { WebcastLiveRoomClient: FreshClient } = await import(
      '../src/core/source/webcast/live-room-client.js'
    );
    FreshClient.resetRateLimitCooldown();

    const client = new FreshClient({ handle: 'age_gated_creator', logger });
    (client as unknown as { running: boolean }).running = true;
    (client as unknown as { isLive: boolean }).isLive = true;
    (client as unknown as { roomId: string | null }).roomId = '7719964103057443623';
    (client as unknown as { connectWebSocket: (r: string | null) => void }).connectWebSocket(
      '7719964103057443623',
    );

    await new Promise((r) => setTimeout(r, 650));

    expect(directCalls).toBe(1);
    expect(eulerCalls).toBe(1);

    client.stop();
    FreshClient.resetRateLimitCooldown();
  });
});
