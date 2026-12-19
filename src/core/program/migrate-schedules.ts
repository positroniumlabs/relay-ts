import { PROGRAM_DAYS, type ProgramDay, type ProgramSlotCreate, type ProgramSourceType } from './schema.js';

export interface LegacyScheduleEntry {
  id: string;
  name: string;
  enabled: boolean;
  days: number[]; // 0=Sun..6=Sat or 1=Mon..7=Sun
  time: string; // HH:MM
  timezone: string;
  action: 'start_streamer' | 'start_playlist' | 'start_queue' | 'start_screen' | 'stop';
  target?: string;
}

const DAY_INDEX_TO_PROGRAM_DAY: Record<number, ProgramDay> = {
  0: 'sun',
  1: 'mon',
  2: 'tue',
  3: 'wed',
  4: 'thu',
  5: 'fri',
  6: 'sat',
  7: 'sun',
};

function addMinutesToTime(hhmm: string, deltaMinutes: number): string {
  const [hStr, mStr] = hhmm.split(':');
  const h = Number(hStr);
  const m = Number(mStr);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return '23:59';
  const total = ((h * 60 + m + deltaMinutes) % 1440 + 1440) % 1440;
  const outH = Math.floor(total / 60);
  const outM = total % 60;
  return `${String(outH).padStart(2, '0')}:${String(outM).padStart(2, '0')}`;
}

function mapAction(action: LegacyScheduleEntry['action']): ProgramSourceType | null {
  switch (action) {
    case 'start_streamer':
      return 'streamer';
    case 'start_playlist':
      return 'playlist';
    case 'start_queue':
      return 'queue';
    case 'start_screen':
      return 'screen';
    case 'stop':
      return null;
  }
}

/**
 * Converts legacy `data/schedules.json` entries into TV Program Planner slots.
 * `stop` entries have no standalone slot equivalent and are returned in `skippedIds`.
 */
export function convertLegacySchedulesToProgramSlots(
  entries: readonly LegacyScheduleEntry[],
  defaultDurationMinutes = 60,
): { slots: ProgramSlotCreate[]; skippedIds: string[] } {
  const slots: ProgramSlotCreate[] = [];
  const skippedIds: string[] = [];

  for (const entry of entries) {
    const sourceType = mapAction(entry.action);
    if (!sourceType) {
      skippedIds.push(entry.id);
      continue;
    }

    const mappedDays = Array.from(
      new Set(
        entry.days
          .map((d) => DAY_INDEX_TO_PROGRAM_DAY[d])
          .filter((d): d is ProgramDay => d !== undefined),
      ),
    );
    const days: ProgramDay[] = mappedDays.length > 0 ? mappedDays : [...PROGRAM_DAYS];

    const target =
      entry.target?.trim() || (sourceType === 'queue' ? '__regie__' : sourceType === 'screen' ? 'pause' : '');
    if (!target) {
      skippedIds.push(entry.id);
      continue;
    }

    slots.push({
      name: entry.name.trim() || `Slot ${entry.id}`,
      enabled: entry.enabled,
      days,
      start_time: entry.time,
      end_time: addMinutesToTime(entry.time, defaultDurationMinutes),
      timezone: entry.timezone || 'Europe/Berlin',
      color: '#3b82f6',
      source_type: sourceType,
      source_target: target,
      fallback_targets: [],
      filler_enabled: true,
    });
  }

  return { slots, skippedIds };
}
