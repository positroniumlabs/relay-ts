import {
  PROGRAM_DAYS,
  detectConflicts,
  detectGaps,
  expandSlotSegments,
  minutesToTime,
  type ProgramConflict,
  type ProgramDay,
  type ProgramEpgVariables,
  type ProgramFillerConfig,
  type ProgramGap,
  type ProgramSlot,
} from './schema.js';
import type { ProgramPlanStore } from './store.js';

const WEEKDAY_MAP: Record<string, ProgramDay> = {
  Mon: 'mon',
  Tue: 'tue',
  Wed: 'wed',
  Thu: 'thu',
  Fri: 'fri',
  Sat: 'sat',
  Sun: 'sun',
};

export interface ProgramLocalClock {
  day: ProgramDay;
  minutes: number;
  hhmm: string;
}

export interface ProgramResolution {
  activeSlot: ProgramSlot | null;
  nextSlot: ProgramSlot | null;
  nextSlotStartTime: string | null;
  selectedTarget: string | null;
  usedFallback: boolean;
  fillerActive: boolean;
  fillerVideo: string | null;
  conflicts: ProgramConflict[];
  gaps: ProgramGap[];
}

export interface ProgramEngineOptions {
  store: ProgramPlanStore;
  isStreamerOnline: (id: string) => boolean;
  now?: () => Date;
  random?: () => number;
}

export function localClockInTimezone(date: Date, timeZone: string): ProgramLocalClock {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(date);
    const weekday = parts.find((p) => p.type === 'weekday')?.value ?? 'Mon';
    const hourRaw = Number(parts.find((p) => p.type === 'hour')?.value ?? '0');
    const hour = hourRaw === 24 ? 0 : hourRaw;
    const minute = Number(parts.find((p) => p.type === 'minute')?.value ?? '0');
    const day = WEEKDAY_MAP[weekday] ?? 'mon';
    const minutes = hour * 60 + minute;
    return { day, minutes, hhmm: minutesToTime(minutes) };
  } catch {
    const day = PROGRAM_DAYS[(date.getUTCDay() + 6) % 7]!;
    const minutes = date.getUTCHours() * 60 + date.getUTCMinutes();
    return { day, minutes, hhmm: minutesToTime(minutes) };
  }
}

export interface ProgramEvaluateOptions {
  /** Advance the filler rotation cursor when a rotating filler is selected (default: false). */
  advanceFiller?: boolean;
}

/**
 * Evaluates the TV program schedule at a given timestamp:
 * - resolves the active slot (including midnight-spanning slots),
 * - applies per-slot fallback chains when a streamer target is offline,
 * - selects filler videos (single / rotate / random) during gaps or offline waits,
 * - exposes EPG template variables for overlays and pause screens.
 */
export class ProgramEngine {
  private rotateCursor = 0;
  private readonly now: () => Date;
  private readonly random: () => number;

  constructor(private readonly options: ProgramEngineOptions) {
    this.now = options.now ?? (() => new Date());
    this.random = options.random ?? Math.random;
  }

  evaluate(
    at: Date = this.now(),
    timeZone = 'Europe/Berlin',
    evalOptions: ProgramEvaluateOptions = {},
  ): ProgramResolution {
    const plan = this.options.store.getPlan();
    const segments = expandSlotSegments(plan.slots);
    const clock = localClockInTimezone(at, timeZone);

    const activeSeg = segments.find(
      (s) => s.day === clock.day && clock.minutes >= s.startMin && clock.minutes < s.endMin,
    );
    const activeSlot = activeSeg
      ? (plan.slots.find((slot) => slot.id === activeSeg.slotId) ?? null)
      : null;

    const { nextSlot, nextSlotStartTime } = this.findNextSlot(plan.slots, segments, clock, activeSlot?.id ?? null);

    let selectedTarget: string | null = null;
    let usedFallback = false;
    let fillerActive = false;

    if (activeSlot) {
      const resolved = this.resolveSlotTarget(activeSlot);
      selectedTarget = resolved.target;
      usedFallback = resolved.usedFallback;
      if (!selectedTarget && activeSlot.filler_enabled && plan.filler.enabled) {
        fillerActive = true;
      }
    } else if (plan.filler.enabled) {
      fillerActive = true;
    }

    const fillerVideo = fillerActive
      ? this.pickFillerVideo(plan.filler, evalOptions.advanceFiller === true)
      : null;

    return {
      activeSlot,
      nextSlot,
      nextSlotStartTime,
      selectedTarget,
      usedFallback,
      fillerActive,
      fillerVideo,
      conflicts: detectConflicts(plan.slots),
      gaps: detectGaps(plan.slots),
    };
  }

  epgVariables(at?: Date, timeZone?: string): ProgramEpgVariables {
    const res = this.evaluate(at, timeZone, { advanceFiller: false });
    return {
      program_current: res.activeSlot?.name ?? '',
      program_next: res.nextSlot?.name ?? '',
      program_next_time: res.nextSlotStartTime ?? '',
      program_filler_active: res.fillerActive ? 'true' : 'false',
    };
  }

  private resolveSlotTarget(slot: ProgramSlot): { target: string | null; usedFallback: boolean } {
    if (slot.source_type === 'streamer') {
      if (this.options.isStreamerOnline(slot.source_target)) {
        return { target: slot.source_target, usedFallback: false };
      }
    } else {
      return { target: slot.source_target, usedFallback: false };
    }

    for (const fallback of slot.fallback_targets) {
      if (fallback.startsWith('file:') || fallback.startsWith('screen:')) {
        return { target: fallback, usedFallback: true };
      }
      if (this.options.isStreamerOnline(fallback)) {
        return { target: fallback, usedFallback: true };
      }
    }
    return { target: null, usedFallback: true };
  }

  private findNextSlot(
    slots: ProgramSlot[],
    segments: ReturnType<typeof expandSlotSegments>,
    clock: ProgramLocalClock,
    excludeSlotId: string | null,
  ): { nextSlot: ProgramSlot | null; nextSlotStartTime: string | null } {
    const dayOffset = PROGRAM_DAYS.indexOf(clock.day);
    let best: { slotId: string; deltaMin: number; startMin: number } | null = null;

    for (const seg of segments) {
      if (excludeSlotId && seg.slotId === excludeSlotId) continue;
      const segDayIdx = PROGRAM_DAYS.indexOf(seg.day);
      let dayDiff = (segDayIdx - dayOffset + 7) % 7;
      let deltaMin = dayDiff * 1440 + (seg.startMin - clock.minutes);
      if (deltaMin <= 0) {
        dayDiff += 7;
        deltaMin = dayDiff * 1440 + (seg.startMin - clock.minutes);
      }
      if (!best || deltaMin < best.deltaMin) {
        best = { slotId: seg.slotId, deltaMin, startMin: seg.startMin };
      }
    }

    if (!best) return { nextSlot: null, nextSlotStartTime: null };
    const nextSlot = slots.find((s) => s.id === best.slotId) ?? null;
    return {
      nextSlot,
      nextSlotStartTime: nextSlot ? minutesToTime(best.startMin) : null,
    };
  }

  private pickFillerVideo(filler: ProgramFillerConfig, advance: boolean): string | null {
    if (filler.videos.length === 0) return null;
    if (filler.mode === 'single') return filler.videos[0] ?? null;
    if (filler.mode === 'random') {
      const idx = Math.floor(this.random() * filler.videos.length);
      return filler.videos[idx] ?? filler.videos[0] ?? null;
    }
    const video = filler.videos[this.rotateCursor % filler.videos.length] ?? null;
    if (advance) {
      this.rotateCursor += 1;
    }
    return video;
  }
}
