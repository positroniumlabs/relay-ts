import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS, StreamerSchema } from '../src/core/config/schema.js';
import { OnlineMonitor } from '../src/core/online/monitor.js';
import { applySupervisorSettings, type SettingsApplyHost } from '../src/core/supervisor/settings-applier.js';
import { YouTubeAuthStore } from '../src/core/youtube/auth-store.js';
import { YouTubeAuthService } from '../src/core/youtube/service.js';

const logger = pino({ level: 'silent' });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('AutoLive immediate startup when preferred streamers are already live/running', () => {
  it('waits for the freshly started OnlineMonitor poll and notifies active stream when AutoLive turns on', async () => {
    const alice = StreamerSchema.parse({
      id: 'alice',
      name: 'Alice',
      tiktok: 'alice',
      youtube_key: 'yt-key',
      preferred: true,
      priority: 1,
      enabled: true,
    });

    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse({
          streamers: [{ username: 'alice', is_live: true }],
        }),
      ),
    );

    const prev = structuredClone(DEFAULT_SETTINGS);
    prev.online.enabled = false;
    prev.online.preferred_auto_mode = 'off';
    prev.online.provider = 'external';
    prev.online.source_url = 'https://tracker.example/overview';

    const statusesSeen: boolean[] = [];
    const online = new OnlineMonitor({
      settings: prev,
      logger,
      onStatuses: (map) => {
        statusesSeen.push(Boolean(map.get('alice')));
      },
    });

    const activations: Array<{ clearCooldowns?: boolean }> = [];
    const notifyActive = vi.fn();

    const host = {
      settings: prev,
      deps: { config: { media: { ffmpegBin: 'ffmpeg' } } as never, logger },
      buffer: { setMaxBytes: vi.fn() } as never,
      sourceSession: { updateSettings: vi.fn(), running: false } as never,
      sinkController: {
        running: true,
        starting: false,
        key: 'yt-key',
        updateSettings: vi.fn(),
      } as never,
      outputFanout: { syncWithSettings: vi.fn(async () => undefined) } as never,
      overlays: { updateSettings: vi.fn() } as never,
      overlayRuntime: { updateSettings: vi.fn() } as never,
      pauseController: { updateSettings: vi.fn(), manualScreen: null } as never,
      watchdog: { updateSettings: vi.fn() } as never,
      autoRefresh: { updateSettings: vi.fn(), stop: vi.fn(), start: vi.fn() } as never,
      online,
      earnings: { updateSettings: vi.fn() } as never,
      scenes: { setActiveId: vi.fn() } as never,
      media: { file: null, isPlaying: false } as never,
      rtmpIngest: { updateSettings: vi.fn() } as never,
      state: 'live',
      activeStreamer: alice,
      shuttingDown: false,
      applyingScene: false,
      bufferMaxBytes: () => 0,
      applyConfiguredDelay: vi.fn(),
      markSinkGrace: vi.fn(),
      rebuildChatEngineLocked: vi.fn(),
      restartSinkLocked: vi.fn(async () => undefined),
      screenFallbackStreamer: () => alice,
      emitAll: vi.fn(),
      buildStatus: () => ({}) as never,
      onPreferredModeActivated: (opts?: { clearCooldowns?: boolean }) => activations.push(opts ?? {}),
      notifyActiveStreamAutoLive: notifyActive,
    } as unknown as SettingsApplyHost;

    const next = structuredClone(prev);
    next.online.enabled = true;
    next.online.preferred_auto_mode = 'idle_only';
    next.youtube.auto_transition = true;
    next.youtube.auto_create_broadcast = true;
    next.youtube.auto_start = true;

    await applySupervisorSettings(host, next, prev);
    await online.whenIdle();
    // Flush microtask after whenIdle()
    await Promise.resolve();

    online.stop();

    expect(statusesSeen.some(Boolean)).toBe(true);
    expect(activations[0]).toEqual({ clearCooldowns: true });
    expect(activations).toHaveLength(2);
    expect(activations[1]).toEqual({ clearCooldowns: false });
    expect(notifyActive).toHaveBeenCalledTimes(1);
  });

  it('creates and transitions a YouTube broadcast on reusable sink switch via onStreamerChanged', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'relay-yt-reusable-'));
    try {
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

      const createdCalls: string[] = [];
      const transitionedStatuses: string[] = [];
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
          const url = String(input);
          if (url.includes('/liveStreams')) {
            return jsonResponse({
              items: [{ id: 'stream-1', cdn: { ingestionInfo: { streamName: 'yt-key' } } }],
            });
          }
          if (url.includes('/liveBroadcasts/bind')) {
            return jsonResponse({ id: 'bc-new', contentDetails: { boundStreamId: 'stream-1' } });
          }
          if (url.includes('/liveBroadcasts/transition')) {
            const statusParam = new URL(url).searchParams.get('broadcastStatus') ?? '';
            transitionedStatuses.push(statusParam);
            return jsonResponse({ id: 'bc-new', status: { lifeCycleStatus: statusParam } });
          }
          if (url.includes('/liveBroadcasts') && init?.method === 'POST') {
            createdCalls.push(String(init.body ?? ''));
            return jsonResponse({
              id: 'bc-new',
              snippet: { title: 'Alice LIVE', scheduledStartTime: '2026-12-13T15:00:00Z' },
              status: { lifeCycleStatus: 'ready' },
            });
          }
          if (url.includes('/liveBroadcasts')) {
            return jsonResponse({ items: [] });
          }
          throw new Error(`unexpected fetch ${url}`);
        }),
      );

      const service = new YouTubeAuthService({
        config: {
          clientId: 'client',
          clientSecret: 'secret',
          redirectUri: 'https://relay.example/cb',
        },
        store: authStore,
        logger,
        sleep: async () => undefined,
        automation: () => ({
          ...DEFAULT_SETTINGS.youtube,
          auto_transition: true,
          auto_mode: 'relay_only',
          auto_create_broadcast: true,
          auto_start: true,
        }),
      });

      const alice = StreamerSchema.parse({
        id: 'alice',
        name: 'Alice',
        tiktok: 'alice',
        youtube_key: 'yt-key',
        preferred: true,
      });

      await service.onStreamerChanged('yt-key', { streamer: alice, tiktokTitle: 'Hallo!' });
      expect(createdCalls).toHaveLength(1);
      expect(transitionedStatuses).toEqual(['live']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
