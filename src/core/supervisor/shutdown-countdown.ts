import type { Logger } from 'pino';
import { ValidationError } from '../../utils/errors.js';
import { readJsonFile, writeJsonFile } from '../../utils/fs.js';
import { isValidTimeZone } from '../scheduler/scheduler.js';

export type ShutdownCountdownMode = 'relative' | 'datetime';

export interface ShutdownCountdownSnapshot {
  active: boolean;
  mode: ShutdownCountdownMode;
  label: string;
  target_at: string | null;
  remaining_seconds: number | null;
  total_seconds: number | null;
  timezone: string;
  complete_youtube_broadcast: boolean;
  disable_autolive: boolean;
}

export interface ShutdownCountdownStartInput {
  mode: ShutdownCountdownMode;
  duration_seconds?: number;
  target_at?: string;
  timezone?: string;
  label?: string;
  complete_youtube_broadcast?: boolean;
  disable_autolive?: boolean;
}

interface PersistedCountdownDoc {
  version: 1;
  active: boolean;
  mode: ShutdownCountdownMode;
  label: string;
  started_at_ms: number | null;
  target_at_ms: number | null;
  total_seconds: number | null;
  timezone: string;
  complete_youtube_broadcast: boolean;
  disable_autolive: boolean;
}

const MAX_DURATION_SECONDS = 30 * 86_400; // 30 days
const MAX_TIMER_CHUNK_MS = 1_800_000; // 30 minutes (safe against Node 32-bit timer cap)

const dtfCache = new Map<string, Intl.DateTimeFormat>();

function getPartsFormatter(timezone: string): Intl.DateTimeFormat {
  let fmt = dtfCache.get(timezone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    dtfCache.set(timezone, fmt);
  }
  return fmt;
}

function zonedDatePartsMs(utcMs: number, timezone: string): number {
  const parts = getPartsFormatter(timezone).formatToParts(new Date(utcMs));
  let year = 1970;
  let month = 1;
  let day = 1;
  let hour = 0;
  let minute = 0;
  let second = 0;
  for (const p of parts) {
    if (p.type === 'year') year = Number(p.value);
    else if (p.type === 'month') month = Number(p.value);
    else if (p.type === 'day') day = Number(p.value);
    else if (p.type === 'hour') hour = Number(p.value) % 24;
    else if (p.type === 'minute') minute = Number(p.value);
    else if (p.type === 'second') second = Number(p.value);
  }
  return Date.UTC(year, month - 1, day, hour, minute, second);
}

/**
 * Parses either an explicit ISO timestamp (with Z or ±HH:MM offset) or a naive
 * local date-time string (`YYYY-MM-DDTHH:mm[:ss]`) evaluated in `timezone`.
 */
export function parseCountdownTargetMs(raw: string, timezone = 'Europe/Berlin'): number {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new ValidationError('Ziel-Datum/-Uhrzeit fehlt');
  }
  if (!isValidTimeZone(timezone)) {
    throw new ValidationError(`Ungültige Zeitzone: ${timezone}`);
  }
  // Explicit timezone offset or UTC suffix
  if (/(Z|[+-]\d{2}:?\d{2})$/i.test(trimmed)) {
    const parsed = Date.parse(trimmed);
    if (!Number.isFinite(parsed)) {
      throw new ValidationError('Ungültiges ISO-Datum für Countdown');
    }
    return parsed;
  }
  const m =
    /^(\d{4})-(\d{2})-(\d{2})[T\s](\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(trimmed);
  if (!m) {
    throw new ValidationError('Datum muss YYYY-MM-DDTHH:mm sein');
  }
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  const second = m[6] ? Number(m[6]) : 0;
  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour < 0 ||
    hour > 23 ||
    minute < 0 ||
    minute > 59 ||
    second < 0 ||
    second > 59
  ) {
    throw new ValidationError('Ungültige Datum- oder Uhrzeitwerte');
  }
  const desiredWallMs = Date.UTC(year, month - 1, day, hour, minute, second);
  // Validate calendar rollover (e.g. Feb 30)
  const checkDate = new Date(desiredWallMs);
  if (
    checkDate.getUTCFullYear() !== year ||
    checkDate.getUTCMonth() !== month - 1 ||
    checkDate.getUTCDate() !== day
  ) {
    throw new ValidationError('Ungültiges Kalendarium');
  }
  // Two-pass fixed-point offset resolution handles DST transitions accurately.
  let guessUtc = desiredWallMs;
  for (let i = 0; i < 3; i += 1) {
    const wallAtGuess = zonedDatePartsMs(guessUtc, timezone);
    const diff = desiredWallMs - wallAtGuess;
    if (diff === 0) break;
    guessUtc += diff;
  }
  return guessUtc;
}

export interface ShutdownCountdownServiceOptions {
  path: string;
  logger: Logger;
  now?: () => number;
  onChanged?: (snapshot: ShutdownCountdownSnapshot) => void;
  onExecute: (snapshot: ShutdownCountdownSnapshot) => Promise<void> | void;
}

const DEFAULT_DOC: PersistedCountdownDoc = {
  version: 1,
  active: false,
  mode: 'relative',
  label: 'Stream endet in',
  started_at_ms: null,
  target_at_ms: null,
  total_seconds: null,
  timezone: 'Europe/Berlin',
  complete_youtube_broadcast: true,
  disable_autolive: true,
};

/**
 * Persistent stream-shutdown countdown service. Supports relative durations
 * and fixed calendar targets in a configured IANA timezone, live extensions,
 * and automatic stream stop + immediate YouTube broadcast completion on expiry.
 */
export class ShutdownCountdownService {
  private readonly path: string;
  private readonly logger: Logger;
  private readonly now: () => number;
  private readonly onChanged?: (snapshot: ShutdownCountdownSnapshot) => void;
  private readonly onExecute: (snapshot: ShutdownCountdownSnapshot) => Promise<void> | void;

  private doc: PersistedCountdownDoc = { ...DEFAULT_DOC };
  private timer?: NodeJS.Timeout;
  private executing = false;
  private disposed = false;

  constructor(options: ShutdownCountdownServiceOptions) {
    this.path = options.path;
    this.logger = options.logger;
    this.now = options.now ?? (() => Date.now());
    this.onChanged = options.onChanged;
    this.onExecute = options.onExecute;
    this.load();
  }

  private load(): void {
    const raw = readJsonFile<Partial<PersistedCountdownDoc>>(this.path, {});
    if (!raw || typeof raw !== 'object') return;
    const timezone =
      typeof raw.timezone === 'string' && isValidTimeZone(raw.timezone)
        ? raw.timezone
        : 'Europe/Berlin';
    const mode: ShutdownCountdownMode = raw.mode === 'datetime' ? 'datetime' : 'relative';
    const loaded: PersistedCountdownDoc = {
      version: 1,
      active: Boolean(raw.active),
      mode,
      label: typeof raw.label === 'string' && raw.label.trim() ? raw.label.trim() : 'Stream endet in',
      started_at_ms: typeof raw.started_at_ms === 'number' ? raw.started_at_ms : null,
      target_at_ms: typeof raw.target_at_ms === 'number' ? raw.target_at_ms : null,
      total_seconds: typeof raw.total_seconds === 'number' ? raw.total_seconds : null,
      timezone,
      complete_youtube_broadcast: raw.complete_youtube_broadcast !== false,
      disable_autolive: raw.disable_autolive !== false,
    };
    const now = this.now();
    if (loaded.active && (!loaded.target_at_ms || loaded.target_at_ms <= now)) {
      this.logger.info('Abgelaufener Shutdown-Countdown aus Vor-Session wird zurückgesetzt');
      loaded.active = false;
      loaded.started_at_ms = null;
      loaded.target_at_ms = null;
      loaded.total_seconds = null;
      this.doc = loaded;
      this.persist();
      return;
    }
    this.doc = loaded;
    if (this.doc.active) {
      this.armTimer();
    }
  }

  private persist(): void {
    writeJsonFile(this.path, this.doc);
  }

  private clearTimer(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
  }

  private armTimer(): void {
    this.clearTimer();
    if (this.disposed || !this.doc.active || this.doc.target_at_ms === null) return;
    const remainingMs = this.doc.target_at_ms - this.now();
    if (remainingMs <= 0) {
      void this.executeExpiry();
      return;
    }
    const waitMs = Math.min(remainingMs, MAX_TIMER_CHUNK_MS);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      if (this.disposed || !this.doc.active || this.doc.target_at_ms === null) return;
      if (this.now() >= this.doc.target_at_ms) {
        void this.executeExpiry();
      } else {
        this.armTimer();
      }
    }, waitMs);
    this.timer.unref?.();
  }

  private async executeExpiry(): Promise<void> {
    if (this.executing || this.disposed || !this.doc.active) return;
    this.executing = true;
    const captured = this.snapshot();
    try {
      this.clearTimer();
      this.doc = {
        ...this.doc,
        active: false,
        started_at_ms: null,
        target_at_ms: null,
        total_seconds: null,
      };
      this.persist();
      this.onChanged?.(this.snapshot());
      await this.onExecute(captured);
    } finally {
      this.executing = false;
    }
  }

  snapshot(): ShutdownCountdownSnapshot {
    const now = this.now();
    const targetMs = this.doc.active ? this.doc.target_at_ms : null;
    const remaining =
      this.doc.active && targetMs !== null ? Math.max(0, Math.ceil((targetMs - now) / 1000)) : null;
    return {
      active: this.doc.active,
      mode: this.doc.mode,
      label: this.doc.label,
      target_at: targetMs !== null ? new Date(targetMs).toISOString() : null,
      remaining_seconds: remaining,
      total_seconds: this.doc.active ? this.doc.total_seconds : null,
      timezone: this.doc.timezone,
      complete_youtube_broadcast: this.doc.complete_youtube_broadcast,
      disable_autolive: this.doc.disable_autolive,
    };
  }

  targetAtMs(): number | null {
    return this.doc.active ? this.doc.target_at_ms : null;
  }

  start(input: ShutdownCountdownStartInput): ShutdownCountdownSnapshot {
    const now = this.now();
    const timezone = (input.timezone ?? this.doc.timezone ?? 'Europe/Berlin').trim() || 'Europe/Berlin';
    if (!isValidTimeZone(timezone)) {
      throw new ValidationError(`Ungültige Zeitzone: ${timezone}`);
    }
    const label =
      typeof input.label === 'string' && input.label.trim()
        ? input.label.trim().slice(0, 80)
        : 'Stream endet in';

    let targetMs: number;
    let totalSeconds: number;
    if (input.mode === 'datetime') {
      if (!input.target_at) {
        throw new ValidationError('Zieldatum/-uhrzeit für Datums-Countdown erforderlich');
      }
      targetMs = parseCountdownTargetMs(input.target_at, timezone);
      const diffSec = Math.round((targetMs - now) / 1000);
      if (diffSec < 5) {
        throw new ValidationError('Zielzeitpunkt muss in der Zukunft liegen (mind. +5 s)');
      }
      if (diffSec > MAX_DURATION_SECONDS) {
        throw new ValidationError('Countdown darf maximal 30 Tage in der Zukunft liegen');
      }
      totalSeconds = diffSec;
    } else {
      const duration = Math.round(Number(input.duration_seconds ?? 0));
      if (!Number.isFinite(duration) || duration < 10 || duration > MAX_DURATION_SECONDS) {
        throw new ValidationError('Dauer muss zwischen 10 Sekunden und 30 Tagen liegen');
      }
      targetMs = now + duration * 1000;
      totalSeconds = duration;
    }

    this.doc = {
      version: 1,
      active: true,
      mode: input.mode,
      label,
      started_at_ms: now,
      target_at_ms: targetMs,
      total_seconds: totalSeconds,
      timezone,
      complete_youtube_broadcast: input.complete_youtube_broadcast ?? true,
      disable_autolive: input.disable_autolive ?? true,
    };
    this.persist();
    this.armTimer();
    const snap = this.snapshot();
    this.onChanged?.(snap);
    this.logger.info(
      {
        mode: snap.mode,
        targetAt: snap.target_at,
        remainingSeconds: snap.remaining_seconds,
        completeYouTube: snap.complete_youtube_broadcast,
        disableAutoLive: snap.disable_autolive,
      },
      'Shutdown-Countdown gestartet',
    );
    return snap;
  }

  adjust(deltaSeconds: number): ShutdownCountdownSnapshot {
    if (!this.doc.active || this.doc.target_at_ms === null) {
      throw new ValidationError('Kein aktiver Countdown vorhanden');
    }
    if (!Number.isFinite(deltaSeconds) || deltaSeconds === 0) {
      return this.snapshot();
    }
    const now = this.now();
    const nextTarget = this.doc.target_at_ms + Math.round(deltaSeconds) * 1000;
    const minTarget = now + 5_000;
    const maxTarget = now + MAX_DURATION_SECONDS * 1000;
    const clampedTarget = Math.min(maxTarget, Math.max(minTarget, nextTarget));
    const started = this.doc.started_at_ms ?? now;
    const nextTotal = Math.max(
      this.doc.total_seconds ?? 0,
      Math.ceil((clampedTarget - started) / 1000),
    );
    this.doc = {
      ...this.doc,
      target_at_ms: clampedTarget,
      total_seconds: nextTotal,
    };
    this.persist();
    this.armTimer();
    const snap = this.snapshot();
    this.onChanged?.(snap);
    this.logger.info(
      { deltaSeconds, targetAt: snap.target_at, remainingSeconds: snap.remaining_seconds },
      'Shutdown-Countdown angepasst',
    );
    return snap;
  }

  cancel(): ShutdownCountdownSnapshot {
    const wasActive = this.doc.active;
    this.clearTimer();
    this.doc = {
      ...this.doc,
      active: false,
      started_at_ms: null,
      target_at_ms: null,
      total_seconds: null,
    };
    this.persist();
    const snap = this.snapshot();
    if (wasActive) {
      this.onChanged?.(snap);
      this.logger.info('Shutdown-Countdown abgebrochen');
    }
    return snap;
  }

  async triggerNow(): Promise<ShutdownCountdownSnapshot> {
    if (!this.doc.active) {
      throw new ValidationError('Kein aktiver Countdown vorhanden');
    }
    await this.executeExpiry();
    return this.snapshot();
  }

  dispose(): void {
    this.disposed = true;
    this.clearTimer();
  }
}
