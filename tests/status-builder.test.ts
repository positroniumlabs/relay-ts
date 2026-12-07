import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, StreamerSchema } from '../src/core/config/schema.js';
import { VERSION } from '../src/version.js';
import {
  buildStatusSnapshot,
  type StatusBuilderContext,
} from '../src/core/supervisor/status-builder.js';

const chat = {
  enabled: true,
  engine: 'canvas' as const,
  messages: 3,
  last_message_at: '2026-11-19T12:00:00.000Z',
  api_configured: true,
  canvas_active: true,
  viewers: 1248,
};

const streamer = StreamerSchema.parse({
  id: 'alpha',
  name: 'Alpha',
  tiktok: 'alpha',
});

function context(overrides: Partial<StatusBuilderContext> = {}): StatusBuilderContext {
  return {
    state: 'live',
    settings: DEFAULT_SETTINGS,
    activeStreamer: streamer,
    activePlaylist: null,
    manualScreen: null,
    startedAt: new Date(Date.now() - 5_000),
    resolving: false,
    reconnects: 2,
    lastError: null,
    reconnecting: false,
    monitorOnline: true,
    chat,
    media: null,
    ...overrides,
  };
}

describe('status builder', () => {
  it('maps the live stream state and falls back to configured defaults', () => {
    const status = buildStatusSnapshot(context());
    expect(status.state).toBe('live');
    expect(status.active_streamer_id).toBe('alpha');
    expect(status.source.online).toBe(true);
    expect(status.source.reconnects).toBe(2);
    expect(status.relay.delay_seconds).toBe(DEFAULT_SETTINGS.delay_buffer.size);
    expect(status.relay.excess_seconds).toBe(0);
    expect(status.relay.catching_up).toBe(false);
    expect(status.relay.pacing_multiplier).toBe(1);
    expect(status.sink.target_bitrate_kbps).toBe(DEFAULT_SETTINGS.video.video_bitrate);
    expect(status.sink.dts_errors).toBe(0);
    expect(status.sink.silence_active).toBe(false);
    expect(status.sink.silence_since).toBeNull();
    expect(status.active_scene_id).toBeNull();
    expect(status.active_scene_name).toBeNull();
    expect(status.sink.last_error).toBeNull();
    expect(status.watchdog.stall_timeout).toBe(DEFAULT_SETTINGS.watchdog.stall_timeout);
    expect(status.chat).toEqual(chat);
    expect(status.version).toBe(VERSION);
    expect(status.uptime_seconds).toBeGreaterThanOrEqual(5);
  });

  it('exposes the active local video position', () => {
    const status = buildStatusSnapshot(
      context({
        media: { file: 'clip.mp4', duration_seconds: 120, position_seconds: 30 },
      }),
    );
    expect(status.media).toEqual({
      file: 'clip.mp4',
      duration_seconds: 120,
      position_seconds: 30,
    });
  });

  it('reports source.connected=false while only a pause/startup screen feeds the relay', () => {
    const relay = {
      ingestClients: 1,
      connected: true,
      lastDataAt: new Date(),
      totalBytes: 4096,
      uptimeSeconds: 5,
    };
    const stoppedSource = {
      pid: null,
      running: false,
      bitrateKbps: null,
      lastError: null,
      forceReencode: false,
      fps: null,
      lastProgressAt: null,
    };
    const pausedStatus = buildStatusSnapshot(
      context({
        state: 'paused',
        manualScreen: 'pause',
        source: stoppedSource,
        relay,
      }),
    );
    expect(pausedStatus.source.connected).toBe(false);

    const liveStatus = buildStatusSnapshot(
      context({
        state: 'live',
        manualScreen: null,
        source: { ...stoppedSource, pid: 1234, running: true },
        relay,
      }),
    );
    expect(liveStatus.source.connected).toBe(true);
  });

  it('maps sink stats and paused screens without an active streamer', () => {    const status = buildStatusSnapshot(
      context({
        state: 'paused',
        activeStreamer: null,
        manualScreen: 'pause',
        monitorOnline: null,
        startedAt: null,
        delay: {
          outputConnected: true,
          bufferedBytes: 1024,
          bufferSeconds: 31.4,
          excessSeconds: 1.4,
          catchingUp: true,
          pacingMultiplier: 1.01,
          catchupRate: 1.01,
          droppedBytes: 0,
          delaySeconds: 30,
          pacingKbps: 2500,
          totalBytes: 2048,
          forwardedBytes: 1024,
        },
        sink: {
          running: true,
          pid: 42,
          bitrateKbps: 2100,
          targetBitrateKbps: 2400,
          fps: 25,
          droppedFrames: 4,
          speed: '1x',
          lastProgressAt: new Date('2026-11-19T12:00:00.000Z'),
          restarts: 3,
          dtsErrors: 7,
          bitrateDriftPercent: -12,
          silenceActive: false,
          silenceSince: null,
          silenceCount: 0,
          lastError: 'Non-monotonous DTS',
        },
        watchdog: {
          stallTimeout: 30,
          stallCount: 1,
          lastStallAt: new Date('2026-11-19T12:01:00.000Z'),
          lastError: 'stall',
        } as StatusBuilderContext['watchdog'],
      }),
    );
    expect(status.active_streamer_id).toBeNull();
    expect(status.manual_screen).toBe('pause');
    expect(status.source.online).toBeNull();
    expect(status.uptime_seconds).toBe(0);
    expect(status.sink.running).toBe(true);
    expect(status.sink.pid).toBe(42);
    expect(status.sink.restarts).toBe(3);
    expect(status.sink.dts_errors).toBe(7);
    expect(status.sink.last_error).toBe('Non-monotonous DTS');
    expect(status.relay.excess_seconds).toBe(1.4);
    expect(status.relay.catching_up).toBe(true);
    expect(status.relay.pacing_multiplier).toBe(1.01);
    expect(status.watchdog.stall_count).toBe(1);
    expect(status.watchdog.last_error).toBe('stall');
  });
});
