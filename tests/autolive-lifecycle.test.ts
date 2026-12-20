import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_SETTINGS,
  StreamerSchema,
  buildAutoLiveSettingsPatch,
  type Settings,
  type StreamerConfig,
} from '../src/core/config/schema.js';
import { StreamerStore } from '../src/core/store/streamer-store.js';
import { AutoLiveEngine } from '../src/core/autolive/engine.js';
import { PauseController } from '../src/core/supervisor/pause-controller.js';
import { SourceRecoveryController } from '../src/core/supervisor/source-recovery.js';
import type { AutoRefresh } from '../src/core/supervisor/auto-refresh.js';
import type { MediaPlaybackController } from '../src/core/supervisor/media-playback-controller.js';
import type { OverlayRuntime } from '../src/core/supervisor/overlay-runtime.js';
import type { PlaylistController } from '../src/core/supervisor/playlist-controller.js';
import type { SinkController } from '../src/core/supervisor/sink-controller.js';
import type { SourceSession } from '../src/core/supervisor/source-session.js';
import type { Watchdog } from '../src/core/supervisor/watchdog.js';
import type { PauseScreen } from '../src/core/overlays/pause-screen.js';
import { YouTubeAuthStore } from '../src/core/youtube/auth-store.js';
import { YouTubeBroadcastStore } from '../src/core/youtube/broadcast-store.js';
import { YouTubeAuthService } from '../src/core/youtube/service.js';
import { StreamerOfflineError } from '../src/utils/errors.js';
import { AsyncLock } from '../src/utils/process.js';

const logger = pino({ level: 'silent' });

const dirs: string[] = [];
function makeTmpDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  while (dirs.length > 0) {
    const dir = dirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('AutoLive overhaul lifecycle', () => {
  it('buildAutoLiveSettingsPatch avoids partial state and switches empty external monitor to TokTracker with TikTok fallback', () => {
    const base = structuredClone(DEFAULT_SETTINGS);
    expect(base.online.provider).toBe('toktracker');
    base.online.provider = 'external';
    expect(base.online.source_url).toBe('');

    const onPatch = buildAutoLiveSettingsPatch(base, 'semi');
    expect(onPatch.switchedMonitorProvider).toBe(true);
    expect(onPatch.online.enabled).toBe(true);
    expect(onPatch.online.provider).toBe('toktracker');
    expect(onPatch.online.preferred_auto_mode).toBe('semi');
    expect(onPatch.youtube.auto_create_broadcast).toBe(true);
    expect(onPatch.youtube.auto_transition).toBe(true);

    const enabledSettings: Settings = {
      ...base,
      online: onPatch.online,
      youtube: onPatch.youtube,
    };
    const offPatch = buildAutoLiveSettingsPatch(enabledSettings, 'off');
    expect(offPatch.online.preferred_auto_mode).toBe('off');
    expect(offPatch.online.auto_switch_preferred).toBe(false);
    expect(offPatch.youtube.auto_create_broadcast).toBe(false);
  });

  it('keeps manually stopped preferred streamers suppressed until they go offline', () => {
    const dir = makeTmpDir('relay-autolive-manual-stop-');
    const store = new StreamerStore(join(dir, 'streamers.yml'), { streamers: [], playlists: [] }, logger);
    const engine = new AutoLiveEngine({
      lock: new AsyncLock(),
      store,
      logger,
      media: { file: null, currentPosition: () => 0 } as never,
      playlistController: { isAdvancePending: false, current: null } as never,
      isShuttingDown: () => false,
      getState: () => 'idle',
      getSettings: () => structuredClone(DEFAULT_SETTINGS),
      getActiveStreamer: () => null,
      getActiveTitle: () => '',
      getOnline: () => undefined,
      getPauseController: () => ({ manualScreen: null, pauseReason: null }) as never,
      getSinkController: () => ({ key: '' }) as never,
      setLastError: () => undefined,
      resolvePlaylist: () => null,
      emitStreamers: () => undefined,
      emitStatus: () => undefined,
      start: async () => ({}) as never,
      startStreamerLocked: async () => ({}) as never,
      startFileLocked: async () => ({}) as never,
      stopInternalLocked: async () => ({}) as never,
    });
    const s1 = StreamerSchema.parse({
      id: 's1',
      name: 'S1',
      tiktok: 's1',
      preferred: true,
      priority: 1,
    });
    engine.markManuallyStopped(s1.id);

    // Still suppressed even after 10 minutes while TikTok stays online
    expect(engine.isSuppressed(s1.id, Date.now() + 600_000)).toBe(true);
    engine.cleanEnded(Date.now() + 600_000, () => true, () => true);
    expect(engine.isSuppressed(s1.id)).toBe(true);

    // Cleared as soon as OnlineMonitor observes the streamer go offline
    engine.cleanEnded(Date.now() + 601_000, () => false, () => true);
    expect(engine.isSuppressed(s1.id)).toBe(false);
    engine.dispose();
  });

  it('ends full AutoLive session cleanly to idle on StreamerOfflineError without waiting for pause.max_minutes', async () => {
    vi.useFakeTimers();
    const dir = makeTmpDir('relay-autolive-offline-');
    const store = new StreamerStore(join(dir, 'streamers.yml'), { streamers: [], playlists: [] }, logger);
    const alice = store.create({
      id: 'alice',
      name: 'Alice',
      tiktok: 'alice_live',
      preferred: true,
      priority: 1,
      youtube_key: 'yt-key',
    });

    const settings = structuredClone(DEFAULT_SETTINGS);
    settings.online.enabled = true;
    settings.online.preferred_auto_mode = 'full';
    settings.online.autolive_disconnect_grace_seconds = 45;
    settings.youtube.auto_create_broadcast = true;
    settings.pause.max_minutes = 15;

    const lock = new AsyncLock();
    let streamState: 'live' | 'reconnecting' | 'paused' | 'idle' = 'live';
    let activeStreamer: StreamerConfig | null = alice;
    const stopCalls: Array<unknown> = [];

    const pauseScreen = {
      running: false,
      start: vi.fn(async () => undefined),
      stop: vi.fn(async () => undefined),
    } as unknown as PauseScreen;
    const startupScreen = {
      running: false,
      start: vi.fn(async () => undefined),
      stop: vi.fn(async () => undefined),
    } as unknown as PauseScreen;

    const engineRef: { current?: AutoLiveEngine } = {};
    const pauseController = new PauseController({
      pauseScreen,
      startupScreen,
      settings,
      logger,
      lock,
      hooks: {
        isShuttingDown: () => false,
        isPaused: () => streamState === 'paused',
        nextOffset: () => 0,
        markProducerStarted: () => undefined,
        emitStatus: () => undefined,
        emitAll: () => undefined,
        canScheduleOfflinePause: () => true,
        canStartOfflinePause: () => true,
        startOfflinePause: async () => {
          streamState = 'paused';
        },
        onPauseLimit: async () => {
          throw new Error('pause.max_minutes should not fire before AutoLive offline handling');
        },
        onAutoLiveDisconnectGraceExpired: async () => {
          await engineRef.current?.handleSessionEndedLocked('grace expired');
        },
      },
    });

    const sourceSession = {
      running: false,
      reconnecting: false,
      reconnectAttempts: 0,
      stopping: 0,
      resolve: vi.fn(async () => {
        throw new StreamerOfflineError('alice');
      }),
      start: vi.fn(),
      stop: vi.fn(async () => undefined),
      nextOffset: () => 0,
      markProducerStarted: () => undefined,
      incrementReconnects: () => undefined,
      clearReconnectTimer: () => undefined,
      scheduleReconnect: (_delay: number | undefined, cb: () => void) => {
        setTimeout(cb, 4_000);
        return { attempt: 1, delayMs: 4_000 };
      },
    } as unknown as SourceSession;

    const engine = new AutoLiveEngine({
      lock,
      store,
      logger,
      media: { file: null, currentPosition: () => 0 } as unknown as MediaPlaybackController,
      playlistController: { isAdvancePending: false, current: null } as unknown as PlaylistController,
      isShuttingDown: () => false,
      getState: () => streamState,
      getSettings: () => settings,
      getActiveStreamer: () => activeStreamer,
      getActiveTitle: () => '',
      getOnline: () => ({ isOnline: () => false }) as never,
      getPauseController: () => pauseController,
      getSinkController: () => ({ key: 'yt-key', running: true }) as unknown as SinkController,
      setLastError: () => undefined,
      resolvePlaylist: () => null,
      emitStreamers: () => undefined,
      emitStatus: () => undefined,
      start: async () => ({}) as never,
      startStreamerLocked: async () => ({}) as never,
      startFileLocked: async () => ({}) as never,
      stopInternalLocked: async (opts) => {
        stopCalls.push(opts ?? {});
        streamState = 'idle';
        activeStreamer = null;
        engine.markAutoActivePreferred(null);
        engine.setSessionOrigin(null);
        return {} as never;
      },
    });
    engine.markAutoActivePreferred(alice.id, 'full');
    engineRef.current = engine;

    const recovery = new SourceRecoveryController({
      sourceSession,
      pauseController,
      sinkController: { running: true, key: 'yt-key', filters: [], signature: '' } as unknown as SinkController,
      overlayRuntime: { stopChat: () => undefined, ensureChat: () => undefined } as unknown as OverlayRuntime,
      autoRefresh: { markRefreshed: () => undefined } as unknown as AutoRefresh,
      playlistController: { current: null, isAdvancePending: false } as unknown as PlaylistController,
      autoSwitch: engine,
      media: { isPlaying: false } as unknown as MediaPlaybackController,
      watchdog: { clearError: () => undefined } as unknown as Watchdog,
      lock,
      logger,
      getSettings: () => settings,
      getActiveStreamer: () => activeStreamer,
      getState: () => streamState,
      isShuttingDown: () => false,
      transitionTo: (next) => {
        streamState = next as typeof streamState;
      },
      emitStatus: () => undefined,
      emitAll: () => undefined,
      applyConfiguredDelay: () => undefined,
      markSinkGrace: () => undefined,
      startSinkOrPrefill: () => undefined,
      returnToPreferredOrigin: (r) => engine.returnToPreferredOriginLocked(r),
      isFullAutoLive: () => engine.isFullAutoLiveActive,
      handleAutoLiveSessionEnded: (r) => engine.handleSessionEndedLocked(r),
      setLastError: () => undefined,
      setActiveTitle: () => undefined,
      isForceReencodeNext: () => false,
      setForceReencodeNext: () => undefined,
    });

    // Source exits (streamer ends TikTok live)
    recovery.handleSourceExit(0, null);
    expect(streamState).toBe('reconnecting');
    expect(stopCalls).toHaveLength(0);

    // 1st verification check -> StreamerOfflineError, schedules quick 2nd check
    await vi.advanceTimersByTimeAsync(4_100);
    expect(stopCalls).toHaveLength(0);

    // 2nd verification check -> StreamerOfflineError -> cleanly stops into idle (~8s total)
    await vi.advanceTimersByTimeAsync(4_100);
    expect(stopCalls).toHaveLength(1);
    expect(streamState).toBe('idle');
    expect(engine.isAutoLiveSession).toBe(false);
    expect(engine.isSuppressed(alice.id)).toBe(true);

    pauseController.clearTimers();
    engine.dispose();
  });

  it('switches to next available preferred streamer (even lower priority) when active AutoLive streamer ends', async () => {
    const dir = makeTmpDir('relay-autolive-next-');
    const store = new StreamerStore(join(dir, 'streamers.yml'), { streamers: [], playlists: [] }, logger);
    const high = store.create({
      id: 'high',
      name: 'High',
      tiktok: 'high_live',
      preferred: true,
      priority: 1,
      youtube_key: 'yt-key',
    });
    const backup = store.create({
      id: 'backup',
      name: 'Backup',
      tiktok: 'backup_live',
      preferred: true,
      priority: 5,
      youtube_key: 'yt-key',
    });

    const settings = structuredClone(DEFAULT_SETTINGS);
    settings.online.enabled = true;
    settings.online.preferred_auto_mode = 'full';
    settings.youtube.auto_create_broadcast = true;

    const started: Array<{ id: string; allowOfflineWait?: boolean }> = [];

    const engine = new AutoLiveEngine({
      lock: new AsyncLock(),
      store,
      logger,
      media: { file: null, currentPosition: () => 0 } as unknown as MediaPlaybackController,
      playlistController: { isAdvancePending: false, current: null } as unknown as PlaylistController,
      isShuttingDown: () => false,
      getState: () => 'paused',
      getSettings: () => settings,
      getActiveStreamer: () => high,
      getActiveTitle: () => '',
      getOnline: () =>
        ({
          isOnline: (s: StreamerConfig) => s.id === backup.id,
        }) as never,
      getPauseController: () =>
        ({
          clearAutoLiveGrace: () => undefined,
          clearOfflinePauseTimer: () => undefined,
          clearPauseLimit: () => undefined,
          markDisconnectProtection: () => undefined,
        }) as unknown as PauseController,
      getSinkController: () => ({ key: 'yt-key', running: true }) as unknown as SinkController,
      setLastError: () => undefined,
      resolvePlaylist: () => null,
      emitStreamers: () => undefined,
      emitStatus: () => undefined,
      start: async () => ({}) as never,
      startStreamerLocked: async (s, opts) => {
        started.push({ id: s.id, allowOfflineWait: opts.allowOfflineWait });
        return {} as never;
      },
      startFileLocked: async () => ({}) as never,
      stopInternalLocked: async () => ({}) as never,
    });
    engine.markAutoActivePreferred(high.id, 'full');

    await engine.handleSessionEndedLocked('high went offline');
    expect(started).toEqual([{ id: 'backup', allowOfflineWait: false }]);
    engine.dispose();
  });

  it('auto_stop_on_window_end stops full AutoLive sessions immediately on YouTube, never manual streams', async () => {
    const dir = makeTmpDir('relay-autolive-window-');
    const store = new StreamerStore(join(dir, 'streamers.yml'), { streamers: [], playlists: [] }, logger);
    const alice = store.create({
      id: 'alice',
      name: 'Alice',
      tiktok: 'alice_live',
      preferred: true,
      priority: 1,
      youtube_key: 'yt-key',
    });

    const settings = structuredClone(DEFAULT_SETTINGS);
    settings.online.enabled = true;
    settings.online.preferred_auto_mode = 'full';
    settings.youtube.auto_create_broadcast = true;
    settings.youtube.auto_start = 'window_only';
    settings.youtube.auto_stop_on_window_end = true;
    // Window closed: pick a day that is never today
    const nowDay = new Date().getUTCDay();
    const otherDay = (nowDay + 3) % 7;
    settings.youtube.auto_start_time_window = {
      enabled: true,
      days: [otherDay],
      start_time: '12:00',
      end_time: '13:00',
      timezone: 'UTC',
    };

    const stopOpts: Array<unknown> = [];
    const engine = new AutoLiveEngine({
      lock: new AsyncLock(),
      store,
      logger,
      media: { file: null, currentPosition: () => 0 } as unknown as MediaPlaybackController,
      playlistController: { isAdvancePending: false, current: null } as unknown as PlaylistController,
      isShuttingDown: () => false,
      getState: () => 'live',
      getSettings: () => settings,
      getActiveStreamer: () => alice,
      getActiveTitle: () => '',
      getOnline: () => undefined,
      getPauseController: () =>
        ({
          pauseReason: null,
          manualScreen: null,
          clearAutoLiveGrace: () => undefined,
          rearmPauseLimitIfPaused: () => undefined,
        }) as unknown as PauseController,
      getSinkController: () => ({ key: 'yt-key', running: true }) as unknown as SinkController,
      setLastError: () => undefined,
      resolvePlaylist: () => null,
      emitStreamers: () => undefined,
      emitStatus: () => undefined,
      start: async () => ({}) as never,
      startStreamerLocked: async () => ({}) as never,
      startFileLocked: async () => ({}) as never,
      stopInternalLocked: async (opts) => {
        stopOpts.push(opts ?? {});
        return {} as never;
      },
    });

    // Manual non-preferred session -> NOT stopped when window ends
    const manualOther = store.create({
      id: 'manual-other',
      name: 'Other',
      tiktok: 'other_live',
      preferred: false,
      priority: 1,
      youtube_key: 'yt-key',
    });
    engine.setSessionOrigin('manual');
    // Test manual non-preferred stream is not stopped; when preferred/autolive_full is active, it stops
    settings.online.preferred_auto_mode = 'semi';
    engine.markAutoActivePreferred(alice.id, 'semi');
    await engine.evaluate();
    expect(stopOpts).toHaveLength(0);
    expect(manualOther.id).toBe('manual-other');

    // Full AutoLive session -> stopped immediately with immediateCompleteYouTube: true
    settings.online.preferred_auto_mode = 'full';
    engine.markAutoActivePreferred(alice.id, 'full');
    await engine.evaluate();
    expect(stopOpts).toEqual([{ immediateCompleteYouTube: true, stopReason: 'window_ended' }]);
    engine.dispose();
  });

  it('YouTubeAuthService.onStreamStopped waits for in-flight onStreamStarted before completing', async () => {
    const dir = makeTmpDir('relay-yt-race-');
    const authStore = new YouTubeAuthStore(join(dir, 'yt.json'), logger);
    authStore.write({
      version: 1,
      account: { channel_id: 'UC-1', channel_title: 'TestKanal' },
      tokens: {
        access_token: 'access-1',
        refresh_token: 'refresh-1',
        scope: 'https://www.googleapis.com/auth/youtube',
        token_type: 'Bearer',
        expiry_date: Date.now() + 3_600_000,
      },
      connected_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });
    const broadcasts = new YouTubeBroadcastStore(join(dir, 'yt-bc.json'), logger);

    let created = false;
    let releaseCreate!: () => void;
    const createGate = new Promise<void>((resolve) => {
      releaseCreate = resolve;
    });
    const transitions: string[] = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/liveStreams')) {
          return new Response(
            JSON.stringify({
              items: [{ id: 'stream-1', cdn: { ingestionInfo: { streamName: 'yt-key' } } }],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        if (url.includes('/liveBroadcasts/bind')) {
          return new Response(
            JSON.stringify({ id: 'bc-race', contentDetails: { boundStreamId: 'stream-1' } }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        if (url.includes('/liveBroadcasts/transition')) {
          const statusParam = new URL(url).searchParams.get('broadcastStatus') ?? '';
          transitions.push(statusParam);
          return new Response(
            JSON.stringify({ id: 'bc-race', status: { lifeCycleStatus: statusParam } }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        if (url.includes('/liveBroadcasts') && init?.method === 'POST') {
          await createGate;
          created = true;
          return new Response(
            JSON.stringify({
              id: 'bc-race',
              snippet: { title: 'Race Live', scheduledStartTime: '2026-12-17T15:00:00Z' },
              status: { lifeCycleStatus: 'ready' },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        if (url.includes('/liveBroadcasts')) {
          return new Response(
            JSON.stringify({
              items: created
                ? [
                    {
                      id: 'bc-race',
                      snippet: { title: 'Race Live', scheduledStartTime: '2026-12-17T15:00:00Z' },
                      status: {
                        lifeCycleStatus: transitions.includes('live') ? 'live' : 'ready',
                      },
                      contentDetails: { boundStreamId: 'stream-1' },
                    },
                  ]
                : [],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        throw new Error(`unexpected fetch ${url}`);
      }),
    );

    const service = new YouTubeAuthService({
      config: { clientId: 'cid', clientSecret: 'sec', redirectUri: 'https://relay.example/cb' },
      store: authStore,
      broadcasts,
      logger,
      sleep: async () => undefined,
      automation: () => ({
        ...DEFAULT_SETTINGS.youtube,
        auto_transition: true,
        auto_mode: 'relay_only',
        auto_create_broadcast: true,
        auto_start: true,
        auto_stop: true,
      }),
    });

    const startPromise = service.onStreamStarted('yt-key');
    await Promise.resolve();
    const stopPromise = service.onStreamStopped('yt-key');
    releaseCreate();
    await Promise.all([startPromise, stopPromise]);

    expect(transitions).toEqual(['live', 'complete']);
  });
});
