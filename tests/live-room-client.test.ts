import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import * as Layer from 'effect/Layer';
import * as Stream from 'effect/Stream';
import { describe, expect, it, vi } from 'vitest';

const directConnectMock = vi.fn((..._args: unknown[]) => Stream.empty as Stream.Stream<unknown, unknown>);

vi.resetModules();
vi.doMock('tiklive/core', () => ({
  LiveConnection: {
    layer: () => Layer.empty,
    connect: (...args: unknown[]) => directConnectMock(...args),
  },
}));

const { WebcastLiveRoomClient } = await import('../src/core/source/webcast/live-room-client.js');

const logger = pino({ level: 'silent' });

describe('WebcastLiveRoomClient (tiklive direct)', () => {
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
    expect(client).toBeDefined();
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
    const poll = (
      client as unknown as { pollRoomInfo: () => Promise<void> }
    ).pollRoomInfo.bind(client);

    await poll();
    expect((client as unknown as { isLive: boolean }).isLive).toBe(false);
    expect(onRoomStats).not.toHaveBeenCalledWith(
      expect.objectContaining({ isLive: false, viewers: 0 }),
    );

    await poll();
    expect(onRoomStats).toHaveBeenCalledWith(
      expect.objectContaining({ isLive: false, viewers: 0 }),
    );
    client.stop();
    vi.unstubAllGlobals();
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

  it.each([true, false])('retries anonymous room lookup with cookie (age restricted: %s)', async (restricted) => {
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
            user: restricted ? { status: 2, roomId: '1234567890' } : { status: 4 },
            liveRoom: restricted ? { ageRestricted: true, liveRoomStats: { userCount: 2 } } : null,
          },
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          data: {
            user: { status: 2, roomId: '1234567890' },
            liveRoom: { ageRestricted: restricted, liveRoomStats: { userCount: 9 } },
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
      expect(client['shouldUseCookieForWs']()).toBe(true);
      client.stop();
    } finally {
      vi.unstubAllGlobals();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('uses signless tiklive direct WebSocket as sole transport', async () => {
    const directCalls: Array<{ handle: string; roomId?: string }> = [];
    vi.resetModules();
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
  });

  it('backs off direct WebSocket reconnects after failures', async () => {
    let directCalls = 0;
    vi.resetModules();
    vi.doMock('tiklive/core', () => ({
      LiveConnection: {
        layer: () => Layer.empty,
        connect: () => {
          directCalls += 1;
          return Stream.fail(new Error('temporary disconnect'));
        },
      },
    }));

    const { WebcastLiveRoomClient: FreshClient } = await import(
      '../src/core/source/webcast/live-room-client.js'
    );

    const client = new FreshClient({ handle: 'backoff_creator', logger });
    (client as unknown as { running: boolean }).running = true;
    (client as unknown as { isLive: boolean }).isLive = true;
    (client as unknown as { roomId: string | null }).roomId = '7719964103057443623';
    (client as unknown as { connectWebSocket: (r: string | null) => void }).connectWebSocket(
      '7719964103057443623',
    );

    await new Promise((r) => setTimeout(r, 50));
    expect(directCalls).toBe(1);
    expect((client as unknown as { directCooldownUntil: number }).directCooldownUntil).toBeGreaterThan(
      Date.now(),
    );

    // Calling again during backoff must not reconnect immediately
    (client as unknown as { connectWebSocket: (r: string | null) => void }).connectWebSocket(
      '7719964103057443623',
    );
    await new Promise((r) => setTimeout(r, 50));
    expect(directCalls).toBe(1);

    client.stop();
  });
});

it('recovers a silent socket and follows room changes without toggling Regie-Chat', async () => {
  let roomId = '1234567890';
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ data: { user: { status: 2, roomId }, liveRoom: { userCount: 6 } } }),
  }));
  const now = vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000);
  directConnectMock.mockClear().mockImplementation(() => Stream.never);
  const client = new WebcastLiveRoomClient({ handle: 'creator', logger });
  try {
    client['running'] = true;
    await client['pollRoomInfo']();
    expect(directConnectMock).toHaveBeenCalledTimes(1);
    now.mockReturnValue(1_800_000_120_000);
    await client['pollRoomInfo']();
    expect(directConnectMock).toHaveBeenCalledTimes(2);
    now.mockReturnValue(1_800_000_230_000);
    client['emitViewerUpdate'](7);
    now.mockReturnValue(1_800_000_245_000);
    await client['pollRoomInfo']();
    expect(directConnectMock).toHaveBeenCalledTimes(2);
    roomId = '9876543210';
    await client['pollRoomInfo']();
    expect(directConnectMock).toHaveBeenCalledTimes(3);
    expect(directConnectMock).toHaveBeenLastCalledWith('creator', expect.objectContaining({ roomId }));
  } finally {
    client.stop();
    directConnectMock.mockReset();
    now.mockRestore();
    vi.unstubAllGlobals();
  }
});
