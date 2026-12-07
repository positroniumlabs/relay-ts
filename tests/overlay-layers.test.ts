import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCanvas } from '@napi-rs/canvas';
import pino from 'pino';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_SETTINGS,
  OverlayLayerSchema,
  type OverlayLayer,
} from '../src/core/config/schema.js';
import {
  computeForbiddenVideoRects,
  rectsOverlap,
  resolveAvoidVideoBounds,
} from '../src/core/overlays/layer-bounds.js';
import { OverlayMediaStore } from '../src/core/overlays/media-store.js';
import {
  createOverlayLayer,
  deleteOverlayLayer,
  importOverlayLayers,
  mergeOverlayLayerPatch,
  reorderOverlayLayers,
} from '../src/core/overlays/layer-ops.js';
import {
  MultiLayerRenderer,
  isLayerVisible,
  resolveCountdownText,
  resolveGoalMetrics,
  resolveLayerBounds,
  resolveLayerTemplates,
  type LayerRenderContext,
} from '../src/core/overlays/layer-renderer.js';
import { UnifiedOverlayEngine } from '../src/core/overlays/unified-overlay-engine.js';
import { renderStudioPreview } from '../src/core/overlays/studio-preview.js';
import { loadConfig } from '../src/core/config/loader.js';
import { EventBus } from '../src/core/events.js';
import { StreamerStore } from '../src/core/store/streamer-store.js';
import { SettingsService } from '../src/core/store/settings-service.js';
import { buildServer } from '../src/api/server.js';
import { AuthSessionStore } from '../src/api/session-store.js';
import { ApiKeyStore } from '../src/api/api-key-store.js';
import { LogRing } from '../src/utils/logger.js';
import { VERSION } from '../src/version.js';
import type { Supervisor } from '../src/core/supervisor/supervisor.js';
import { AutomationEngine } from '../src/core/automations/automation-engine.js';

const logger = pino({ level: 'silent' });
const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'relay-layers-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('Overlay layer CRUD helpers', () => {
  it('creates, patches, reorders, imports and deletes layers safely', () => {
    const { layer: a, layers: afterA } = createOverlayLayer([], {
      name: 'Lower Third',
      kind: 'card',
      text: 'Hello {{streamer}}',
    });
    expect(a.id).toBe('lower-third');
    expect(a.z_index).toBe(10);

    const { layer: b, layers: afterB } = createOverlayLayer(afterA, {
      name: 'Lower Third',
      kind: 'progress_bar',
      goal_source: 'coins',
      goal_target: 5000,
    });
    expect(b.id).toBe('lower-third-2');
    expect(b.z_index).toBe(20);

    const { layer: patched, layers: afterPatch } = mergeOverlayLayerPatch(afterB, b.id, {
      text: 'Goal',
      style: { accent_color: '#22c55e' } as unknown as OverlayLayer['style'],
    });
    expect(patched.text).toBe('Goal');
    expect(patched.style.accent_color).toBe('#22c55e');
    expect(patched.style.text_color).toBe('#ffffff');

    const reordered = reorderOverlayLayers(afterPatch, [b.id, a.id]);
    expect(reordered.map((item) => item.id)).toEqual([b.id, a.id]);
    expect(reordered.map((item) => item.z_index)).toEqual([10, 20]);

    const imported = importOverlayLayers(
      reordered,
      [
        { id: a.id, name: 'Lower Third Pro', kind: 'card' },
        { name: 'Ticker', kind: 'ticker', text: 'News' },
      ],
      'merge',
    );
    expect(imported).toHaveLength(3);
    expect(imported.find((item) => item.id === a.id)?.name).toBe('Lower Third Pro');

    const afterDelete = deleteOverlayLayer(imported, b.id);
    expect(afterDelete.some((item) => item.id === b.id)).toBe(false);
  });
});

describe('MultiLayerRenderer & Studio Pro widgets', () => {
  it('resolves template variables, visibility rules, goal metrics and caches static layers', () => {
    const card = OverlayLayerSchema.parse({
      id: 'card-1',
      name: 'Live Banner',
      kind: 'card',
      visible_when: 'live',
      text: '{{streamer}} ({{tiktok}}) · {{viewers}} Zuschauer',
      subtext: 'Queue: {{queue_current}} → {{queue_next}} · {{music}} · {{state}}',
      animation: { enter: 'none', enter_ms: 0, loop: 'none' },
    });
    const goal = OverlayLayerSchema.parse({
      id: 'goal-1',
      name: 'Coin Goal',
      kind: 'progress_bar',
      visible_when: 'always',
      goal_source: 'coins',
      goal_target: 1000,
      text: 'Coins',
      animation: { enter: 'none', enter_ms: 0, loop: 'none' },
    });
    const pauseOnly = OverlayLayerSchema.parse({
      id: 'pause-1',
      name: 'Pause Card',
      kind: 'text',
      visible_when: 'manual_pause',
      text: 'Pause',
      animation: { enter: 'none', enter_ms: 0, loop: 'none' },
    });
    const cd = OverlayLayerSchema.parse({
      id: 'cd-1',
      name: 'Timer',
      kind: 'countdown',
      countdown_mode: 'duration',
      countdown_seconds: 125,
      animation: { enter: 'none', enter_ms: 0, loop: 'none' },
    });

    const ctx: LayerRenderContext = {
      width: 1280,
      height: 720,
      nowMs: Date.UTC(2026, 5, 1, 12, 30, 45),
      streamState: 'live',
      pauseSituation: null,
      mediaPlaying: false,
      streamer: { name: 'Alpha', tiktok: 'alphalive', status: 'LIVE' },
      title: 'Chill Stream',
      viewers: 123,
      earningsCard: {
        periodLabel: 'Heute',
        currency: 'EUR',
        net: 10.5,
        gross: 21,
        coins: 450,
        goalAmount: 100,
        goalLabel: '',
      },
      queue: { labels: ['Alpha', 'Clip 2'], activeIndex: 0 },
      music: { name: 'LoFi Beat', paused: false },
    };

    expect(isLayerVisible(card, ctx)).toBe(true);
    expect(isLayerVisible(pauseOnly, ctx)).toBe(false);
    expect(
      isLayerVisible(pauseOnly, { ...ctx, streamState: 'paused', pauseSituation: 'manual' }),
    ).toBe(true);

    expect(resolveLayerTemplates(card.text, card, ctx)).toBe('Alpha (@alphalive) · 123 Zuschauer');
    expect(resolveLayerTemplates(card.subtext, card, ctx)).toBe(
      'Queue: Alpha → Clip 2 · LoFi Beat · LIVE',
    );
    expect(resolveGoalMetrics(goal, ctx)).toEqual({
      value: 450,
      target: 1000,
      ratio: 0.45,
      percent: 45,
    });
    expect(resolveCountdownText(cd, ctx)).toBe('02:05');

    const renderer = new MultiLayerRenderer();
    expect(renderer.hasTimeSensitiveLayer([card, goal], ctx)).toBe(false);
    expect(renderer.hasTimeSensitiveLayer([card, cd], ctx)).toBe(true);
    expect(renderer.hasContinuousLayer([card, goal], ctx)).toBe(false);

    const canvas = createCanvas(1280, 720);
    const lctx = canvas.getContext('2d');
    const first = renderer.render(lctx, [card, goal, pauseOnly], ctx);
    expect(first).toEqual({ activeLayers: 2, renderedLayers: 2, cachedLayers: 0 });

    const second = renderer.render(lctx, [card, goal, pauseOnly], {
      ...ctx,
      nowMs: ctx.nowMs + 40,
    });
    expect(second).toEqual({ activeLayers: 2, renderedLayers: 0, cachedLayers: 2 });
  });

  it('integrates multi-layer rendering cleanly into UnifiedOverlayEngine and renderStudioPreview', () => {
    const settings = structuredClone(DEFAULT_SETTINGS);
    settings.video.resolution = '1280x720';
    settings.overlays.layers = [
      OverlayLayerSchema.parse({
        id: 'banner',
        name: 'Banner',
        kind: 'card',
        text: 'LIVE {{streamer}}',
        subtext: '{{coins}} Coins',
        animation: { enter: 'none', enter_ms: 0, loop: 'none' },
      }),
      OverlayLayerSchema.parse({
        id: 'goal',
        name: 'Goal',
        kind: 'progress_bar',
        y: 22,
        goal_source: 'manual',
        goal_value: 250,
        goal_target: 500,
        animation: { enter: 'none', enter_ms: 0, loop: 'none' },
      }),
    ];

    const engine = new UnifiedOverlayEngine({
      settings,
      overlays: settings.overlays,
      logger,
    });
    engine.setStreamContext({ streamState: 'live', title: 'Test' });
    engine.setStreamer({ name: 'Beta', tiktok: 'beta', status: 'LIVE' });
    const frame = engine.renderFrame(Date.now());
    expect(frame.length).toBe(1280 * 720 * 4);
    expect(engine.getLayerStats()).toMatchObject({
      activeLayers: 2,
      renderedLayers: 2,
      cachedLayers: 0,
    });

    const png = renderStudioPreview({
      settings,
      overlays: settings.overlays,
      logger,
      sample: true,
    });
    expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');

    const longTicker = OverlayLayerSchema.parse({
      id: 'ticker-multi',
      name: 'Multi Ticker',
      kind: 'ticker',
      text: `${'Eintrag A '.repeat(120)}\nZweiter Ticker {{streamer}}\nDritter Ticker {{coins}}`,
    });
    expect(longTicker.text.length).toBeGreaterThan(1000);
    const tickerCanvas = createCanvas(1280, 720);
    const tickerStats = new MultiLayerRenderer().render(tickerCanvas.getContext('2d'), [longTicker], {
      width: 1280,
      height: 720,
      nowMs: Date.now(),
      sample: true,
    });
    expect(tickerStats.activeLayers).toBe(1);
  });

  it('exposes granular /api/overlays/layers routes and automation layer action', async () => {
    const dir = makeTempDir();
    const config = loadConfig({
      cwd: dir,
      env: { AUTH_ENABLED: 'false', LOG_LEVEL: 'silent', AUTO_START: 'false' },
    });
    const settingsService = new SettingsService(
      config.paths.settingsFile,
      config.settings,
      logger,
    );
    let layers = [] as OverlayLayer[];
    const supervisor = {
      buildStatus: () => ({ state: 'idle' }),
      getOverlayLayers: () => layers,
      getOverlayLayerStats: () => ({ activeLayers: layers.length, renderedLayers: 0, cachedLayers: 0, lastRenderMs: 0.4 }),
      createOverlayLayerEntry: async (input: Record<string, unknown>) => {
        const res = createOverlayLayer(layers, input);
        layers = res.layers;
        return res;
      },
      patchOverlayLayer: async (id: string, patch: Record<string, unknown>) => {
        const res = mergeOverlayLayerPatch(layers, id, patch);
        layers = res.layers;
        return res;
      },
      removeOverlayLayer: async (id: string) => {
        layers = deleteOverlayLayer(layers, id);
        return layers;
      },
      reorderOverlayLayersById: async (ids: string[]) => {
        layers = reorderOverlayLayers(layers, ids);
        return layers;
      },
      importOverlayLayerPack: async (incoming: unknown[], mode: 'replace' | 'merge') => {
        layers = importOverlayLayers(layers, incoming, mode);
        return layers;
      },
    };

    const app = await buildServer({
      config,
      store: new StreamerStore(config.paths.streamersFile, { streamers: [], playlists: [] }, logger),
      settingsService,
      supervisor: supervisor as unknown as Supervisor,
      ring: new LogRing(50),
      version: VERSION,
      authSessions: new AuthSessionStore(),
      apiKeys: new ApiKeyStore(),
      logger,
      bus: new EventBus(),
    });

    const createRes = await app.inject({
      method: 'POST',
      url: '/api/overlays/layers',
      payload: { name: 'Goal Bar', kind: 'progress_bar', goal_source: 'manual', goal_target: 100, goal_value: 20 },
    });
    expect(createRes.statusCode).toBe(201);
    const createdId = createRes.json().layer.id as string;

    const patchRes = await app.inject({
      method: 'PATCH',
      url: `/api/overlays/layers/${createdId}`,
      payload: { goal_value: 55, text: 'Spenden' },
    });
    expect(patchRes.statusCode).toBe(200);
    expect(patchRes.json().layer.goal_value).toBe(55);

    const engine = new AutomationEngine({
      filePath: join(dir, 'automations.json'),
      logger,
      supervisor: {
        ...supervisor,
        overlayMediaStore: { list: () => [], update: vi.fn() },
        invalidateOverlayMedia: vi.fn(),
        triggerOverlayMedia: vi.fn(),
        stopOverlayMediaTriggers: vi.fn(),
      } as unknown as Supervisor,
      bus: new EventBus(),
    });
    const wf = await engine.createWorkflow({
      name: 'Goal +15',
      enabled: true,
      nodes: [
        { id: 't1', type: 'trigger_webhook', name: 'Hook', position: { x: 0, y: 0 }, parameters: { path: 'test' } },
        {
          id: 'a1',
          type: 'action_overlay_layer',
          name: 'Update Goal',
          position: { x: 200, y: 0 },
          parameters: { layer_id: createdId, goal_delta: 15, text: 'Neues Ziel' },
        },
      ],
      connections: [{ id: 'c1', fromNode: 't1', fromOutput: 'out', toNode: 'a1', toInput: 'in' }],
    });
    await engine.executeWorkflow(wf.id);
    expect(layers[0]?.goal_value).toBe(70);
    expect(layers[0]?.text).toBe('Neues Ziel');

    const delRes = await app.inject({ method: 'DELETE', url: `/api/overlays/layers/${createdId}` });
    expect(delRes.statusCode).toBe(200);
    expect(delRes.json().layers).toHaveLength(0);

    await app.close();
  });

  it('renders video_frame styles with transparent center and follows videoRect updates live', () => {
    const renderer = new MultiLayerRenderer();
    const followed = OverlayLayerSchema.parse({
      id: 'vf-1',
      name: 'Video-Rahmen',
      kind: 'video_frame',
      frame_style: 'neon_pulse',
      frame_follow_video: true,
      frame_padding: 10,
      text: 'LIVE',
      style: {
        bg_color: 'rgba(0,0,0,0)',
        border_color: '#3b82f6',
        border_width: 6,
        border_radius: 12,
        accent_color: '#38bdf8',
      },
      animation: { enter: 'none', enter_ms: 0, loop: 'none' },
    });

    const ctx: LayerRenderContext = {
      width: 640,
      height: 360,
      nowMs: 1000,
      videoRect: { x: 200, y: 40, w: 200, h: 280 },
    };
    expect(resolveLayerBounds(followed, ctx)).toEqual({ x: 190, y: 30, w: 220, h: 300 });

    for (const styleName of ['solid', 'gradient', 'corners', 'double', 'neon_pulse'] as const) {
      const canvas = createCanvas(640, 360);
      const c2d = canvas.getContext('2d');
      const frameLayer = { ...followed, id: `vf-${styleName}`, frame_style: styleName };
      const stats = renderer.render(c2d, [frameLayer], ctx);
      expect(stats.activeLayers).toBe(1);

      const img = c2d.getImageData(0, 0, 640, 360).data;
      const centerAlpha = img[(180 * 640 + 300) * 4 + 3]!;
      const cornerEdgeAlpha = img[(32 * 640 + 195) * 4 + 3]!;
      expect(centerAlpha).toBe(0);
      expect(cornerEdgeAlpha).toBeGreaterThan(0);
    }

    const manualFrame = OverlayLayerSchema.parse({
      id: 'vf-manual',
      name: 'Freier Rahmen',
      kind: 'video_frame',
      frame_follow_video: false,
      x: 10,
      y: 20,
      width: 50,
      height: 50,
    });
    expect(resolveLayerBounds(manualFrame, ctx)).toEqual({ x: 64, y: 72, w: 320, h: 180 });

    let activeBox = { x: 100, y: 40, w: 360, h: 640 };
    const settings = structuredClone(DEFAULT_SETTINGS);
    settings.video.resolution = '1280x720';
    settings.overlays.chat.enabled = false;
    settings.overlays.clock.enabled = false;
    settings.overlays.text.enabled = false;
    settings.overlays.logo.enabled = false;
    settings.overlays.layers = [{ ...followed, text: '', frame_style: 'solid', frame_padding: 0 }];

    const engine = new UnifiedOverlayEngine({
      settings,
      overlays: settings.overlays,
      logger,
      getVideoRect: () => activeBox,
    });
    const frameA = Buffer.from(engine.renderFrame(1000));
    // Border at left=102, y=360 should be non-transparent; left=702 should be transparent
    expect(frameA[(360 * 1280 + 102) * 4 + 3]!).toBeGreaterThan(0);
    expect(frameA[(360 * 1280 + 702) * 4 + 3]!).toBe(0);

    // Move live video box horizontally -> UnifiedOverlayEngine marks dirty & shifts frame automatically
    activeBox = { x: 700, y: 40, w: 360, h: 640 };
    const frameB = Buffer.from(engine.renderFrame(1033));
    expect(frameB[(360 * 1280 + 102) * 4 + 3]!).toBe(0);
    expect(frameB[(360 * 1280 + 702) * 4 + 3]!).toBeGreaterThan(0);
    engine.stop();
  });

  it('prevents media and avoid_video layers from intersecting the video frame and renders media layers cleanly', async () => {
    const dir = makeTempDir();
    const mediaStore = new OverlayMediaStore(dir, logger);
    const pngCanvas = createCanvas(80, 80);
    const pctx = pngCanvas.getContext('2d');
    pctx.fillStyle = '#22c55e';
    pctx.fillRect(0, 0, 80, 80);
    const added = await mediaStore.addFromBuffer({
      buffer: pngCanvas.toBuffer('image/png'),
      originalFilename: 'badge.png',
      mode: 'pinned',
    });

    const frame = OverlayLayerSchema.parse({
      id: 'vf-main',
      name: 'Videorahmen',
      kind: 'video_frame',
      frame_follow_video: true,
      frame_padding: 10,
      style: { border_width: 6 },
    });

    // Video box centered at 1280x720: x=437..842 (w=405), plus padding=10 + half border=3 -> forbidden x=424..855
    const forbidden = computeForbiddenVideoRects(1280, 720, { x: 437, y: 0, w: 405, h: 720 }, [frame]);
    expect(forbidden).toHaveLength(1);
    expect(forbidden[0]!).toEqual({ x: 424, y: 0, w: 431, h: 720 });

    // Image placed overlapping left side of video frame (x=25% -> 320, width=25% -> 320 => ends at 640!)
    const resolvedLeft = resolveAvoidVideoBounds(
      { x: 320, y: 120, w: 320, h: 200 },
      1280,
      720,
      forbidden,
      6,
    );
    expect(rectsOverlap(resolvedLeft, forbidden[0]!, 0)).toBe(false);
    expect(resolvedLeft.x + resolvedLeft.w).toBeLessThanOrEqual(forbidden[0]!.x - 6);

    // Media layer placed over center via multi-layer renderer stays clipped / pushed clear of video frame
    const mediaLayer = OverlayLayerSchema.parse({
      id: 'img-left',
      name: 'Bild Links',
      kind: 'media',
      media_id: added.id,
      media_fit: 'cover',
      avoid_video: true,
      x: 25,
      y: 20,
      width: 25,
      height: 28,
      animation: { enter: 'none', enter_ms: 0, loop: 'none' },
    });

    const resolvedBounds = resolveLayerBounds(
      mediaLayer,
      { width: 1280, height: 720, nowMs: 1000, videoRect: { x: 437, y: 0, w: 405, h: 720 } },
      [frame, mediaLayer],
    );
    expect(rectsOverlap(resolvedBounds, forbidden[0]!, 0)).toBe(false);

    const previewCanvas = createCanvas(1280, 720);
    const stats = new MultiLayerRenderer().render(previewCanvas.getContext('2d'), [frame, mediaLayer], {
      width: 1280,
      height: 720,
      nowMs: 1000,
      videoRect: { x: 437, y: 0, w: 405, h: 720 },
      mediaImages: new Map([[added.id, pngCanvas]]),
    });
    expect(stats.activeLayers).toBe(2);
    const outImg = previewCanvas.getContext('2d').getImageData(0, 0, 1280, 720).data;
    // Center of video area must remain completely untouched by the media layer
    expect(outImg[(250 * 1280 + 640) * 4 + 3]!).toBe(0);
    // Pixel inside pushed media box (e.g. x = resolvedBounds.x + 20, y = resolvedBounds.y + 20) is drawn
    const px = ((resolvedBounds.y + 20) * 1280 + (resolvedBounds.x + 20)) * 4;
    expect(outImg[px + 3]!).toBeGreaterThan(0);

    // UnifiedOverlayEngine decodes media layers and skips duplicate Z1 pinned render
    const settings = structuredClone(DEFAULT_SETTINGS);
    settings.video.resolution = '1280x720';
    settings.overlays.chat.enabled = false;
    settings.overlays.clock.enabled = false;
    settings.overlays.text.enabled = false;
    settings.overlays.logo.enabled = false;
    settings.overlays.layers = [frame, mediaLayer];

    mediaStore.update(added.id, { visible: true, position_x: 50, position_y: 50 });
    const engine = new UnifiedOverlayEngine({
      settings,
      overlays: settings.overlays,
      logger,
      mediaStore,
      getVideoRect: () => ({ x: 437, y: 0, w: 405, h: 720 }),
    });
    engine.renderFrame(1000);
    await new Promise((r) => setTimeout(r, 40));
    const rendered = Buffer.from(engine.renderFrame(1050));
    expect(rendered.length).toBe(1280 * 720 * 4);
    // Legacy Z1 pinned media at center (640, 360) must be suppressed since img-left owns added.id
    expect(rendered[(360 * 1280 + 640) * 4 + 3]!).toBe(0);
    engine.stop();
  });
});
