import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS, StreamerSchema } from '../src/core/config/schema.js';
import type { TikTokSource } from '../src/core/source/tiktok-source.js';
import { SourceRecoveryController } from '../src/core/supervisor/source-recovery.js';
import { SourceSession } from '../src/core/supervisor/source-session.js';
import { AsyncLock } from '../src/utils/process.js';
import pino from 'pino';

const streamer = StreamerSchema.parse({ id: 'alpha', name: 'Alpha', tiktok: 'alpha' });
const stream = {
  url: 'https://cdn.example/stream.flv',
  vcodec: 'avc1',
  height: 720,
  formatId: 'h264',
  isH264: true,
  title: 'Live',
  resolvedAt: new Date(),
};

function setup() {
  const source = {
    running: true,
    currentStreamer: streamer,
    startedAt: new Date(),
    outputTimeSeconds: 1,
    bitrateKbps: 2000,
    resolved: stream,
    start: vi.fn(),
    stop: vi.fn(async () => undefined),
    stats: vi.fn(() => ({ pid: 1 })),
    updateSettings: vi.fn(),
  };
  const resolver = { resolve: vi.fn(async () => stream) };
  const session = new SourceSession({
    source: source as unknown as TikTokSource,
    resolver,
    settings: DEFAULT_SETTINGS,
  });
  return { session, source, resolver };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('source session', () => {
  it('delegates start, stop and resolve to the source', async () => {
    const { session, source, resolver } = setup();
    session.start(streamer, stream, false, 12);
    expect(source.start).toHaveBeenCalledWith(streamer, stream, false, 12, 0);
    await session.stop();
    expect(source.stop).toHaveBeenCalledTimes(1);
    await expect(session.resolve(streamer)).resolves.toBe(stream);
    expect(resolver.resolve).toHaveBeenCalledWith(streamer);
  });

  it('keeps producer timestamps monotonic and exposes reconnect state', async () => {
    vi.useFakeTimers({ now: 0 });
    const { session } = setup();
    expect(session.nextOffset()).toBe(0);
    session.markProducerStarted(10);
    vi.advanceTimersByTime(5_000);
    expect(session.nextOffset()).toBe(16);

    const onReconnect = vi.fn();
    expect(session.scheduleReconnect(5_000, onReconnect)).toEqual({
      attempt: 1,
      delayMs: 5_000,
    });
    expect(session.reconnecting).toBe(true);
    session.scheduleReconnect(5_000, onReconnect);
    expect(session.reconnectAttempts).toBe(1);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(onReconnect).toHaveBeenCalledTimes(1);
    expect(session.reconnecting).toBe(false);
    session.resetReconnectAttempts();
    expect(session.reconnectAttempts).toBe(0);
    session.resetTimeline();
    expect(session.nextOffset()).toBe(0);
  });

  it('tracks resolve and stop guards', async () => {
    const { session } = setup();
    session.beginResolve();
    expect(session.resolving).toBe(true);
    session.endResolve();
    expect(session.resolving).toBe(false);
    expect(session.stopping).toBe(0);
  });

  it('caps nextOffset using captured outputTimeSeconds after a stalled source stops', async () => {
    vi.useFakeTimers({ now: 0 });
    const { session, source } = setup();
    session.start(streamer, stream, false, 0);
    session.markProducerStarted(0);
    // Simulate 30s wall-clock elapsed while the source only produced 12s of media.
    source.outputTimeSeconds = 12;
    vi.advanceTimersByTime(30_000);
    await session.stop();
    expect(session.nextOffset()).toBe(12.6);
  });

  it('uses sink outputTimeSeconds + bufferSeconds to avoid PTS gaps after pause screens', () => {
    vi.useFakeTimers({ now: 0 });
    const source = {
      running: false,
      currentStreamer: null,
      startedAt: null,
      outputTimeSeconds: null,
      bitrateKbps: null,
      resolved: null,
      start: vi.fn(),
      stop: vi.fn(async () => undefined),
      stats: vi.fn(() => ({ pid: null })),
    };
    const session = new SourceSession({
      source: source as unknown as TikTokSource,
      resolver: { resolve: vi.fn(async () => stream) },
      settings: DEFAULT_SETTINGS,
      sinkOutTimeSeconds: () => 40,
      bufferSeconds: () => 5,
    });
    session.markProducerStarted(0);
    // 60s wall clock elapsed while sink+buffer only reached 45s.
    vi.advanceTimersByTime(60_000);
    expect(session.nextOffset()).toBe(45.5);
  });

  it('never returns an offset below producerOffset when sinkOutTimeSeconds lags behind', () => {
    vi.useFakeTimers({ now: 0 });
    const source = {
      running: false,
      currentStreamer: null,
      startedAt: null,
      outputTimeSeconds: null,
      bitrateKbps: null,
      resolved: null,
      start: vi.fn(),
      stop: vi.fn(async () => undefined),
      stats: vi.fn(() => ({ pid: null })),
    };
    const session = new SourceSession({
      source: source as unknown as TikTokSource,
      resolver: { resolve: vi.fn(async () => stream) },
      settings: DEFAULT_SETTINGS,
      sinkOutTimeSeconds: () => 18.2,
      bufferSeconds: () => 0,
    });
    session.markProducerStarted(26.6);
    vi.advanceTimersByTime(2_000);
    expect(session.nextOffset()).toBeGreaterThanOrEqual(26.8);
  });

  it('forwards updateSettings to the underlying TikTokSource so resolution/fps changes apply immediately', () => {
    const { session, source } = setup();
    const updated = structuredClone(DEFAULT_SETTINGS);
    updated.video.resolution = '1920x1080';
    updated.video.fps = 30;
    session.updateSettings(updated);
    expect(source.updateSettings).toHaveBeenCalledWith(updated);
  });

  it('does not loop handleCodecProblem when forceReencodeNext is already active', () => {
    let forceReencodeNext = false;
    const stop = vi.fn(async () => undefined);
    const scheduleReconnect = vi.fn(() => undefined);
    const controller = new SourceRecoveryController({
      sourceSession: { stopping: 0, reconnecting: false, stop, scheduleReconnect } as never,
      pauseController: { scheduleOfflinePause: vi.fn() } as never,
      sinkController: {} as never,
      overlayRuntime: {} as never,
      autoRefresh: {} as never,
      playlistController: {} as never,
      autoSwitch: {} as never,
      media: {} as never,
      watchdog: {} as never,
      lock: new AsyncLock(),
      logger: pino({ level: 'silent' }),
      getSettings: () => DEFAULT_SETTINGS,
      getActiveStreamer: () => streamer,
      getState: () => 'live',
      isShuttingDown: () => false,
      transitionTo: vi.fn(),
      emitStatus: vi.fn(),
      emitAll: vi.fn(),
      applyConfiguredDelay: vi.fn(),
      markSinkGrace: vi.fn(),
      startSinkOrPrefill: vi.fn(),
      returnToPreferredOrigin: vi.fn(async () => false),
      setLastError: vi.fn(),
      setActiveTitle: vi.fn(),
      isForceReencodeNext: () => forceReencodeNext,
      setForceReencodeNext: (val) => {
        forceReencodeNext = val;
      },
    });

    controller.handleCodecProblem('Could not find codec parameters');
    expect(forceReencodeNext).toBe(true);
    expect(stop).toHaveBeenCalledTimes(1);

    controller.handleCodecProblem('Could not find codec parameters');
    expect(stop).toHaveBeenCalledTimes(1);
  });
});
