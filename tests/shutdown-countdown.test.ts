import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCanvas } from '@napi-rs/canvas';
import pino from 'pino';
import { describe, expect, it, vi } from 'vitest';
import { ApiKeyStore } from '../src/api/api-key-store.js';
import { buildServer } from '../src/api/server.js';
import { AuthSessionStore } from '../src/api/session-store.js';
import { loadConfig } from '../src/core/config/loader.js';
import { DEFAULT_SETTINGS, OverlayLayerSchema } from '../src/core/config/schema.js';
import { EventBus, type StatusSnapshot } from '../src/core/events.js';
import { MultiLayerRenderer } from '../src/core/overlays/layer-renderer.js';
import {
  isLayerVisible,
  resolveLayerTemplates,
  resolveShutdownCountdownValues,
} from '../src/core/overlays/layer-templates.js';
import { SettingsService } from '../src/core/store/settings-service.js';
import { StreamerStore } from '../src/core/store/streamer-store.js';
import { AutoSwitchController } from '../src/core/supervisor/auto-switch-controller.js';
import { PreferredSwitchCoordinator } from '../src/core/supervisor/preferred-switch-coordinator.js';
import {
  ShutdownCountdownService,
  parseCountdownTargetMs,
  type ShutdownCountdownSnapshot,
} from '../src/core/supervisor/shutdown-countdown.js';
import type { Supervisor } from '../src/core/supervisor/supervisor.js';
import { computeAutoStartWindowBounds } from '../src/core/youtube/automation.js';
import { LogRing } from '../src/utils/logger.js';
import { VERSION } from '../src/version.js';

const logger = pino({ level: 'silent' });

describe('ShutdownCountdownService', () => {
  it('parses local datetime strings in IANA timezones accurately across CET/CEST', () => {
    // Winter (CET = UTC+1)
    const winterMs = parseCountdownTargetMs('2026-12-31T23:59', 'Europe/Berlin');
    expect(new Date(winterMs).toISOString()).toBe('2026-12-31T22:59:00.000Z');

    // Summer (CEST = UTC+2)
    const summerMs = parseCountdownTargetMs('2026-07-15T20:00', 'Europe/Berlin');
    expect(new Date(summerMs).toISOString()).toBe('2026-07-15T18:00:00.000Z');
  });

  it('starts relative/datetime countdowns, persists, adjusts, cancels, and triggers completion', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'relay-countdown-'));
    try {
      const nowMs = Date.UTC(2026, 11, 13, 12, 0, 0);
      const executed: ShutdownCountdownSnapshot[] = [];
      const changes: ShutdownCountdownSnapshot[] = [];

      const service = new ShutdownCountdownService({
        path: join(dir, 'countdown.json'),
        logger,
        now: () => nowMs,
        onChanged: (snap) => changes.push(snap),
        onExecute: async (snap) => {
          executed.push(snap);
        },
      });

      const started = service.start({
        mode: 'relative',
        duration_seconds: 1800,
        label: 'Stream endet gleich',
        complete_youtube_broadcast: true,
        disable_autolive: true,
      });
      expect(started.active).toBe(true);
      expect(started.remaining_seconds).toBe(1800);
      expect(started.label).toBe('Stream endet gleich');

      // Reload from disk preserves active state
      const reloaded = new ShutdownCountdownService({
        path: join(dir, 'countdown.json'),
        logger,
        now: () => nowMs + 60_000,
        onExecute: async () => undefined,
      });
      expect(reloaded.snapshot().active).toBe(true);
      expect(reloaded.snapshot().remaining_seconds).toBe(1740);
      reloaded.dispose();

      // Adjust +5m and triggerNow
      const adjusted = service.adjust(300);
      expect(adjusted.remaining_seconds).toBe(2100);
      expect(adjusted.total_seconds).toBe(2100);

      const afterTrigger = await service.triggerNow();
      expect(afterTrigger.active).toBe(false);
      expect(executed).toHaveLength(1);
      expect(executed[0]?.complete_youtube_broadcast).toBe(true);
      expect(executed[0]?.disable_autolive).toBe(true);

      // Datetime mode + cancel
      const dtStarted = service.start({
        mode: 'datetime',
        target_at: '2026-12-13T15:30',
        timezone: 'Europe/Berlin',
      });
      expect(dtStarted.active).toBe(true);
      expect(dtStarted.target_at).toBe('2026-12-13T14:30:00.000Z');

      const cancelled = service.cancel();
      expect(cancelled.active).toBe(false);
      expect(changes.length).toBeGreaterThanOrEqual(3);
      service.dispose();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('Shutdown countdown overlay widget & templates', () => {
  it('renders shutdown_countdown only when active and resolves shutdown template tokens', () => {
    const layer = OverlayLayerSchema.parse({
      id: 'cd-hud',
      name: 'Stream-Ende',
      kind: 'shutdown_countdown',
      enabled: true,
      visible_when: 'shutdown_countdown_active',
      x: 5,
      y: 10,
      width: 30,
      height: 12,
      text: '{{shutdown_label}}',
      subtext: '{{shutdown_target}}',
    });

    const inactiveCtx = {
      width: 1280,
      height: 720,
      nowMs: Date.UTC(2026, 11, 13, 12, 0, 0),
      shutdownCountdown: {
        active: false,
        mode: 'relative' as const,
        label: 'Stream endet in',
        target_at: null,
        remaining_seconds: null,
        total_seconds: null,
        timezone: 'Europe/Berlin',
        complete_youtube_broadcast: true,
        disable_autolive: true,
      },
    };
    expect(isLayerVisible(layer, inactiveCtx)).toBe(false);

    const activeCtx = {
      ...inactiveCtx,
      shutdownCountdown: {
        active: true,
        mode: 'relative' as const,
        label: 'Feierabend',
        target_at: '2026-12-13T12:00:45.000Z',
        remaining_seconds: 45,
        total_seconds: 300,
        timezone: 'Europe/Berlin',
        complete_youtube_broadcast: true,
        disable_autolive: true,
      },
    };
    expect(isLayerVisible(layer, activeCtx)).toBe(true);

    const resolved = resolveShutdownCountdownValues(activeCtx);
    expect(resolved.urgent).toBe(true);
    expect(resolved.remainingText).toBe('00:45');
    expect(resolveLayerTemplates('{{shutdown_label}}: {{shutdown_countdown}}', layer, activeCtx)).toBe(
      'Feierabend: 00:45',
    );

    const canvas = createCanvas(1280, 720);
    const stats = new MultiLayerRenderer().render(canvas.getContext('2d'), [layer], activeCtx);
    expect(stats.activeLayers).toBe(1);
    expect(stats.renderedLayers).toBe(1);
  });

  it('renders styled cards with accent bar, gradient direction, vertical align, and text shadow', () => {
    const styledCard = OverlayLayerSchema.parse({
      id: 'card-styled',
      name: 'Standard-Karte',
      kind: 'card',
      enabled: true,
      x: 5,
      y: 75,
      width: 40,
      height: 15,
      text: 'Aktuelles Thema',
      subtext: 'Ohne Variablen',
      style: {
        bg_color: '#0f172a',
        bg_gradient_end: '#1e293b',
        bg_gradient_direction: 'horizontal',
        accent_bar: 'left',
        accent_bar_width: 6,
        vertical_align: 'bottom',
        line_gap: 8,
        text_shadow: true,
      },
    });
    expect(styledCard.style.accent_bar).toBe('left');
    expect(styledCard.style.bg_gradient_direction).toBe('horizontal');
    expect(styledCard.style.vertical_align).toBe('bottom');
    const canvas = createCanvas(1280, 720);
    const stats = new MultiLayerRenderer().render(canvas.getContext('2d'), [styledCard], {
      width: 1280,
      height: 720,
      nowMs: Date.now(),
    });
    expect(stats.activeLayers).toBe(1);
    expect(stats.renderedLayers).toBe(1);
  });
});

describe('AutoLive improvements (window bounds, idle screen override, cooldown unlock)', () => {
  it('computes Auto-Start window bounds including next open/close timestamps', () => {
    const windowCfg = {
      enabled: true,
      days: [0, 1, 2, 3, 4, 5, 6],
      start_time: '18:00',
      end_time: '23:00',
      timezone: 'Europe/Berlin',
    };
    // 17:00 CET (= 16:00 UTC in Dec) -> closed, opens at 17:00 UTC (18:00 CET)
    const before = computeAutoStartWindowBounds(windowCfg, Date.UTC(2026, 11, 13, 16, 0, 0));
    expect(before.active).toBe(false);
    expect(new Date(before.nextOpenAtMs!).toISOString()).toBe('2026-12-13T17:00:00.000Z');

    // 19:00 CET (= 18:00 UTC) -> open, closes at 22:00 UTC (23:00 CET)
    const inside = computeAutoStartWindowBounds(windowCfg, Date.UTC(2026, 11, 13, 18, 0, 0));
    expect(inside.active).toBe(true);
    expect(new Date(inside.nextCloseAtMs!).toISOString()).toBe('2026-12-13T22:00:00.000Z');
  });

  it('tracks suppressed cooldowns and allows clearing them via PreferredSwitchCoordinator', () => {
    const dir = mkdtempSync(join(tmpdir(), 'relay-coord-'));
    try {
      const store = new StreamerStore(join(dir, 'streamers.yml'), { streamers: [], playlists: [] }, logger);
      store.create({
        id: 'pref-1',
        name: 'Preferred 1',
        tiktok: 'pref1',
        youtube_key: 'yt-key',
        preferred: true,
      });
      const autoSwitch = new AutoSwitchController();
      autoSwitch.markEnded('pref-1');

      const settings = structuredClone(DEFAULT_SETTINGS);
      settings.online.enabled = true;
      settings.online.preferred_auto_mode = 'idle_only';
      settings.online.idle_allow_while_screen = true;

      const coord = new PreferredSwitchCoordinator({
        autoSwitch,
        lock: { run: async <T>(fn: () => Promise<T>) => fn() } as never,
        store,
        logger,
        media: { file: null, currentPosition: () => 0 } as never,
        playlistController: { isAdvancePending: false, current: null } as never,
        isShuttingDown: () => false,
        getState: () => 'idle',
        getSettings: () => settings,
        getActiveStreamer: () => null,
        getOnline: () => undefined,
        getPauseController: () => ({ manualScreen: null, pauseReason: null }) as never,
        getSinkController: () => ({ key: '' }) as never,
        setLastError: () => undefined,
        resolvePlaylist: () => null,
        emitStreamers: () => undefined,
        start: async () => ({}) as StatusSnapshot,
        startStreamerLocked: async () => ({}) as StatusSnapshot,
        startFileLocked: async () => ({}) as StatusSnapshot,
        startPauseLocked: async () => undefined,
        stopInternalLocked: async () => ({}) as StatusSnapshot,
      });

      const ctx1 = coord.getRuntimeContext();
      expect(ctx1.suppressedStreamers).toHaveLength(1);
      expect(ctx1.suppressedStreamers?.[0]?.streamer_id).toBe('pref-1');

      coord.clearCooldowns('pref-1');
      const ctx2 = coord.getRuntimeContext();
      expect(ctx2.suppressedStreamers).toHaveLength(0);
      coord.dispose();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('Countdown HTTP API', () => {
  it('starts, adjusts, cancels, and triggers the shutdown countdown over /api/countdown/*', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'relay-countdown-api-'));
    try {
      const config = loadConfig({
        cwd: dir,
        env: { API_TOKEN: 'api-secret', LOG_LEVEL: 'silent' },
      });
      const store = new StreamerStore(config.paths.streamersFile, { streamers: [], playlists: [] }, logger);
      const settingsService = new SettingsService(config.paths.settingsFile, DEFAULT_SETTINGS, logger);
      const onTrigger = vi.fn();

      const cd = new ShutdownCountdownService({
        path: join(config.paths.dataDir, 'countdown.json'),
        logger,
        onExecute: async () => {
          onTrigger();
        },
      });
      const supervisor = {
        buildStatus: () =>
          ({
            state: 'idle',
            active_streamer_id: null,
            active_streamer_name: null,
            active_playlist: null,
            active_scene_id: null,
            active_scene_name: null,
            manual_screen: null,
            started_at: null,
            uptime_seconds: 0,
            countdown: cd.snapshot(),
          }) as unknown as StatusSnapshot,
        countdownSnapshot: () => cd.snapshot(),
        startCountdown: (input: Parameters<ShutdownCountdownService['start']>[0]) => cd.start(input),
        adjustCountdown: (delta: number) => cd.adjust(delta),
        cancelCountdown: () => cd.cancel(),
        triggerCountdownNow: () => cd.triggerNow(),
      } as unknown as Supervisor;

      const app = await buildServer({
        config,
        logger,
        store,
        settingsService,
        supervisor,
        bus: new EventBus(),
        ring: new LogRing(),
        version: VERSION,
        authSessions: new AuthSessionStore(),
        apiKeys: new ApiKeyStore(),
      });
      await app.ready();

      try {
        const auth = { authorization: 'Bearer api-secret' };
        const started = await app.inject({
          method: 'POST',
          url: '/api/countdown/start',
          headers: auth,
          payload: { mode: 'relative', duration_seconds: 600, label: 'Test-Ende' },
        });
        expect(started.statusCode).toBe(200);
        expect(started.json()).toMatchObject({
          ok: true,
          countdown: { active: true, mode: 'relative', label: 'Test-Ende' },
        });

        const adjusted = await app.inject({
          method: 'POST',
          url: '/api/countdown/adjust',
          headers: auth,
          payload: { delta_seconds: 300 },
        });
        expect(adjusted.statusCode).toBe(200);
        expect((adjusted.json() as { countdown: ShutdownCountdownSnapshot }).countdown.total_seconds).toBe(900);

        const triggered = await app.inject({
          method: 'POST',
          url: '/api/countdown/trigger',
          headers: auth,
        });
        expect(triggered.statusCode).toBe(200);
        expect(onTrigger).toHaveBeenCalledTimes(1);
        expect((triggered.json() as { countdown: ShutdownCountdownSnapshot }).countdown.active).toBe(false);
      } finally {
        cd.dispose();
        await app.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
