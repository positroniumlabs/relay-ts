import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import pino from 'pino';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/core/config/loader.js';
import { DEFAULT_SETTINGS, OverlayLayerSchema } from '../src/core/config/schema.js';
import {
  BUILTIN_LOGO_MEDIA_ID,
  MultiLayerRenderer,
  resolveGoalMetrics,
  resolveLayerTemplates,
  type LayerRenderContext,
} from '../src/core/overlays/layer-renderer.js';
import {
  DEFAULT_GIFT_ALERT_TEMPLATE,
  resolveEffectiveGiftAlertConfig,
} from '../src/core/overlays/gift-alert-renderer.js';
import {
  LEGACY_LAYER_IDS,
  convertLegacyClockFormat,
  convertLegacyEarningsTemplate,
  migrateLegacyOverlaysToLayers,
} from '../src/core/overlays/legacy-migration.js';
import { SceneStore } from '../src/core/overlays/scene-store.js';
import { renderStudioPreview } from '../src/core/overlays/studio-preview.js';
import { UnifiedOverlayEngine } from '../src/core/overlays/unified-overlay-engine.js';
import { writeJsonFile, writeYamlFile } from '../src/utils/fs.js';

const logger = pino({ level: 'silent' });
const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'relay-legacy-mig-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('Phase 1 legacy overlay migration (#60)', () => {
  it('converts clock formats and multiline earnings templates accurately', () => {
    expect(convertLegacyClockFormat('%H:%M:%S')).toBe('{{time}}');
    expect(convertLegacyClockFormat('%H:%M')).toBe('{{time_short}}');
    expect(convertLegacyClockFormat('Zeit %H:%M (100%%)')).toBe('Zeit {{time_short}} (100%)');

    const converted = convertLegacyEarningsTemplate(
      '{period}\n{net} € · {coins} Coins\n{queue}',
      { goal_amount: 250, goal_label: 'PC-Ziel', goal_bar_enabled: true },
    );
    expect(converted).toBe(
      '{{earnings_period}}\n{{net}} € · {{coins}} Coins\n{{queue_lines}}\nPC-Ziel: {{net}}/{{goal_target}} € ({{goal_percent}})',
    );
  });

  it('migrates enabled clock, text, version, earnings and logo idempotently without duplicates', () => {
    const settings = structuredClone(DEFAULT_SETTINGS);
    settings.video.resolution = '1920x1080';
    settings.overlays.clock = {
      ...settings.overlays.clock,
      enabled: true,
      position: 'top-right',
      format: '%H:%M',
      font_size: 32,
      font_color: '#ffee00',
      box_color: 'black@0.6',
      show_box: true,
      margin: 40,
      offset_x: -10,
      offset_y: 12,
    };
    settings.overlays.text = {
      ...settings.overlays.text,
      enabled: true,
      text: 'Hallo Stream',
      marquee: true,
      speed: 140,
      position: 'bottom-left',
      font_size: 26,
      show_box: false,
    };
    settings.overlays.version = {
      ...settings.overlays.version,
      enabled: true,
      prefix: 'v',
      show_update_hint: true,
      update_hint: 'Neu',
    };
    settings.overlays.logo = {
      ...settings.overlays.logo,
      enabled: true,
      width: 192,
      opacity: 0.85,
      position: 'top-left',
      margin: 24,
    };
    settings.earnings = {
      ...settings.earnings,
      overlay_enabled: true,
      overlay_template: '{period}\n{net} € · {coins} Coins\n{queue}',
      overlay_position: 'bottom-right',
      overlay_font_size: 22,
      goal_amount: 300,
      goal_label: 'Tagesziel',
      goal_bar_enabled: true,
    };

    const first = migrateLegacyOverlaysToLayers({
      overlays: settings.overlays,
      earnings: settings.earnings,
      resolution: settings.video.resolution,
    });
    expect(first.changed).toBe(true);
    expect(first.migratedIds).toEqual([
      LEGACY_LAYER_IDS.clock,
      LEGACY_LAYER_IDS.text,
      LEGACY_LAYER_IDS.earnings,
      LEGACY_LAYER_IDS.version,
      LEGACY_LAYER_IDS.logo,
    ]);

    expect(settings.overlays.clock.enabled).toBe(false);
    expect(settings.overlays.text.enabled).toBe(false);
    expect(settings.overlays.version.enabled).toBe(false);
    expect(settings.overlays.logo.enabled).toBe(false);
    expect(settings.earnings.overlay_enabled).toBe(false);

    const clockLayer = settings.overlays.layers.find((l) => l.id === LEGACY_LAYER_IDS.clock)!;
    expect(clockLayer.kind).toBe('text');
    expect(clockLayer.text).toBe('{{time_short}}');
    expect(clockLayer.style.font_size).toBe(32);
    expect(clockLayer.style.bg_color).toBe('black@0.6');

    const textLayer = settings.overlays.layers.find((l) => l.id === LEGACY_LAYER_IDS.text)!;
    expect(textLayer.kind).toBe('ticker');
    expect(textLayer.text).toBe('Hallo Stream');
    expect(textLayer.speed).toBe(140);
    expect(textLayer.width).toBe(100);
    expect(textLayer.style.bg_color).toBe('rgba(0,0,0,0)');

    const earningsLayer = settings.overlays.layers.find((l) => l.id === LEGACY_LAYER_IDS.earnings)!;
    expect(earningsLayer.kind).toBe('text');
    expect(earningsLayer.text).toContain('{{earnings_period}}');
    expect(earningsLayer.text).toContain('{{net}} €');
    expect(earningsLayer.text).toContain('{{queue_lines}}');
    expect(earningsLayer.goal_source).toBe('net');
    expect(earningsLayer.goal_target).toBe(300);

    const versionLayer = settings.overlays.layers.find((l) => l.id === LEGACY_LAYER_IDS.version)!;
    expect(versionLayer.text).toBe('v{{version}} · Neu');

    const logoLayer = settings.overlays.layers.find((l) => l.id === LEGACY_LAYER_IDS.logo)!;
    expect(logoLayer.kind).toBe('media');
    expect(logoLayer.media_id).toBe(BUILTIN_LOGO_MEDIA_ID);
    expect(logoLayer.media_fit).toBe('contain');
    expect(logoLayer.opacity).toBe(0.85);

    // Customizing a migrated layer must survive a second migration pass (idempotency).
    clockLayer.text = 'Custom {{time}}';
    settings.overlays.clock.enabled = true;
    const second = migrateLegacyOverlaysToLayers({
      overlays: settings.overlays,
      earnings: settings.earnings,
      resolution: settings.video.resolution,
    });
    expect(second.changed).toBe(true);
    expect(second.migratedIds).toEqual([]);
    expect(settings.overlays.clock.enabled).toBe(false);
    expect(settings.overlays.layers.filter((l) => l.id === LEGACY_LAYER_IDS.clock)).toHaveLength(1);
    expect(settings.overlays.layers.find((l) => l.id === LEGACY_LAYER_IDS.clock)?.text).toBe('Custom {{time}}');

    const third = migrateLegacyOverlaysToLayers({
      overlays: settings.overlays,
      earnings: settings.earnings,
      resolution: settings.video.resolution,
    });
    expect(third.changed).toBe(false);
    expect(third.migratedIds).toEqual([]);
  });

  it('does not create legacy layers when all legacy overlays are disabled', () => {
    const settings = structuredClone(DEFAULT_SETTINGS);
    const res = migrateLegacyOverlaysToLayers({
      overlays: settings.overlays,
      earnings: settings.earnings,
      resolution: settings.video.resolution,
    });
    expect(res.changed).toBe(false);
    expect(res.migratedIds).toEqual([]);
    expect(settings.overlays.layers).toEqual([]);
  });

  it('migrates persisted config/settings.yml on loadConfig and persists without duplicating', () => {
    const dir = makeTempDir();
    const settingsDir = join(dir, 'config');
    loadConfig({ cwd: dir, env: { LOG_LEVEL: 'silent' } });
    const settingsFile = join(settingsDir, 'settings.yml');
    const initial = structuredClone(DEFAULT_SETTINGS);
    initial.overlays.clock.enabled = true;
    initial.overlays.logo.enabled = true;
    initial.earnings.overlay_enabled = true;
    writeYamlFile(settingsFile, initial);

    const loaded = loadConfig({ cwd: dir, env: { LOG_LEVEL: 'silent' } });
    expect(loaded.settings.overlays.clock.enabled).toBe(false);
    expect(loaded.settings.overlays.logo.enabled).toBe(false);
    expect(loaded.settings.earnings.overlay_enabled).toBe(false);
    expect(loaded.settings.overlays.layers.map((l) => l.id)).toEqual([
      LEGACY_LAYER_IDS.clock,
      LEGACY_LAYER_IDS.earnings,
      LEGACY_LAYER_IDS.logo,
    ]);

    const rawPersisted = readFileSync(settingsFile, 'utf8');
    expect(rawPersisted).toContain('legacy-clock');
    expect(rawPersisted).toContain('legacy-logo');

    // Second load must be a no-op with the exact same layers.
    const reloaded = loadConfig({ cwd: dir, env: { LOG_LEVEL: 'silent' } });
    expect(reloaded.settings.overlays.layers).toHaveLength(3);
  });

  it('migrates legacy overlays inside scenes.json on SceneStore load idempotently', () => {
    const dir = makeTempDir();
    const scenesFile = join(dir, 'scenes.json');
    const legacyOverlays = structuredClone(DEFAULT_SETTINGS.overlays);
    legacyOverlays.clock.enabled = true;
    legacyOverlays.version.enabled = true;

    writeJsonFile(scenesFile, {
      active_scene_id: 'night',
      scenes: [
        {
          id: 'night',
          name: 'Night',
          overlays: legacyOverlays,
          video_layout: { enabled: false, scale: 100, position_x: 50, position_y: 50 },
          updated_at: '2026-12-01T00:00:00.000Z',
        },
      ],
    });

    const store = new SceneStore(scenesFile);
    const scene = store.require('night');
    expect(scene.overlays.clock.enabled).toBe(false);
    expect(scene.overlays.version.enabled).toBe(false);
    expect(scene.overlays.layers.map((l) => l.id)).toEqual([
      LEGACY_LAYER_IDS.clock,
      LEGACY_LAYER_IDS.version,
    ]);

    const reloaded = new SceneStore(scenesFile);
    expect(reloaded.require('night').overlays.layers).toHaveLength(2);
  });

  it('resolves time_short, net, gross, session_net, queue_lines and net goal source', () => {
    const layer = OverlayLayerSchema.parse({
      id: 'earnings-check',
      name: 'Earnings',
      kind: 'progress_bar',
      goal_source: 'net',
      goal_target: 100,
    });
    const nowMs = new Date(2026, 11, 7, 9, 5, 42).getTime();
    const ctx: LayerRenderContext = {
      width: 1280,
      height: 720,
      nowMs,
      earningsCard: {
        periodLabel: '7 Tage',
        currency: 'EUR',
        net: 45.5,
        gross: 91.0,
        coins: 5000,
        goalAmount: 100,
        goalLabel: 'Ziel',
      },
      earnings: {
        coins: 5000,
        net: 45.5,
        gross: 91.0,
        gifts: 10,
        gifts_sent: 12,
        gifters: 4,
        session: { gifts: 2, coins: 300, net: 1.5, gross: 3.0 },
      },
      queue: {
        labels: ['Streamer A', 'Clip B', 'Streamer C'],
        activeIndex: 1,
      },
    };

    const resolved = resolveLayerTemplates(
      '{{time_short}} | {{net}} / {{gross}} | {{session_net}} | {{queue_lines}}',
      layer,
      ctx,
    );
    expect(resolved).toBe('09:05 | 45,50 / 91,00 | 1,50 | ▶ Clip B\nStreamer C');

    const goal = resolveGoalMetrics(layer, ctx);
    expect(goal.value).toBe(45.5);
    expect(goal.percent).toBe(46);
    expect(goal.unavailable).toBeUndefined();

    expect(
      new MultiLayerRenderer().hasTimeSensitiveLayer(
        [OverlayLayerSchema.parse({ id: 'clk', text: '{{time_short}}' })],
        ctx,
      ),
    ).toBe(true);
  });

  it('renders builtin logo.png via Pro media layer in UnifiedOverlayEngine and StudioPreview', async () => {
    const logoCanvas = createCanvas(64, 64);
    const lctx = logoCanvas.getContext('2d');
    lctx.fillStyle = '#00ff88';
    lctx.fillRect(0, 0, 64, 64);
    const logoImg = await loadImage(logoCanvas.toBuffer('image/png'));

    const settings = structuredClone(DEFAULT_SETTINGS);
    settings.video.resolution = '1280x720';
    settings.overlays.chat.enabled = false;
    settings.overlays.logo.enabled = true;
    settings.overlays.logo.position = 'top-left';
    settings.overlays.logo.margin = 10;
    settings.overlays.logo.width = 64;

    migrateLegacyOverlaysToLayers({
      overlays: settings.overlays,
      resolution: settings.video.resolution,
    });
    expect(settings.overlays.logo.enabled).toBe(false);

    const engine = new UnifiedOverlayEngine({
      settings,
      overlays: settings.overlays,
      logger,
      logoImage: logoImg,
    });
    const frame = engine.renderFrame(1000);
    // Pixel inside top-left logo box (x ~ 10..74, y ~ 10..74) should contain green channel from logo.png.
    const idx = (32 * 1280 + 32) * 4;
    expect(frame[idx + 1]).toBeGreaterThan(200);
    expect(frame[idx + 3]).toBe(255);
    engine.stop();

    const previewPng = renderStudioPreview({
      settings,
      overlays: settings.overlays,
      logger,
      logoImage: logoImg,
      mediaImages: new Map([[BUILTIN_LOGO_MEDIA_ID, logoImg]]),
      sample: true,
      maxDimension: 640,
    });
    expect(previewPng.subarray(1, 4).toString()).toBe('PNG');
    expect(previewPng.length).toBeGreaterThan(1000);
  });
});

describe('Phase 2 HUD widget migration & rendering (#60)', () => {
  it('migrates broadcast HUD widgets (status, earnings_hud, music, queue) idempotently', () => {
    const settings = structuredClone(DEFAULT_SETTINGS);
    settings.video.resolution = '1920x1080';
    settings.earnings.goal_amount = 300;
    settings.overlays.chat = {
      ...settings.overlays.chat,
      enabled: true,
      engine: 'canvas',
      layout_mode: 'glass_minimal',
      top_banner_enabled: true,
      banner_show_stats: true,
      banner_show_goal: true,
      music_overlay_enabled: true,
      queue_enabled: true,
      queue_max_entries: 7,
      queue_active_color: '#ff00aa',
    };

    const res = migrateLegacyOverlaysToLayers({
      overlays: settings.overlays,
      earnings: settings.earnings,
      resolution: settings.video.resolution,
    });
    expect(res.changed).toBe(true);
    expect(res.migratedIds).toEqual([
      LEGACY_LAYER_IDS.status,
      LEGACY_LAYER_IDS.earningsHud,
      LEGACY_LAYER_IDS.music,
      LEGACY_LAYER_IDS.queue,
      LEGACY_LAYER_IDS.chat,
    ]);

    expect(settings.overlays.chat.enabled).toBe(false);
    expect(settings.overlays.chat.top_banner_enabled).toBe(false);
    expect(settings.overlays.chat.banner_show_stats).toBe(false);
    expect(settings.overlays.chat.music_overlay_enabled).toBe(false);
    expect(settings.overlays.chat.queue_enabled).toBe(false);

    const statusLayer = settings.overlays.layers.find((l) => l.id === LEGACY_LAYER_IDS.status)!;
    expect(statusLayer.kind).toBe('status_hud');
    expect(statusLayer.style.bg_color).toBe('rgba(12,15,22,0.64)');

    const earningsHud = settings.overlays.layers.find((l) => l.id === LEGACY_LAYER_IDS.earningsHud)!;
    expect(earningsHud.kind).toBe('earnings_hud');
    expect(earningsHud.visible_when).toBe('earnings_available');
    expect(earningsHud.show_goal_bar).toBe(true);
    expect(earningsHud.goal_source).toBe('net');
    expect(earningsHud.goal_target).toBe(300);

    const musicLayer = settings.overlays.layers.find((l) => l.id === LEGACY_LAYER_IDS.music)!;
    expect(musicLayer.kind).toBe('music_hud');
    expect(musicLayer.visible_when).toBe('music_playing');

    const queueLayer = settings.overlays.layers.find((l) => l.id === LEGACY_LAYER_IDS.queue)!;
    expect(queueLayer.kind).toBe('queue_hud');
    expect(queueLayer.visible_when).toBe('queue_active');
    expect(queueLayer.queue_max_entries).toBe(7);
    expect(queueLayer.style.accent_color).toBe('#ff00aa');

    // Second pass is an idempotent no-op.
    const second = migrateLegacyOverlaysToLayers({
      overlays: settings.overlays,
      earnings: settings.earnings,
      resolution: settings.video.resolution,
    });
    expect(second.changed).toBe(false);
    expect(second.migratedIds).toEqual([]);
  });

  it('migrates only queue in standard layout mode and skips disabled chat', () => {
    const standard = structuredClone(DEFAULT_SETTINGS);
    standard.overlays.chat = {
      ...standard.overlays.chat,
      enabled: true,
      layout_mode: 'standard',
      queue_enabled: true,
    };
    const stdRes = migrateLegacyOverlaysToLayers({
      overlays: standard.overlays,
      resolution: standard.video.resolution,
    });
    expect(stdRes.changed).toBe(true);
    expect(stdRes.migratedIds).toEqual([LEGACY_LAYER_IDS.queue, LEGACY_LAYER_IDS.chat]);
    expect(standard.overlays.chat.queue_enabled).toBe(false);
    expect(standard.overlays.chat.enabled).toBe(false);

    const disabled = structuredClone(DEFAULT_SETTINGS);
    disabled.overlays.chat.enabled = false;
    disabled.overlays.chat.layout_mode = 'glass_minimal';
    const offRes = migrateLegacyOverlaysToLayers({
      overlays: disabled.overlays,
      resolution: disabled.video.resolution,
    });
    expect(offRes.changed).toBe(false);
    expect(offRes.migratedIds).toEqual([]);
  });

  it('renders status_hud, earnings_hud, music_hud and queue_hud in MultiLayerRenderer and UnifiedOverlayEngine', () => {
    const settings = structuredClone(DEFAULT_SETTINGS);
    settings.video.resolution = '1280x720';
    settings.earnings.goal_amount = 200;
    settings.overlays.chat = {
      ...settings.overlays.chat,
      enabled: true,
      layout_mode: 'glass_minimal',
      top_banner_enabled: true,
      banner_show_stats: true,
      banner_show_goal: true,
      music_overlay_enabled: true,
      queue_enabled: true,
    };
    migrateLegacyOverlaysToLayers({
      overlays: settings.overlays,
      earnings: settings.earnings,
      resolution: settings.video.resolution,
    });

    const renderer = new MultiLayerRenderer();
    const ctx: LayerRenderContext = {
      width: 1280,
      height: 720,
      nowMs: 1_700_000_000_000,
      streamState: 'live',
      sessionStartedAtMs: 1_700_000_000_000 - 90_000,
      streamer: { name: 'Alpha', tiktok: '@alphalive', status: 'LIVE' },
      viewers: 320,
      earningsCard: {
        periodLabel: 'Heute',
        currency: 'EUR',
        net: 110,
        gross: 220,
        coins: 12500,
        goalAmount: 200,
        goalLabel: 'Ziel',
      },
      music: { name: 'Midnight Synth', paused: false },
      queue: { labels: ['Alpha', 'Clip 1', 'Beta'], activeIndex: 1 },
    };

    expect(renderer.hasTimeSensitiveLayer(settings.overlays.layers, ctx)).toBe(true);

    const canvas = createCanvas(1280, 720);
    const stats = renderer.render(canvas.getContext('2d'), settings.overlays.layers, ctx);
    expect(stats.activeLayers).toBe(5);
    expect(stats.renderedLayers).toBe(5);

    // Second render at the exact same second hits the bitmap cache for all 5 HUD/chat layers.
    const stats2 = renderer.render(canvas.getContext('2d'), settings.overlays.layers, ctx);
    expect(stats2.cachedLayers).toBe(5);

    const engine = new UnifiedOverlayEngine({
      settings,
      overlays: settings.overlays,
      logger,
    });
    engine.setStreamContext({
      streamState: 'live',
      sessionStartedAtMs: 1_700_000_000_000 - 90_000,
    });
    engine.setStreamer({ name: 'Alpha', tiktok: '@alphalive', status: 'LIVE' });
    engine.setViewers(320);
    engine.setEarningsCard(ctx.earningsCard!);
    engine.setMusic(ctx.music!);
    engine.setQueue(ctx.queue!);
    const frame = engine.renderFrame(1_700_000_000_000);
    expect(frame.length).toBe(1280 * 720 * 4);
    expect(frame.some((v) => v > 0)).toBe(true);
    engine.stop();

    const previewPng = renderStudioPreview({
      settings,
      overlays: settings.overlays,
      logger,
      sample: true,
      maxDimension: 640,
    });
    expect(previewPng.subarray(1, 4).toString()).toBe('PNG');
  });
});

describe('Phase 3 chat & gift_alerts Pro layers (#60)', () => {
  it('migrates chat panel and gift_alerts idempotently while keeping API connection settings', () => {
    const settings = structuredClone(DEFAULT_SETTINGS);
    settings.video.resolution = '1920x1080';
    settings.overlays.chat = {
      ...settings.overlays.chat,
      enabled: true,
      engine: 'canvas',
      layout_mode: 'standard',
      style: 'panel',
      max_lines: 12,
      font_size: 26,
      show_timestamps: true,
      show_stats: true,
      api_url: 'https://example.test/chat',
      poll_interval: 5,
    };
    settings.overlays.gift_alerts = {
      ...settings.overlays.gift_alerts,
      enabled: true,
      min_coins: 100,
      duration_ms: 6000,
      combo_window_ms: 2500,
      match_all_streamers: true,
      soundboard_sound_id: 'horn',
      template: '{{user}} schickt {{gift}}!',
    };

    const res = migrateLegacyOverlaysToLayers({
      overlays: settings.overlays,
      resolution: settings.video.resolution,
    });
    expect(res.changed).toBe(true);
    expect(res.migratedIds).toEqual([LEGACY_LAYER_IDS.chat, LEGACY_LAYER_IDS.giftAlerts]);
    expect(settings.overlays.chat.enabled).toBe(false);
    expect(settings.overlays.chat.api_url).toBe('https://example.test/chat');
    expect(settings.overlays.chat.poll_interval).toBe(5);
    expect(settings.overlays.gift_alerts.enabled).toBe(false);

    const chatLayer = settings.overlays.layers.find((l) => l.id === LEGACY_LAYER_IDS.chat)!;
    expect(chatLayer.kind).toBe('chat');
    expect(chatLayer.chat_style).toBe('panel');
    expect(chatLayer.chat_max_lines).toBe(12);
    expect(chatLayer.chat_show_timestamps).toBe(true);
    expect(chatLayer.chat_show_stats).toBe(true);
    expect(chatLayer.style.font_size).toBe(26);

    const giftLayer = settings.overlays.layers.find((l) => l.id === LEGACY_LAYER_IDS.giftAlerts)!;
    expect(giftLayer.kind).toBe('gift_alerts');
    expect(giftLayer.gift_min_coins).toBe(100);
    expect(giftLayer.gift_duration_ms).toBe(6000);
    expect(giftLayer.gift_combo_window_ms).toBe(2500);
    expect(giftLayer.gift_match_all_streamers).toBe(true);
    expect(giftLayer.gift_soundboard_sound_id).toBe('horn');
    expect(giftLayer.text).toBe('{{user}} schickt {{gift}}!');

    const effective = resolveEffectiveGiftAlertConfig(settings.overlays);
    expect(effective?.enabled).toBe(true);
    expect(effective?.min_coins).toBe(100);
    expect(effective?.soundboard_sound_id).toBe('horn');
    expect(effective?.match_all_streamers).toBe(true);

    // Second pass is an idempotent no-op.
    const second = migrateLegacyOverlaysToLayers({
      overlays: settings.overlays,
      resolution: settings.video.resolution,
    });
    expect(second.changed).toBe(false);
    expect(second.migratedIds).toEqual([]);
  });

  it('triggers and renders Pro chat & gift_alerts layers in UnifiedOverlayEngine and StudioPreview', () => {
    const settings = structuredClone(DEFAULT_SETTINGS);
    settings.video.resolution = '1280x720';
    settings.overlays.chat.enabled = false;
    settings.overlays.gift_alerts.enabled = false;
    settings.overlays.layers = [
      OverlayLayerSchema.parse({
        id: 'pro-chat',
        name: 'Chat',
        kind: 'chat',
        enabled: true,
        z_index: 20,
        x: 4,
        y: 20,
        width: 40,
        height: 60,
        chat_style: 'bubbles',
      }),
      OverlayLayerSchema.parse({
        id: 'pro-gift',
        name: 'Gifts',
        kind: 'gift_alerts',
        enabled: true,
        z_index: 50,
        x: 50,
        y: 10,
        width: 42,
        height: 12,
        gift_min_coins: 10,
        text: DEFAULT_GIFT_ALERT_TEMPLATE,
      }),
    ];

    const engine = new UnifiedOverlayEngine({
      settings,
      overlays: settings.overlays,
      logger,
    });
    engine.addLocalMessage('sophie', 'Live Test Nachricht!');
    const belowMinAccepted = engine.triggerGiftAlert(
      {
        id: 'g1',
        streamer_username: 'alpha',
        streamer_display_name: 'Alpha',
        user: 'fan1',
        display_name: 'Fan 1',
        gift: 'Rose',
        gift_id: 1,
        gift_icon_url: null,
        count: 1,
        combo_count: 1,
        diamond_count: 1,
        coins: 5,
        group_id: null,
        created_at: new Date().toISOString(),
        is_test: false,
      },
      1_700_000_000_000,
    );
    expect(belowMinAccepted).toBe(false);

    const accepted = engine.triggerGiftAlert(
      {
        id: 'g2',
        streamer_username: 'alpha',
        streamer_display_name: 'Alpha',
        user: 'fan2',
        display_name: 'Fan 2',
        gift: 'Galaxy',
        gift_id: 7121,
        gift_icon_url: null,
        count: 1,
        combo_count: 2,
        diamond_count: 1000,
        coins: 1000,
        group_id: null,
        created_at: new Date().toISOString(),
        is_test: false,
      },
      1_700_000_000_000,
    );
    expect(accepted).toBe(true);

    engine.renderFrame(1_700_000_000_050);
    const frame = engine.renderFrame(1_700_000_000_400);
    expect(frame.length).toBe(1280 * 720 * 4);
    expect(frame.some((v) => v > 0)).toBe(true);

    const png = engine.previewPng(true);
    expect(png.subarray(1, 4).toString()).toBe('PNG');
    engine.stop();

    const studioPng = renderStudioPreview({
      settings,
      overlays: settings.overlays,
      logger,
      sample: true,
      maxDimension: 640,
    });
    expect(studioPng.subarray(1, 4).toString()).toBe('PNG');
  });
});
