import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS, OnlineSettingsSchema, type Settings, type StreamerConfig } from '../src/core/config/schema.js';
import { OnlineMonitor, parseOnlineStatuses } from '../src/core/online/monitor.js';
import { fetchFollowingLiveRooms } from '../src/core/source/discovery/following-provider.js';
import { TikTokRoomCache } from '../src/core/source/live-cache.js';

const logger = pino({ level: 'silent' });

function settingsWith(overrides: Partial<Settings['online']>): Settings {
  return {
    ...DEFAULT_SETTINGS,
    online: { ...DEFAULT_SETTINGS.online, enabled: true, interval: 30, ...overrides },
  };
}

function streamer(id: string, enabled = true): StreamerConfig {
  return { id, name: id, tiktok: id, enabled } as unknown as StreamerConfig;
}

function livePayload(handle: string): unknown {
  return {
    data: {
      user: { uniqueId: handle, status: 2 },
      liveRoom: { status: 2, title: `${handle} live`, liveRoomStats: { userCount: 42 } },
    },
  };
}

function offlinePayload(handle: string): unknown {
  return { data: { user: { uniqueId: handle, status: 4 } } };
}

describe('OnlineMonitor', () => {
  it('discards late results after the monitor is stopped', async () => {
    const onStatuses = vi.fn();
    const monitor = new OnlineMonitor({
      settings: settingsWith({ provider: 'external', source_url: 'https://online.test' }),
      logger,
      onStatuses,
    });
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ alice: true }) })));
    try {
      const pending = monitor.checkNow();
      monitor.stop();
      await pending;
      expect(onStatuses).not.toHaveBeenCalled();
      await monitor.checkNow();
      expect(onStatuses).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });


  it('migrates the retired URL to Orion and checks uncovered handles through TikTok', async () => {
    vi.stubEnv('RELAY_ORION_URL', 'https://orion.example/v1');
    vi.stubEnv('RELAY_ORION_TOKEN', 'orion-test-key');
    const online = OnlineSettingsSchema.parse({
      provider: 'toktracker',
      source_url: 'https://positronium.dev/track/api/public/overview',
      api_key: 'retired-key',
    });
    expect(online.provider).toBe('orion');
    const settings = settingsWith({ ...online, enabled: true });
    const orionUrl = 'https://orion.example/v1/streamers?offset=0';
    const fetchMock = vi.fn(async (url: string | URL) => {
      if (String(url) === orionUrl) {
        return Response.json([
          { handle: 'alice', active: true, live_status: 'live' },
          { handle: 'bob', active: true, live_status: 'offline' },
          { handle: 'carol', active: false, live_status: 'offline' },
        ]);
      }
      return Response.json(livePayload('carol'));
    });
    vi.stubGlobal('fetch', fetchMock);
    const onStatuses = vi.fn();
    const monitor = new OnlineMonitor({
      settings, logger, onStatuses,
      listStreamers: () => [streamer('alice'), streamer('bob'), streamer('carol')],
    });
    try {
      await monitor.checkNow();
      expect(fetchMock).toHaveBeenNthCalledWith(1, new URL(orionUrl), expect.objectContaining({
        headers: { accept: 'application/json', authorization: 'Bearer orion-test-key' },
        redirect: 'error',
      }));
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(String(fetchMock.mock.calls[1]?.[0])).toContain('uniqueId=carol');
      expect(onStatuses).toHaveBeenLastCalledWith(new Map([['alice', true], ['bob', false], ['carol', true]]));
    } finally {
      monitor.stop();
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });

  it('applies Orion webhook updates ahead of in-flight reconciliation and reduces REST polling', async () => {
    vi.useFakeTimers();
    const settings = settingsWith({
      provider: 'orion', source_url: 'https://push.example/v1', api_key: 'push-key',
    });
    const alice = streamer('alice');
    const roomCache = new TikTokRoomCache();
    const onStatuses = vi.fn();
    const monitor = new OnlineMonitor({
      settings, logger, onStatuses, roomCache, orionWebhooks: true, listStreamers: () => [alice],
    });
    const offlineSnapshot = () => Response.json([{ handle: 'alice', active: true, live_status: 'offline' }]);
    let resolveSnapshot!: (response: Response) => void;
    const fetchMock = vi.fn().mockImplementationOnce(() => new Promise<Response>((resolve) => {
      resolveSnapshot = resolve;
    })).mockImplementation(async () => offlineSnapshot());
    vi.stubGlobal('fetch', fetchMock);
    const now = Date.now();
    const online = {
      event: 'streamer.live' as const,
      occurred_at: new Date(now + 100).toISOString(),
      data: { streamer_id: '98962372-a9cb-4e27-bab6-c664b6c09ec1', handle: 'alice', room_id: '123456789012' },
    };
    try {
      monitor.start();
      monitor.applyOrionEvent(online);
      expect(monitor.isOnline(alice)).toBe(true);
      expect(roomCache.getRoomId('alice')).toBe('123456789012');
      monitor.applyOrionEvent(online);
      expect(onStatuses).toHaveBeenCalledTimes(1);
      resolveSnapshot(offlineSnapshot());
      await monitor.whenIdle();
      expect(monitor.isOnline(alice)).toBe(true);

      await vi.advanceTimersByTimeAsync(60_000);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      monitor.applyOrionEvent({ ...online, event: 'streamer.offline', occurred_at: new Date().toISOString() });
      monitor.applyOrionEvent(online);
      expect(monitor.isOnline(alice)).toBe(false);
      expect(roomCache.getRoomId('alice')).toBeNull();

      await vi.advanceTimersByTimeAsync(240_000);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      await monitor.checkNow();
      expect(fetchMock).toHaveBeenCalledTimes(3);
    } finally {
      monitor.stop();
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it('keeps the previous status if Orion and the TikTok fallback both fail', async () => {
    vi.useFakeTimers();
    let unavailable = false;
    const fetchMock = vi.fn(async (url: string | URL) => {
      if (String(url).startsWith('https://orion.example/')) {
        return unavailable ? new Response(null, { status: 401 }) : Response.json([
          { handle: 'alice', active: true, live_status: 'live' },
        ]);
      }
      if (String(url).includes('/api-live/')) {
        return Response.json({ data: { user: { uniqueId: 'alice' } } });
      }
      throw new Error('TikTok SSR unavailable');
    });
    vi.stubGlobal('fetch', fetchMock);
    const monitor = new OnlineMonitor({
      settings: settingsWith({
        provider: 'orion', source_url: 'https://orion.example/v1', api_key: 'outage-test',
      }),
      logger, onStatuses: vi.fn(), listStreamers: () => [streamer('alice')],
    });
    try {
      await monitor.checkNow();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      unavailable = true;
      await vi.advanceTimersByTimeAsync(10_001);
      await monitor.checkNow();
      expect(fetchMock.mock.calls.some(([url]) => String(url).includes('uniqueId=alice'))).toBe(true);
      expect(monitor.isOnline(streamer('alice'))).toBe(true);
    } finally {
      monitor.stop();
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it('checks enabled streamers directly through the TikTok Live-API', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (String(url).includes('alice')) {
        return { ok: true, json: async () => livePayload('alice') };
      }
      return { ok: true, json: async () => offlinePayload('bob') };
    });
    vi.stubGlobal('fetch', fetchMock);

    const statuses: Array<Map<string, boolean>> = [];
    const monitor = new OnlineMonitor({
      settings: settingsWith({ provider: 'tiktok' }),
      logger,
      onStatuses: (value) => statuses.push(value),
      listStreamers: () => [streamer('alice'), streamer('bob'), streamer('disabled', false)],
      cookiesFile: '/nonexistent/cookies.txt',
    });

    await monitor.checkNow();

    const last = statuses.at(-1)!;
    expect(last.get('alice')).toBe(true);
    expect(last.get('bob')).toBe(false);
    expect(last.has('disabled')).toBe(false);
    // Only enabled streamers are requested.
    expect(fetchMock).toHaveBeenCalledTimes(2);
    monitor.stop();
    vi.unstubAllGlobals();
  });

  it('keeps the previous status when a TikTok check fails', async () => {
    let failCarol = false;
    const fetchMock = vi.fn(async (url: string) => {
      const target = String(url);
      if (target.includes('carol')) {
        if (failCarol) throw new Error('network down');
        return { ok: true, json: async () => livePayload('carol') };
      }
      return { ok: true, json: async () => livePayload('dave') };
    });
    vi.stubGlobal('fetch', fetchMock);

    const statuses: Array<Map<string, boolean>> = [];
    const monitor = new OnlineMonitor({
      settings: settingsWith({ provider: 'tiktok' }),
      logger,
      onStatuses: (value) => statuses.push(value),
      listStreamers: () => [streamer('carol'), streamer('dave')],
    });

    await monitor.checkNow();
    expect(statuses.at(-1)!.get('carol')).toBe(true);

    failCarol = true;
    await monitor.checkNow();
    expect(statuses.at(-1)!.get('carol')).toBe(true);
    monitor.stop();
    vi.unstubAllGlobals();
  });

  it('still supports the external overview provider', () => {
    const parsed = parseOnlineStatuses({
      streamers: [
        { username: 'alice', is_live: true },
        { username: '@bob', is_live: false },
      ],
    });
    expect(parsed.get('alice')).toBe(true);
    expect(parsed.get('bob')).toBe(false);
  });

  it('uses the selected TikTok account session for checks', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => livePayload('alice'),
    });
    vi.stubGlobal('fetch', fetchMock);

    const monitor = new OnlineMonitor({
      settings: settingsWith({ provider: 'tiktok', account_id: 'acc_1' }),
      logger,
      onStatuses: () => {},
      listStreamers: () => [streamer('alice')],
      cookiesFile: '/nonexistent/cookies.txt',
      accountCookie: (id) => (id === 'acc_1' ? 'sessionid=acc-session; tt-target-idc=useast2b' : null),
    });

    await monitor.checkNow();

    const init = fetchMock.mock.calls[0]?.[1] as { headers: Record<string, string> };
    expect(init.headers.cookie).toBe('sessionid=acc-session; tt-target-idc=useast2b');
    expect(fetchMock.mock.calls[0]?.[0]).toContain('uniqueId=alice');
    monitor.stop();
    vi.unstubAllGlobals();
  });

  it('falls back to the cookie file when the selected account is unknown', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'relay-online-cookie-'));
    const cookiesFile = join(dir, 'cookies.txt');
    writeFileSync(
      cookiesFile,
      '# Netscape HTTP Cookie File\n.tiktok.com\tTRUE\t/\tTRUE\t0\tsessionid\tfile-session\n',
    );
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => livePayload('alice'),
    });
    vi.stubGlobal('fetch', fetchMock);

    try {
      const monitor = new OnlineMonitor({
        settings: settingsWith({ provider: 'tiktok', account_id: 'missing' }),
        logger,
        onStatuses: () => {},
        listStreamers: () => [streamer('alice')],
        cookiesFile,
        accountCookie: () => null,
      });

      await monitor.checkNow();

      const init = fetchMock.mock.calls[0]?.[1] as { headers: Record<string, string> };
      expect(init.headers.cookie).toContain('sessionid=file-session');
      monitor.stop();
    } finally {
      vi.unstubAllGlobals();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('uses the session pinned to each streamer (#95)', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => livePayload('alice'),
    });
    vi.stubGlobal('fetch', fetchMock);

    const monitor = new OnlineMonitor({
      settings: settingsWith({ provider: 'tiktok', account_id: 'online_acc' }),
      logger,
      onStatuses: () => {},
      listStreamers: () => [
        { ...streamer('alice'), tiktok_account: 'streamer_acc' },
        streamer('bob'),
      ],
      cookiesFile: '/nonexistent/cookies.txt',
      accountCookie: (id) => (id === 'online_acc' ? 'sessionid=online' : null),
      streamerCookie: (item) =>
        item.tiktok_account === 'streamer_acc' ? 'sessionid=pinned; tt-target-idc=useast2b' : null,
    });

    try {
      await monitor.checkNow();

      const cookies = fetchMock.mock.calls.map(
        (call) => (call[1] as { headers: Record<string, string> }).headers.cookie,
      );
      expect(cookies[0]).toBe('sessionid=pinned; tt-target-idc=useast2b');
      expect(cookies[1]).toBe('sessionid=online');
    } finally {
      monitor.stop();
      vi.unstubAllGlobals();
    }
  });

  it('does not skip api-live for the whole batch when isolated handles return empty responses', async () => {
    const emptyHandles = new Set(['dead1', 'dead2', 'dead3', 'dead4']);
    const apiLiveCalls: string[] = [];
    const fetchMock = vi.fn().mockImplementation(async (input: string) => {
      const url = new URL(input);
      if (url.pathname.startsWith('/api-live/user/room')) {
        const handle = url.searchParams.get('uniqueId') ?? '';
        apiLiveCalls.push(handle);
        if (emptyHandles.has(handle)) {
          return { ok: true, status: 200, text: async () => '' };
        }
        return { ok: true, status: 200, text: async () => JSON.stringify(livePayload(handle)) };
      }
      return { ok: true, status: 200, text: async () => '' };
    });
    vi.stubGlobal('fetch', fetchMock);

    const list = [
      streamer('ok1'),
      streamer('dead1'),
      streamer('dead2'),
      streamer('dead3'),
      streamer('ok2'),
      streamer('dead4'),
      streamer('ok3'),
      streamer('ok4'),
    ];
    const monitor = new OnlineMonitor({
      settings: settingsWith({ provider: 'tiktok' }),
      logger,
      onStatuses: () => {},
      listStreamers: () => list,
      cookiesFile: '/nonexistent/cookies.txt',
    });

    try {
      await monitor.checkNow();
      expect(apiLiveCalls).toContain('ok3');
      expect(apiLiveCalls).toContain('ok4');
      expect(monitor.isOnline(streamer('ok3'))).toBe(true);
      expect(monitor.isOnline(streamer('ok4'))).toBe(true);
    } finally {
      monitor.stop();
      vi.unstubAllGlobals();
    }
  });

  it('polls cached roomIds directly via webcast.tiktok.com and aborts uncached checks on 403 WAF bursts', async () => {
    const roomCache = new TikTokRoomCache();
    roomCache.rememberRoomId('cached_live', '7716503209082112807');

    const requestedUrls: string[] = [];
    const fetchMock = vi.fn(async (input: string | URL) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.includes('webcast.tiktok.com/webcast/room/info/') && url.includes('7716503209082112807')) {
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({
              data: { id_str: '7716503209082112807', status: 2, owner: { display_id: 'cached_live' } },
            }),
        };
      }
      return { ok: false, status: 403, text: async () => 'Access Denied' };
    });
    vi.stubGlobal('fetch', fetchMock);

    const list = [
      streamer('cached_live'),
      streamer('u1'),
      streamer('u2'),
      streamer('u3'),
      streamer('u4'),
      streamer('u5'),
      streamer('u6'),
    ];
    const monitor = new OnlineMonitor({
      settings: settingsWith({ provider: 'tiktok' }),
      logger,
      onStatuses: () => {},
      listStreamers: () => list,
      cookiesFile: '/nonexistent/cookies.txt',
      roomCache,
      requestDelayMs: 0,
    });

    try {
      await monitor.checkNow();
      expect(monitor.isOnline(streamer('cached_live'))).toBe(true);
      expect(roomCache.isWafBlocked()).toBe(true);
      // Aborted after 3 consecutive 403s instead of checking all uncached handles.
      const uncachedProfileHits = requestedUrls.filter((url) => url.includes('www.tiktok.com/@'));
      expect(uncachedProfileHits.length).toBeLessThan(6);
      expect(requestedUrls.some((url) => url.endsWith('/live'))).toBe(false);

      // Next poll during cooldown still refreshes cached_live via webcast, skips uncached www scrapes.
      requestedUrls.length = 0;
      await monitor.checkNow();
      expect(monitor.isOnline(streamer('cached_live'))).toBe(true);
      expect(requestedUrls.some((url) => url.includes('www.tiktok.com/@'))).toBe(false);
    } finally {
      monitor.stop();
      vi.unstubAllGlobals();
    }
  });

  it('marks a streamer offline immediately and clears its cached roomId', async () => {
    const roomCache = new TikTokRoomCache();
    roomCache.rememberRoomId('oliverlueckertonline.de', '7720668780690426663');
    const updates: Array<Map<string, boolean>> = [];
    const target = streamer('oliverlueckertonline.de');
    const monitor = new OnlineMonitor({
      settings: settingsWith({ provider: 'tiktok' }),
      logger,
      onStatuses: (map) => updates.push(new Map(map)),
      listStreamers: () => [target],
      cookiesFile: '/nonexistent/cookies.txt',
      roomCache,
      requestDelayMs: 0,
    });

    monitor.markOffline(target);
    expect(monitor.isOnline(target)).toBe(false);
    expect(roomCache.getRoomId('oliverlueckertonline.de')).toBeNull();
    expect(updates).toHaveLength(1);
    expect(updates[0]?.get('oliverlueckertonline.de')).toBe(false);
    monitor.stop();
  });

  it('pre-populates live status and roomCache from fetchFollowingLive without hitting www.tiktok.com', async () => {
    const roomCache = new TikTokRoomCache();
    const requestedUrls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL) => {
        const url = String(input);
        requestedUrls.push(url);
        return { ok: true, json: async () => offlinePayload('other') };
      }),
    );

    const monitor = new OnlineMonitor({
      settings: settingsWith({ provider: 'tiktok', account_id: 'acc_1' }),
      logger,
      onStatuses: () => {},
      listStreamers: () => [streamer('followed_live'), streamer('other')],
      accountCookie: () => 'sessionid=abc',
      roomCache,
      requestDelayMs: 0,
      fetchFollowingLive: async () => ({
        ok: true,
        rooms: new Map([['followed_live', '7721158514202200865']]),
      }),
    });

    try {
      await monitor.checkNow();
      expect(monitor.isOnline(streamer('followed_live'))).toBe(true);
      expect(roomCache.getRoomId('followed_live')).toBe('7721158514202200865');
      expect(monitor.isOnline(streamer('other'))).toBe(false);
      expect(requestedUrls.some((url) => url.includes('followed_live'))).toBe(false);
      expect(requestedUrls.some((url) => url.includes('other'))).toBe(true);
    } finally {
      monitor.stop();
      vi.unstubAllGlobals();
    }
  });

  it('parses webcast following feed pages into handle -> roomId', async () => {
    const noSession = await fetchFollowingLiveRooms({ cookie: 'foo=bar' });
    expect(noSession.ok).toBe(false);
    expect(noSession.rooms.size).toBe(0);

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          status_code: 0,
          extra: { has_more: false },
          data: [
            {
              data: {
                id_str: '7721158514202200865',
                owner: { display_id: 'Leonie_2997' },
              },
            },
          ],
        }),
      })),
    );
    try {
      const result = await fetchFollowingLiveRooms({ cookie: 'sessionid=abc' });
      expect(result.ok).toBe(true);
      expect(result.rooms.get('leonie_2997')).toBe('7721158514202200865');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('escalates WAF cooldown (3 -> 10 -> 30 min) and resets after uncached recovery', async () => {
    vi.useFakeTimers({ now: 1_700_000_000_000 });
    const roomCache = new TikTokRoomCache();
    let mode: 'waf' | 'ok' = 'waf';
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        mode === 'waf'
          ? { ok: false, status: 429, text: async () => 'Too Many Requests' }
          : { ok: true, status: 200, text: async () => JSON.stringify(livePayload('u1')) },
      ),
    );

    const monitor = new OnlineMonitor({
      settings: settingsWith({ provider: 'tiktok' }),
      logger,
      onStatuses: () => {},
      listStreamers: () => [streamer('u1')],
      roomCache,
      requestDelayMs: 0,
    });

    try {
      await monitor.checkNow();
      expect(roomCache.getWafCooldownRemainingMs()).toBe(3 * 60_000);

      vi.advanceTimersByTime(3 * 60_000 + 1);
      await monitor.checkNow();
      expect(roomCache.getWafCooldownRemainingMs()).toBe(10 * 60_000);

      vi.advanceTimersByTime(10 * 60_000 + 1);
      await monitor.checkNow();
      expect(roomCache.getWafCooldownRemainingMs()).toBe(30 * 60_000);

      // Recovery resets strike count back to the 3-minute step.
      vi.advanceTimersByTime(30 * 60_000 + 1);
      mode = 'ok';
      await monitor.checkNow();
      mode = 'waf';
      await monitor.checkNow();
      expect(roomCache.getWafCooldownRemainingMs()).toBe(3 * 60_000);
    } finally {
      monitor.stop();
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it('caps uncached checks via round-robin on large lists while prioritizing preferred streamers', async () => {
    const requestedHandles: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL) => {
        const url = new URL(String(input));
        const handle = url.searchParams.get('uniqueId') ?? '';
        requestedHandles.push(handle);
        return { ok: true, status: 200, text: async () => JSON.stringify(offlinePayload(handle)) };
      }),
    );

    const list: StreamerConfig[] = [
      { ...streamer('vip'), preferred: true },
      ...Array.from({ length: 24 }, (_, idx) => streamer(`s${idx}`)),
    ];
    const monitor = new OnlineMonitor({
      settings: settingsWith({ provider: 'tiktok' }),
      logger,
      onStatuses: () => {},
      listStreamers: () => list,
      requestDelayMs: 0,
      maxUncachedPerPoll: 5,
    });

    try {
      await monitor.checkNow();
      expect(requestedHandles).toHaveLength(5);
      expect(requestedHandles).toContain('vip');
      expect(requestedHandles).toEqual(['vip', 's0', 's1', 's2', 's3']);

      requestedHandles.length = 0;
      await monitor.checkNow();
      expect(requestedHandles).toEqual(['vip', 's4', 's5', 's6', 's7']);
    } finally {
      monitor.stop();
      vi.unstubAllGlobals();
    }
  });

  it('skips scheduled background polls when shouldThrottle returns true but still allows checkNow', async () => {
    const fetchMock = vi.fn(async () => ({ ok: true, json: async () => ({ alice: true }) }));
    vi.stubGlobal('fetch', fetchMock);
    const monitor = new OnlineMonitor({
      settings: settingsWith({ provider: 'external', source_url: 'https://online.test', interval: 60 }),
      logger,
      onStatuses: () => {},
      shouldThrottle: () => true,
    });

    try {
      monitor.start();
      await monitor.whenIdle();
      expect(fetchMock).not.toHaveBeenCalled();

      await monitor.checkNow();
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      monitor.stop();
      vi.unstubAllGlobals();
    }
  });

  it('paces explicitly monitored streamers across monitored_cycle_minutes sorted by preferred, 7d runtime, and least recently checked', async () => {
    const requestedHandles: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL) => {
        const url = new URL(String(input));
        const handle = url.searchParams.get('uniqueId') ?? '';
        requestedHandles.push(handle);
        return { ok: true, status: 200, text: async () => JSON.stringify(offlinePayload(handle)) };
      }),
    );

    const runtime = new Map([
      ['low_rt', 120],
      ['high_rt', 7200],
      ['mid_rt', 1800],
    ]);
    const list: StreamerConfig[] = [
      { ...streamer('low_rt'), monitored: true, priority: 0 },
      { ...streamer('high_rt'), monitored: true, priority: 5 },
      { ...streamer('mid_rt'), monitored: true, priority: 1 },
      { ...streamer('extra_over_limit'), monitored: true, priority: 9 },
      streamer('unmarked_1'),
      streamer('unmarked_2'),
    ];
    const monitor = new OnlineMonitor({
      settings: settingsWith({
        provider: 'tiktok',
        interval: 60,
        monitored_limit: 3,
        monitored_cycle_minutes: 3,
      }),
      logger,
      onStatuses: () => {},
      listStreamers: () => list,
      requestDelayMs: 0,
      getRuntimeSeconds: (id) => runtime.get(id) ?? 0,
    });

    try {
      // Cycle 1: 3 watched streamers over 3 min at 60s interval -> 1 watched (highest runtime) + 1 gentle unmarked check.
      await monitor.checkNow();
      expect(requestedHandles).toEqual(['high_rt', 'unmarked_1']);

      // Cycle 2: next least-recently-checked watched (mid_rt) + next unmarked (unmarked_2).
      requestedHandles.length = 0;
      await monitor.checkNow();
      expect(requestedHandles).toEqual(['mid_rt', 'unmarked_2']);

      // Cycle 3: last watched within limit (low_rt), extra_over_limit stays excluded.
      requestedHandles.length = 0;
      await monitor.checkNow();
      expect(requestedHandles).toEqual(['low_rt', 'unmarked_1']);
    } finally {
      monitor.stop();
      vi.unstubAllGlobals();
    }
  });

  it('keeps polling monitored streamers gently while skipping unmarked checks when idle-throttled', async () => {
    const requestedHandles: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL) => {
        const url = new URL(String(input));
        const handle = url.searchParams.get('uniqueId') ?? '';
        requestedHandles.push(handle);
        return { ok: true, status: 200, text: async () => JSON.stringify(offlinePayload(handle)) };
      }),
    );

    const list: StreamerConfig[] = [
      { ...streamer('watched'), monitored: true },
      streamer('unmarked'),
    ];
    const monitor = new OnlineMonitor({
      settings: settingsWith({
        provider: 'tiktok',
        interval: 60,
        monitored_limit: 50,
        monitored_cycle_minutes: 10,
      }),
      logger,
      onStatuses: () => {},
      listStreamers: () => list,
      requestDelayMs: 0,
      shouldThrottle: () => true,
    });

    try {
      monitor.start();
      await monitor.whenIdle();
      expect(requestedHandles).toEqual(['watched']);
    } finally {
      monitor.stop();
      vi.unstubAllGlobals();
    }
  });
});
