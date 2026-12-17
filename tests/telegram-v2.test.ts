import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EventBus, type StatusSnapshot } from '../src/core/events.js';
import { AutomationEngine } from '../src/core/automations/automation-engine.js';
import { TelegramAuthStore } from '../src/core/telegram/auth-store.js';
import { TelegramBot, type TelegramControl } from '../src/core/telegram/bot.js';
import { TelegramNotifyStore } from '../src/core/telegram/notify-store.js';
import { TelegramBotStateStore } from '../src/core/telegram/state.js';

const logger = pino({ level: 'silent' });
const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'relay-tg-v2-'));
  tempDirs.push(dir);
  return dir;
}

function makeStatus(overrides: Partial<StatusSnapshot> = {}): StatusSnapshot {
  return {
    state: 'live',
    active_streamer_id: 'alpha',
    active_streamer_name: 'Alpha',
    active_playlist: null,
    active_scene_id: 'gaming',
    active_scene_name: 'Gaming HUD',
    manual_screen: null,
    started_at: '2026-12-17T10:00:00Z',
    uptime_seconds: 180,
    source: {
      online: true,
      resolving: false,
      connected: true,
      pid: 1,
      last_data_at: '2026-12-17T10:00:00Z',
      bitrate_kbps: 3200,
      reconnects: 0,
    },
    relay: {
      ingest_clients: 1,
      output_connected: true,
      buffer_seconds: 10,
      excess_seconds: 0,
      catching_up: false,
      pacing_multiplier: 1,
      buffered_bytes: 0,
      dropped_bytes: 0,
      delay_seconds: 20,
      pacing_kbps: 3200,
      total_bytes: 0,
    },
    sink: {
      running: true,
      pid: 2,
      bitrate_kbps: 3200,
      target_bitrate_kbps: 3200,
      fps: 30,
      dropped_frames: 0,
      speed: '1x',
      last_progress_at: '2026-12-17T10:00:00Z',
      restarts: 0,
      dts_errors: 0,
      silence_active: false,
      silence_since: null,
      last_error: null,
    },
    watchdog: {
      stall_timeout: 30,
      stall_count: 0,
      last_stall_at: null,
      last_error: null,
      reconnecting: false,
    },
    auto_refresh: {
      enabled: false,
      interval_minutes: 20,
      next_refresh_in_seconds: null,
      last_refresh_at: null,
      count: 0,
    },
    chat: {
      enabled: true,
      engine: 'canvas',
      messages: 10,
      last_message_at: null,
      api_configured: true,
      canvas_active: true,
      viewers: 420,
    },
    media: null,
    version: '0.67.2',
    ...overrides,
  };
}

interface RecordedCall {
  method: string;
  body: Record<string, unknown>;
}

function setupBot(opts?: {
  stateFile?: string;
  webhook?: { url: string; secretToken: string };
  controlOverrides?: Partial<TelegramControl>;
}) {
  const calls: RecordedCall[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/file/bot')) {
        return new Response(Buffer.from('fake-video-bytes'), { status: 200 });
      }
      const method = url.split('/').pop() ?? '';
      let body: Record<string, unknown> = {};
      if (init?.body instanceof FormData) {
        body = {
          isFormData: true,
          chat_id: init.body.get('chat_id'),
          caption: init.body.get('caption'),
          reply_markup: init.body.get('reply_markup')
            ? JSON.parse(String(init.body.get('reply_markup')))
            : undefined,
        };
      } else if (init?.body) {
        body = JSON.parse(String(init.body)) as Record<string, unknown>;
      }
      calls.push({ method, body });
      if (method === 'getFile') {
        return new Response(
          JSON.stringify({ ok: true, result: { file_id: 'f1', file_unique_id: 'u1', file_path: 'videos/clip.mp4' } }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({ ok: true, result: { message_id: calls.length + 100 } }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }),
  );

  const actions: string[] = [];
  const control: TelegramControl = {
    status: () => makeStatus(),
    streamers: () =>
      Array.from({ length: 9 }, (_, i) => ({
        id: `str-${i + 1}`,
        name: `Streamer ${i + 1}`,
        tiktok: `handle_${i + 1}`,
        enabled: true,
        status: { online: i === 0, active: i === 0 },
      })),
    playlists: () => [],
    start: async (id) => {
      actions.push(`start:${id}`);
    },
    stop: async () => {
      actions.push('stop');
    },
    playlistNext: async () => {
      actions.push('next');
    },
    playlistPrevious: async () => {
      actions.push('prev');
    },
    pause: async () => {
      actions.push('pause');
    },
    resume: async () => {
      actions.push('resume');
    },
    logs: () => [{ time: '2026-12-17T10:00:00.000Z', level: 'info', msg: 'Hello log' }],
    previewFrame: async () => Buffer.from('png-live'),
    studioPreviewFrame: async () => Buffer.from('png-studio'),
    soundboardState: () => ({
      enabled: true,
      sounds: [
        { id: 'airhorn', name: 'Airhorn', kind: 'sfx' },
        { id: 'lofi', name: 'Lofi Beat', kind: 'music' },
      ],
      playingMusicId: 'lofi',
      musicPaused: false,
      gains: { masterDb: 0, sfxDb: -2, musicDb: -6 },
    }),
    soundboardPlay: async (q) => {
      actions.push(`sb:${q}`);
      return { name: q };
    },
    soundboardStop: async () => {
      actions.push('sb:stop');
    },
    discoveryTrending: async () => [
      { handle: 'trending_star', title: 'Live Gaming', viewers: 950, online: true },
    ],
    discoverySwitch: async (handle) => {
      actions.push(`disc:switch:${handle}`);
    },
    saveUploadedMedia: async (filename, buf) => {
      actions.push(`upload:media:${filename}:${buf.byteLength}`);
      return { filename, size: buf.byteLength };
    },
    diagnostics: async () => ({ uptime: 120, encoder: 'libx264' }),
    ...opts?.controlOverrides,
  };

  const bot = new TelegramBot({
    token: '123:abc',
    allowedUserIds: [42],
    dashboardUrl: 'https://relay.positronium.dev',
    auth: new TelegramAuthStore(),
    logger,
    control,
    bus: new EventBus(),
    stateFile: opts?.stateFile,
    webhook: opts?.webhook,
    notify: {
      chatId: 42,
      store: new TelegramNotifyStore(
        null,
        { enabled: true, live: true, reconnect: true, error: true },
        logger,
      ),
    },
  });

  return { bot, calls, actions };
}

afterEach(() => {
  vi.unstubAllGlobals();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('Telegram Bot v2 (Issue #122)', () => {
  it('routes menu:* callbacks, paginates streamers, and avoids dead /#/queue links', async () => {
    const { bot, calls } = setupBot();
    const update = (bot as unknown as { handleUpdate: (u: unknown) => Promise<void> }).handleUpdate.bind(bot);

    await update({
      update_id: 1,
      message: {
        message_id: 1,
        chat: { id: 42, type: 'private' },
        from: { id: 42, first_name: 'Admin' },
        text: '/menu',
      },
    });

    const menuMsg = calls.find((c) => c.method === 'sendMessage');
    const serialized = JSON.stringify(menuMsg?.body.reply_markup);
    expect(serialized).not.toContain('/#/queue');
    expect(serialized).toContain('/#/deck');

    // Navigate via menu:streamers and check pagination (9 streamers -> 2 pages)
    await update({
      update_id: 2,
      callback_query: {
        id: 'q1',
        from: { id: 42, first_name: 'Admin' },
        message: { message_id: 101, chat: { id: 42, type: 'private' } },
        data: 'menu:streamers',
      },
    });

    const edit1 = calls.find((c) => c.method === 'editMessageText');
    expect(String(edit1?.body.text)).toContain('STREAMER');
    expect(JSON.stringify(edit1?.body.reply_markup)).toContain('str:page:1');
  });

  it('uses editMessageMedia in-place when refreshing an existing photo preview', async () => {
    const { bot, calls } = setupBot();
    const update = (bot as unknown as { handleUpdate: (u: unknown) => Promise<void> }).handleUpdate.bind(bot);

    await update({
      update_id: 10,
      callback_query: {
        id: 'cb-prev',
        from: { id: 42, first_name: 'Admin' },
        message: {
          message_id: 200,
          chat: { id: 42, type: 'private' },
          photo: [{ file_id: 'p1', file_unique_id: 'u1', width: 640, height: 360 }],
        },
        data: 'act:preview:live',
      },
    });

    expect(calls.some((c) => c.method === 'editMessageMedia')).toBe(true);
    expect(calls.some((c) => c.method === 'sendPhoto')).toBe(false);
  });

  it('controls soundboard pads, discovery, and diagnostics with expandable quotes', async () => {
    const { bot, calls, actions } = setupBot();
    const update = (bot as unknown as { handleUpdate: (u: unknown) => Promise<void> }).handleUpdate.bind(bot);

    await update({
      update_id: 20,
      message: {
        message_id: 20,
        chat: { id: 42, type: 'private' },
        from: { id: 42, first_name: 'Admin' },
        text: '/soundboard',
      },
    });

    const sbMsg = calls.find((c) => c.method === 'sendMessage' && String(c.body.text).includes('SOUNDBOARD'));
    expect(sbMsg).toBeDefined();
    const markup = sbMsg!.body.reply_markup as { inline_keyboard: Array<Array<{ text: string; callback_data?: string }>> };
    const airhornBtn = markup.inline_keyboard.flat().find((b) => b.text.includes('Airhorn'));
    expect(airhornBtn?.callback_data).toMatch(/^sb:play:/);

    await update({
      update_id: 21,
      callback_query: {
        id: 'cb-sb',
        from: { id: 42, first_name: 'Admin' },
        message: { message_id: 105, chat: { id: 42, type: 'private' } },
        data: airhornBtn!.callback_data,
      },
    });
    expect(actions).toContain('sb:airhorn');

    await update({
      update_id: 22,
      message: {
        message_id: 22,
        chat: { id: 42, type: 'private' },
        from: { id: 42, first_name: 'Admin' },
        text: '/diagnostics',
      },
    });
    const diagMsg = calls.find((c) => c.method === 'sendMessage' && String(c.body.text).includes('SYSTEM-DIAGNOSE'));
    expect(String(diagMsg?.body.text)).toContain('<blockquote expandable>');

    await update({
      update_id: 23,
      message: {
        message_id: 23,
        chat: { id: 42, type: 'private' },
        from: { id: 42, first_name: 'Admin' },
        text: '/discovery',
      },
    });
    expect(
      calls.some((c) => c.method === 'sendMessage' && String(c.body.text).includes('trending_star')),
    ).toBe(true);
  });

  it('handles inline queries for authorized users and rejects unauthorized users', async () => {
    const { bot, calls } = setupBot();
    const update = (bot as unknown as { handleUpdate: (u: unknown) => Promise<void> }).handleUpdate.bind(bot);

    await update({
      update_id: 30,
      inline_query: {
        id: 'iq-unauth',
        from: { id: 999, first_name: 'Stranger' },
        query: 'alpha',
        offset: '',
      },
    });
    const unauthAns = calls.find((c) => c.method === 'answerInlineQuery');
    expect(unauthAns?.body.results).toEqual([]);

    calls.length = 0;
    await update({
      update_id: 31,
      inline_query: {
        id: 'iq-auth',
        from: { id: 42, first_name: 'Admin' },
        query: 'Streamer 1',
        offset: '',
      },
    });
    const authAns = calls.find((c) => c.method === 'answerInlineQuery');
    expect((authAns?.body.results as unknown[]).length).toBeGreaterThan(0);
  });

  it('saves incoming Telegram videos to media library on confirmation', async () => {
    const { bot, calls, actions } = setupBot();
    const update = (bot as unknown as { handleUpdate: (u: unknown) => Promise<void> }).handleUpdate.bind(bot);

    await update({
      update_id: 40,
      message: {
        message_id: 40,
        chat: { id: 42, type: 'private' },
        from: { id: 42, first_name: 'Admin' },
        video: {
          file_id: 'f1',
          file_unique_id: 'u1',
          width: 720,
          height: 1280,
          duration: 15,
          file_name: 'intro-clip.mp4',
          file_size: 1024,
        },
      },
    });

    const uploadPrompt = calls.find((c) => c.method === 'sendMessage' && String(c.body.text).includes('DATEI EMPFANGEN'));
    expect(uploadPrompt).toBeDefined();

    await update({
      update_id: 41,
      callback_query: {
        id: 'cb-up',
        from: { id: 42, first_name: 'Admin' },
        message: { message_id: 105, chat: { id: 42, type: 'private' } },
        data: 'upload:media',
      },
    });
    expect(actions.some((a) => a.startsWith('upload:media:intro-clip.mp4:'))).toBe(true);
  });

  it('persists pinned live dashboard and throttles duplicate edits', async () => {
    const dir = createTempDir();
    const stateFile = join(dir, 'telegram-state.json');
    const { bot, calls } = setupBot({ stateFile });
    const update = (bot as unknown as { handleUpdate: (u: unknown) => Promise<void> }).handleUpdate.bind(bot);
    const onStatus = (bot as unknown as { handleStatusEvent: (s: StatusSnapshot) => void }).handleStatusEvent.bind(bot);

    await update({
      update_id: 50,
      message: {
        message_id: 50,
        chat: { id: 42, type: 'private' },
        from: { id: 42, first_name: 'Admin' },
        text: '/pin',
      },
    });

    expect(calls.some((c) => c.method === 'pinChatMessage')).toBe(true);

    const storeCheck = new TelegramBotStateStore(stateFile, logger);
    expect(storeCheck.getPinned()?.chatId).toBe(42);

    calls.length = 0;
    const snap = makeStatus({ state: 'live' });
    onStatus(snap);
    onStatus(snap);
    await new Promise((r) => setTimeout(r, 10));
    const edits = calls.filter((c) => c.method === 'editMessageText');
    expect(edits.length).toBe(1);
  });

  it('verifies webhook secret tokens and executes action_telegram in AutomationEngine', async () => {
    const dir = createTempDir();
    const { bot, calls } = setupBot({
      webhook: { url: 'https://relay.positronium.dev/api/telegram/webhook', secretToken: 'super-secret-token' },
    });

    expect(bot.webhookMode).toBe(true);
    expect(bot.verifyWebhookSecret('super-secret-token')).toBe(true);
    expect(bot.verifyWebhookSecret('wrong-token')).toBe(false);

    const sent = await bot.sendAutomationMessage({ text: 'Stream startet gleich!', silent: true });
    expect(sent).toBe(true);
    const msg = calls.find((c) => c.method === 'sendMessage');
    expect(msg?.body.disable_notification).toBe(true);
    expect(String(msg?.body.text)).toContain('Stream startet gleich!');

    const autoFile = join(dir, 'automations.json');
    const engine = new AutomationEngine({
      filePath: autoFile,
      logger,
      supervisor: {} as never,
      bus: new EventBus(),
      telegramBot: bot,
    });
    const wf = await engine.createWorkflow({
      name: 'TG Notify',
      enabled: true,
      nodes: [
        { id: 't1', type: 'trigger_webhook', name: 'Webhook', position: { x: 0, y: 0 }, parameters: {} },
        {
          id: 'a1',
          type: 'action_telegram',
          name: 'Notify',
          position: { x: 200, y: 0 },
          parameters: { text: 'Auto-Alarm ausgelöst!', silent: false },
        },
      ],
      connections: [{ id: 'c1', fromNode: 't1', fromOutput: 'out', toNode: 'a1', toInput: 'in' }],
    });
    calls.length = 0;
    const log = await engine.executeWorkflow(wf.id);
    expect(log.status).toBe('success');
    expect(
      calls.some((c) => c.method === 'sendMessage' && String(c.body.text).includes('Auto-Alarm')),
    ).toBe(true);
  });

  it('supports fine-grained notification categories, presets, silent mode and EventBus alerts', async () => {
    const notifyStore = new TelegramNotifyStore(null, {}, logger);
    const bus = new EventBus();
    const calls: RecordedCall[] = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL, init?: RequestInit) => {
        const method = String(input).split('/').pop() ?? '';
        const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
        calls.push({ method, body });
        return new Response(JSON.stringify({ ok: true, result: { message_id: calls.length } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }),
    );

    const bot = new TelegramBot({
      token: '123:abc',
      allowedUserIds: [42],
      auth: new TelegramAuthStore(),
      logger,
      bus,
      control: {
        status: () => makeStatus(),
        streamers: () => [],
        playlists: () => [],
        start: async () => {},
        stop: async () => {},
        playlistNext: async () => {},
        playlistPrevious: async () => {},
        pause: async () => {},
        resume: async () => {},
        logs: () => [],
      },
      notify: { chatId: 42, store: notifyStore },
    });

    const update = (bot as unknown as { handleUpdate: (u: unknown) => Promise<void> }).handleUpdate.bind(bot);
    const onEvent = (
      bot as unknown as { notifier: { handleSystemEvent: (e: unknown) => void } }
    ).notifier.handleSystemEvent.bind(
      (bot as unknown as { notifier: { handleSystemEvent: (e: unknown) => void } }).notifier,
    );

    // /notify menu renders all 9 categories and controls
    await update({
      update_id: 60,
      message: {
        message_id: 60,
        chat: { id: 42, type: 'private' },
        from: { id: 42, first_name: 'Admin' },
        text: '/notify',
      },
    });
    const menuText = String(calls.find((c) => c.method === 'sendMessage')?.body.text);
    expect(menuText).toContain('TikTok Online-Radar');
    expect(menuText).toContain('YouTube AutoLive');
    expect(menuText).toContain('Audio-Stille');
    expect(menuText).toContain('Szenen &amp; Playlists');
    expect(menuText).toContain('Gifts &amp; Alerts');

    // Toggle preset "alerts", then "all", silent & cooldown via CLI and callbacks
    await update({
      update_id: 61,
      message: {
        message_id: 61,
        chat: { id: 42, type: 'private' },
        from: { id: 42, first_name: 'Admin' },
        text: '/notify preset alerts',
      },
    });
    expect(notifyStore.get().live).toBe(false);
    expect(notifyStore.get().silence).toBe(true);
    expect(notifyStore.get().error).toBe(true);

    await update({
      update_id: 62,
      callback_query: {
        id: 'cb-all',
        from: { id: 42, first_name: 'Admin' },
        message: { message_id: 1, chat: { id: 42, type: 'private' } },
        data: 'notify:preset:all',
      },
    });
    expect(notifyStore.get().scene_playlist).toBe(true);
    expect(notifyStore.get().gifts_earnings).toBe(true);

    await update({
      update_id: 63,
      message: {
        message_id: 63,
        chat: { id: 42, type: 'private' },
        from: { id: 42, first_name: 'Admin' },
        text: '/notify cooldown 0',
      },
    });
    expect(notifyStore.get().cooldown_seconds).toBe(0);

    await update({
      update_id: 64,
      message: {
        message_id: 64,
        chat: { id: 42, type: 'private' },
        from: { id: 42, first_name: 'Admin' },
        text: '/notify silent on',
      },
    });
    expect(notifyStore.get().silent_all).toBe(true);

    // Emit granular events
    calls.length = 0;

    // 1) Streamers baseline + transition online
    onEvent({
      type: 'streamers',
      data: [{ id: 's1', name: 'Star', tiktok: 'star', enabled: true, preferred: true, status: { online: false, active: false } }],
    });
    expect(calls).toHaveLength(0);

    onEvent({
      type: 'streamers',
      data: [{ id: 's1', name: 'Star', tiktok: 'star', enabled: true, preferred: true, status: { online: true, active: false } }],
    });
    expect(
      calls.some(
        (c) =>
          c.method === 'sendMessage' &&
          String(c.body.text).includes('TIKTOK LIVE') &&
          c.body.disable_notification === true,
      ),
    ).toBe(true);

    // 2) Silence & recording transitions
    const baseSnap = makeStatus();
    onEvent({ type: 'status', data: baseSnap });
    onEvent({
      type: 'status',
      data: makeStatus({
        sink: { ...baseSnap.sink, silence_active: true },
        recording: {
          enabled: true,
          active: true,
          filename: 'rec-01.mkv',
          started_at: '2026-12-17T10:00:00Z',
          bytes: 1024,
          disk_warning: null,
          last_error: null,
        },
      }),
    });
    expect(calls.some((c) => c.method === 'sendMessage' && String(c.body.text).includes('AUDIO-STILLE'))).toBe(true);
    expect(calls.some((c) => c.method === 'sendMessage' && String(c.body.text).includes('AUFNAHME GESTARTET'))).toBe(true);

    // 3) YouTube automation, scene & gift events
    onEvent({
      type: 'youtube_automation',
      data: {
        event: {
          id: 'yt1',
          timestamp: '2026-12-17T10:00:00Z',
          kind: 'auto_live',
          broadcast_id: 'b1',
          broadcast_title: 'Abendstream',
          streamer_id: 's1',
          reason: 'live',
          message: 'Broadcast live geschaltet',
          delay_seconds: 0,
          attempts: 1,
          status: 'ok',
        },
        state: {},
      },
    });
    expect(calls.some((c) => c.method === 'sendMessage' && String(c.body.text).includes('YOUTUBE AUTOLIVE'))).toBe(true);

    onEvent({ type: 'scene', data: { active_scene_id: 'sc1', active_scene_name: 'Chill' } });
    onEvent({ type: 'scene', data: { active_scene_id: 'sc2', active_scene_name: 'Action' } });
    expect(calls.some((c) => c.method === 'sendMessage' && String(c.body.text).includes('Action'))).toBe(true);

    onEvent({
      type: 'gift_alert',
      data: {
        id: 'g1',
        streamer_username: 'star',
        streamer_display_name: 'Star',
        user: 'fan99',
        display_name: 'Fan 99',
        gift: 'Galaxy',
        gift_id: 1,
        gift_icon_url: null,
        count: 1,
        combo_count: 1,
        diamond_count: 1000,
        coins: 1000,
        group_id: null,
        created_at: '2026-12-17T10:00:00Z',
      },
    });
    expect(calls.some((c) => c.method === 'sendMessage' && String(c.body.text).includes('Galaxy'))).toBe(true);
  });
});
