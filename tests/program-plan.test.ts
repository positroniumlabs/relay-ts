import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AuthSessionStore } from '../src/api/session-store.js';
import { buildServer } from '../src/api/server.js';
import { loadConfig } from '../src/core/config/loader.js';
import { DEFAULT_SETTINGS } from '../src/core/config/schema.js';
import { EventBus } from '../src/core/events.js';
import { evaluateFlowCondition } from '../src/core/automations/automation-engine.js';
import { ProgramController } from '../src/core/program/controller.js';
import { ProgramEngine } from '../src/core/program/engine.js';
import { detectConflicts, detectGaps } from '../src/core/program/schema.js';
import { ProgramPlanStore } from '../src/core/program/store.js';
import { SettingsService } from '../src/core/store/settings-service.js';
import { StreamerStore } from '../src/core/store/streamer-store.js';
import type { StatusSnapshot } from '../src/core/events.js';
import type { Supervisor } from '../src/core/supervisor/supervisor.js';
import { LogRing } from '../src/utils/logger.js';
import { VERSION } from '../src/version.js';

describe('ProgramPlan & ProgramEngine (#114)', () => {
  let dir: string;
  let store: ProgramPlanStore;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'relay-program-'));
    store = new ProgramPlanStore(join(dir, 'program-plan.json'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('persists slots and filler config atomically across store reloads', () => {
    const slot = store.createSlot({
      name: 'Morning Show',
      enabled: true,
      days: ['mon', 'tue'],
      start_time: '08:00',
      end_time: '12:00',
      timezone: 'Europe/Berlin',
      color: '#3b82f6',
      source_type: 'streamer',
      source_target: 'alice',
      fallback_targets: ['bob'],
      filler_enabled: true,
    });
    store.updateFiller({
      enabled: true,
      mode: 'rotate',
      videos: ['file:trailer1.mp4', 'file:trailer2.mp4'],
      screen: 'pause',
      wait_seconds_before_filler: 15,
    });

    const reloaded = new ProgramPlanStore(join(dir, 'program-plan.json'));
    expect(reloaded.listSlots()).toHaveLength(1);
    expect(reloaded.listSlots()[0]?.id).toBe(slot.id);
    expect(reloaded.getPlan().filler.videos).toEqual(['file:trailer1.mp4', 'file:trailer2.mp4']);
  });

  it('detects overlapping slots as conflicts and unscheduled ranges as gaps', () => {
    const a = store.createSlot({
      name: 'Show A',
      enabled: true,
      days: ['mon'],
      start_time: '18:00',
      end_time: '21:00',
      timezone: 'UTC',
      color: '#3b82f6',
      source_type: 'streamer',
      source_target: 'alice',
      fallback_targets: [],
      filler_enabled: true,
    });
    const b = store.createSlot({
      name: 'Show B',
      enabled: true,
      days: ['mon'],
      start_time: '20:00',
      end_time: '23:00',
      timezone: 'UTC',
      color: '#10b981',
      source_type: 'streamer',
      source_target: 'bob',
      fallback_targets: [],
      filler_enabled: true,
    });

    const conflicts = detectConflicts(store.listSlots());
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]).toMatchObject({
      day: 'mon',
      slotA: a.id,
      slotB: b.id,
      overlapStart: '20:00',
      overlapEnd: '21:00',
    });

    const gaps = detectGaps(store.listSlots());
    expect(gaps).toEqual([
      { day: 'mon', start: '00:00', end: '18:00', durationMinutes: 1080 },
      { day: 'mon', start: '23:00', end: '24:00', durationMinutes: 60 },
    ]);
  });

  it('evaluates midnight-spanning slots, fallback chains, filler rotation, and EPG variables', () => {
    store.createSlot({
      name: 'Late Night',
      enabled: true,
      days: ['mon'],
      start_time: '22:00',
      end_time: '02:00',
      timezone: 'UTC',
      color: '#6366f1',
      source_type: 'streamer',
      source_target: 'alice',
      fallback_targets: ['bob'],
      filler_enabled: true,
    });
    store.createSlot({
      name: 'Breakfast',
      enabled: true,
      days: ['tue'],
      start_time: '07:00',
      end_time: '09:00',
      timezone: 'UTC',
      color: '#f59e0b',
      source_type: 'playlist',
      source_target: 'morning-mix',
      fallback_targets: [],
      filler_enabled: true,
    });
    store.updateFiller({
      enabled: true,
      mode: 'rotate',
      videos: ['file:bump1.mp4', 'file:bump2.mp4'],
      screen: 'pause',
      wait_seconds_before_filler: 5,
    });

    const online = new Set<string>(['bob']);
    const engine = new ProgramEngine({
      store,
      isStreamerOnline: (id) => online.has(id),
    });

    // Tuesday 01:00 UTC -> still inside Monday's Late Night slot
    const res = engine.evaluate(new Date('2026-01-06T01:00:00Z'), 'UTC');
    expect(res.activeSlot?.name).toBe('Late Night');
    expect(res.selectedTarget).toBe('bob');
    expect(res.usedFallback).toBe(true);
    expect(res.fillerActive).toBe(false);
    expect(res.nextSlot?.name).toBe('Breakfast');
    expect(res.nextSlotStartTime).toBe('07:00');

    expect(engine.epgVariables(new Date('2026-01-06T01:00:00Z'), 'UTC')).toEqual({
      program_current: 'Late Night',
      program_next: 'Breakfast',
      program_next_time: '07:00',
      program_filler_active: 'false',
    });

    // Tuesday 04:00 UTC -> gap -> read-only evaluate/epgVariables must NOT advance filler cursor
    const gapRead1 = engine.evaluate(new Date('2026-01-06T04:00:00Z'), 'UTC');
    engine.epgVariables(new Date('2026-01-06T04:00:00Z'), 'UTC');
    const gapRead2 = engine.evaluate(new Date('2026-01-06T04:00:00Z'), 'UTC');
    expect(gapRead1.activeSlot).toBeNull();
    expect(gapRead1.fillerActive).toBe(true);
    expect(gapRead1.fillerVideo).toBe('file:bump1.mp4');
    expect(gapRead2.fillerVideo).toBe('file:bump1.mp4');

    // Explicit advanceFiller advances the rotation cursor
    const gap1 = engine.evaluate(new Date('2026-01-06T04:00:00Z'), 'UTC', { advanceFiller: true });
    const gap2 = engine.evaluate(new Date('2026-01-06T04:05:00Z'), 'UTC', { advanceFiller: true });
    expect(gap1.fillerVideo).toBe('file:bump1.mp4');
    expect(gap2.fillerVideo).toBe('file:bump2.mp4');
  });

  it('serves CRUD, filler, conflicts, gaps and EPG via /api/program routes', async () => {
    const logger = pino({ level: 'silent' });
    const config = loadConfig({
      cwd: dir,
      env: { API_TOKEN: 'api-secret', SESSION_SECRET: 's'.repeat(32), LOG_LEVEL: 'silent' },
    });
    const streamerStore = new StreamerStore(
      config.paths.streamersFile,
      { streamers: [], playlists: [] },
      logger,
    );
    const settingsService = new SettingsService(config.paths.settingsFile, DEFAULT_SETTINGS, logger);
    const engine = new ProgramEngine({
      store,
      isStreamerOnline: () => false,
    });
    const app = await buildServer({
      config,
      logger,
      store: streamerStore,
      settingsService,
      supervisor: { buildStatus: () => ({}) } as unknown as Supervisor,
      bus: new EventBus(),
      ring: new LogRing(),
      version: VERSION,
      authSessions: new AuthSessionStore(),
      program: { store, engine },
    });
    await app.ready();

    try {
      const headers = { authorization: 'Bearer api-secret' };

      const createRes = await app.inject({
        method: 'POST',
        url: '/api/program/slots',
        headers,
        payload: {
          name: 'Prime Time',
          enabled: true,
          days: ['mon'],
          start_time: '20:00',
          end_time: '23:00',
          timezone: 'Europe/Berlin',
          color: '#3b82f6',
          source_type: 'streamer',
          source_target: 'alice',
          fallback_targets: ['file:backup.mp4'],
          filler_enabled: true,
        },
      });
      expect(createRes.statusCode).toBe(201);
      const created = createRes.json() as { id: string; name: string };
      expect(created.name).toBe('Prime Time');

      const updateRes = await app.inject({
        method: 'PUT',
        url: `/api/program/slots/${created.id}`,
        headers,
        payload: { end_time: '22:30' },
      });
      expect(updateRes.statusCode).toBe(200);
      expect((updateRes.json() as { end_time: string }).end_time).toBe('22:30');

      const fillerRes = await app.inject({
        method: 'PUT',
        url: '/api/program/filler',
        headers,
        payload: { enabled: true, mode: 'rotate', videos: ['file:a.mp4', 'file:b.mp4'] },
      });
      expect(fillerRes.statusCode).toBe(200);
      expect((fillerRes.json() as { videos: string[] }).videos).toEqual(['file:a.mp4', 'file:b.mp4']);

      const getRes = await app.inject({ method: 'GET', url: '/api/program', headers });
      expect(getRes.statusCode).toBe(200);
      const body = getRes.json() as {
        plan: { slots: unknown[] };
        conflicts: unknown[];
        gaps: unknown[];
        epg: Record<string, string>;
      };
      expect(body.plan.slots).toHaveLength(1);
      expect(body.conflicts).toEqual([]);
      expect(body.gaps.length).toBeGreaterThan(0);
      expect(body.epg).toHaveProperty('program_current');

      const delRes = await app.inject({
        method: 'DELETE',
        url: `/api/program/slots/${created.id}`,
        headers,
      });
      expect(delRes.statusCode).toBe(204);
      expect(store.listSlots()).toHaveLength(0);

      const autoRes = await app.inject({
        method: 'PUT',
        url: '/api/program/automation',
        headers,
        payload: { auto_enabled: true },
      });
      expect(autoRes.statusCode).toBe(200);
      expect((autoRes.json() as { auto_enabled: boolean }).auto_enabled).toBe(true);
      expect(store.getPlan().auto_enabled).toBe(true);
    } finally {
      await app.close();
    }
  });

  it('enforces priority chain, filler wait/rotation, and auto-return to primary streamer', async () => {
    const logger = pino({ level: 'silent' });
    store.updateAutomation(true);
    store.createSlot({
      name: 'Main Show',
      enabled: true,
      days: ['mon'],
      start_time: '20:00',
      end_time: '23:00',
      timezone: 'UTC',
      color: '#3b82f6',
      source_type: 'streamer',
      source_target: 'alice',
      fallback_targets: ['bob'],
      filler_enabled: true,
    });
    store.updateFiller({
      enabled: true,
      mode: 'rotate',
      videos: ['file:filler1.mp4', 'file:filler2.mp4'],
      screen: 'pause',
      wait_seconds_before_filler: 10,
    });

    const online = new Set<string>(['alice']);
    const actions: string[] = [];
    let held = false;
    let fakeStatus = {
      state: 'idle',
      active_streamer_id: null,
      active_playlist: null,
      manual_screen: null,
      media: null,
    } as unknown as StatusSnapshot;

    const engine = new ProgramEngine({
      store,
      isStreamerOnline: (id) => online.has(id),
    });
    const controller = new ProgramController({
      store,
      engine,
      logger,
      timeZone: 'UTC',
      control: {
        getStatus: () => fakeStatus,
        isHold: () => held,
        startStreamer: async (id) => {
          actions.push(`streamer:${id}`);
          fakeStatus = {
            ...fakeStatus,
            state: 'live',
            active_streamer_id: id,
            media: null,
          } as unknown as StatusSnapshot;
        },
        playPlaylist: async (id) => {
          actions.push(`playlist:${id}`);
        },
        playQueue: async () => {
          actions.push('queue');
        },
        playFile: async (file) => {
          actions.push(`file:${file}`);
          fakeStatus = {
            ...fakeStatus,
            state: 'live',
            active_streamer_id: null,
            media: { file: file.replace(/^file:/, '') },
          } as unknown as StatusSnapshot;
        },
        showScreen: async (type) => {
          actions.push(`screen:${type}`);
        },
      },
    });

    // Monday 2026-01-05 20:30:00 UTC -> active slot, alice online
    const t0 = new Date('2026-01-05T20:30:00Z');
    expect((await controller.tick(t0)).mode).toBe('slot');
    expect(actions).toEqual(['streamer:alice']);

    // Second tick while alice is still live -> no duplicate restart
    await controller.tick(new Date('2026-01-05T20:30:15Z'));
    expect(actions).toEqual(['streamer:alice']);

    // HOLD wins over automation
    held = true;
    online.clear();
    expect((await controller.tick(new Date('2026-01-05T20:30:30Z'))).mode).toBe('manual_hold');
    expect(actions).toEqual(['streamer:alice']);
    held = false;

    // Both alice and bob offline -> wait 10s before filler
    const waitState = await controller.tick(new Date('2026-01-05T20:31:00Z'));
    expect(waitState.waiting_for_filler).toBe(true);
    expect(actions).toEqual(['streamer:alice']);

    // After 10s -> filler1 starts
    const filler1 = await controller.tick(new Date('2026-01-05T20:31:12Z'));
    expect(filler1.mode).toBe('filler');
    expect(filler1.current_target).toBe('file:filler1.mp4');
    expect(actions).toEqual(['streamer:alice', 'file:file:filler1.mp4']);

    // While filler1 is still playing -> no premature rotation
    await controller.tick(new Date('2026-01-05T20:31:25Z'));
    expect(actions).toHaveLength(2);

    // filler1 ends -> rotates to filler2
    fakeStatus = { ...fakeStatus, state: 'idle', media: null } as unknown as StatusSnapshot;
    const filler2 = await controller.tick(new Date('2026-01-05T20:31:40Z'));
    expect(filler2.current_target).toBe('file:filler2.mp4');

    // Primary streamer alice comes back online -> auto-returns to alice
    online.add('alice');
    const returned = await controller.tick(new Date('2026-01-05T20:32:00Z'));
    expect(returned.mode).toBe('slot');
    expect(returned.current_target).toBe('alice');
    expect(actions.at(-1)).toBe('streamer:alice');
  });

  it('evaluates extended flow_condition fields (program, streamer_online, time_range)', () => {
    store.createSlot({
      name: 'Night Show',
      enabled: true,
      days: ['mon'],
      start_time: '22:00',
      end_time: '02:00',
      timezone: 'Europe/Berlin',
      color: '#6366f1',
      source_type: 'streamer',
      source_target: 'alice',
      fallback_targets: [],
      filler_enabled: true,
    });
    const online = new Set<string>(['alice']);
    const engine = new ProgramEngine({
      store,
      isStreamerOnline: (id) => online.has(id),
    });
    const status = {
      state: 'live',
      active_streamer_id: 'alice',
      sink: { running: true },
    } as unknown as StatusSnapshot;

    // 2026-01-05T22:30:00Z is 23:30 CET (Monday) in Europe/Berlin
    const now = new Date('2026-01-05T22:30:00Z');
    const ctx = { status, isStreamerOnline: (id: string) => online.has(id), program: { engine }, now };

    expect(
      evaluateFlowCondition({ field: 'program_current', operator: 'equals', value: 'Night Show' }, ctx),
    ).toBe(true);
    expect(
      evaluateFlowCondition({ field: 'program_current', operator: 'not_empty', value: '' }, ctx),
    ).toBe(true);
    expect(
      evaluateFlowCondition(
        { field: 'streamer_online', streamer_id: 'alice', operator: 'equals', value: 'true' },
        ctx,
      ),
    ).toBe(true);
    expect(
      evaluateFlowCondition(
        { field: 'streamer_online', streamer_id: 'bob', operator: 'equals', value: 'true' },
        ctx,
      ),
    ).toBe(false);
    // Midnight-spanning time range 22:00-06:00 matches 23:30 CET
    expect(
      evaluateFlowCondition(
        { field: 'time_range', timezone: 'Europe/Berlin', value: '22:00-06:00' },
        ctx,
      ),
    ).toBe(true);
    // Daytime range 08:00-18:00 does NOT match 23:30 CET
    expect(
      evaluateFlowCondition(
        { field: 'time_range', timezone: 'Europe/Berlin', value: '08:00-18:00' },
        ctx,
      ),
    ).toBe(false);
    expect(
      evaluateFlowCondition(
        { field: 'program_filler_active', operator: 'equals', value: 'false' },
        ctx,
      ),
    ).toBe(true);
  });
});
