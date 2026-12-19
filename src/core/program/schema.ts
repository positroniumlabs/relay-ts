import { z } from 'zod';

export const PROGRAM_DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
export type ProgramDay = (typeof PROGRAM_DAYS)[number];

export const ProgramSourceTypeSchema = z.enum([
  'streamer',
  'streamer_group',
  'playlist',
  'queue',
  'file',
  'screen',
]);
export type ProgramSourceType = z.infer<typeof ProgramSourceTypeSchema>;

const TIME_HH_MM = /^([01]\d|2[0-3]):[0-5]\d$/;

export const ProgramSlotSchema = z.object({
  id: z.string().min(1).max(64),
  name: z.string().trim().min(1).max(120),
  enabled: z.boolean().default(true),
  days: z.array(z.enum(PROGRAM_DAYS)).min(1),
  start_time: z.string().regex(TIME_HH_MM, 'Format HH:MM erwartet'),
  end_time: z.string().regex(TIME_HH_MM, 'Format HH:MM erwartet'),
  timezone: z.string().trim().min(1).max(64).default('Europe/Berlin'),
  color: z.string().trim().max(32).default('#3b82f6'),
  source_type: ProgramSourceTypeSchema,
  source_target: z.string().trim().min(1).max(256),
  fallback_targets: z.array(z.string().trim().min(1).max(256)).default([]),
  scene_id: z.string().trim().max(64).optional(),
  filler_enabled: z.boolean().default(true),
  notes: z.string().trim().max(500).optional(),
});
export type ProgramSlot = z.infer<typeof ProgramSlotSchema>;

export const ProgramSlotCreateSchema = ProgramSlotSchema.omit({ id: true });
export type ProgramSlotCreate = z.infer<typeof ProgramSlotCreateSchema>;

export const ProgramSlotUpdateSchema = ProgramSlotCreateSchema.partial();
export type ProgramSlotUpdate = z.infer<typeof ProgramSlotUpdateSchema>;

export const ProgramFillerConfigSchema = z.object({
  enabled: z.boolean().default(false),
  mode: z.enum(['single', 'rotate', 'random']).default('rotate'),
  videos: z.array(z.string().trim().min(1).max(256)).default([]),
  music_track: z.string().trim().max(256).optional(),
  screen: z.enum(['pause', 'startup', 'none']).default('pause'),
  scene_id: z.string().trim().max(64).optional(),
  wait_seconds_before_filler: z.number().int().min(0).max(600).default(10),
});
export type ProgramFillerConfig = z.infer<typeof ProgramFillerConfigSchema>;

export const ProgramPlanSchema = z.object({
  auto_enabled: z.boolean().default(false),
  slots: z.array(ProgramSlotSchema).default([]),
  filler: ProgramFillerConfigSchema.default(ProgramFillerConfigSchema.parse({})),
  updated_at: z.string().default(() => new Date().toISOString()),
});
export type ProgramPlan = z.infer<typeof ProgramPlanSchema>;

export const ProgramAutomationUpdateSchema = z.object({
  auto_enabled: z.boolean(),
});

export interface ProgramConflict {
  day: ProgramDay;
  slotA: string;
  slotB: string;
  overlapStart: string;
  overlapEnd: string;
}

export interface ProgramGap {
  day: ProgramDay;
  start: string;
  end: string;
  durationMinutes: number;
}

export interface ProgramEpgVariables {
  program_current: string;
  program_next: string;
  program_next_time: string;
  program_filler_active: string;
}

export function timeToMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
}

export function minutesToTime(totalMinutes: number): string {
  const clamped = ((totalMinutes % 1440) + 1440) % 1440;
  const h = Math.floor(clamped / 60);
  const m = clamped % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export interface DaySegment {
  day: ProgramDay;
  startMin: number;
  endMin: number;
  slotId: string;
}

/**
 * Expands enabled slots into single-day [startMin, endMin) segments,
 * splitting midnight-spanning slots onto the following weekday.
 */
export function expandSlotSegments(slots: ProgramSlot[]): DaySegment[] {
  const segments: DaySegment[] = [];
  for (const slot of slots) {
    if (!slot.enabled) continue;
    const start = timeToMinutes(slot.start_time);
    const end = timeToMinutes(slot.end_time);
    for (const day of slot.days) {
      if (start < end) {
        segments.push({ day, startMin: start, endMin: end, slotId: slot.id });
      } else {
        // Midnight-spanning (or full 24h when start === end)
        segments.push({ day, startMin: start, endMin: 1440, slotId: slot.id });
        if (end > 0) {
          const nextIdx = (PROGRAM_DAYS.indexOf(day) + 1) % PROGRAM_DAYS.length;
          const nextDay = PROGRAM_DAYS[nextIdx]!;
          segments.push({ day: nextDay, startMin: 0, endMin: end, slotId: slot.id });
        }
      }
    }
  }
  return segments;
}

export function detectConflicts(slots: ProgramSlot[]): ProgramConflict[] {
  const segments = expandSlotSegments(slots);
  const conflicts: ProgramConflict[] = [];
  for (const day of PROGRAM_DAYS) {
    const daySegs = segments.filter((s) => s.day === day).sort((a, b) => a.startMin - b.startMin);
    for (let i = 0; i < daySegs.length; i += 1) {
      for (let j = i + 1; j < daySegs.length; j += 1) {
        const a = daySegs[i]!;
        const b = daySegs[j]!;
        if (b.startMin >= a.endMin) break;
        if (a.slotId === b.slotId) continue;
        conflicts.push({
          day,
          slotA: a.slotId,
          slotB: b.slotId,
          overlapStart: minutesToTime(Math.max(a.startMin, b.startMin)),
          overlapEnd: minutesToTime(Math.min(a.endMin, b.endMin)),
        });
      }
    }
  }
  return conflicts;
}

export function detectGaps(slots: ProgramSlot[]): ProgramGap[] {
  const segments = expandSlotSegments(slots);
  const gaps: ProgramGap[] = [];
  for (const day of PROGRAM_DAYS) {
    const daySegs = segments.filter((s) => s.day === day).sort((a, b) => a.startMin - b.startMin);
    if (daySegs.length === 0) continue;
    let cursor = 0;
    for (const seg of daySegs) {
      if (seg.startMin > cursor) {
        gaps.push({
          day,
          start: minutesToTime(cursor),
          end: minutesToTime(seg.startMin),
          durationMinutes: seg.startMin - cursor,
        });
      }
      cursor = Math.max(cursor, seg.endMin);
    }
    if (cursor < 1440) {
      gaps.push({
        day,
        start: minutesToTime(cursor),
        end: '24:00',
        durationMinutes: 1440 - cursor,
      });
    }
  }
  return gaps;
}
