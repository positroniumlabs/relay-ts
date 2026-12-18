import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_SETTINGS,
  StreamerSchema,
  resolveAutoLiveMode,
  resolveYouTubeAutoStartMode,
  resolveYouTubeAutoStopMode,
  type Settings,
  type StreamerConfig,
} from '../src/core/config/schema.js';
import { SettingsService } from '../src/core/store/settings-service.js';
import { StreamerStore } from '../src/core/store/streamer-store.js';
import { AutoLiveEngine } from '../src/core/autolive/engine.js';
import type { PauseController } from '../src/core/supervisor/pause-controller.js';
import type { PlaylistController } from '../src/core/supervisor/playlist-controller.js';
import type { SinkController } from '../src/core/supervisor/sink-controller.js';
import type { MediaPlaybackController } from '../src/core/supervisor/media-playback-controller.js';
import { StreamerOfflineError } from '../src/utils/errors.js';
import { AsyncLock } from '../src/utils/process.js';
import {
  automationPolicy,
  isWithinAutoStartWindow,
  pickBroadcastToStart,
  type AutomationSettings,
} from '../src/core/youtube/automation.js';
import { YouTubeAuthStore } from '../src/core/youtube/auth-store.js';
import { YouTubeBroadcastStore } from '../src/core/youtube/broadcast-store.js';
import {
  YouTubeAuthService,
  type YouTubeAutomationHistoryEntry,
} from '../src/core/youtube/service.js';

const logger = pino({ level: 'silent' });

const CREDENTIALS = {
  clientId: 'client-id.apps.googleusercontent.com',
  clientSecret: 'GOCSPX-secret',
  redirectUri: 'https://relay.example/api/youtube/oauth/callback',
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function makeConnectedAuthService(options: {
  automation: () => AutomationSettings;
  isAssistMode?: () => boolean;
  onAutomationEvent?: (entry: YouTubeAutomationHistoryEntry) => void;
}) {
  const dir = mkdtempSync(join(tmpdir(), 'relay-autolive-116-'));
  const authStore = new YouTubeAuthStore(join(dir, 'yt-auth.json'), logger);
  authStore.write({
    version: 1,
    account: { channel_id: 'UC-1', channel_title: 'TestKanal' },
    tokens: {
      access_token: 'access-1',
      refresh_token: 'refresh-1',
      scope: 'https://www.googleapis.com/auth/youtube.force-ssl',
      token_type: 'Bearer',
      expiry_date: Date.now() + 3_600_000,
    },
    connected_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  });
  const broadcasts = new YouTubeBroadcastStore(join(dir, 'yt-bc.json'), logger);
  let now = Date.UTC(2026, 0, 5, 19, 0, 0); // Monday 19:00 UTC = 20:00 Europe/Berlin
  const sleeps: number[] = [];
  const service = new YouTubeAuthService({
    config: CREDENTIALS,
    store: authStore,
    broadcasts,
    logger,
    now: () => now,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    automation: options.automation,
    isAssistMode: options.isAssistMode,
    onAutomationEvent: options.onAutomationEvent
      ? (entry) => options.onAutomationEvent!(entry)
      : undefined,
  });
  return {
    service,
    broadcasts,
    sleeps,
    setNow: (ms: number) => {
      now = ms;
    },
    advance: (ms: number) => {
      now += ms;
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('AutoLive configurability & Assist mode (#116)', () => {
  it('resolves backwards-compatible boolean/enum auto_start, auto_stop and assist mode', () => {
    expect(resolveYouTubeAutoStartMode(true)).toBe('always');
    expect(resolveYouTubeAutoStartMode(false)).toBe('off');
    expect(resolveYouTubeAutoStartMode('window_only')).toBe('window_only');
    expect(resolveYouTubeAutoStopMode(true)).toBe('always');
    expect(resolveYouTubeAutoStopMode(false)).toBe('off');
    expect(resolveYouTubeAutoStopMode('idle_only')).toBe('idle_only');

    const settings = structuredClone(DEFAULT_SETTINGS);
    settings.online.enabled = true;
    settings.online.preferred_auto_mode = 'assist';
    settings.youtube.auto_create_broadcast = false;
    settings.youtube.auto_transition = true;
    // Assist mode is active even when auto_create_broadcast is disabled
    expect(resolveAutoLiveMode(settings)).toBe('assist');

    settings.online.enabled = false;
    expect(resolveAutoLiveMode(settings)).toBe('off');
  });

  it('persists assist mode and fallback settings via SettingsService without enabling takeover', () => {
    const dir = mkdtempSync(join(tmpdir(), 'relay-settings-assist-'));
    const svc = new SettingsService(join(dir, 'settings.yml'), DEFAULT_SETTINGS, logger);
    const { next } = svc.update({
      online: {
        enabled: true,
        preferred_auto_mode: 'assist',
        assist_fallback_mode: 'takeover',
        assist_fallback_offline_minutes: 12,
      },
      youtube: {
        auto_start: 'window_only',
        auto_stop: 'idle_only',
        auto_start_window_minutes: 45,
        auto_start_delay_seconds: 15,
        auto_stop_delay_seconds: 20,
        auto_stop_idle_minutes: 10,
        auto_transition_retries: 3,
        auto_transition_backoff_seconds: 2,
      },
    });
    expect(next.online.preferred_auto_mode).toBe('assist');
    expect(next.online.auto_switch_preferred).toBe(false);
    expect(next.online.assist_fallback_mode).toBe('takeover');
    expect(next.online.assist_fallback_offline_minutes).toBe(12);
    expect(next.youtube.auto_start).toBe('window_only');
    expect(next.youtube.auto_stop).toBe('idle_only');
    expect(next.youtube.auto_start_window_minutes).toBe(45);
  });

  it('evaluates same-day and overnight auto-start time windows accurately', () => {
    const eveningWindow = {
      enabled: true,
      days: [1], // Monday
      start_time: '18:00',
      end_time: '23:00',
      timezone: 'UTC',
    };
    const monday19 = Date.UTC(2026, 0, 5, 19, 0, 0); // Monday
    const monday17 = Date.UTC(2026, 0, 5, 17, 30, 0);
    const tuesday19 = Date.UTC(2026, 0, 6, 19, 0, 0); // Tuesday
    expect(isWithinAutoStartWindow(eveningWindow, monday19)).toBe(true);
    expect(isWithinAutoStartWindow(eveningWindow, monday17)).toBe(false);
    expect(isWithinAutoStartWindow(eveningWindow, tuesday19)).toBe(false);

    const overnightWindow = {
      enabled: true,
      days: [1], // Monday night 22:00 -> Tuesday 02:00
      start_time: '22:00',
      end_time: '02:00',
      timezone: 'UTC',
    };
    expect(isWithinAutoStartWindow(overnightWindow, Date.UTC(2026, 0, 5, 23, 30, 0))).toBe(true);
    expect(isWithinAutoStartWindow(overnightWindow, Date.UTC(2026, 0, 6, 1, 15, 0))).toBe(true);
    expect(isWithinAutoStartWindow(overnightWindow, Date.UTC(2026, 0, 6, 2, 15, 0))).toBe(false);
  });

  it('uses configurable auto_start_window_minutes in pickBroadcastToStart and blocks outside window', async () => {
    const automation: AutomationSettings = {
      ...DEFAULT_SETTINGS.youtube,
      auto_transition: true,
      auto_mode: 'all',
      auto_start: 'window_only',
      auto_start_window_minutes: 90,
      auto_start_time_window: {
        enabled: true,
        days: [1], // Monday
        start_time: '18:00',
        end_time: '23:00',
        timezone: 'UTC',
      },
      auto_create_broadcast: true,
    };

    const monday19 = Date.UTC(2026, 0, 5, 19, 0, 0);
    const policyInside = automationPolicy(automation, monday19);
    expect(policyInside.autoStart).toBe(true);
    expect(policyInside.startWindowMs).toBe(90 * 60_000);

    const picked = pickBroadcastToStart(
      [
        {
          id: 'bc-75m',
          snippet: { scheduledStartTime: new Date(monday19 + 75 * 60_000).toISOString() },
          status: { lifeCycleStatus: 'ready' },
          contentDetails: { boundStreamId: 'stream-1' },
        },
      ],
      'stream-1',
      policyInside,
      undefined,
      { now: monday19 },
    );
    expect(picked?.id).toBe('bc-75m');

    // Outside the time window -> blocked and recorded in history
    const { service, setNow } = makeConnectedAuthService({ automation: () => automation });
    setNow(Date.UTC(2026, 0, 5, 12, 0, 0)); // Monday 12:00 UTC (outside 18:00-23:00)
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await service.onStreamStarted('stream-key');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(service.automationState().history[0]?.kind).toBe('window_blocked');
  });

  it('retries failed YouTube transitions with backoff and records attempts', async () => {
    const automation: AutomationSettings = {
      ...DEFAULT_SETTINGS.youtube,
      auto_transition: true,
      auto_mode: 'all',
      auto_start: true,
      auto_transition_retries: 2,
      auto_transition_backoff_seconds: 2,
    };
    const { service, sleeps } = makeConnectedAuthService({ automation: () => automation });

    let liveAttempts = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (url.includes('/liveStreams')) {
          return jsonResponse({
            items: [{ id: 'stream-1', cdn: { ingestionInfo: { streamName: 'yt-key' } } }],
          });
        }
        if (url.includes('/liveBroadcasts/transition')) {
          if (url.includes('broadcastStatus=testing')) {
            return jsonResponse({ id: 'bc-1', status: { lifeCycleStatus: 'testing' } });
          }
          liveAttempts += 1;
          if (liveAttempts < 3) {
            return jsonResponse(
              { error: { code: 400, message: 'invalidTransition', errors: [{ reason: 'invalidTransition' }] } },
              400,
            );
          }
          return jsonResponse({ id: 'bc-1', status: { lifeCycleStatus: 'live' } });
        }
        if (url.includes('/liveBroadcasts')) {
          return jsonResponse({
            items: [
              {
                id: 'bc-1',
                snippet: { title: 'Retry Stream', scheduledStartTime: '2026-01-05T19:00:00Z' },
                status: { lifeCycleStatus: 'ready' },
                contentDetails: { boundStreamId: 'stream-1' },
              },
            ],
          });
        }
        throw new Error(`unexpected fetch ${url}`);
      }),
    );

    await service.onStreamStarted('yt-key');
    expect(liveAttempts).toBe(3);
    expect(sleeps).toEqual([2000, 4000]);
    const state = service.automationState();
    expect(state.last_transition).toMatchObject({
      kind: 'transition_live',
      broadcast_id: 'bc-1',
      attempts: 3,
      status: 'ok',
    });
  });

  it('delays auto-stop and cancels pending stop when stream restarts', async () => {
    vi.useFakeTimers();
    const automation: AutomationSettings = {
      ...DEFAULT_SETTINGS.youtube,
      auto_transition: true,
      auto_mode: 'all',
      auto_start: true,
      auto_stop: true,
      auto_stop_delay_seconds: 30,
    };
    const { service } = makeConnectedAuthService({ automation: () => automation });

    const completeCalls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (url.includes('/liveStreams')) {
          return jsonResponse({
            items: [{ id: 'stream-1', cdn: { ingestionInfo: { streamName: 'yt-key' } } }],
          });
        }
        if (url.includes('/liveBroadcasts/transition')) {
          if (url.includes('broadcastStatus=complete')) {
            completeCalls.push(url);
          }
          return jsonResponse({ id: 'bc-1', status: { lifeCycleStatus: 'live' } });
        }
        if (url.includes('/liveBroadcasts')) {
          return jsonResponse({
            items: [
              {
                id: 'bc-1',
                snippet: { title: 'Live', scheduledStartTime: '2026-01-05T19:00:00Z' },
                status: { lifeCycleStatus: 'live' },
                contentDetails: { boundStreamId: 'stream-1' },
              },
            ],
          });
        }
        throw new Error(`unexpected fetch ${url}`);
      }),
    );

    await service.onStreamStopped('yt-key');
    expect(completeCalls).toHaveLength(0);
    expect(service.automationState().pending_stop_timers).toHaveLength(1);
    expect(service.automationState().pending_stop_timers[0]?.mode).toBe('delay');

    // Restart before 30s -> cancels stop
    await service.onStreamStarted('yt-key');
    expect(service.automationState().pending_stop_timers).toHaveLength(0);
    expect(service.automationState().history.some((e) => e.kind === 'auto_stop_cancelled')).toBe(true);

    await vi.advanceTimersByTimeAsync(35_000);
    expect(completeCalls).toHaveLength(0);

    // Stop again and let timer fire
    await service.onStreamStopped('yt-key');
    await vi.advanceTimersByTimeAsync(30_000);
    expect(completeCalls).toHaveLength(1);
    expect(service.automationState().last_transition).toMatchObject({
      kind: 'transition_complete',
      delay_seconds: 30,
    });
  });

  it('assists active self-managed streams without auto-start or auto-stop', async () => {
    const events: YouTubeAutomationHistoryEntry[] = [];
    const automation: AutomationSettings = {
      ...DEFAULT_SETTINGS.youtube,
      auto_transition: true,
      auto_mode: 'relay_only',
      auto_create_broadcast: true,
      auto_start: true,
      auto_stop: true,
      metadata_update_mode: 'on_streamer_change',
      metadata_preserve_live_on_reconnect: false,
    };
    const { service } = makeConnectedAuthService({
      automation: () => automation,
      isAssistMode: () => true,
      onAutomationEvent: (ev) => events.push(ev),
    });

    const transitions: string[] = [];
    let updatedTitle = '';
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        if (url.includes('/liveStreams')) {
          return jsonResponse({
            items: [{ id: 'stream-1', cdn: { ingestionInfo: { streamName: 'yt-key' } } }],
          });
        }
        if (url.includes('/liveBroadcasts/transition')) {
          transitions.push(url);
          return jsonResponse({ id: 'bc-studio', status: { lifeCycleStatus: 'live' } });
        }
        if (url.includes('/liveBroadcasts') && method === 'PUT') {
          const body = JSON.parse(String(init?.body)) as { snippet?: { title?: string } };
          updatedTitle = body.snippet?.title ?? '';
          return jsonResponse({
            id: 'bc-studio',
            snippet: { title: updatedTitle, scheduledStartTime: '2026-01-05T19:00:00Z' },
            status: { lifeCycleStatus: 'testing' },
            contentDetails: { boundStreamId: 'stream-1' },
          });
        }
        if (url.includes('/liveBroadcasts')) {
          // Studio-created broadcast (not in RELAY broadcasts store) in 'testing'
          return jsonResponse({
            items: [
              {
                id: 'bc-studio',
                snippet: { title: 'Alter Titel', scheduledStartTime: '2026-01-05T19:00:00Z' },
                status: { lifeCycleStatus: 'testing' },
                contentDetails: { boundStreamId: 'stream-1' },
              },
            ],
          });
        }
        throw new Error(`unexpected fetch ${method} ${url}`);
      }),
    );

    const streamer = StreamerSchema.parse({
      id: 'alice',
      name: 'Alice',
      tiktok: 'alice_live',
      preferred: true,
    });

    await service.onStreamStarted('yt-key', { streamer, tiktokTitle: 'Gaming Session' });

    // No automatic transitions in Assist mode
    expect(transitions).toHaveLength(0);
    // Metadata was updated on the Studio broadcast
    expect(updatedTitle).toContain('Alice');
    // Assist hint warns that broadcast is still in 'testing'
    const state = service.automationState();
    expect(state.assist_active).toBe(true);
    expect(state.assist_hint).toMatchObject({
      broadcast_id: 'bc-studio',
      status: 'testing',
      suggested_action: 'go_live',
    });
    expect(events.some((e) => e.kind === 'assist_hint')).toBe(true);

    // Stopping does NOT complete the broadcast in Assist mode
    await service.onStreamStopped('yt-key');
    expect(transitions).toHaveLength(0);

    // Manual go-live clears the Assist hint
    await service.transitionBroadcastById('bc-studio', 'live');
    expect(service.automationState().assist_hint).toBeNull();
  });

  it('delays preferred auto-start in semi mode and does not start from idle in assist mode', async () => {
    vi.useFakeTimers();
    const dir = mkdtempSync(join(tmpdir(), 'relay-coord-116-'));
    const store = new StreamerStore(join(dir, 'streamers.yml'), { streamers: [], playlists: [] }, logger);
    const primary = store.create({
      id: 'primary',
      name: 'Primary',
      tiktok: 'primary_live',
      preferred: true,
      priority: 1,
      youtube_key: 'key-1',
    });
    const backup = store.create({
      id: 'backup',
      name: 'Backup',
      tiktok: 'backup_live',
      preferred: true,
      priority: 2,
      youtube_key: 'key-2',
    });

    const settings: Settings = structuredClone(DEFAULT_SETTINGS);
    settings.online.enabled = true;
    settings.online.preferred_auto_mode = 'semi';
    settings.youtube.auto_create_broadcast = true;
    settings.youtube.auto_start_delay_seconds = 10;

    const onlineMap = new Map<string, boolean>([
      [primary.id, true],
      [backup.id, false],
    ]);
    const startedIds: string[] = [];
    let activeStreamer: StreamerConfig | null = null;

    const engine = new AutoLiveEngine({
      lock: new AsyncLock(),
      store,
      logger,
      media: { file: null, currentPosition: () => 0 } as unknown as MediaPlaybackController,
      playlistController: { isAdvancePending: false, current: null } as unknown as PlaylistController,
      isShuttingDown: () => false,
      getState: () => (activeStreamer ? 'live' : 'idle'),
      getSettings: () => settings,
      getActiveStreamer: () => activeStreamer,
      getActiveTitle: () => '',
      getOnline: () => ({ isOnline: (s: StreamerConfig) => onlineMap.get(s.id) ?? null }) as never,
      getPauseController: () =>
        ({
          pauseReason: null,
          manualScreen: null,
          pauseRunning: false,
          clearAutoLiveGrace: () => undefined,
          rearmPauseLimitIfPaused: () => undefined,
          clearOfflinePauseTimer: () => undefined,
          clearPauseLimit: () => undefined,
          markDisconnectProtection: () => undefined,
        }) as unknown as PauseController,
      getSinkController: () => ({ key: '', running: false }) as unknown as SinkController,
      setLastError: () => undefined,
      resolvePlaylist: () => null,
      emitStreamers: () => undefined,
      emitStatus: () => undefined,
      start: async () => ({}) as never,
      startStreamerLocked: async (s, opts) => {
        startedIds.push(s.id);
        activeStreamer = s;
        if (opts.autoPreferredSwitch) {
          engine.markAutoActivePreferred(s.id, opts.autoSwitchMode);
        }
        return {} as never;
      },
      startFileLocked: async () => ({}) as never,
      stopInternalLocked: async () => ({}) as never,
    });

    // 1. auto_start_delay_seconds prevents immediate start in semi mode
    await engine.evaluate();
    expect(startedIds).toEqual([]);
    expect(engine.getRuntimeContext().pendingStartDelays).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(10_200);
    expect(startedIds).toEqual(['primary']);

    // 2. Assist mode NEVER starts from idle
    activeStreamer = null;
    startedIds.length = 0;
    settings.youtube.auto_start_delay_seconds = 0;
    settings.online.preferred_auto_mode = 'assist';
    onlineMap.set(primary.id, true);
    onlineMap.set(backup.id, true);
    await engine.evaluate();
    expect(engine.isAssistModeActive()).toBe(true);
    expect(startedIds).toEqual([]);

    // 3. When a stream is running in Assist mode, switching/session-end moves to next preferred without stopping
    activeStreamer = primary;
    onlineMap.set(primary.id, false);
    const handled = await engine.handleSessionEndedLocked('primary offline');
    expect(handled).toBe(true);
    expect(engine.isAssistModeActive()).toBe(true);
    expect(startedIds).toEqual(['backup']);

    engine.dispose();
  });

  it('always switches to preferred streamers by priority in Assist mode (incl. metadata sync)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'relay-coord-assist-prio-'));
    const store = new StreamerStore(join(dir, 'streamers.yml'), { streamers: [], playlists: [] }, logger);
    const primary = store.create({
      id: 'primary',
      name: 'Primary',
      tiktok: 'primary_live',
      preferred: true,
      priority: 1,
      youtube_key: 'key-1',
    });
    const backup = store.create({
      id: 'backup',
      name: 'Backup',
      tiktok: 'backup_live',
      preferred: true,
      priority: 2,
      youtube_key: 'key-2',
    });
    const guest = store.create({
      id: 'guest',
      name: 'Guest',
      tiktok: 'guest_live',
      preferred: false,
      priority: 0,
      youtube_key: 'key-0',
    });

    const settings: Settings = structuredClone(DEFAULT_SETTINGS);
    settings.online.enabled = true;
    settings.online.preferred_auto_mode = 'assist';
    settings.online.preempt_higher_priority = true;
    settings.youtube.auto_create_broadcast = false;
    settings.youtube.auto_transition = true;

    const onlineMap = new Map<string, boolean>([
      [primary.id, false],
      [backup.id, true],
      [guest.id, true],
    ]);
    const startedIds: string[] = [];
    const syncedIds: string[] = [];
    let activeStreamer: StreamerConfig | null = guest;

    const engine = new AutoLiveEngine({
      lock: new AsyncLock(),
      store,
      logger,
      media: { file: null, currentPosition: () => 0 } as unknown as MediaPlaybackController,
      playlistController: { isAdvancePending: false, current: null } as unknown as PlaylistController,
      isShuttingDown: () => false,
      getState: () => (activeStreamer ? 'live' : 'idle'),
      getSettings: () => settings,
      getActiveStreamer: () => activeStreamer,
      getActiveTitle: () => 'Live Title',
      getOnline: () => ({ isOnline: (s: StreamerConfig) => onlineMap.get(s.id) ?? null }) as never,
      getPauseController: () =>
        ({
          pauseReason: null,
          manualScreen: null,
          pauseRunning: false,
          clearOfflinePauseTimer: () => undefined,
          clearAutoLiveGrace: () => undefined,
          clearPauseLimit: () => undefined,
          markDisconnectProtection: () => undefined,
        }) as unknown as PauseController,
      getSinkController: () => ({ key: 'key-0', running: true }) as unknown as SinkController,
      setLastError: () => undefined,
      resolvePlaylist: () => null,
      emitStreamers: () => undefined,
      emitStatus: () => undefined,
      start: async () => ({}) as never,
      startStreamerLocked: async (s, opts) => {
        startedIds.push(s.id);
        activeStreamer = s;
        if (opts.autoPreferredSwitch) {
          engine.markAutoActivePreferred(s.id, opts.autoSwitchMode);
        } else {
          engine.markAutoActivePreferred(null);
        }
        return {} as never;
      },
      startFileLocked: async () => ({}) as never,
      stopInternalLocked: async () => {
        activeStreamer = null;
        return {} as never;
      },
      syncActiveYouTubeMetadata: (_key, ctx) => {
        syncedIds.push(ctx.streamer.id);
      },
    });

    // 1. Non-preferred guest is running -> Assist takes over to live preferred backup (prio 2)
    await engine.evaluate();
    expect(engine.isAssistModeActive()).toBe(true);
    expect(startedIds).toEqual(['backup']);
    expect(engine.returnTarget).toBeNull();

    // 2. Primary (prio 1) comes live -> preempts backup (prio 2)
    onlineMap.set(primary.id, true);
    await engine.evaluate();
    expect(startedIds).toEqual(['backup', 'primary']);

    // 3. Manually started lower-priority preferred (backup, prio 2) is also preempted when primary (prio 1) is live
    engine.markAutoActivePreferred(null);
    engine.setSessionOrigin('manual');
    activeStreamer = backup;
    await engine.evaluate();
    expect(startedIds).toEqual(['backup', 'primary', 'primary']);

    // 4. Lower-priority backup never preempts primary
    onlineMap.set(primary.id, true);
    onlineMap.set(backup.id, true);
    await engine.evaluate();
    expect(startedIds).toEqual(['backup', 'primary', 'primary']);

    // 5. Respects preempt_higher_priority = false and triggers sync_metadata on manual preferred stream
    settings.online.preempt_higher_priority = false;
    activeStreamer = backup;
    engine.setSessionOrigin('manual');
    await engine.evaluate();
    expect(startedIds).toEqual(['backup', 'primary', 'primary']);
    expect(syncedIds).toEqual(['backup']);

    engine.dispose();
  });

  it('marks streamer offline and applies cooldown on StreamerOfflineError with German "nicht live" message', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'relay-autolive-offline-'));
    const logger = pino({ level: 'silent' });
    const luecker = StreamerSchema.parse({
      id: 'luecker',
      name: 'Luecker',
      tiktok: 'oliverlueckertonline.de',
      youtube_key: 'key-l',
      enabled: true,
      preferred: true,
      priority: 0,
    });
    const guest = StreamerSchema.parse({
      id: 'guest',
      name: 'Guest',
      tiktok: 'guest_live',
      youtube_key: 'key-g',
      enabled: true,
      preferred: false,
      priority: 5,
    });
    const store = new StreamerStore(
      join(dir, 'streamers.yml'),
      { streamers: [luecker, guest], playlists: [] },
      logger,
    );
    const settings: Settings = structuredClone(DEFAULT_SETTINGS);
    settings.online.enabled = true;
    settings.online.preferred_auto_mode = 'assist';
    const onlineMap = new Map<string, boolean>([
      [luecker.id, true],
      [guest.id, true],
    ]);
    const markedOffline: string[] = [];
    let attempts = 0;

    const engine = new AutoLiveEngine({
      lock: new AsyncLock(),
      store,
      logger,
      media: { file: null, currentPosition: () => 0 } as unknown as MediaPlaybackController,
      playlistController: { isAdvancePending: false, current: null } as unknown as PlaylistController,
      isShuttingDown: () => false,
      getState: () => 'live',
      getSettings: () => settings,
      getActiveStreamer: () => guest,
      getActiveTitle: () => 'Guest Live',
      getOnline: () =>
        ({
          isOnline: (s: StreamerConfig) => onlineMap.get(s.id) ?? null,
          markOffline: (s: StreamerConfig) => {
            markedOffline.push(s.id);
            onlineMap.set(s.id, false);
          },
        }) as never,
      getPauseController: () =>
        ({
          pauseReason: null,
          manualScreen: null,
          pauseRunning: false,
          clearOfflinePauseTimer: () => undefined,
          clearAutoLiveGrace: () => undefined,
          clearPauseLimit: () => undefined,
          markDisconnectProtection: () => undefined,
        }) as unknown as PauseController,
      getSinkController: () => ({ key: 'key-0', running: false }) as unknown as SinkController,
      setLastError: () => undefined,
      resolvePlaylist: () => null,
      emitStreamers: () => undefined,
      emitStatus: () => undefined,
      start: async () => ({}) as never,
      startStreamerLocked: async (s) => {
        attempts += 1;
        throw new StreamerOfflineError(`@${s.tiktok} ist aktuell nicht live`);
      },
      startFileLocked: async () => ({}) as never,
      stopInternalLocked: async () => ({}) as never,
    });

    await engine.evaluate();
    expect(attempts).toBe(1);
    expect(markedOffline).toEqual(['luecker']);
    expect(onlineMap.get('luecker')).toBe(false);

    // Even if online flips back to true immediately, cooldown prevents thrashing.
    onlineMap.set('luecker', true);
    await engine.evaluate();
    expect(attempts).toBe(1);
    engine.dispose();
  });
});
