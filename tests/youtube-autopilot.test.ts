import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/core/config/loader.js';
import { DEFAULT_SETTINGS, StreamerSchema, type AiAgentSettings, type YouTubeAutopilotSettings } from '../src/core/config/schema.js';
import { EventBus, type StatusSnapshot } from '../src/core/events.js';
import { SettingsService } from '../src/core/store/settings-service.js';
import { StreamerStore } from '../src/core/store/streamer-store.js';
import { DirectorAgent, applyBlockedWords, renderAutopilotTemplate } from '../src/core/agent/director-agent.js';
import { YouTubeAutopilot } from '../src/core/youtube/autopilot.js';
import { AutomationEngine } from '../src/core/automations/automation-engine.js';
import { createDefaultAgentToolRegistry } from '../src/core/mcp/tool-registry.js';
import { buildServer } from '../src/api/server.js';
import { AuthSessionStore } from '../src/api/session-store.js';
import { YouTubeAuthStore } from '../src/core/youtube/auth-store.js';
import { YouTubeAuthService } from '../src/core/youtube/service.js';
import { LogRing } from '../src/utils/logger.js';
import { VERSION } from '../src/version.js';

const logger = pino({ level: 'silent' });

function makeStatus(overrides: Partial<StatusSnapshot> = {}): StatusSnapshot {
  return {
    state: 'idle',
    active_streamer_id: null,
    active_streamer_name: null,
    active_playlist: null,
    active_scene_id: null,
    active_scene_name: null,
    manual_screen: null,
    started_at: null,
    uptime_seconds: 0,
    source: {
      online: null,
      resolving: false,
      connected: false,
      pid: null,
      last_data_at: null,
      bitrate_kbps: null,
      reconnects: 0,
    },
    relay: {
      ingest_clients: 0,
      output_connected: false,
      buffer_seconds: 0,
      excess_seconds: 0,
      catching_up: false,
      pacing_multiplier: 1,
      buffered_bytes: 0,
      dropped_bytes: 0,
      delay_seconds: 0,
      pacing_kbps: null,
      total_bytes: 0,
    },
    sink: {
      running: false,
      pid: null,
      bitrate_kbps: null,
      target_bitrate_kbps: 4500,
      fps: null,
      dropped_frames: 0,
      speed: null,
      last_progress_at: null,
      restarts: 0,
      dts_errors: 0,
      silence_active: false,
      silence_since: null,
      last_error: null,
    },
    watchdog: {
      stall_timeout: 20,
      stall_count: 0,
      last_stall_at: null,
      last_error: null,
      reconnecting: false,
    },
    auto_refresh: {
      enabled: false,
      interval_minutes: 60,
      next_refresh_in_seconds: null,
      last_refresh_at: null,
      count: 0,
    },
    chat: {
      enabled: false,
      engine: null,
      messages: 0,
      last_message_at: null,
      api_configured: false,
      canvas_active: false,
      viewers: null,
    },
    media: null,
    version: VERSION,
    ...overrides,
  };
}

describe('DirectorAgent & templates', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('renders templates and filters blocked words', () => {
    const rendered = renderAutopilotTemplate('{streamer} (@{handle}) · {part}', {
      streamerName: 'Alice',
      streamerHandle: '@alice_live',
      partNumber: 2,
    });
    expect(rendered).toBe('Alice (@alice_live) · Teil 2');
    expect(applyBlockedWords('Super Scam Stream Live', ['scam'])).toBe('Super Stream Live');
  });

  it('uses AI metadata when enabled and falls back cleanly on error', async () => {
    const aiSettings: AiAgentSettings = {
      ...DEFAULT_SETTINGS.ai_agent,
      enabled: true,
      provider: 'openai',
      model: 'gpt-4o-mini',
      api_key: 'sk-test-123',
      blocked_words: ['forbidden'],
    };
    const apSettings: YouTubeAutopilotSettings = {
      ...DEFAULT_SETTINGS.youtube.autopilot,
      mode: 'autopilot',
      ai_enabled: true,
    };

    const director = new DirectorAgent(
      () => aiSettings,
      () => apSettings,
      logger,
    );

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  title: 'Alice Gaming Show forbidden Live',
                  description: 'Live Stream Beschreibung',
                  reasoning: 'Optimierter Titel',
                }),
              },
            },
          ],
        }),
      }),
    );

    const aiRes = await director.generateBroadcastMetadata({
      streamerName: 'Alice',
      streamerHandle: 'alice',
    });
    expect(aiRes.source).toBe('ai');
    expect(aiRes.title).toBe('Alice Gaming Show Live');
    expect(aiRes.reasoning).toBe('Optimierter Titel');

    // Now simulate LLM failure -> deterministic template fallback
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network timeout')));
    const fallbackRes = await director.generateBroadcastMetadata({
      streamerName: 'Alice',
      streamerHandle: 'alice',
    });
    expect(fallbackRes.source).toBe('rule');
    expect(fallbackRes.title).toContain('Alice');
  });
});

describe('YouTubeAutopilot', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'relay-autopilot-'));
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
    vi.unstubAllGlobals();
  });

  function setupAutopilot(options?: {
    initialSettings?: Partial<YouTubeAutopilotSettings>;
    initialStatus?: StatusSnapshot;
    nowMs?: () => number;
  }) {
    const bus = new EventBus();
    const streamers = new StreamerStore(
      join(tempDir, 'streamers.yml'),
      {
        streamers: [
          StreamerSchema.parse({
            id: 'alice',
            name: 'Alice',
            tiktok: 'alice',
            youtube_key: 'yt-key-1',
            enabled: true,
            preferred: true,
            priority: 1,
          }),
          StreamerSchema.parse({
            id: 'bob',
            name: 'Bob',
            tiktok: 'bob',
            youtube_key: 'yt-key-1',
            enabled: true,
            preferred: false,
            priority: 2,
          }),
        ],
        playlists: [],
      },
      logger,
    );

    let apSettings: YouTubeAutopilotSettings = {
      ...DEFAULT_SETTINGS.youtube.autopilot,
      mode: 'autopilot',
      ...options?.initialSettings,
    };

    let currentStatus = options?.initialStatus ?? makeStatus();
    const broadcastsList: Array<Record<string, unknown>> = [];

    const youtube = {
      status: vi.fn().mockReturnValue({ connected: true }),
      resolveStreamIdForKey: vi.fn().mockResolvedValue('stream-1'),
      broadcasts: vi.fn().mockImplementation(async () => ({
        items: broadcastsList,
        fetched_at: new Date().toISOString(),
      })),
      createBroadcast: vi.fn().mockImplementation(async (input) => {
        const created = {
          id: `bc-${broadcastsList.length + 1}`,
          title: input.title,
          description: input.description ?? '',
          status: 'created',
          privacy: input.privacy ?? 'unlisted',
          scheduled_start: input.scheduled_start,
          actual_start: null,
          actual_end: null,
          bound_stream_id: 'stream-1',
          stream_status: 'active',
          stream_health: 'good',
          thumbnail_url: null,
          watch_url: `https://youtube.com/watch?v=bc-${broadcastsList.length + 1}`,
          relay_managed: true,
        };
        broadcastsList.push(created);
        return created;
      }),
      updateBroadcastById: vi.fn().mockImplementation(async (id, patch) => {
        const item = broadcastsList.find((b) => b.id === id);
        if (item) Object.assign(item, patch);
        return item;
      }),
      transitionBroadcastById: vi.fn().mockImplementation(async (id, status) => {
        const item = broadcastsList.find((b) => b.id === id);
        if (item) {
          item.status = status;
          if (status === 'live' && !item.actual_start) {
            item.actual_start = new Date(options?.nowMs?.() ?? Date.now()).toISOString();
          }
        }
        return { ok: true, status };
      }),
      setBroadcastThumbnail: vi.fn().mockResolvedValue({ ok: true, thumbnail_url: 'https://img/thumb.png' }),
    };

    const supervisor = {
      buildStatus: vi.fn().mockImplementation(() => currentStatus),
      overlayPreviewPng: vi.fn().mockReturnValue(Buffer.from([0x89, 0x50, 0x4e, 0x47])),
      playPlaylist: vi.fn().mockResolvedValue({}),
    };

    const director = new DirectorAgent(
      () => DEFAULT_SETTINGS.ai_agent,
      () => apSettings,
      logger,
    );

    const telegramBot = { sendSystemAlert: vi.fn() };
    const audit = { record: vi.fn() };

    const autopilot = new YouTubeAutopilot({
      filePath: join(tempDir, 'youtube-autopilot.json'),
      logger,
      supervisor: supervisor as any,
      bus,
      youtube: youtube as any,
      streamers,
      director,
      getSettings: () => apSettings,
      telegramBot: telegramBot as any,
      audit: audit as any,
      now: options?.nowMs,
    });

    return {
      autopilot,
      youtube,
      supervisor,
      telegramBot,
      audit,
      broadcastsList,
      setStatus: (s: StatusSnapshot) => {
        currentStatus = s;
      },
      setApSettings: (patch: Partial<YouTubeAutopilotSettings>) => {
        apSettings = { ...apSettings, ...patch };
      },
    };
  }

  it('creates, thumbnails, goes live, updates metadata on switch, and completes after idle grace', async () => {
    let clock = 1_700_000_000_000;
    const h = setupAutopilot({
      initialSettings: {
        mode: 'autopilot',
        auto_thumbnail: 'overlay_preview',
        offline_grace_minutes: 5,
      },
      nowMs: () => clock,
    });

    h.setStatus(
      makeStatus({
        state: 'live',
        active_streamer_id: 'alice',
        active_streamer_name: 'Alice',
        sink: { ...makeStatus().sink, running: true },
      }),
    );

    const status1 = await h.autopilot.evaluateNow({ trigger: 'test' });
    expect(h.youtube.createBroadcast).toHaveBeenCalledTimes(1);
    expect(h.youtube.setBroadcastThumbnail).toHaveBeenCalledTimes(1);
    expect(h.youtube.transitionBroadcastById).toHaveBeenCalledWith('bc-1', 'live');
    expect(status1.decisions[0]?.kind).toBe('create_broadcast');
    expect(h.telegramBot.sendSystemAlert).toHaveBeenCalled();

    // Switch streamer -> continuous_show updates metadata
    h.setStatus(
      makeStatus({
        state: 'live',
        active_streamer_id: 'bob',
        active_streamer_name: 'Bob',
        sink: { ...makeStatus().sink, running: true },
      }),
    );
    await h.autopilot.evaluateNow({ trigger: 'streamer_change' });
    expect(h.youtube.updateBroadcastById).toHaveBeenCalledWith(
      'bc-1',
      expect.objectContaining({ title: expect.stringContaining('Bob') }),
    );

    // Go idle and advance beyond offline_grace_minutes
    h.setStatus(makeStatus({ state: 'idle' }));
    await h.autopilot.onStreamStopped();
    expect(h.youtube.transitionBroadcastById).not.toHaveBeenCalledWith('bc-1', 'complete');

    clock += 6 * 60_000;
    await h.autopilot.evaluateNow({ trigger: 'poll' });
    expect(h.youtube.transitionBroadcastById).toHaveBeenCalledWith('bc-1', 'complete');
  });

  it('rotates broadcast when rotation_hours limit is reached', async () => {
    const clock = 1_700_000_000_000;
    const h = setupAutopilot({
      initialSettings: { mode: 'autopilot', rotation_hours: 11.5 },
      nowMs: () => clock,
    });
    h.broadcastsList.push({
      id: 'bc-old',
      title: 'Marathon Part 1',
      status: 'live',
      actual_start: new Date(clock - 11.6 * 3_600_000).toISOString(),
      bound_stream_id: 'stream-1',
      relay_managed: true,
    });
    h.setStatus(
      makeStatus({
        state: 'live',
        active_streamer_id: 'alice',
        active_streamer_name: 'Alice',
        sink: { ...makeStatus().sink, running: true },
      }),
    );

    await h.autopilot.evaluateNow({ trigger: 'poll' });
    expect(h.youtube.transitionBroadcastById).toHaveBeenCalledWith('bc-old', 'complete');
    expect(h.youtube.createBroadcast).toHaveBeenCalledTimes(1);
    expect(h.youtube.transitionBroadcastById).toHaveBeenCalledWith('bc-2', 'live');
  });

  it('queues assist proposals instead of mutating YouTube until approved', async () => {
    const h = setupAutopilot({
      initialSettings: { mode: 'assist' },
    });
    h.setStatus(
      makeStatus({
        state: 'live',
        active_streamer_id: 'alice',
        active_streamer_name: 'Alice',
        sink: { ...makeStatus().sink, running: true },
      }),
    );

    const status = await h.autopilot.evaluateNow({ trigger: 'test' });
    expect(h.youtube.createBroadcast).not.toHaveBeenCalled();
    expect(status.pending_proposals).toHaveLength(1);
    const propId = status.pending_proposals[0]!.id;

    // Duplicate evaluation does not duplicate the pending proposal
    const status2 = await h.autopilot.evaluateNow({ trigger: 'test2' });
    expect(status2.pending_proposals).toHaveLength(1);

    const approved = await h.autopilot.approveProposal(propId);
    expect(h.youtube.createBroadcast).toHaveBeenCalledTimes(1);
    expect(approved.pending_proposals).toHaveLength(0);
  });

  it('supports dryRun without side effects', async () => {
    const h = setupAutopilot({ initialSettings: { mode: 'autopilot' } });
    h.setStatus(
      makeStatus({
        state: 'live',
        active_streamer_id: 'alice',
        active_streamer_name: 'Alice',
        sink: { ...makeStatus().sink, running: true },
      }),
    );

    const dry = await h.autopilot.dryRun();
    expect(dry.planned_action).toBe('create_broadcast');
    expect(dry.metadata_preview?.title).toContain('Alice');
    expect(h.youtube.createBroadcast).not.toHaveBeenCalled();
  });
});

describe('Autopilot HTTP routes, AutomationEngine & MCP tools', () => {
  it('redacts ai_agent.api_key in sanitized settings and handles autopilot endpoints', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'relay-ap-routes-'));
    try {
      const config = loadConfig({
        cwd: dir,
        env: { API_TOKEN: 'api-token', LOG_LEVEL: 'silent' },
      });
      const store = new StreamerStore(
        config.paths.streamersFile,
        { streamers: [], playlists: [] },
        logger,
      );
      const settingsService = new SettingsService(config.paths.settingsFile, DEFAULT_SETTINGS, logger);
      const youtubeAuth = new YouTubeAuthService({
        config: config.youtube,
        store: new YouTubeAuthStore(join(config.paths.dataDir, 'yt-auth.json'), logger),
        logger,
        automation: () => settingsService.get().youtube,
      });
      const director = new DirectorAgent(
        () => settingsService.get().ai_agent,
        () => settingsService.get().youtube.autopilot,
        logger,
      );
      const bus = new EventBus();
      const autopilot = new YouTubeAutopilot({
        filePath: join(config.paths.dataDir, 'youtube-autopilot.json'),
        logger,
        supervisor: { buildStatus: () => makeStatus() } as any,
        bus,
        youtube: youtubeAuth,
        streamers: store,
        director,
        getSettings: () => settingsService.get().youtube.autopilot,
      });

      const app = await buildServer({
        config,
        logger,
        store,
        settingsService,
        supervisor: { buildStatus: () => makeStatus() } as any,
        bus,
        ring: new LogRing(),
        version: VERSION,
        authSessions: new AuthSessionStore(),
        youtubeAuth,
        autopilot,
        director,
      });
      await app.ready();

      const auth = { authorization: 'Bearer api-token' };
      await app.inject({
        method: 'PUT',
        url: '/api/settings',
        headers: auth,
        payload: { ai_agent: { enabled: true, api_key: 'super-secret-ai-key' } },
      });
      const settingsRes = await app.inject({ method: 'GET', url: '/api/settings', headers: auth });
      const settingsJson = settingsRes.json();
      expect(settingsJson.ai_agent.api_key).toBeUndefined();
      expect(settingsJson.ai_agent.api_key_set).toBe(true);

      const apPut = await app.inject({
        method: 'PUT',
        url: '/api/youtube/autopilot',
        headers: auth,
        payload: { mode: 'assist', lead_minutes: 30 },
      });
      expect(apPut.statusCode).toBe(200);
      expect(apPut.json().mode).toBe('assist');
      expect(apPut.json().settings.lead_minutes).toBe(30);

      const evalDry = await app.inject({
        method: 'POST',
        url: '/api/youtube/autopilot/evaluate',
        headers: auth,
        payload: { dry_run: true },
      });
      expect(evalDry.statusCode).toBe(200);
      expect(evalDry.json().planned_action).toBe('none');

      await app.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('executes AI metadata, YouTube update, and Autopilot nodes in AutomationEngine and MCP', async () => {
    const bus = new EventBus();
    const supervisor = {
      buildStatus: vi.fn().mockReturnValue(
        makeStatus({ state: 'live', active_streamer_id: 'alice', active_streamer_name: 'Alice' }),
      ),
      overlayPreviewPng: vi.fn().mockReturnValue(Buffer.from([1, 2, 3])),
    };
    const youtube = {
      status: vi.fn().mockReturnValue({ connected: true }),
      broadcasts: vi.fn().mockResolvedValue({ items: [], fetched_at: new Date().toISOString() }),
      createBroadcast: vi.fn().mockResolvedValue({
        id: 'bc-99',
        title: 'Alice – LIVE',
        watch_url: 'https://youtube.com/watch?v=bc-99',
      }),
      updateBroadcastById: vi.fn().mockResolvedValue({
        id: 'bc-99',
        title: 'Updated Title',
        watch_url: 'https://youtube.com/watch?v=bc-99',
      }),
      setBroadcastThumbnail: vi.fn().mockResolvedValue({ ok: true, thumbnail_url: null }),
      transitionBroadcastById: vi.fn().mockResolvedValue({ ok: true, status: 'live' }),
    };
    const telegramBot = { sendSystemAlert: vi.fn() };
    const director = new DirectorAgent(
      () => DEFAULT_SETTINGS.ai_agent,
      () => DEFAULT_SETTINGS.youtube.autopilot,
      logger,
    );
    const autopilot = {
      status: vi.fn().mockReturnValue({ mode: 'assist', phase: 'idle' }),
      evaluateNow: vi.fn().mockResolvedValue({ mode: 'assist', phase: 'idle' }),
      dryRun: vi.fn().mockResolvedValue({ planned_action: 'none' }),
    };

    const dir = mkdtempSync(join(tmpdir(), 'relay-auto-eng-'));
    try {
      const engine = new AutomationEngine({
        filePath: join(dir, 'automations.json'),
        logger,
        supervisor: supervisor as any,
        bus,
        youtube: youtube as any,
        autopilot: autopilot as any,
        director,
        telegramBot: telegramBot as any,
      });

      const wf = await engine.createWorkflow({
        name: 'YT AI Chain',
        nodes: [
          { id: 't1', type: 'trigger_youtube_broadcast', name: 'Trigger', position: { x: 0, y: 0 }, parameters: {} },
          { id: 'n1', type: 'action_ai_generate_metadata', name: 'Meta', position: { x: 100, y: 0 }, parameters: {} },
          {
            id: 'n2',
            type: 'action_youtube_create_broadcast',
            name: 'Create',
            position: { x: 200, y: 0 },
            parameters: { title: '{{broadcast_title}}', streamer_id: '' },
          },
          {
            id: 'n3',
            type: 'action_youtube_update_broadcast',
            name: 'Update',
            position: { x: 300, y: 0 },
            parameters: { title: 'Updated {{streamer.name}}' },
          },
          { id: 'n4', type: 'action_youtube_set_thumbnail', name: 'Thumb', position: { x: 400, y: 0 }, parameters: {} },
          { id: 'n5', type: 'action_telegram', name: 'TG', position: { x: 500, y: 0 }, parameters: { text: 'Live: {{watch_url}}' } },
        ],
        connections: [
          { id: 'c1', fromNode: 't1', fromOutput: 'out', toNode: 'n1', toInput: 'in' },
          { id: 'c2', fromNode: 'n1', fromOutput: 'out', toNode: 'n2', toInput: 'in' },
          { id: 'c3', fromNode: 'n2', fromOutput: 'out', toNode: 'n3', toInput: 'in' },
          { id: 'c4', fromNode: 'n3', fromOutput: 'out', toNode: 'n4', toInput: 'in' },
          { id: 'c5', fromNode: 'n4', fromOutput: 'out', toNode: 'n5', toInput: 'in' },
        ],
      });

      const streamers = new StreamerStore(
        join(dir, 'streamers.yml'),
        {
          streamers: [
            StreamerSchema.parse({
              id: 'alice',
              name: 'Alice',
              tiktok: 'alice',
              youtube_key: 'k',
              enabled: true,
              preferred: true,
              priority: 1,
            }),
          ],
          playlists: [],
        },
        logger,
      );
      (engine as any).streamers = streamers;

      const exec = await engine.executeWorkflow(wf.id);
      expect(exec.status).toBe('success');
      expect(youtube.createBroadcast).toHaveBeenCalled();
      expect(youtube.updateBroadcastById).toHaveBeenCalledWith('bc-99', { title: 'Updated Alice' });
      expect(youtube.setBroadcastThumbnail).toHaveBeenCalled();
      expect(telegramBot.sendSystemAlert).toHaveBeenCalledWith('Live: https://youtube.com/watch?v=bc-99');

      // MCP tools check
      const registry = createDefaultAgentToolRegistry();
      const mcpCtx = {
        supervisor: supervisor as any,
        store: streamers,
        logger,
        youtubeAuth: youtube as any,
        autopilot: autopilot as any,
      };
      expect(await registry.execute('relay_autopilot_status', {}, mcpCtx, 'mcp')).toEqual({
        mode: 'assist',
        phase: 'idle',
      });
      await registry.execute('relay_autopilot_evaluate', { dry_run: true }, mcpCtx, 'mcp');
      expect(autopilot.dryRun).toHaveBeenCalled();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
