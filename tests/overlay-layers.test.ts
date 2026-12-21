import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCanvas } from '@napi-rs/canvas';
import pino from 'pino';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_SETTINGS,
  OverlayLayerSchema,
  isAutoLiveEnabled,
  resolveAutoLiveMode,
  type OverlayLayer,
} from '../src/core/config/schema.js';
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
import { resolveAutoLiveHudData } from '../src/core/overlays/layer-hud-renderers.js';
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

  it('renders video_frame styles with transparent center and follows the active video rectangle', () => {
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
    expect(resolveLayerBounds({ ...followed, frame_padding: -10 }, ctx)).toEqual({
      x: 210,
      y: 50,
      w: 180,
      h: 260,
    });

    for (const styleName of ['solid', 'gradient', 'corners', 'double', 'neon_pulse'] as const) {
      const canvas = createCanvas(640, 360);
      const c2d = canvas.getContext('2d');
      const frameLayer = { ...followed, id: `vf-${styleName}`, frame_style: styleName };
      const stats = renderer.render(c2d, [frameLayer], ctx);
      expect(stats.activeLayers).toBe(1);

      const img = c2d.getImageData(0, 0, 640, 360).data;
      const centerAlpha = img[(180 * 640 + 300) * 4 + 3]!;
      const cornerEdgeAlpha = img[(32 * 640 + 202) * 4 + 3]!;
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
    settings.overlays.layers = [{ ...followed, text: '', frame_style: 'solid', frame_padding: 0 }];

    const engine = new UnifiedOverlayEngine({
      settings,
      overlays: settings.overlays,
      logger,
      getVideoRect: () => activeBox,
    });
    const frameA = Buffer.from(engine.renderFrame(1000));
    expect(frameA[(360 * 1280 + 102) * 4 + 3]!).toBeGreaterThan(0);
    expect(frameA[(360 * 1280 + 280) * 4 + 3]!).toBe(0);

    // Moving videoRect moves the frame around the new position cleanly
    activeBox = { x: 700, y: 40, w: 360, h: 640 };
    const frameB = Buffer.from(engine.renderFrame(1033));
    expect(frameB[(360 * 1280 + 102) * 4 + 3]!).toBe(0);
    expect(frameB[(360 * 1280 + 702) * 4 + 3]!).toBeGreaterThan(0);
    engine.stop();
  });

  it('caches glow-loop layer canvases across the animation cycle instead of re-rasterizing', () => {
    const renderer = new MultiLayerRenderer();
    const glowFrame = OverlayLayerSchema.parse({
      id: 'vf-glow',
      name: 'Glow Rahmen',
      kind: 'video_frame',
      frame_style: 'neon_pulse',
      animation: { enter: 'none', enter_ms: 0, loop: 'glow' },
      style: { border_width: 6, border_color: '#3b82f6' },
    });
    const canvas = createCanvas(640, 360);
    const c2d = canvas.getContext('2d');
    // First full 2.4s cycle populates the 13 glow buckets
    for (let i = 0; i < 48; i += 1) {
      renderer.render(c2d, [glowFrame], { width: 640, height: 360, nowMs: 1000 + i * 50 });
    }
    // Subsequent cycle hits the glow bucket cache on every frame
    let totalRendered = 0;
    let totalCached = 0;
    for (let i = 0; i < 48; i += 1) {
      const stats = renderer.render(c2d, [glowFrame], {
        width: 640,
        height: 360,
        nowMs: 3400 + i * 50,
      });
      totalRendered += stats.renderedLayers;
      totalCached += stats.cachedLayers;
    }
    expect(totalRendered).toBe(0);
    expect(totalCached).toBe(48);
  });

  it('renders isolated media Pro layer cleanly using asset metadata and layer geometry', async () => {
    const dir = makeTempDir();
    const mediaStore = new OverlayMediaStore(dir, logger);
    const pngCanvas = createCanvas(80, 80);
    const pctx = pngCanvas.getContext('2d');
    pctx.fillStyle = '#22c55e';
    pctx.fillRect(0, 0, 80, 80);
    const added = await mediaStore.addFromBuffer({
      buffer: pngCanvas.toBuffer('image/png'),
      originalFilename: 'badge.png',
    });

    const frame = OverlayLayerSchema.parse({
      id: 'vf-main',
      name: 'Videorahmen',
      kind: 'video_frame',
      z_index: 10,
      frame_follow_video: true,
      frame_padding: 10,
      style: { border_width: 6 },
    });

    const isolatedMedia = OverlayLayerSchema.parse({
      id: 'medien',
      name: 'Medien',
      kind: 'media',
      media_id: added.id,
      media_fit: 'contain',
      z_index: 20,
      x: 40,
      y: 40,
      width: 20,
      height: 20,
      animation: { enter: 'none', enter_ms: 0, loop: 'none' },
    });

    const previewCanvas = createCanvas(1280, 720);
    new MultiLayerRenderer().render(previewCanvas.getContext('2d'), [frame, isolatedMedia], {
      width: 1280,
      height: 720,
      nowMs: 1000,
      videoRect: { x: 437, y: 0, w: 405, h: 720 },
      mediaImages: new Map([[added.id, pngCanvas]]),
    });
    const outImg = previewCanvas.getContext('2d').getImageData(0, 0, 1280, 720).data;
    expect(outImg[(360 * 1280 + 640) * 4 + 3]!).toBeGreaterThan(0);

    const settings = structuredClone(DEFAULT_SETTINGS);
    settings.video.resolution = '1280x720';
    settings.overlays.chat.enabled = false;
    settings.overlays.layers = [frame, isolatedMedia];

    const engine = new UnifiedOverlayEngine({
      settings,
      overlays: settings.overlays,
      logger,
      mediaStore,
      getVideoRect: () => ({ x: 437, y: 0, w: 405, h: 720 }),
    });
    engine.renderFrame(1000);
    let rendered = Buffer.from(engine.renderFrame(1050));
    const decodeDeadline = Date.now() + 1000;
    while (rendered[(360 * 1280 + 640) * 4 + 3]! === 0 && Date.now() < decodeDeadline) {
      await new Promise((r) => setTimeout(r, 20));
      rendered = Buffer.from(engine.renderFrame(1050));
    }
    expect(rendered.length).toBe(1280 * 720 * 4);
    expect(rendered[(360 * 1280 + 640) * 4 + 3]!).toBeGreaterThan(0);

    // Disabling the media layer hides it cleanly
    const disabledSettings = structuredClone(settings);
    disabledSettings.overlays.layers = [frame, { ...isolatedMedia, enabled: false }];
    engine.updateConfig(disabledSettings, disabledSettings.overlays);
    const hiddenFrame = Buffer.from(engine.renderFrame(1100));
    expect(hiddenFrame[(360 * 1280 + 640) * 4 + 3]!).toBe(0);

    // renderStudioPreview displays isolated media layer cleanly
    const studioPng = renderStudioPreview({
      settings,
      overlays: settings.overlays,
      logger,
      sample: true,
      mediaImages: new Map([[added.id, pngCanvas]]),
    });
    expect(studioPng.subarray(0, 4).toString('hex')).toBe('89504e47');
    engine.stop();
  });

  it('resolves extended Pro variables, new goal sources, and music/activity visibility conditions', () => {
    const baseCtx: LayerRenderContext = {
      width: 1920,
      height: 1080,
      nowMs: Date.UTC(2026, 11, 7, 20, 15, 30),
      streamState: 'live',
      sessionStartedAtMs: Date.UTC(2026, 11, 7, 19, 10, 0),
      streamer: { name: 'Alpha', tiktok: 'alpha_live', status: 'LIVE' },
      title: 'Abendstream',
      viewers: 250,
      earningsCard: {
        periodLabel: 'Heute',
        currency: 'EUR',
        net: 48.2,
        gross: 96.4,
        coins: 12000,
      },
      earnings: {
        coins: 12000,
        gross: 96.4,
        followers: 54321,
        currency: 'EUR',
        period_label: 'Heute',
        gifts: 38,
        gifts_sent: 85,
        gifters: 19,
        top_gift: { name: 'Universe', coins: 44999, count: 2 },
        top_gifter: { username: 'giga_fan', display_name: 'Giga', coins: 20000 },
        session: { gifts: 14, coins: 3500, peak_viewers: 310 },
        delta: { coins: 1500 },
      },
      chat: {
        sessionMessages: 640,
        messagesPerMinute: 22,
        peakPerMinute: 48,
        uniqueChatters: 84,
        topChatter: { username: 'lisa', count: 31 },
      },
      lastGift: {
        user: 'ben_99',
        displayName: 'Ben',
        gift: 'Lion',
        count: 2,
        coins: 59998,
      },
      queue: {
        labels: ['Alpha', 'Beta', 'Outro.mp4'],
        activeIndex: 0,
      },
      music: { name: 'Lofi Night', paused: false },
      soundboardSfx: 'Rimshot',
      mediaInfo: {
        file: 'Intro.mp4',
        durationSeconds: 185,
        remainingSeconds: 65,
      },
      telemetry: {
        sceneName: 'Gaming HUD',
        playlistName: 'Night Mix',
        playlistIndex: 1,
        playlistTotal: 5,
        reconnects: 2,
        sinkFps: 30,
        sinkBitrateKbps: 4800,
        sourceBitrateKbps: 3150,
        delaySeconds: 4,
        recordingActive: true,
      },
    };

    const dummyLayer = OverlayLayerSchema.parse({ id: 'vars', name: 'Vars' });
    const rendered = resolveLayerTemplates(
      [
        '{{uptime}}',
        '{{scene}}',
        '{{playlist}}',
        '{{playlist_pos}}',
        '{{reconnects}}',
        '{{version}}',
        '{{followers}}',
        '{{peak_viewers}}',
        '{{session_coins}}',
        '{{top_gift_count}}',
        '{{money_gross}}',
        '{{currency}}',
        '{{earnings_period}}',
        '{{coins_delta}}',
        '{{last_gift}}',
        '{{last_gift_user}}',
        '{{chat_messages}}',
        '{{chat_rate}}',
        '{{chat_peak_rate}}',
        '{{unique_chatters}}',
        '{{top_chatter}}',
        '{{queue}}',
        '{{queue_count}}',
        '{{queue_index}}',
        '{{media_name}}',
        '{{media_remaining}}',
        '{{media_duration}}',
        '{{soundboard_sfx}}',
        '{{fps}}',
        '{{bitrate}}',
        '{{source_bitrate}}',
        '{{resolution}}',
        '{{delay_seconds}}',
        '{{recording_status}}',
      ].join(' | '),
      dummyLayer,
      baseCtx,
    );

    expect(rendered).toContain('01:05:30');
    expect(rendered).toContain('Gaming HUD');
    expect(rendered).toContain('Night Mix');
    expect(rendered).toContain('2/5');
    expect(rendered).toContain('54.321');
    expect(rendered).toContain('310');
    expect(rendered).toContain('3.500');
    expect(rendered).toContain('EUR');
    expect(rendered).toContain('Heute');
    expect(rendered).toContain('+1.500');
    expect(rendered).toContain('2× Lion');
    expect(rendered).toContain('@ben_99');
    expect(rendered).toContain('640');
    expect(rendered).toContain('22');
    expect(rendered).toContain('48');
    expect(rendered).toContain('84');
    expect(rendered).toContain('lisa (31)');
    expect(rendered).toContain('▶ Alpha → Beta → Outro.mp4');
    expect(rendered).toContain('Intro.mp4');
    expect(rendered).toContain('01:05');
    expect(rendered).toContain('03:05');
    expect(rendered).toContain('Rimshot');
    expect(rendered).toContain('4.800');
    expect(rendered).toContain('3.150');
    expect(rendered).toContain('1920x1080');
    expect(rendered).toContain('REC');
    expect(rendered).toContain(VERSION);

    // Sample fallbacks work cleanly with empty telemetry
    const sampleOut = resolveLayerTemplates(
      '{{uptime}} {{followers}} {{last_gift}} {{soundboard_sfx}} {{recording_status}}',
      dummyLayer,
      { width: 1280, height: 720, nowMs: Date.now(), sample: true },
    );
    expect(sampleOut).toBe('01:02:03 76.800 1× Rose Airhorn REC');

    // New goal_source calculations
    expect(
      resolveGoalMetrics(
        OverlayLayerSchema.parse({ id: 'g1', goal_source: 'followers', goal_target: 100000 }),
        baseCtx,
      ).value,
    ).toBe(54321);
    expect(
      resolveGoalMetrics(
        OverlayLayerSchema.parse({ id: 'g2', goal_source: 'session_coins', goal_target: 5000 }),
        baseCtx,
      ).value,
    ).toBe(3500);
    expect(
      resolveGoalMetrics(
        OverlayLayerSchema.parse({ id: 'g3', goal_source: 'peak_viewers', goal_target: 500 }),
        baseCtx,
      ).value,
    ).toBe(310);
    expect(
      resolveGoalMetrics(
        OverlayLayerSchema.parse({ id: 'g4', goal_source: 'chat_messages', goal_target: 1000 }),
        baseCtx,
      ).value,
    ).toBe(640);
    expect(
      resolveGoalMetrics(
        OverlayLayerSchema.parse({ id: 'g5', goal_source: 'unique_chatters', goal_target: 100 }),
        baseCtx,
      ).value,
    ).toBe(84);

    // Visibility conditions (including music_playing / music_paused / soundboard_active / recording / queue_active / chat_active / gift_received / streamer_selected)
    const musicLayer = OverlayLayerSchema.parse({ id: 'cond-music', visible_when: 'music_playing' });
    const pausedMusicLayer = OverlayLayerSchema.parse({ id: 'cond-mpause', visible_when: 'music_paused' });
    const sfxLayer = OverlayLayerSchema.parse({ id: 'cond-sfx', visible_when: 'soundboard_active' });
    const queueLayer = OverlayLayerSchema.parse({ id: 'cond-queue', visible_when: 'queue_active' });
    const chatLayer = OverlayLayerSchema.parse({ id: 'cond-chat', visible_when: 'chat_active' });
    const recLayer = OverlayLayerSchema.parse({ id: 'cond-rec', visible_when: 'recording' });
    const giftLayer = OverlayLayerSchema.parse({ id: 'cond-gift', visible_when: 'gift_received' });
    const streamerLayer = OverlayLayerSchema.parse({ id: 'cond-str', visible_when: 'streamer_selected' });

    expect(isLayerVisible(musicLayer, baseCtx)).toBe(true);
    expect(isLayerVisible(pausedMusicLayer, baseCtx)).toBe(false);
    expect(isLayerVisible(musicLayer, { ...baseCtx, music: { name: 'Track', paused: true } })).toBe(false);
    expect(isLayerVisible(pausedMusicLayer, { ...baseCtx, music: { name: 'Track', paused: true } })).toBe(true);
    expect(isLayerVisible(musicLayer, { ...baseCtx, music: null })).toBe(false);

    expect(isLayerVisible(sfxLayer, { ...baseCtx, music: null, soundboardSfx: 'Airhorn' })).toBe(true);
    expect(isLayerVisible(sfxLayer, { ...baseCtx, music: null, soundboardSfx: null })).toBe(false);
    expect(isLayerVisible(queueLayer, baseCtx)).toBe(true);
    expect(isLayerVisible(queueLayer, { ...baseCtx, queue: null })).toBe(false);
    expect(isLayerVisible(chatLayer, baseCtx)).toBe(true);
    expect(isLayerVisible(chatLayer, { ...baseCtx, chat: null })).toBe(false);
    expect(isLayerVisible(recLayer, baseCtx)).toBe(true);
    expect(isLayerVisible(recLayer, { ...baseCtx, telemetry: { ...baseCtx.telemetry, recordingActive: false } })).toBe(false);
    expect(isLayerVisible(giftLayer, baseCtx)).toBe(true);
    expect(isLayerVisible(giftLayer, { ...baseCtx, earnings: null, lastGift: null })).toBe(false);
    expect(isLayerVisible(streamerLayer, baseCtx)).toBe(true);
    expect(isLayerVisible(streamerLayer, { ...baseCtx, streamer: null })).toBe(false);

    // UnifiedOverlayEngine dynamically hides and shows music_playing layer on setMusic()
    const settings = structuredClone(DEFAULT_SETTINGS);
    settings.video.resolution = '1280x720';
    settings.overlays.chat.enabled = false;
    settings.overlays.layers = [
      OverlayLayerSchema.parse({
        id: 'live-music',
        name: 'Musik Banner',
        kind: 'card',
        visible_when: 'music_playing',
        x: 5,
        y: 5,
        width: 40,
        height: 15,
        text: '♫ {{music}}',
      }),
    ];

    const engine = new UnifiedOverlayEngine({
      settings,
      overlays: settings.overlays,
      logger,
      getTelemetry: () => ({ sceneName: 'Musik-Szene', recordingActive: false }),
    });
    engine.renderFrame(1000);
    expect(engine.getLayerStats().activeLayers).toBe(0);

    engine.setMusic({ name: 'Synthwave', paused: false });
    engine.renderFrame(1100);
    expect(engine.getLayerStats().activeLayers).toBe(1);

    engine.setMusic({ name: 'Synthwave', paused: true });
    engine.renderFrame(1200);
    expect(engine.getLayerStats().activeLayers).toBe(0);
    engine.stop();
  });

  it('supports multiple independent isolated Medien layers bound to assets and conditions', () => {
    const redBox = createCanvas(40, 40);
    const rctx = redBox.getContext('2d');
    rctx.fillStyle = '#ff0000';
    rctx.fillRect(0, 0, 40, 40);

    const greenBox = createCanvas(40, 40);
    const gctx = greenBox.getContext('2d');
    gctx.fillStyle = '#00ff00';
    gctx.fillRect(0, 0, 40, 40);

    const mediaAlways = OverlayLayerSchema.parse({
      id: 'medien-1',
      name: 'Medien',
      kind: 'media',
      media_id: 'm-default',
      media_fit: 'fill',
      visible_when: 'always',
      z_index: 10,
      x: 15,
      y: 30,
      width: 20,
      height: 40,
      animation: { enter: 'none', enter_ms: 0, loop: 'none' },
    });
    const mediaMusic = OverlayLayerSchema.parse({
      id: 'medien-2',
      name: 'Medien 2',
      kind: 'media',
      media_id: 'm-music',
      media_fit: 'fill',
      visible_when: 'music_playing',
      z_index: 20,
      x: 65,
      y: 30,
      width: 20,
      height: 40,
      animation: { enter: 'none', enter_ms: 0, loop: 'none' },
    });

    const mediaImages = new Map([
      ['m-default', redBox],
      ['m-music', greenBox],
    ]);

    // Music stopped -> only medien-1 (left red) renders, medien-2 (right green) is hidden
    const c1 = createCanvas(400, 200);
    new MultiLayerRenderer().render(c1.getContext('2d'), [mediaAlways, mediaMusic], {
      width: 400,
      height: 200,
      nowMs: 1000,
      music: null,
      mediaImages,
    });
    const d1 = c1.getContext('2d').getImageData(0, 0, 400, 200).data;
    expect(d1[(100 * 400 + 100) * 4 + 0]).toBeGreaterThan(200); // red pixel at x=25% (100)
    expect(d1[(100 * 400 + 300) * 4 + 3]).toBe(0); // transparent at x=75% (300)

    // Music playing -> both medien-1 and medien-2 render independently
    const c2 = createCanvas(400, 200);
    new MultiLayerRenderer().render(c2.getContext('2d'), [mediaAlways, mediaMusic], {
      width: 400,
      height: 200,
      nowMs: 1100,
      music: { name: 'Mix', paused: false },
      mediaImages,
    });
    const d2 = c2.getContext('2d').getImageData(0, 0, 400, 200).data;
    expect(d2[(100 * 400 + 100) * 4 + 0]).toBeGreaterThan(200); // red at x=100
    expect(d2[(100 * 400 + 300) * 4 + 1]).toBeGreaterThan(200); // green at x=300
  });

  it('shows dashes and disables earnings_available layers when TokTracker has no streamer data', () => {
    const coinLayer = OverlayLayerSchema.parse({
      id: 'coin-box',
      name: 'Coins',
      kind: 'progress_bar',
      goal_source: 'coins',
      goal_target: 10000,
      visible_when: 'earnings_available',
      text: '{{coins}} · {{session_coins}} · {{money}}',
    });

    const missingCtx: LayerRenderContext = {
      width: 1280,
      height: 720,
      nowMs: Date.now(),
      streamer: { name: 'Neu', tiktok: 'neu_stream', status: 'LIVE' },
      earningsCard: null,
      earnings: {
        status: 'missing',
        missing: true,
        coins: null,
        gifts: null,
        gifts_sent: null,
        gifters: null,
        session: null,
      },
    };

    expect(isLayerVisible(coinLayer, missingCtx)).toBe(false);
    const goalMissing = resolveGoalMetrics(coinLayer, missingCtx);
    expect(goalMissing.unavailable).toBe(true);
    expect(
      resolveLayerTemplates(
        '{{coins}} | {{session_coins}} | {{coins_delta}} | {{money}} | {{money_gross}} | {{gifts}} | {{goal_value}} | {{goal_percent}}',
        coinLayer,
        missingCtx,
      ),
    ).toBe('– | – | – | – | – | – | – | –');

    const okCtx: LayerRenderContext = {
      ...missingCtx,
      earnings: {
        status: 'ok',
        missing: false,
        coins: 5200,
        gifts: 14,
        gifts_sent: 20,
        gifters: 8,
        session: { gifts: 4, coins: 900 },
      },
    };
    expect(isLayerVisible(coinLayer, okCtx)).toBe(true);
    expect(resolveGoalMetrics(coinLayer, okCtx).unavailable).toBeUndefined();
    expect(resolveLayerTemplates('{{coins}} | {{session_coins}} | {{goal_percent}}', coinLayer, okCtx)).toBe(
      '5.200 | 900 | 52%',
    );
  });

  it('supports autolive_hud indicator layer, auto_live_enabled condition and {{auto_live}} tokens', () => {
    const autoOff = structuredClone(DEFAULT_SETTINGS);
    expect(isAutoLiveEnabled(autoOff)).toBe(false);
    expect(resolveAutoLiveMode(autoOff)).toBe('off');

    const autoSemi = structuredClone(DEFAULT_SETTINGS);
    autoSemi.online.enabled = true;
    autoSemi.online.preferred_auto_mode = 'semi';
    autoSemi.youtube.auto_create_broadcast = true;
    autoSemi.youtube.auto_transition = true;
    expect(isAutoLiveEnabled(autoSemi)).toBe(true);
    expect(resolveAutoLiveMode(autoSemi)).toBe('semi');

    const autoFull = structuredClone(autoSemi);
    autoFull.online.preferred_auto_mode = 'full';
    expect(resolveAutoLiveMode(autoFull)).toBe('full');

    const autoAssist = structuredClone(autoSemi);
    autoAssist.online.preferred_auto_mode = 'assist';
    autoAssist.youtube.auto_create_broadcast = false;
    expect(resolveAutoLiveMode(autoAssist)).toBe('assist');
    expect(isAutoLiveEnabled(autoAssist)).toBe(true);

    const indicator = OverlayLayerSchema.parse({
      id: 'autolive-pill',
      name: 'AutoLive-Indikator',
      kind: 'autolive_hud',
      enabled: true,
      visible_when: 'auto_live_enabled',
      x: 2,
      y: 8,
      width: 22,
      height: 6,
      text: '',
    });

    const offCtx: LayerRenderContext = {
      width: 1280,
      height: 720,
      nowMs: Date.now(),
      telemetry: { autoLiveEnabled: false, autoLiveMode: 'off' },
    };
    const onCtx: LayerRenderContext = {
      width: 1280,
      height: 720,
      nowMs: Date.now(),
      telemetry: { autoLiveEnabled: true, autoLiveMode: 'semi' },
    };
    const assistCtx: LayerRenderContext = {
      width: 1280,
      height: 720,
      nowMs: Date.now(),
      telemetry: { autoLiveEnabled: true, autoLiveMode: 'assist', assistActive: true },
    };

    expect(isLayerVisible(indicator, offCtx)).toBe(false);
    expect(isLayerVisible(indicator, onCtx)).toBe(true);
    expect(isLayerVisible(indicator, assistCtx)).toBe(true);
    expect(resolveLayerTemplates('{{auto_live}} · {{auto_live_mode}}', indicator, onCtx)).toBe(
      'EIN · HALB',
    );
    expect(
      resolveLayerTemplates('{{auto_live}} · {{auto_live_mode}} · {{assist_active}}', indicator, assistCtx),
    ).toBe('EIN · ASSIST · EIN');
    expect(resolveLayerTemplates('{{auto_live}} · {{auto_live_mode}}', indicator, offCtx)).toBe(
      'AUS · AUS',
    );

    const renderer = new MultiLayerRenderer();
    expect(renderer.hasTimeSensitiveLayer([indicator], offCtx)).toBe(true);

    const canvas = createCanvas(1280, 720);
    const lctx = canvas.getContext('2d');
    const offStats = renderer.render(lctx, [indicator], offCtx);
    expect(offStats.activeLayers).toBe(0);

    const onStats = renderer.render(lctx, [indicator], onCtx);
    expect(onStats.activeLayers).toBe(1);
    expect(onStats.renderedLayers).toBe(1);

    // Mode-specific semantic colors + subtext support
    const defaultStyledIndicator = OverlayLayerSchema.parse({
      ...indicator,
      subtext: '{{streamer}}',
      style: {
        ...indicator.style,
        accent_color: '#22c55e',
        border_color: 'rgba(34,197,94,0.55)',
      },
    });
    const assistHud = resolveAutoLiveHudData(defaultStyledIndicator, assistCtx, '', 'Alice');
    expect(assistHud.modeLabel).toBe('ASSIST');
    expect(assistHud.dotColor).toBe('#3b82f6');
    expect(assistHud.outerBorderColor).toContain('59, 130, 246');
    expect(assistHud.sub).toBe('Alice');

    const fullHud = resolveAutoLiveHudData(
      defaultStyledIndicator,
      { ...onCtx, telemetry: { autoLiveEnabled: true, autoLiveMode: 'full' } },
      '',
    );
    expect(fullHud.modeLabel).toBe('VOLL');
    expect(fullHud.dotColor).toBe('#f59e0b');
    expect(fullHud.outerBorderColor).toContain('245, 158, 11');

    const assistStats = renderer.render(lctx, [defaultStyledIndicator], {
      ...assistCtx,
      streamer: { name: 'Alice', tiktok: 'alice', status: 'LIVE' },
    });
    expect(assistStats.activeLayers).toBe(1);
    expect(assistStats.renderedLayers).toBe(1);

    // Works in Studio preview regardless of live condition
    const png = renderStudioPreview({
      settings: autoSemi,
      overlays: { ...autoSemi.overlays, layers: [indicator] },
      logger,
      telemetry: { autoLiveEnabled: true, autoLiveMode: 'semi' },
    });
    expect(png.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  });

  it('hides empty long bets and refreshes the card at the deadline and on settlement', () => {
    const settings = structuredClone(DEFAULT_SETTINGS);
    settings.overlays.layers = [OverlayLayerSchema.parse({
      id: 'bets', name: 'Wetten', kind: 'chatbot_longbets', width: 35, height: 40,
      animation: { enter: 'none', enter_ms: 0, loop: 'none' },
    })];
    const engine = new UnifiedOverlayEngine({ settings, overlays: settings.overlays, logger });
    const empty = engine.renderFrame(1000);
    engine.setLongBets([{ id: 1, question: 'Wer?', options: ['A', 'B'], totals: [10, 0],
      status: 'open', min: 1, max: 100, pool: 10, participants: 1, closes_at: 3000 }]);
    const open = engine.renderFrame(1500);
    expect(open.equals(empty)).toBe(false);
    expect(engine.renderFrame(4000).equals(open)).toBe(false);
    engine.setLongBets([1, 2, 3, 4].map((id) => ({
      id, question: `Wette ${id}`, options: ['A', 'B'], totals: [10, 5],
      status: 'open', min: 1, max: 100, pool: 15, participants: 2,
    })));
    const page1 = engine.renderFrame(1500);
    expect(engine.renderFrame(11500).equals(page1)).toBe(false);
    engine.setLongBets([]);
    expect(engine.renderFrame(5000).equals(empty)).toBe(true);
    engine.stop();
  });

  it('renders compact top-10 chatbot_leaderboard layer and updates dynamically on score changes', () => {
    const lbLayer = OverlayLayerSchema.parse({
      id: 'lb-top10',
      name: 'Punkte-Rangliste',
      kind: 'chatbot_leaderboard',
      x: 74,
      y: 24,
      width: 22,
      height: 36,
      text: 'Top 10 Rangliste',
      leaderboard_max_entries: 10,
      animation: { enter: 'none', enter_ms: 0, loop: 'none' },
      style: {
        bg_color: '#0d1119@0.92',
        border_color: 'rgba(59,130,246,0.5)',
        font_size: 14,
        subtext_size: 11,
        padding: 8,
      },
    });

    const settings = structuredClone(DEFAULT_SETTINGS);
    settings.video.resolution = '1280x720';
    settings.chatbot.currency_name = 'Sterne';
    settings.overlays.layers = [lbLayer];

    const engine = new UnifiedOverlayEngine({
      settings,
      overlays: settings.overlays,
      logger,
    });

    const emptyFrame = engine.renderFrame(1000);
    expect(engine.renderFrame(1200)).toBe(emptyFrame);

    const top10 = Array.from({ length: 10 }, (_, idx) => ({
      channel_id: `UC_${idx + 1}`,
      display_name: `Spieler${idx + 1}`,
      points: (10 - idx) * 100,
    }));
    engine.setChatbotLeaderboard(top10);

    const populatedFrame = engine.renderFrame(1500);
    expect(populatedFrame.equals(emptyFrame)).toBe(false);
    expect(engine.getLayerStats()).toMatchObject({ activeLayers: 1, renderedLayers: 1, cachedLayers: 0 });
    expect(engine.renderFrame(1700)).toBe(populatedFrame);

    // Per-layer cache reuses bitmap across redraws when leaderboard hasn't changed
    const renderer = new MultiLayerRenderer();
    const canvas = createCanvas(1280, 720);
    const lctx = canvas.getContext('2d');
    const lbCtx: LayerRenderContext = {
      width: 1280,
      height: 720,
      nowMs: 1500,
      chatbotLeaderboard: top10,
      chatbotCurrencyName: 'Sterne',
    };
    expect(renderer.render(lctx, [lbLayer], lbCtx)).toEqual({
      activeLayers: 1,
      renderedLayers: 1,
      cachedLayers: 0,
    });
    expect(renderer.render(lctx, [lbLayer], { ...lbCtx, nowMs: 1700 })).toEqual({
      activeLayers: 1,
      renderedLayers: 0,
      cachedLayers: 1,
    });

    // Dynamic update when a user gains points
    engine.setChatbotLeaderboard([
      { channel_id: 'UC_2', display_name: 'Spieler2', points: 1500 },
      ...top10.filter((e) => e.channel_id !== 'UC_2'),
    ]);
    const updatedFrame = engine.renderFrame(2000);
    expect(updatedFrame.equals(populatedFrame)).toBe(false);

    // Studio sample preview renders cleanly
    const png = renderStudioPreview({
      settings,
      overlays: settings.overlays,
      logger,
      sample: true,
    });
    expect(png.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  });
});
