import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ProgramEngine } from '../src/core/program/engine.js';
import { detectConflicts, detectGaps } from '../src/core/program/schema.js';
import { ProgramPlanStore } from '../src/core/program/store.js';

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

    // Tuesday 04:00 UTC -> gap -> filler rotates
    const gap1 = engine.evaluate(new Date('2026-01-06T04:00:00Z'), 'UTC');
    const gap2 = engine.evaluate(new Date('2026-01-06T04:05:00Z'), 'UTC');
    expect(gap1.activeSlot).toBeNull();
    expect(gap1.fillerActive).toBe(true);
    expect(gap1.fillerVideo).toBe('file:bump1.mp4');
    expect(gap2.fillerVideo).toBe('file:bump2.mp4');
  });
});
