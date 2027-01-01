import { createCanvas } from '@napi-rs/canvas';
import pino from 'pino';
import { afterEach, expect, it, vi } from 'vitest';
import {
  DEFAULT_SETTINGS,
  OverlayLayerSchema,
  StreamerSchema,
  type OverlayLayer,
} from '../src/core/config/schema.js';
import { OrionClient } from '../src/core/orion/client.js';
import { OrionStatsMonitor } from '../src/core/orion/stats-monitor.js';
import {
  formatCompactNumberDe,
  resolveOrionColumns,
  resolveOrionMetrics,
} from '../src/core/overlays/layer-hud-renderers.js';
import { MultiLayerRenderer, isLayerVisible } from '../src/core/overlays/layer-renderer.js';
import { resolveLayerTemplates } from '../src/core/overlays/layer-templates.js';
import { OverlayRuntime } from '../src/core/supervisor/overlay-runtime.js';

const logger = pino({ level: 'silent' });
const layer = OverlayLayerSchema.parse({
  id: 'stats',
  kind: 'orion_stats',
  width: 40,
  height: 25,
  z_index: 20,
  animation: { enter: 'none' },
});
const stats = {
  handle: 'alice',
  latest_viewers: 0,
  peak_viewers: 123,
  like_delta: 4580,
  chats: 340,
  gifts: 42,
  gift_diamond_delta: 650,
};
const room = { ...stats, status: 'live', event_status: 'connected', room_id: 'private' };
function snapshot(items: unknown[] = [room], age = 0) {
  return Response.json({ generated_at: new Date(Date.now() - age).toISOString(), items });
}

function config() {
  const settings = structuredClone(DEFAULT_SETTINGS);
  settings.online.source_url = 'https://stats.example/v1';
  settings.online.api_key = 'online-key';
  settings.earnings.source_url = 'https://external.example/data';
  settings.earnings.api_key = 'external-key';
  settings.overlays.layers.push({ ...layer });
  return settings;
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('selects only the live, connected Orion room and returns whitelisted session counters', async () => {
  const request = vi
    .fn()
    .mockResolvedValueOnce(
      snapshot([
        { ...room, handle: 'bob' },
        { ...room, handle: 'Alice' },
      ]),
    )
    .mockResolvedValueOnce(snapshot([{ ...room, status: 'unknown' }]))
    .mockResolvedValueOnce(snapshot([{ ...room, event_status: 'stopped' }]))
    .mockResolvedValueOnce(snapshot([{ ...room, handle: 'alice2' }]))
    .mockResolvedValueOnce(snapshot([room], 60_000));
  vi.stubGlobal('fetch', request);
  const client = new OrionClient('https://stats.example/v1', 'stats-key');
  const signal = new AbortController().signal;
  expect(await client.liveStats('@ALICE', signal)).toEqual(stats);
  expect(request.mock.calls[0]![0].href).toBe('https://stats.example/v1/live/snapshot');
  for (let i = 0; i < 4; i++) expect(await client.liveStats('alice', signal)).toBeNull();
});

it('shares a poll across enabled layers, hides on error and backs off before retrying', async () => {
  vi.useFakeTimers();
  const settings = config();
  const monitor = new OrionStatsMonitor(logger, vi.fn());
  const request = vi
    .fn()
    .mockResolvedValueOnce(snapshot())
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockImplementation(async () => snapshot());
  vi.stubGlobal('fetch', request);
  settings.overlays.layers[1]!.enabled = false;
  monitor.update(settings, 'alice');
  expect(request).not.toHaveBeenCalled();
  settings.overlays.layers.push({ ...layer, id: 'other' }, { ...layer, id: 'third' });
  monitor.update(settings, 'alice');
  monitor.update(settings, '@Alice');
  await vi.advanceTimersByTimeAsync(0);
  expect(request).toHaveBeenCalledTimes(1);
  expect(request.mock.calls[0]![1].headers.authorization).toBe('Bearer online-key');
  expect(monitor.current).toEqual(stats);
  await vi.advanceTimersByTimeAsync(15_000);
  expect(monitor.current).toBeNull();
  await vi.advanceTimersByTimeAsync(59_999);
  expect(request).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(1);
  expect(monitor.current).toEqual(stats);
  monitor.update(settings, undefined);
  expect(monitor.current).toBeNull();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(request).toHaveBeenCalledTimes(3);
});

it('cancels the old request and ignores a late result on a source switch', async () => {
  let finish!: (response: Response) => void;
  const pending = new Promise<Response>((resolve) => {
    finish = resolve;
  });
  const request = vi
    .fn()
    .mockReturnValueOnce(pending)
    .mockResolvedValueOnce(snapshot([{ ...room, handle: 'bob' }]));
  vi.stubGlobal('fetch', request);
  const settings = config();
  const monitor = new OrionStatsMonitor(logger, vi.fn());
  try {
    monitor.update(settings, 'alice');
    monitor.update(settings, 'bob');
    expect(request.mock.calls[0]![1].signal.aborted).toBe(true);
    await vi.waitFor(() => expect(monitor.current?.handle).toBe('bob'));
    finish(snapshot());
    await new Promise((resolve) => setImmediate(resolve));
    expect(monitor.current?.handle).toBe('bob');
  } finally {
    monitor.stop();
  }
});

it('renders only the matching live source, refreshes the cache and limits sample values to Studio', () => {
  const renderer = new MultiLayerRenderer();
  const ctx = {
    width: 1280,
    height: 720,
    nowMs: Date.now(),
    streamState: 'live' as const,
    streamer: { name: 'Alice', tiktok: '@Alice', status: 'LIVE' },
    telemetry: { orion: { ...stats, latest_viewers: null } },
  };
  const canvas = createCanvas(ctx.width, ctx.height).getContext('2d');
  expect(renderer.render(canvas, [layer], ctx).renderedLayers).toBe(1);
  expect(renderer.render(canvas, [layer], ctx).cachedLayers).toBe(1);
  ctx.telemetry.orion.chats++;
  expect(renderer.render(canvas, [layer], ctx).renderedLayers).toBe(1);
  expect(isLayerVisible(layer, { ...ctx, mediaPlaying: true })).toBe(false);
  expect(isLayerVisible(layer, { ...ctx, streamState: 'paused' })).toBe(false);
  expect(isLayerVisible(layer, { ...ctx, streamer: { ...ctx.streamer, tiktok: 'bob' } })).toBe(
    false,
  );
  const missing = { ...ctx, telemetry: null };
  expect(isLayerVisible(layer, { ...missing, sample: true })).toBe(false);
  expect(isLayerVisible(layer, { ...missing, forceVisibleInStudio: true })).toBe(false);
  expect(isLayerVisible(layer, { ...missing, forceVisibleInStudio: true, sample: true })).toBe(
    true,
  );
});

it('connects the live overlay runtime without earnings and stops polling after removal', async () => {
  const settings = config();
  const request = vi.fn().mockImplementation(async () => snapshot());
  vi.stubGlobal('fetch', request);
  const runtime = new OverlayRuntime({
    settings,
    logger,
    logoPath: '',
    overlays: {} as never,
    earnings: { get: () => null } as never,
  });
  const engine = runtime.createEngine();
  runtime.replaceEngine(engine);
  try {
    runtime.setStreamer(StreamerSchema.parse({ id: 'a', name: 'Alice', tiktok: 'alice' }));
    expect(request).not.toHaveBeenCalled();
    runtime.setStreamContext({ streamState: 'live' });
    await vi.waitFor(() => {
      engine.renderFrame();
      expect(engine.getLayerStats().activeLayers).toBe(1);
    });
    runtime.updateSettings(structuredClone(DEFAULT_SETTINGS));
    expect(request.mock.calls[0]![1].signal.aborted).toBe(true);
    engine.renderFrame();
    expect(engine.getLayerStats().activeLayers).toBe(0);
  } finally {
    runtime.setStreamer(null);
    runtime.stopEngine();
  }
});

it('formats compact Orion numbers, resolves metric order and auto/explicit columns', () => {
  expect(formatCompactNumberDe(96)).toBe('96');
  expect(formatCompactNumberDe(1284)).toBe('1,3k');
  expect(formatCompactNumberDe(2000)).toBe('2k');
  expect(formatCompactNumberDe(46320)).toBe('46,3k');
  expect(formatCompactNumberDe(125400)).toBe('125k');
  expect(formatCompactNumberDe(1250000)).toBe('1,3M');

  const custom = OverlayLayerSchema.parse({
    id: 'stats-custom',
    kind: 'orion_stats',
    orion_metrics: ['gift_diamond_delta', 'latest_viewers', 'gift_diamond_delta'],
    orion_columns: 2,
  });
  expect(resolveOrionMetrics(custom)).toEqual(['gift_diamond_delta', 'latest_viewers']);
  expect(resolveOrionColumns(custom, 2, 400, 180)).toBe(2);
  expect(resolveOrionColumns({ ...custom, orion_columns: 6 }, 2, 400, 180)).toBe(2);
  expect(resolveOrionColumns({ ...custom, orion_columns: 0 }, 6, 400, 200)).toBe(3);
  expect(resolveOrionColumns({ ...custom, orion_columns: 0 }, 6, 200, 300)).toBe(2);
  expect(resolveOrionColumns({ ...custom, orion_columns: 0 }, 4, 480, 180)).toBe(4);
  expect(resolveOrionColumns({ ...custom, orion_columns: 0 }, 4, 240, 200)).toBe(2);
});

it('invalidates the layer cache and renders grid, row, and list Orion layouts cleanly', () => {
  const renderer = new MultiLayerRenderer();
  const baseLayer = OverlayLayerSchema.parse({
    id: 'stats-modes',
    kind: 'orion_stats',
    width: 48,
    height: 24,
    z_index: 20,
    animation: { enter: 'none' },
  });
  const ctx = {
    width: 1280,
    height: 720,
    nowMs: Date.now(),
    streamState: 'live' as const,
    streamer: { name: 'Alice', tiktok: '@Alice', status: 'LIVE' },
    telemetry: { orion: { ...stats } },
  };
  const canvas = createCanvas(ctx.width, ctx.height).getContext('2d');

  expect(renderer.render(canvas, [baseLayer], ctx).renderedLayers).toBe(1);
  expect(renderer.render(canvas, [baseLayer], ctx).cachedLayers).toBe(1);

  const rowLayer = {
    ...baseLayer,
    orion_layout: 'row' as const,
    orion_show_header: false,
    orion_compact_numbers: true,
    orion_metrics: ['latest_viewers', 'like_delta', 'gift_diamond_delta'] as OverlayLayer['orion_metrics'],
    orion_highlight_metric: 'gift_diamond_delta' as const,
  };
  expect(renderer.render(canvas, [rowLayer], ctx).renderedLayers).toBe(1);
  expect(renderer.render(canvas, [rowLayer], ctx).cachedLayers).toBe(1);

  const listLayer = {
    ...baseLayer,
    orion_layout: 'list' as const,
    text: 'SESSION STATS',
    orion_show_handle: false,
    orion_show_live_badge: false,
    orion_show_dividers: false,
  };
  expect(renderer.render(canvas, [listLayer], ctx).renderedLayers).toBe(1);
  expect(renderer.render(canvas, [{ ...listLayer, text: 'CUSTOM' }], ctx).renderedLayers).toBe(1);
});

it('resolves {{orion_*}} template variables and activates polling for layers referencing them', async () => {
  const textLayer = OverlayLayerSchema.parse({
    id: 'orion-text',
    kind: 'text',
    text: '{{orion_viewers}} / {{orion_peak}} · {{orion_likes}} · {{orion_chats}} · {{orion_gifts}} · {{orion_diamonds}}',
  });
  const baseCtx = {
    width: 1280,
    height: 720,
    nowMs: Date.now(),
    streamState: 'live' as const,
    streamer: { name: 'Alice', tiktok: '@Alice', status: 'LIVE' },
    telemetry: { orion: { ...stats } },
  };
  expect(resolveLayerTemplates(textLayer.text, textLayer, baseCtx)).toBe(
    '0 / 123 · 4.580 · 340 · 42 · 650',
  );
  // Mismatched handle does not leak stale Orion stats.
  expect(
    resolveLayerTemplates(textLayer.text, textLayer, {
      ...baseCtx,
      streamer: { name: 'Bob', tiktok: 'bob', status: 'LIVE' },
    }),
  ).toBe('– / – · – · – · – · –');
  // Studio sample fallback works without live telemetry.
  expect(
    resolveLayerTemplates('{{orion_likes}} / {{orion_diamonds}}', textLayer, {
      ...baseCtx,
      telemetry: null,
      sample: true,
    }),
  ).toBe('46.320 / 8.540');

  // OrionStatsMonitor polls when a text layer uses {{orion_*}} even without an orion_stats layer.
  const request = vi.fn().mockResolvedValue(snapshot());
  vi.stubGlobal('fetch', request);
  const settings = structuredClone(DEFAULT_SETTINGS);
  settings.online.source_url = 'https://stats.example/v1';
  settings.online.api_key = 'online-key';
  settings.overlays.layers.push(textLayer);
  const monitor = new OrionStatsMonitor(logger, vi.fn());
  try {
    monitor.update(settings, 'alice');
    await vi.waitFor(() => expect(monitor.current?.like_delta).toBe(4580));
    expect(request).toHaveBeenCalledTimes(1);
  } finally {
    monitor.stop();
  }
});
