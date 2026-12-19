import pino from 'pino';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SettingsSchema, StreamerSchema, type StreamerConfig } from '../src/core/config/schema.js';
import type { MediaConfig } from '../src/core/config/loader.js';
import type { ResolvedStream } from '../src/core/source/tiktok.js';
import { MultiViewController } from '../src/core/multiview/controller.js';
import {
  MultiSourceCoordinator,
  MultiViewError,
  type MultiViewCompositorPort,
  type SlotMediaSource,
} from '../src/core/supervisor/multi-source-coordinator.js';
import { buildSourceCommand } from '../src/core/source/ffmpeg.js';

const logger = pino({ enabled: false });

function makeStreamer(id: string): StreamerConfig {
  return StreamerSchema.parse({
    id,
    name: id.toUpperCase(),
    tiktok: id,
    youtube_key: `key-${id}`,
    enabled: true,
    preferred: false,
    priority: 10,
    video_mode: 'copy',
    tiktok_account: '',
  });
}

function makeResolved(id: string): ResolvedStream {
  return {
    url: `https://example.invalid/${id}.flv`,
    vcodec: 'h264',
    isH264: true,
    height: 1080,
    formatId: 'flv',
    title: id.toUpperCase(),
    resolvedAt: new Date(),
  };
}

function makeFakeCompositor(): MultiViewCompositorPort & {
  setLayout: ReturnType<typeof vi.fn>;
  setAudio: ReturnType<typeof vi.fn>;
  swap: ReturnType<typeof vi.fn>;
  reset: ReturnType<typeof vi.fn>;
  setDims: ReturnType<typeof vi.fn>;
} {
  const setLayout = vi.fn();
  const setAudio = vi.fn();
  const swap = vi.fn();
  const reset = vi.fn();
  const setDims = vi.fn();
  return {
    setLayout,
    setAudio,
    swap,
    reset,
    setDims,
    slotEndpoint: (idx) => ({ index: idx, host: '127.0.0.1', videoPort: 20000 + idx, audioPort: 21000 + idx }),
    setMultiViewLayout: setLayout,
    setMultiViewSlotAudio: setAudio,
    swapMultiViewSlots: swap,
    resetMultiViewSlot: reset,
    setMultiViewSlotDimensions: setDims,
    getMultiViewSlotStats: () => [],
  };
}

describe('MultiSourceCoordinator (#111)', () => {
  const coords: MultiSourceCoordinator[] = [];

  afterEach(async () => {
    while (coords.length > 0) {
      await coords.pop()!.stopAll();
    }
    vi.useRealTimers();
  });

  function setup(opts?: { maxSlots?: number; resolveImpl?: (s: StreamerConfig) => Promise<any> }) {
    const settings = SettingsSchema.parse({
      video: { resolution: '1920x1080', fps: 25 },
      delay_buffer: { enabled: false, size: 0 },
      watchdog: { auto_reconnect: true, max_reconnect_delay: 5 },
      multiview: { max_slots: opts?.maxSlots ?? 4 },
    });
    const controller = new MultiViewController({
      maxSlots: opts?.maxSlots ?? 4,
      width: 1920,
      height: 1080,
    });
    const compositor = makeFakeCompositor();
    const sources: Array<{
      physicalIndex: number;
      targetSize: { width: number; height: number };
      onExit: (code: number | null, signal: NodeJS.Signals | null) => void;
      start: ReturnType<typeof vi.fn>;
      stop: ReturnType<typeof vi.fn>;
    }> = [];

    const startPrimary = vi.fn(async () => {});
    const stopPrimary = vi.fn(async () => {});
    const ensureSinkStarted = vi.fn(async () => {});

    const coordinator = new MultiSourceCoordinator({
      controller,
      compositor,
      resolver: {
        resolve:
          opts?.resolveImpl ??
          (async (s) => ({
            url: `https://example.invalid/${s.id}.flv`,
            isH264: true,
            title: s.name,
            roomId: `room-${s.id}`,
          })),
      },
      settings: () => settings,
      logger,
      createSecondarySource: ({ physicalIndex, targetSize, onExit }) => {
        const start = vi.fn();
        const stop = vi.fn(async () => {});
        const rec = { physicalIndex, targetSize, onExit, start, stop };
        sources.push(rec);
        const src: SlotMediaSource = {
          running: true,
          bitrateKbps: 2500,
          updateSettings: () => {},
          start,
          stop,
        };
        return src;
      },
      startPrimaryStreamer: startPrimary,
      stopPrimaryStreamer: stopPrimary,
      ensureSinkStarted,
    });
    coords.push(coordinator);
    return { coordinator, controller, compositor, sources, startPrimary, stopPrimary, ensureSinkStarted, settings };
  }

  it('rejects secondary slots in single mode, duplicate streamers, and out-of-range indices', async () => {
    const { coordinator } = setup({ maxSlots: 2 });

    await expect(coordinator.assignSlot(1, makeStreamer('bob'))).rejects.toMatchObject({
      name: 'MultiViewError',
      statusCode: 409,
    } satisfies Partial<MultiViewError>);

    await coordinator.setLayout('split_h');
    await coordinator.assignSlot(0, makeStreamer('alice'));

    await expect(coordinator.assignSlot(1, makeStreamer('alice'))).rejects.toMatchObject({
      statusCode: 409,
    });
    await expect(coordinator.assignSlot(2, makeStreamer('charlie'))).rejects.toMatchObject({
      statusCode: 400,
    });
  });

  it('keeps running decoders alive on live layout change (Option A) and applies new tile size on reconnect', async () => {
    vi.useFakeTimers();
    const { coordinator, compositor, sources } = setup();

    await coordinator.setLayout('split_h');
    await coordinator.assignSlot(0, makeStreamer('alice'));
    await coordinator.assignSlot(1, makeStreamer('bob'));

    expect(sources).toHaveLength(1);
    expect(sources[0]!.targetSize).toEqual({ width: 960, height: 1080 });

    // Live switch to grid_4 -> Bob's decoder must NOT stop or restart!
    await coordinator.setLayout('grid_4');
    expect(sources[0]!.stop).not.toHaveBeenCalled();
    expect(compositor.setLayout).toHaveBeenCalledWith('grid_4', undefined);

    // Bob disconnects -> isolated reconnect picks up new grid_4 tile size (960x540)
    sources[0]!.onExit(1, null);
    expect(coordinator.getState().slots[1]?.status).toBe('reconnecting');
    expect(coordinator.activeReconnectTimerCount).toBe(1);

    await vi.advanceTimersByTimeAsync(5_000);
    expect(sources).toHaveLength(2);
    expect(sources[1]!.targetSize).toEqual({ width: 960, height: 540 });
    expect(coordinator.getState().slots[1]?.status).toBe('live');
  });

  it('suppresses global offline pause while any assigned slot is live and swaps without restarts', async () => {
    const { coordinator, compositor, sources } = setup();
    await coordinator.setLayout('split_h');
    await coordinator.assignSlot(0, makeStreamer('alice'));
    coordinator.setPrimarySlotState('alice', 'ALICE', 'live', 3000);
    await coordinator.assignSlot(1, makeStreamer('bob'));

    // Bob exits -> Alice is still live -> NO global pause!
    sources[0]!.onExit(1, null);
    expect(coordinator.shouldAllowGlobalPause()).toBe(false);

    // Alice also drops -> now global pause is allowed
    coordinator.setPrimarySlotState('alice', 'ALICE', 'reconnecting', null);
    expect(coordinator.shouldAllowGlobalPause()).toBe(true);

    // Swap never restarts any source
    const stopsBefore = sources[0]!.stop.mock.calls.length;
    coordinator.swapSlots(0, 1);
    expect(compositor.swap).toHaveBeenCalledWith(0, 1);
    expect(coordinator.physicalIndexForSlot(0)).toBe(1);
    expect(coordinator.physicalIndexForSlot(1)).toBe(0);
    expect(sources[0]!.stop.mock.calls.length).toBe(stopsBefore);
  });

  it('clears all secondary sources and reconnect timers when returning to single mode', async () => {
    vi.useFakeTimers();
    const { coordinator, sources } = setup();
    await coordinator.setLayout('split_h');
    await coordinator.assignSlot(1, makeStreamer('bob'));
    sources[0]!.onExit(1, null);
    expect(coordinator.activeReconnectTimerCount).toBe(1);

    await coordinator.setLayout('single');
    expect(coordinator.activeReconnectTimerCount).toBe(0);
    expect(coordinator.getState().slots[1]?.streamerId).toBeNull();
  });

  it('builds compositorOnly tile-scaled ffmpeg args without touching MPEG-TS relay ingest', () => {
    const settings = SettingsSchema.parse({
      video: { resolution: '1920x1080', fps: 25 },
      delay_buffer: { enabled: false, size: 0 },
    });
    const args = buildSourceCommand({
      media: { ffmpegBin: 'ffmpeg', ytdlpBin: 'yt-dlp', ffmpegLogLevel: 'warning' } as MediaConfig,
      settings,
      streamer: makeStreamer('bob'),
      stream: makeResolved('bob'),
      relay: { host: '127.0.0.1', port: 12345 },
      compositor: { host: '127.0.0.1', videoPort: 20001, audioPort: 21001 },
      compositorTargetSize: { width: 961, height: 541 },
      compositorOnly: true,
    });

    // Must NOT write to MPEG-TS relay port
    expect(args.join(' ')).not.toContain('127.0.0.1:12345');
    // Must scale to even-aligned tile dimensions (960x540)
    expect(args.join(' ')).toContain('960');
    expect(args.join(' ')).toContain('540');
    // Must emit rawvideo & s16le to secondary slot TCP ports
    expect(args.join(' ')).toContain('tcp://127.0.0.1:20001');
    expect(args.join(' ')).toContain('tcp://127.0.0.1:21001');
  });

  it('adds -stream_loop -1 for looped local file sources', () => {
    const settings = SettingsSchema.parse({
      video: { resolution: '1920x1080', fps: 25 },
      delay_buffer: { enabled: false, size: 0 },
    });
    const looped = buildSourceCommand({
      media: { ffmpegBin: 'ffmpeg', ytdlpBin: 'yt-dlp', ffmpegLogLevel: 'warning' } as MediaConfig,
      settings,
      streamer: makeStreamer('pipfile'),
      stream: { ...makeResolved('pipfile'), url: '/app/data/media/bg.mp4' },
      relay: { host: '127.0.0.1', port: 12345 },
      compositor: { host: '127.0.0.1', videoPort: 20001, audioPort: 21001 },
      compositorOnly: true,
      loop: true,
    });
    expect(looped).toContain('-stream_loop');
    expect(looped).toContain('-1');
  });

  it('supports local video slots with 0% default gain, duplicate 409 guard, path-traversal 400, and clean EOF when loop=false', async () => {
    const settings = SettingsSchema.parse({
      video: { resolution: '1920x1080', fps: 25 },
      delay_buffer: { enabled: false, size: 0 },
      multiview: { max_slots: 4, keep_pip_on_switch: true },
    });
    const controller = new MultiViewController({ maxSlots: 4, width: 1920, height: 1080 });
    const compositor = makeFakeCompositor();
    let lastOnExit: ((code: number | null, signal: NodeJS.Signals | null) => void) | null = null;
    let lastLoop: boolean | undefined;

    const coordinator = new MultiSourceCoordinator({
      controller,
      compositor,
      resolver: { resolve: async (s) => makeResolved(s.id) },
      resolveMediaFile: async (file) => ({
        streamer: makeStreamer(`file-${file.replace(/[^a-z0-9_-]/gi, '-').toLowerCase()}`),
        stream: { ...makeResolved(file), url: `/app/data/media/${file}` },
      }),
      settings: () => settings,
      logger,
      createSecondarySource: ({ loop, onExit }) => {
        lastLoop = loop;
        lastOnExit = onExit;
        return {
          running: true,
          bitrateKbps: 1800,
          updateSettings: () => {},
          start: vi.fn(),
          stop: vi.fn(async () => {}),
        };
      },
    });
    coords.push(coordinator);

    await coordinator.setLayout('studio_pip');
    expect(coordinator.keepPipOnSwitch).toBe(true);

    // Path traversal rejected with 400
    await expect(coordinator.assignFileSlot(1, '../../etc/passwd')).rejects.toMatchObject({
      statusCode: 400,
    });

    // Assign local file to PiP slot with loop=false -> default gain MUST be 0%
    const assigned = await coordinator.assignFileSlot(1, 'intro.mp4', { loop: false });
    expect(assigned.sourceKind).toBe('file');
    expect(assigned.file).toBe('intro.mp4');
    expect(assigned.audio.gain).toBe(0);
    expect(lastLoop).toBe(false);
    expect(compositor.setAudio).toHaveBeenCalledWith(1, { muted: false, gain: 0, solo: false });

    // Same file on slot 0 rejected with 409
    await expect(coordinator.assignFileSlot(0, 'intro.mp4')).rejects.toMatchObject({
      statusCode: 409,
    });

    // Clean EOF on non-looped video clears slot without scheduling reconnect timer
    lastOnExit!(0, null);
    expect(coordinator.getState().slots[1]?.status).toBe('empty');
    expect(coordinator.activeReconnectTimerCount).toBe(0);
  });
});
