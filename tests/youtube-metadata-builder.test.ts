import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/core/config/loader.js';
import {
  BroadcastTemplateSchema,
  DEFAULT_SETTINGS,
  StreamerSchema,
  resolvePreferredAutoMode,
} from '../src/core/config/schema.js';
import { EventBus } from '../src/core/events.js';
import { SettingsService } from '../src/core/store/settings-service.js';
import { StreamerStore } from '../src/core/store/streamer-store.js';
import { AutoLiveEngine } from '../src/core/autolive/engine.js';
import { buildBroadcastMetadata } from '../src/core/youtube/metadata-builder.js';
import { renderYouTubeThumbnailSlatePng } from '../src/core/youtube/thumbnail-slate.js';
import { YouTubeAuthStore } from '../src/core/youtube/auth-store.js';
import { YouTubeBroadcastStore } from '../src/core/youtube/broadcast-store.js';
import { YouTubeAuthService } from '../src/core/youtube/service.js';
import { buildServer } from '../src/api/server.js';
import { AuthSessionStore } from '../src/api/session-store.js';
import { LogRing } from '../src/utils/logger.js';
import { AsyncLock } from '../src/utils/process.js';
import { VERSION } from '../src/version.js';
import type { Supervisor } from '../src/core/supervisor/supervisor.js';

const logger = pino({ level: 'silent' });

describe('buildBroadcastMetadata (modular title & description)', () => {
  it('composes modular title & description and omits empty placeholder blocks', () => {
    const template = BroadcastTemplateSchema.parse({});
    const streamer = StreamerSchema.parse({
      id: 'alice',
      name: 'Alice',
      tiktok: '@alice_live',
    });

    const withoutTitle = buildBroadcastMetadata(template, {
      streamer,
      now: new Date('2026-06-15T18:30:00Z'),
    });
    expect(withoutTitle.title).toBe('Alice · LIVE');
    expect(withoutTitle.description).toContain('Willkommen im Live-Restream von Alice (@alice_live)!');
    expect(withoutTitle.description).not.toContain('TikTok-Titel:');
    expect(withoutTitle.description).toContain('#alice_live');

    const withTitleAndNote = buildBroadcastMetadata(template, {
      streamer: {
        ...streamer,
        youtube_description_note: 'Jeden Abend ab 20 Uhr Gaming!',
      },
      tiktokTitle: 'Ranked Grind',
      now: new Date('2026-06-15T18:30:00Z'),
    });
    expect(withTitleAndNote.title).toBe('Alice · Ranked Grind · LIVE');
    expect(withTitleAndNote.description).toContain('TikTok-Titel: Ranked Grind');
    expect(withTitleAndNote.description).toContain('Jeden Abend ab 20 Uhr Gaming!');
  });

  it('respects streamer title override, disabled modules and YouTube length limits', () => {
    const template = BroadcastTemplateSchema.parse({
      title_separator: ' | ',
      title_modules: [
        { id: 's', label: 'S', enabled: true, value: '{streamer}' },
        { id: 'x', label: 'X', enabled: false, value: 'HIDDEN' },
      ],
      description_modules: [
        { id: 'a', label: 'A', enabled: true, kind: 'custom', content: 'Erster Block' },
        { id: 'b', label: 'B', enabled: false, kind: 'custom', content: 'Ausgeschaltet' },
        { id: 'c', label: 'C', enabled: true, kind: 'custom', content: 'Zweiter Block' },
      ],
    });

    const res = buildBroadcastMetadata(template, {
      streamer: {
        id: 'bob',
        name: 'Bob',
        tiktok: 'bob',
        youtube_title_template: 'Spezial: {streamer} - ' + 'A'.repeat(120),
      },
    });
    expect(res.title.length).toBe(100);
    expect(res.title.startsWith('Spezial: Bob - ')).toBe(true);
    expect(res.description).toBe('Erster Block\n\nZweiter Block');
  });
});

describe('AutoLiveEngine semi mode', () => {
  it('starts preferred streamer only in idle and never interrupts running manual screens', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'relay-pref-idle-'));
    try {
      const store = new StreamerStore(
        join(dir, 'streamers.yml'),
        {
          streamers: [
            StreamerSchema.parse({
              id: 'pref1',
              name: 'Preferred 1',
              tiktok: 'pref1',
              youtube_key: 'yt-key',
              preferred: true,
              priority: 1,
              enabled: true,
            }),
          ],
          playlists: [],
        },
        logger,
      );

      const state: 'idle' | 'live' | 'paused' = 'idle';
      const activeStreamer: any = null;
      let manualScreen: 'pause' | 'startup' | null = 'pause';
      const settings = structuredClone(DEFAULT_SETTINGS);
      settings.online.enabled = true;
      settings.online.preferred_auto_mode = 'semi';
      settings.online.auto_switch_preferred = false;

      const startStreamerLocked = vi.fn().mockResolvedValue({});
      const engine = new AutoLiveEngine({
        lock: new AsyncLock(),
        store,
        logger,
        media: { file: null, currentPosition: () => 0 } as any,
        playlistController: { isAdvancePending: false, current: null } as any,
        isShuttingDown: () => false,
        getState: () => state,
        getSettings: () => settings,
        getActiveStreamer: () => activeStreamer,
        getActiveTitle: () => '',
        getOnline: () => ({ isOnline: () => true }) as any,
        getPauseController: () => ({ manualScreen, pauseReason: null, pauseRunning: false }) as any,
        getSinkController: () => ({ key: 'yt-key', running: false }) as any,
        setLastError: vi.fn(),
        resolvePlaylist: () => null,
        emitStreamers: vi.fn(),
        emitStatus: vi.fn(),
        start: vi.fn(),
        startStreamerLocked,
        startFileLocked: vi.fn(),
        stopInternalLocked: vi.fn(),
      });

      expect(resolvePreferredAutoMode(settings.online)).toBe('semi');

      // 1. Manual screen while idle -> must NOT interrupt
      await engine.evaluate();
      expect(startStreamerLocked).not.toHaveBeenCalled();

      // 2. Pure idle -> starts preferred streamer without setting returnTarget
      manualScreen = null;
      await engine.evaluate();
      expect(startStreamerLocked).toHaveBeenCalledTimes(1);
      expect(startStreamerLocked).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'pref1' }),
        expect.objectContaining({ key: 'yt-key', preservePreferredReturn: false }),
      );
      expect(engine.returnTarget).toBeNull();
      engine.dispose();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('starts preferred streamer in semi mode when state is error without an active source', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'relay-pref-error-'));
    try {
      const store = new StreamerStore(
        join(dir, 'streamers.yml'),
        {
          streamers: [
            StreamerSchema.parse({
              id: 'pref1',
              name: 'Preferred 1',
              tiktok: 'pref1',
              youtube_key: 'yt-key',
              preferred: true,
              priority: 1,
              enabled: true,
            }),
          ],
          playlists: [],
        },
        logger,
      );

      const settings = structuredClone(DEFAULT_SETTINGS);
      settings.online.enabled = true;
      settings.online.preferred_auto_mode = 'semi';
      settings.online.auto_switch_preferred = false;

      const startStreamerLocked = vi.fn().mockResolvedValue({});
      const engine = new AutoLiveEngine({
        lock: new AsyncLock(),
        store,
        logger,
        media: { file: null, currentPosition: () => 0 } as any,
        playlistController: { isAdvancePending: false, current: null } as any,
        isShuttingDown: () => false,
        getState: () => 'error',
        getSettings: () => settings,
        getActiveStreamer: () => null,
        getActiveTitle: () => '',
        getOnline: () => ({ isOnline: () => true }) as any,
        getPauseController: () => ({ manualScreen: null, pauseReason: null, pauseRunning: false }) as any,
        getSinkController: () => ({ key: 'yt-key', running: false }) as any,
        setLastError: vi.fn(),
        resolvePlaylist: () => null,
        emitStreamers: vi.fn(),
        emitStatus: vi.fn(),
        start: vi.fn(),
        startStreamerLocked,
        startFileLocked: vi.fn(),
        stopInternalLocked: vi.fn(),
      });

      await engine.evaluate();
      expect(startStreamerLocked).toHaveBeenCalledTimes(1);
      expect(startStreamerLocked).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'pref1' }),
        expect.objectContaining({ key: 'yt-key' }),
      );
      engine.dispose();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('YouTube auto_create_broadcast & metadata preview route', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('auto-creates and starts a broadcast with modular metadata on stream start', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'relay-yt-autocreate-'));
    let broadcastsStore: YouTubeBroadcastStore | undefined;
    try {
      const store = new YouTubeAuthStore(join(dir, 'yt-auth.json'), logger);
      store.write({
        version: 1,
        account: { channel_id: 'ch-1', channel_title: 'Channel' },
        tokens: {
          access_token: 'access-tok',
          refresh_token: 'refresh-tok',
          token_type: 'Bearer',
          expiry_date: Date.now() + 3_600_000,
          scope: 'https://www.googleapis.com/auth/youtube',
        },
        connected_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      });
      broadcastsStore = new YouTubeBroadcastStore(join(dir, 'yt-bc.json'), logger);
      const settings = structuredClone(DEFAULT_SETTINGS.youtube);
      settings.auto_transition = true;
      settings.auto_mode = 'relay_only';
      settings.auto_start = true;
      settings.auto_stop = true;
      settings.auto_create_broadcast = true;

      let insertedBody: Record<string, unknown> | null = null;
      const transitions: string[] = [];
      let thumbnailUploads = 0;

      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string | URL, init?: RequestInit) => {
          const url = String(input);
          if (url.includes('/upload/youtube/v3/thumbnails/set')) {
            thumbnailUploads += 1;
            return new Response(
              JSON.stringify({ items: [{ default: { url: 'https://img.example/thumb.png' } }] }),
              { status: 200 },
            );
          }
          if (url.includes('/liveStreams')) {
            return new Response(
              JSON.stringify({
                items: [{ id: 'stream-1', cdn: { ingestionInfo: { streamName: 'yt-key-1' } } }],
              }),
              { status: 200 },
            );
          }
          if (url.includes('/liveBroadcasts/bind')) {
            return new Response(JSON.stringify({ id: 'bc-created', contentDetails: { boundStreamId: 'stream-1' } }), {
              status: 200,
            });
          }
          if (url.includes('/liveBroadcasts/transition')) {
            transitions.push(url);
            return new Response(JSON.stringify({ id: 'bc-created', status: { lifeCycleStatus: 'live' } }), {
              status: 200,
            });
          }
          if (url.includes('/liveBroadcasts') && init?.method === 'POST') {
            insertedBody = JSON.parse(String(init.body));
            return new Response(
              JSON.stringify({
                id: 'bc-created',
                snippet: insertedBody?.snippet,
                status: { lifeCycleStatus: 'created', privacyStatus: 'unlisted' },
              }),
              { status: 200 },
            );
          }
          if (url.includes('/liveBroadcasts')) {
            return new Response(JSON.stringify({ items: [] }), { status: 200 });
          }
          return new Response('{}', { status: 200 });
        }),
      );

      const service = new YouTubeAuthService({
        config: {
          clientId: 'cid',
          clientSecret: 'csec',
          redirectUri: 'http://localhost:3000/api/youtube/oauth/callback',
        },
        store,
        broadcasts: broadcastsStore,
        logger,
        automation: () => settings,
      });

      const streamer = StreamerSchema.parse({
        id: 'alice',
        name: 'Alice',
        tiktok: 'alice_live',
        youtube_key: 'yt-key-1',
        youtube_description_note: 'Regie-Hinweis!',
      });

      await service.onStreamStarted('yt-key-1', {
        streamer,
        tiktokTitle: 'Late Night Talk',
      });

      expect(insertedBody).not.toBeNull();
      expect((insertedBody as any).snippet.title).toBe('Alice · Late Night Talk · LIVE');
      expect((insertedBody as any).snippet.description).toContain('Regie-Hinweis!');
      expect(broadcastsStore.ids().has('bc-created')).toBe(true);
      expect(transitions.some((u) => u.includes('broadcastStatus=live'))).toBe(true);
      expect(thumbnailUploads).toBe(1);
    } finally {
      await broadcastsStore?.flush();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('renders modular metadata via POST /api/youtube/metadata/preview and updates automation flags', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'relay-yt-preview-'));
    try {
      const config = loadConfig({ cwd: dir, env: { API_TOKEN: 'tok', LOG_LEVEL: 'silent' } });
      const store = new StreamerStore(
        config.paths.streamersFile,
        {
          streamers: [
            StreamerSchema.parse({
              id: 'alice',
              name: 'Alice',
              tiktok: 'alice',
              youtube_description_note: 'Custom Bio',
            }),
          ],
          playlists: [],
        },
        logger,
      );
      const settingsService = new SettingsService(config.paths.settingsFile, DEFAULT_SETTINGS, logger);
      const youtubeAuth = new YouTubeAuthService({
        config: config.youtube,
        store: new YouTubeAuthStore(join(config.paths.dataDir, 'yt-auth.json'), logger),
        logger,
        automation: () => settingsService.get().youtube,
      });

      const app = await buildServer({
        config,
        logger,
        store,
        settingsService,
        supervisor: {} as unknown as Supervisor,
        bus: new EventBus(),
        ring: new LogRing(),
        version: VERSION,
        authSessions: new AuthSessionStore(),
        youtubeAuth,
      });
      await app.ready();

      const auth = { authorization: 'Bearer tok' };
      const previewRes = await app.inject({
        method: 'POST',
        url: '/api/youtube/metadata/preview',
        headers: auth,
        payload: {
          streamer_id: 'alice',
          tiktok_title: 'Test Show',
        },
      });
      expect(previewRes.statusCode).toBe(200);
      expect(previewRes.json().title).toBe('Alice · Test Show · LIVE');
      expect(previewRes.json().description).toContain('Custom Bio');

      const autoPut = await app.inject({
        method: 'PUT',
        url: '/api/youtube/automation',
        headers: auth,
        payload: {
          mode: 'relay_only',
          auto_create_broadcast: true,
          default_privacy: 'public',
          broadcast_template: {
            description_modules: [
              { id: 'times', kind: 'timestamps', label: 'Zeitstempel', enabled: true, content: '' },
            ],
          },
        },
      });
      expect(autoPut.statusCode).toBe(200);
      expect(autoPut.json().auto_create_broadcast).toBe(true);
      expect(autoPut.json().default_privacy).toBe('public');
      const saved = settingsService.reload().youtube.broadcast_template;
      expect(saved.description_modules[0]?.kind).toBe('timestamps');
      const timelinePreview = await app.inject({
        method: 'POST',
        url: '/api/youtube/metadata/preview',
        headers: auth,
        payload: {},
      });
      expect(timelinePreview.json().description).toMatch(/^Zeitstempel\n00:00 Streamstart/);
      expect(buildBroadcastMetadata(saved, { streamer: store.require('alice') }).description).toBe('');

      const slateRes = await app.inject({
        method: 'POST',
        url: '/api/youtube/thumbnail/slate/preview',
        headers: auth,
        payload: {
          streamer_id: 'alice',
          tiktok_title: 'Test Show',
          badge: 'AUTOLIVE',
        },
      });
      expect(slateRes.statusCode).toBe(200);
      expect(slateRes.headers['content-type']).toContain('image/png');
      expect(slateRes.rawPayload.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');

      await app.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('renders a 1280x720 PNG thumbnail slate and enforces credit cooldown and budget guards on switch', async () => {
    const png = renderYouTubeThumbnailSlatePng({
      streamerName: 'Alice',
      handle: '@alice_live',
      title: 'Alice · Late Night · LIVE',
      badge: 'AUTOLIVE',
    });
    expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
    expect(png.readUInt32BE(16)).toBe(1280);
    expect(png.readUInt32BE(20)).toBe(720);

    const dir = mkdtempSync(join(tmpdir(), 'relay-yt-credits-'));
    let broadcastsStore: YouTubeBroadcastStore | undefined;
    try {
      let clockMs = Date.parse('2026-12-10T18:00:00Z');
      const store = new YouTubeAuthStore(join(dir, 'yt-auth.json'), logger);
      store.write({
        version: 1,
        account: { channel_id: 'ch-1', channel_title: 'Channel' },
        tokens: {
          access_token: 'access-tok',
          refresh_token: 'refresh-tok',
          token_type: 'Bearer',
          expiry_date: clockMs + 3_600_000,
          scope: 'https://www.googleapis.com/auth/youtube',
        },
        connected_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      });
      broadcastsStore = new YouTubeBroadcastStore(join(dir, 'yt-bc.json'), logger);
      const settings = structuredClone(DEFAULT_SETTINGS.youtube);
      settings.auto_transition = true;
      settings.auto_mode = 'relay_only';
      settings.auto_create_broadcast = true;
      settings.auto_update_metadata = true;
      settings.metadata_update_cooldown_seconds = 120;
      settings.auto_thumbnail = false;
      settings.metadata_daily_credit_limit = 50;

      const updatedTitles: string[] = [];

      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string | URL, init?: RequestInit) => {
          const url = String(input);
          if (url.includes('/liveStreams')) {
            return new Response(
              JSON.stringify({
                items: [{ id: 'stream-1', cdn: { ingestionInfo: { streamName: 'yt-key-1' } } }],
              }),
              { status: 200 },
            );
          }
          if (url.includes('/liveBroadcasts/bind')) {
            return new Response(JSON.stringify({ id: 'bc-1', contentDetails: { boundStreamId: 'stream-1' } }), {
              status: 200,
            });
          }
          if (url.includes('/liveBroadcasts/transition')) {
            return new Response(JSON.stringify({ id: 'bc-1', status: { lifeCycleStatus: 'live' } }), {
              status: 200,
            });
          }
          if (url.includes('/liveBroadcasts') && init?.method === 'POST') {
            const body = JSON.parse(String(init.body));
            return new Response(
              JSON.stringify({
                id: 'bc-1',
                snippet: body.snippet,
                status: { lifeCycleStatus: 'created', privacyStatus: 'unlisted' },
              }),
              { status: 200 },
            );
          }
          if (url.includes('/liveBroadcasts') && init?.method === 'PUT') {
            const body = JSON.parse(String(init.body));
            updatedTitles.push(body.snippet.title);
            return new Response(
              JSON.stringify({
                id: 'bc-1',
                snippet: body.snippet,
                status: { lifeCycleStatus: 'live', privacyStatus: 'unlisted' },
              }),
              { status: 200 },
            );
          }
          if (url.includes('/liveBroadcasts')) {
            return new Response(JSON.stringify({ items: [] }), { status: 200 });
          }
          return new Response('{}', { status: 200 });
        }),
      );

      const service = new YouTubeAuthService({
        config: {
          clientId: 'cid',
          clientSecret: 'csec',
          redirectUri: 'http://localhost:3000/api/youtube/oauth/callback',
        },
        store,
        broadcasts: broadcastsStore,
        logger,
        automation: () => settings,
        now: () => clockMs,
      });

      const alice = StreamerSchema.parse({ id: 'alice', name: 'Alice', tiktok: 'alice' });
      const bob = StreamerSchema.parse({ id: 'bob', name: 'Bob', tiktok: 'bob' });
      const carol = StreamerSchema.parse({ id: 'carol', name: 'Carol', tiktok: 'carol' });

      await service.onStreamStarted('yt-key-1', { streamer: alice, tiktokTitle: 'Show A' });

      // Same streamer + same title -> diff guard saves 50 credits
      clockMs += 1000;
      await service.onStreamerChanged('yt-key-1', { streamer: alice, tiktokTitle: 'Show A' });
      expect(updatedTitles).toEqual([]);

      // Switch to Bob -> 1 update (50 auto credits)
      clockMs += 1000;
      await service.onStreamerChanged('yt-key-1', { streamer: bob, tiktokTitle: 'Show B' });
      expect(updatedTitles).toEqual(['Bob · Show B · LIVE']);
      expect(service.quotaStatus().auto_update_used_today).toBe(50);

      // Immediate switch to Carol inside 120s cooldown -> skipped
      clockMs += 10_000;
      await service.onStreamerChanged('yt-key-1', { streamer: carol, tiktokTitle: 'Show C' });
      expect(updatedTitles).toEqual(['Bob · Show B · LIVE']);

      // Past cooldown, but daily credit limit (50) reached -> still skipped
      clockMs += 200_000;
      await service.onStreamerChanged('yt-key-1', { streamer: carol, tiktokTitle: 'Show C' });
      expect(updatedTitles).toEqual(['Bob · Show B · LIVE']);
    } finally {
      await broadcastsStore?.flush();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('ignores same-streamer reconnects/restarts and freezes {time} to broadcast start time', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'relay-yt-reconnect-guard-'));
    let broadcastsStore1: YouTubeBroadcastStore | undefined;
    let broadcastsStore2: YouTubeBroadcastStore | undefined;
    try {
      let clockMs = Date.parse('2026-12-10T14:00:00Z'); // 15:00 Europe/Berlin
      const store = new YouTubeAuthStore(join(dir, 'yt-auth.json'), logger);
      store.write({
        version: 1,
        account: { channel_id: 'ch-1', channel_title: 'Channel' },
        tokens: {
          access_token: 'access-tok',
          refresh_token: 'refresh-tok',
          token_type: 'Bearer',
          expiry_date: clockMs + 86_400_000,
          scope: 'https://www.googleapis.com/auth/youtube',
        },
        connected_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      });
      const bcPath = join(dir, 'yt-bc.json');
      broadcastsStore1 = new YouTubeBroadcastStore(bcPath, logger);

      const settings = structuredClone(DEFAULT_SETTINGS.youtube);
      settings.auto_transition = true;
      settings.auto_mode = 'relay_only';
      settings.auto_create_broadcast = true;
      settings.auto_thumbnail = false;
      settings.metadata_update_mode = 'on_streamer_change';
      settings.metadata_time_mode = 'broadcast_start';
      settings.metadata_preserve_live_on_reconnect = true;
      settings.broadcast_template = {
        ...structuredClone(DEFAULT_SETTINGS.youtube.broadcast_template),
        title_modules: [
          { id: 'streamer', label: 'Streamer', enabled: true, value: 'AUTOLIVE: {streamer}' },
          { id: 'time', label: 'Zeit', enabled: true, value: '{time}' },
        ],
      };

      const startIso = new Date(clockMs).toISOString();
      let currentTitle = 'AUTOLIVE: Alice · 15:00';
      const putTitles: string[] = [];

      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string | URL, init?: RequestInit) => {
          const url = String(input);
          if (url.includes('/liveStreams')) {
            return new Response(
              JSON.stringify({
                items: [{ id: 'stream-1', cdn: { ingestionInfo: { streamName: 'yt-key-1' } } }],
              }),
              { status: 200 },
            );
          }
          if (url.includes('/liveBroadcasts/bind')) {
            return new Response(JSON.stringify({ id: 'bc-1', contentDetails: { boundStreamId: 'stream-1' } }), {
              status: 200,
            });
          }
          if (url.includes('/liveBroadcasts/transition')) {
            return new Response(JSON.stringify({ id: 'bc-1', status: { lifeCycleStatus: 'live' } }), {
              status: 200,
            });
          }
          if (url.includes('/liveBroadcasts') && init?.method === 'POST') {
            const body = JSON.parse(String(init.body));
            currentTitle = body.snippet.title;
            return new Response(
              JSON.stringify({
                id: 'bc-1',
                snippet: body.snippet,
                status: { lifeCycleStatus: 'created', privacyStatus: 'unlisted' },
              }),
              { status: 200 },
            );
          }
          if (url.includes('/liveBroadcasts') && init?.method === 'PUT') {
            const body = JSON.parse(String(init.body));
            currentTitle = body.snippet.title;
            putTitles.push(currentTitle);
            return new Response(
              JSON.stringify({
                id: 'bc-1',
                snippet: body.snippet,
                status: { lifeCycleStatus: 'live', privacyStatus: 'unlisted' },
              }),
              { status: 200 },
            );
          }
          if (url.includes('/liveBroadcasts')) {
            return new Response(
              JSON.stringify({
                items: [
                  {
                    id: 'bc-1',
                    snippet: {
                      title: currentTitle,
                      description: '',
                      scheduledStartTime: startIso,
                      actualStartTime: startIso,
                    },
                    status: { lifeCycleStatus: 'live', privacyStatus: 'unlisted' },
                    contentDetails: { boundStreamId: 'stream-1' },
                  },
                ],
              }),
              { status: 200 },
            );
          }
          return new Response('{}', { status: 200 });
        }),
      );

      const alice = StreamerSchema.parse({ id: 'alice', name: 'Alice', tiktok: 'alice' });
      const bob = StreamerSchema.parse({ id: 'bob', name: 'Bob', tiktok: 'bob' });

      // Simulate existing broadcast already live and recorded for Alice
      broadcastsStore1.upsert({
        id: 'bc-1',
        stream_id: 'stream-1',
        title: currentTitle,
        scheduled_start: startIso,
        actual_start: startIso,
        created_at: startIso,
        status: 'live',
        streamer_id: 'alice',
      });
      await broadcastsStore1.flush();

      // Restart simulation: fresh store & fresh YouTubeAuthService 45 minutes later
      clockMs += 45 * 60_000; // 15:45 Europe/Berlin
      broadcastsStore2 = new YouTubeBroadcastStore(bcPath, logger);
      const service2 = new YouTubeAuthService({
        config: {
          clientId: 'cid',
          clientSecret: 'csec',
          redirectUri: 'http://localhost:3000/api/youtube/oauth/callback',
        },
        store,
        broadcasts: broadcastsStore2,
        logger,
        automation: () => settings,
        now: () => clockMs,
      });

      // Same streamer re-attaches on start/reconnect -> must NOT rewrite title with 15:45
      await service2.onStreamStarted('yt-key-1', { streamer: alice });
      await service2.onStreamerChanged('yt-key-1', { streamer: alice });
      expect(putTitles).toEqual([]);

      // Real streamer switch to Bob -> updates streamer name while keeping broadcast_start {time} (15:00)
      await service2.onStreamerChanged('yt-key-1', { streamer: bob });
      expect(putTitles).toEqual(['AUTOLIVE: Bob · 15:00']);

      // metadata_update_mode: 'off' prevents further updates
      clockMs += 200_000;
      settings.metadata_update_mode = 'off';
      await service2.onStreamerChanged('yt-key-1', { streamer: alice });
      expect(putTitles).toEqual(['AUTOLIVE: Bob · 15:00']);
    } finally {
      await broadcastsStore1?.flush();
      await broadcastsStore2?.flush();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
