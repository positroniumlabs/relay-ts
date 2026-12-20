import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_SETTINGS,
  OverlayLayerSchema,
  type Settings,
} from '../src/core/config/schema.js';
import { extractRecentGifts, GiftFeedTracker, type GiftAlertEvent } from '../src/core/earnings/gift-feed.js';
import { EarningsMonitor } from '../src/core/earnings/monitor.js';
import { EventBus } from '../src/core/events.js';
import { resolveGoalMetrics, resolveLayerTemplates, type LayerRenderContext } from '../src/core/overlays/layer-renderer.js';
import { resolveEffectiveGiftAlertConfig, GiftAlertQueue } from '../src/core/overlays/gift-alert-renderer.js';
import { UnifiedOverlayEngine } from '../src/core/overlays/unified-overlay-engine.js';
import { renderStudioPreview } from '../src/core/overlays/studio-preview.js';
import { AutomationEngine } from '../src/core/automations/automation-engine.js';
import { buildServer } from '../src/api/server.js';
import { AuthSessionStore } from '../src/api/session-store.js';
import { ApiKeyStore } from '../src/api/api-key-store.js';
import { SettingsService } from '../src/core/store/settings-service.js';
import { StreamerStore } from '../src/core/store/streamer-store.js';
import { loadConfig } from '../src/core/config/loader.js';
import { LogRing } from '../src/utils/logger.js';
import { VERSION } from '../src/version.js';
import type { Supervisor } from '../src/core/supervisor/supervisor.js';

const logger = pino({ level: 'silent' });
const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'relay-gifts-'));
  tempDirs.push(dir);
  return dir;
}

function makeSettings(patch?: Partial<Settings>): Settings {
  return {
    ...DEFAULT_SETTINGS,
    ...patch,
    overlays: {
      ...DEFAULT_SETTINGS.overlays,
      ...(patch?.overlays ?? {}),
    },
    earnings: {
      ...DEFAULT_SETTINGS.earnings,
      ...(patch?.earnings ?? {}),
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('TokTracker recent_gifts extraction & combo tracker', () => {
  it('parses TokTracker overview recent_gifts and emits only new events after startup watermark', () => {
    const samplePayload = {
      streamers: [
        {
          username: 'semi_mf',
          display_name: 'Semi MF',
          total_coins: 1200,
          gift_events_count: 10,
          total_gifts_sent: 24,
          unique_gifters: 6,
        },
      ],
      recent_gifts: [
        {
          id: 501,
          event_uid: 'ev-501',
          group_id: 'grp-1',
          streamer_username: 'semi_mf',
          streamer_display_name: 'Semi MF',
          sender_username: 'fan_one',
          sender_nickname: 'Fan One',
          gift_id: 5655,
          gift_name: 'Rose',
          gift_icon_url: 'https://example.com/rose.png',
          diamond_count: 1,
          repeat_count: 3,
          combo_count: 3,
          total_coins: 3,
          created_at: '2026-12-06T12:00:00Z',
        },
        {
          id: 502,
          event_uid: 'ev-502',
          group_id: null,
          streamer_username: 'other_streamer',
          sender_username: 'other_fan',
          gift_id: 7121,
          gift_name: 'Galaxy',
          diamond_count: 1000,
          repeat_count: 1,
          combo_count: 1,
          total_coins: 1000,
          created_at: '2026-12-06T12:00:02Z',
        },
      ],
    };

    const extracted = extractRecentGifts(samplePayload);
    expect(extracted).toHaveLength(2);

    const tracker = new GiftFeedTracker();
    // Initial poll seeds watermark without replaying historical events
    expect(tracker.ingest(extracted, 'semi_mf')).toEqual([]);

    // Next poll: existing combo grows from repeat 3 -> 5 (delta 2), plus another streamer event ignored
    const secondPoll = extractRecentGifts({
      recent_gifts: [
        {
          id: 503,
          event_uid: 'ev-503',
          group_id: 'grp-1',
          streamer_username: 'semi_mf',
          sender_username: 'fan_one',
          sender_nickname: 'Fan One',
          gift_id: 5655,
          gift_name: 'Rose',
          diamond_count: 1,
          repeat_count: 5,
          combo_count: 5,
          total_coins: 5,
          created_at: '2026-12-06T12:00:05Z',
        },
        ...samplePayload.recent_gifts,
      ],
    });

    const fresh = tracker.ingest(secondPoll, '@semi_mf');
    expect(fresh).toHaveLength(1);
    expect(fresh[0]!.gift).toBe('Rose');
    expect(fresh[0]!.count).toBe(2);
    expect(fresh[0]!.coins).toBe(2);

    // Repeating same poll emits nothing
    expect(tracker.ingest(secondPoll, 'semi_mf')).toEqual([]);

    // With matchAllStreamers: true, first poll establishes the '*' scope watermark, then new events fire
    expect(tracker.ingest(secondPoll, 'semi_mf', { matchAllStreamers: true })).toEqual([]);
    const thirdPoll = extractRecentGifts({
      recent_gifts: [
        {
          id: 504,
          event_uid: 'ev-504',
          streamer_username: 'other_streamer',
          sender_username: 'big_gifter',
          gift_name: 'Lion',
          diamond_count: 29999,
          repeat_count: 1,
          combo_count: 1,
          total_coins: 29999,
          created_at: '2026-12-06T12:00:10Z',
        },
      ],
    });
    const allMatched = tracker.ingest(thirdPoll, 'semi_mf', { matchAllStreamers: true });
    expect(allMatched).toHaveLength(1);
    expect(allMatched[0]!.gift).toBe('Lion');
  });

  it('polls gift feed rapidly in EarningsMonitor and updates live gift counters', async () => {
    let pollStep = 0;
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      pollStep += 1;
      const body =
        pollStep === 1
          ? {
              streamers: [
                {
                  username: 'semi_mf',
                  display_name: 'Semi',
                  total_coins: 100,
                  gift_events_count: 2,
                  total_gifts_sent: 4,
                  unique_gifters: 2,
                },
              ],
              recent_gifts: [
                {
                  id: 'old-1',
                  streamer_username: 'semi_mf',
                  sender_username: 'old_fan',
                  gift_name: 'Rose',
                  repeat_count: 1,
                  total_coins: 1,
                  created_at: '2026-12-06T11:59:00Z',
                },
              ],
            }
          : {
              recent_gifts: [
                {
                  id: 'new-2',
                  streamer_username: 'semi_mf',
                  sender_username: 'live_fan',
                  gift_name: 'Galaxy',
                  repeat_count: 1,
                  total_coins: 1000,
                  created_at: '2026-12-06T12:01:00Z',
                },
              ],
            };
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    const settings = makeSettings({
      earnings: {
        ...DEFAULT_SETTINGS.earnings,
        enabled: true,
        source_url: 'https://positronium.dev/track/api/public/overview',
        gift_source_url: '',
        gift_poll_interval: 2,
        interval: 300,
      },
    });
    const receivedAlerts: GiftAlertEvent[] = [];
    const monitor = new EarningsMonitor({
      settings,
      logger,
      getActive: () => ({
        id: 'semi',
        name: 'Semi',
        tiktok: '@semi_mf',
        youtube_key: '',
        quality: 'best',
        auto_start: true,
        preferred: false,
        monitored: false,
        priority: 1,
        enabled: true,
        own_stream: false,
        group: '',
        tiktok_account: '',
        video_mode: 'copy',
      }),
      onUpdate: () => {},
      onGiftAlert: (ev) => receivedAlerts.push(ev),
    });

    await monitor.refresh();
    expect(receivedAlerts).toEqual([]);
    expect(monitor.get().coins).toBe(100);
    expect(monitor.get().gifts).toBe(2);

    // Invoke fast poll directly
    await (monitor as unknown as { pollGifts: () => Promise<void> }).pollGifts();
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(receivedAlerts).toHaveLength(1);
    expect(receivedAlerts[0]!.gift).toBe('Galaxy');
    expect(monitor.get().coins).toBe(1100);
    expect(monitor.get().gifts).toBe(3);
    expect(monitor.get().gifts_sent).toBe(5);
    expect(monitor.get().top_gift?.name).toBe('Galaxy');
    monitor.stop();
  });
});

describe('Pro Layer Gift Counter variables, GiftAlertQueue & Studio Preview', () => {
  it('resolves gift template variables and gifts goal_source', () => {
    const layer = OverlayLayerSchema.parse({
      id: 'gift-counter',
      name: 'Gift Counter',
      kind: 'progress_bar',
      goal_source: 'gifts',
      goal_target: 200,
      text: '{{gifts}} Gifts · Top: {{top_gift}} ({{top_gift_coins}})',
      subtext: 'Sent: {{gifts_sent}} · Gifter: {{gifters}} · Best: {{top_gifter}} · Session: {{session_gifts}}',
    });

    const ctx: LayerRenderContext = {
      width: 1280,
      height: 720,
      nowMs: Date.now(),
      earnings: {
        coins: 5400,
        gifts: 50,
        gifts_sent: 120,
        gifters: 24,
        top_gift: { name: 'Galaxy', coins: 1000, count: 1 },
        top_gifter: { username: 'max_live', display_name: 'Max Live', coins: 2500 },
        session: { gifts: 42, coins: 4000 },
      },
    };

    const goal = resolveGoalMetrics(layer, ctx);
    expect(goal.value).toBe(50);
    expect(goal.target).toBe(200);
    expect(goal.percent).toBe(25);

    expect(resolveLayerTemplates(layer.text, layer, ctx)).toBe('50 Gifts · Top: Galaxy (1.000)');
    expect(resolveLayerTemplates(layer.subtext, layer, ctx)).toBe(
      'Sent: 120 · Gifter: 24 · Best: Max Live · Session: 42',
    );
  });

  it('queues, filters by min_coins, aggregates combos, and renders Gift Alerts in UnifiedOverlayEngine and Studio Preview', () => {
    const giftLayer = OverlayLayerSchema.parse({
      id: 'gift-alerts',
      name: 'Gift Alerts',
      kind: 'gift_alerts',
      enabled: true,
      gift_min_coins: 100,
      gift_duration_ms: 4000,
      gift_combo_window_ms: 3000,
    });
    const settings = makeSettings({
      video: { ...DEFAULT_SETTINGS.video, resolution: '1280x720' },
      overlays: {
        ...DEFAULT_SETTINGS.overlays,
        layers: [giftLayer],
      },
    });
    const cfg = resolveEffectiveGiftAlertConfig(settings.overlays)!;
    expect(cfg).toBeDefined();
    const queue = new GiftAlertQueue();
    const baseEvent: GiftAlertEvent = {
      id: 'g1',
      streamer_username: 'semi_mf',
      streamer_display_name: 'Semi',
      user: 'alice',
      display_name: 'Alice',
      gift: 'Rose',
      gift_id: 1,
      gift_icon_url: null,
      count: 1,
      combo_count: 1,
      diamond_count: 1,
      coins: 50,
      group_id: 'grp-1',
      created_at: new Date().toISOString(),
    };

    // Filtered out by min_coins (50 < 100)
    expect(queue.enqueue(baseEvent, cfg, 1000)).toBe(false);
    // Test alert bypasses min_coins
    expect(queue.enqueue({ ...baseEvent, is_test: true }, cfg, 1000)).toBe(true);
    queue.clear();

    // Combo aggregation inside combo_window_ms
    const galaxy: GiftAlertEvent = { ...baseEvent, id: 'g2', gift: 'Galaxy', coins: 1000 };
    expect(queue.enqueue(galaxy, cfg, 2000)).toBe(true);
    expect(queue.enqueue({ ...galaxy, id: 'g3', count: 2, coins: 2000 }, cfg, 3000)).toBe(true);
    expect(queue.getActive()?.event.count).toBe(3);
    expect(queue.getActive()?.event.coins).toBe(3000);

    // UnifiedOverlayEngine renders frame smoothly
    const engine = new UnifiedOverlayEngine({
      settings,
      overlays: settings.overlays,
      logger,
    });
    expect(engine.triggerGiftAlert(galaxy, 4000)).toBe(true);
    const frame = engine.renderFrame(4200);
    expect(frame.length).toBe(1280 * 720 * 4);

    // Studio preview renders PNG without throwing
    const png = renderStudioPreview({
      settings,
      overlays: settings.overlays,
      logger,
      sample: true,
    });
    expect(png.subarray(0, 4).toString('hex')).toBe('89504e47');
  });
});

describe('Gift Automations & Test API route', () => {
  it('executes trigger_gift workflows matching min_coins and streamer filter', async () => {
    const dir = makeTempDir();
    const bus = new EventBus();
    const supervisor = {
      buildStatus: vi.fn().mockReturnValue({ state: 'live', active_streamer_id: 's1', sink: { running: true } }),
      restartSink: vi.fn().mockResolvedValue({}),
    } as unknown as Supervisor;
    const engine = new AutomationEngine({
      filePath: join(dir, 'automations.json'),
      logger,
      supervisor,
      bus,
    });
    await engine.start();
    await engine.createWorkflow({
      name: 'Big Gift Reaction',
      nodes: [
        {
          id: 't1',
          type: 'trigger_gift',
          name: 'Gift >= 500',
          position: { x: 0, y: 0 },
          parameters: { min_coins: 500, streamer: '@semi_mf' },
        },
        {
          id: 'a1',
          type: 'action_restart_sink',
          name: 'Restart',
          position: { x: 200, y: 0 },
          parameters: {},
        },
      ],
      connections: [{ id: 'c1', fromNode: 't1', fromOutput: 'out', toNode: 'a1', toInput: 'in' }],
    });

    bus.emit({
      type: 'gift_alert',
      data: {
        id: 'small',
        streamer_username: 'semi_mf',
        streamer_display_name: 'Semi',
        user: 'u1',
        display_name: null,
        gift: 'Rose',
        gift_id: 1,
        gift_icon_url: null,
        count: 1,
        combo_count: 1,
        diamond_count: 1,
        coins: 50,
        group_id: null,
        created_at: new Date().toISOString(),
      },
    });
    await new Promise((r) => setTimeout(r, 20));
    expect((supervisor.restartSink as ReturnType<typeof vi.fn>)).not.toHaveBeenCalled();

    bus.emit({
      type: 'gift_alert',
      data: {
        id: 'big',
        streamer_username: 'semi_mf',
        streamer_display_name: 'Semi',
        user: 'u2',
        display_name: 'Whale',
        gift: 'Galaxy',
        gift_id: 7121,
        gift_icon_url: null,
        count: 1,
        combo_count: 1,
        diamond_count: 1000,
        coins: 1000,
        group_id: null,
        created_at: new Date().toISOString(),
      },
    });
    await new Promise((r) => setTimeout(r, 25));
    expect((supervisor.restartSink as ReturnType<typeof vi.fn>)).toHaveBeenCalledTimes(1);
    engine.stop();
  });

  it('triggers test gift alert via POST /api/overlays/gift-alert/test', async () => {
    const dir = makeTempDir();
    const config = loadConfig({
      cwd: dir,
      env: {
        ALLOW_UNSAFE_REMOTE_ADMIN: 'true',
        ADMIN_PASSWORD: 'test-password',
        DATA_DIR: dir,
        STREAMERS_FILE: join(dir, 'streamers.yml'),
        SETTINGS_FILE: join(dir, 'settings.yml'),
        COOKIES_FILE: join(dir, 'cookies.txt'),
      },
    });
    const store = new StreamerStore(config.paths.streamersFile, { streamers: [], playlists: [] }, logger);
    const settingsService = new SettingsService(config.paths.settingsFile, config.settings, logger);
    const triggerTestGiftAlert = vi.fn().mockReturnValue({
      id: 'test-1',
      streamer_username: 'semi_mf',
      streamer_display_name: 'Semi',
      user: 'Tester',
      display_name: 'Tester',
      gift: 'Lion',
      gift_id: 7121,
      gift_icon_url: null,
      count: 1,
      combo_count: 1,
      diamond_count: 29999,
      coins: 29999,
      group_id: null,
      created_at: new Date().toISOString(),
      is_test: true,
    });
    const supervisor = {
      triggerTestGiftAlert,
    } as unknown as Supervisor;

    const app = await buildServer({
      config,
      store,
      settingsService,
      supervisor,
      bus: new EventBus(),
      ring: new LogRing(50),
      authSessions: new AuthSessionStore(),
      apiKeys: new ApiKeyStore(),
      logger,
      version: VERSION,
    });

    const cookieRes = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { password: 'test-password' },
    });
    expect(cookieRes.statusCode).toBe(200);
    const setCookie = cookieRes.headers['set-cookie'];
    const cookie = Array.isArray(setCookie) ? setCookie[0]!.split(';')[0] : String(setCookie).split(';')[0];

    const res = await app.inject({
      method: 'POST',
      url: '/api/overlays/gift-alert/test',
      headers: { cookie },
      payload: { gift: 'Lion', coins: 29999, user: 'Tester' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().ok).toBe(true);
    expect(triggerTestGiftAlert).toHaveBeenCalledWith({
      gift: 'Lion',
      coins: 29999,
      user: 'Tester',
    });
    await app.close();
  });
});
