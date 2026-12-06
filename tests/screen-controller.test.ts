import { describe, expect, it, vi } from 'vitest';
import pino from 'pino';
import { SettingsSchema, StreamerSchema } from '../src/core/config/schema.js';
import {
  ScreenPlaybackController,
  resolveScreenTarget,
  screenFallbackStreamer,
} from '../src/core/supervisor/screen-controller.js';

describe('screen-controller', () => {
  it('resolves active streamer key when streaming', () => {
    const streamer = StreamerSchema.parse({
      id: 'active',
      name: 'Active',
      tiktok: 'active',
    });
    const target = resolveScreenTarget([streamer], streamer, 'active-sink-key');
    expect(target.key).toBe('active-sink-key');
    expect(target.streamer?.id).toBe('active');
  });

  it('selects preferred streamer key as fallback when idle', () => {
    const normal = StreamerSchema.parse({
      id: 'normal',
      name: 'Normal',
      tiktok: 'normal',
      enabled: true,
      preferred: false,
      youtube_key: 'normal-key',
    });
    const preferred = StreamerSchema.parse({
      id: 'pref',
      name: 'Preferred',
      tiktok: 'pref',
      enabled: true,
      preferred: true,
      youtube_key: 'pref-key',
    });

    const target = resolveScreenTarget([normal, preferred], null, null);
    expect(target.key).toBe('pref-key');
    expect(target.streamer?.id).toBe('pref');
  });

  it('provides fallback streamer config when no streamers exist', () => {
    const fallback = screenFallbackStreamer([], null);
    expect(fallback.id).toBe('screen');
  });

  it('keeps chat running and selects manual situation on desktop pause', async () => {
    const settings = SettingsSchema.parse({});
    const streamer = StreamerSchema.parse({
      id: 'active',
      name: 'Active',
      tiktok: 'active',
      youtube_key: 'yt-key',
    });
    const stopSourceAndChat = vi.fn(async () => undefined);
    const ensureChat = vi.fn();
    const startPause = vi.fn(async () => undefined);
    const pauseScreen = {};
    const startupScreen = {};

    const controller = new ScreenPlaybackController({
      pauseController: {
        clearStartupTimer: vi.fn(),
        clearOfflinePauseTimer: vi.fn(),
        clearPauseLimit: vi.fn(),
        screen: (t: 'pause' | 'startup') =>
          (t === 'startup' ? startupScreen : pauseScreen) as never,
        startStartup: vi.fn(async () => undefined),
        startPause,
        pauseReason: null,
        manualScreen: null,
      } as never,
      sinkController: {
        key: 'yt-key',
        running: true,
        filters: [],
        signature: 'sig',
        clearStartTimer: vi.fn(),
      } as never,
      sourceSession: {
        clearReconnectTimer: vi.fn(),
        resetTimeline: vi.fn(),
        nextOffset: () => 42,
        markProducerStarted: vi.fn(),
      } as never,
      buffer: { reset: vi.fn() } as never,
      overlays: {} as never,
      overlayRuntime: {
        ensureChat,
        resetMessages: vi.fn(),
      } as never,
      queue: {} as never,
      store: { list: () => [streamer] } as never,
      logger: pino({ level: 'silent' }),
      registerSecret: vi.fn(),
      transitionTo: vi.fn(),
      markSinkGrace: vi.fn(),
      applyConfiguredDelay: vi.fn(),
      startSinkOrPrefill: vi.fn(),
      stopSourceAndChat,
      stopSink: vi.fn(async () => undefined),
      autoRefresh: { stop: vi.fn() } as never,
      emitAll: vi.fn(),
      isShuttingDown: () => false,
      getSettings: () => settings,
    });

    await controller.showScreenLocked('pause', streamer);

    expect(stopSourceAndChat).toHaveBeenCalledWith({ keepChat: true });
    expect(ensureChat).toHaveBeenCalledWith(streamer);
    expect(startPause).toHaveBeenCalledWith(42, undefined, 'manual');
  });
});
