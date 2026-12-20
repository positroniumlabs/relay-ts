import type { Logger } from 'pino';
import { readJsonFile, writeJsonFile } from '../../utils/fs.js';

const MAX_RETENTION_DAYS = 30;
const PERSIST_DEBOUNCE_MS = 30_000;

interface StreamerStatsFile {
  version: number;
  days: Record<string, Record<string, number>>;
}

function dayKey(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/**
 * Tracks cumulative live runtime per streamer per UTC day (`data/streamer-stats.json`,
 * mode 0600) with rolling retention so OnlineMonitor and UI can prioritize the most
 * active streamers over the past 7 days.
 */
export class StreamerRuntimeStore {
  private readonly path: string | null;
  private readonly logger: Logger;
  private days: Record<string, Record<string, number>> = {};
  private loaded = false;
  private dirty = false;
  private persistTimer?: NodeJS.Timeout;

  constructor(path: string | null, logger: Logger) {
    this.path = path;
    this.logger = logger;
  }

  recordSeconds(streamerId: string, seconds: number, now = new Date()): void {
    const id = streamerId.trim();
    if (!id || !Number.isFinite(seconds) || seconds <= 0) return;
    this.load();
    const key = dayKey(now);
    const bucket = (this.days[key] ??= {});
    bucket[id] = Math.max(0, (bucket[id] ?? 0) + seconds);
    this.prune(now);
    this.dirty = true;
    this.schedulePersist();
  }

  getSeconds(streamerId: string, windowDays = 7, now = new Date()): number {
    this.load();
    const keys = this.recentDayKeys(windowDays, now);
    let total = 0;
    for (const key of keys) {
      total += this.days[key]?.[streamerId] ?? 0;
    }
    return Math.floor(total);
  }

  getAllTotals(windowDays = 7, now = new Date()): Map<string, number> {
    this.load();
    const totals = new Map<string, number>();
    for (const key of this.recentDayKeys(windowDays, now)) {
      const bucket = this.days[key];
      if (!bucket) continue;
      for (const [id, value] of Object.entries(bucket)) {
        if (!Number.isFinite(value) || value <= 0) continue;
        totals.set(id, (totals.get(id) ?? 0) + value);
      }
    }
    for (const [id, value] of totals.entries()) {
      totals.set(id, Math.floor(value));
    }
    return totals;
  }

  flush(): void {
    if (this.persistTimer) {
      clearTimeout(this.persistTimer);
      this.persistTimer = undefined;
    }
    if (!this.dirty) return;
    this.persist();
  }

  dispose(): void {
    this.flush();
  }

  private recentDayKeys(windowDays: number, now: Date): string[] {
    const count = Math.max(1, Math.min(MAX_RETENTION_DAYS, Math.trunc(windowDays)));
    const keys: string[] = [];
    for (let offset = 0; offset < count; offset += 1) {
      const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - offset));
      keys.push(dayKey(d));
    }
    return keys;
  }

  private prune(now: Date): void {
    const cutoff = dayKey(
      new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - (MAX_RETENTION_DAYS - 1))),
    );
    for (const key of Object.keys(this.days)) {
      if (key < cutoff) delete this.days[key];
    }
  }

  private schedulePersist(): void {
    if (!this.path || this.persistTimer) return;
    this.persistTimer = setTimeout(() => {
      this.persistTimer = undefined;
      if (this.dirty) this.persist();
    }, PERSIST_DEBOUNCE_MS);
    this.persistTimer.unref?.();
  }

  private load(): void {
    if (this.loaded) return;
    this.loaded = true;
    if (!this.path) return;
    try {
      const raw = readJsonFile<Partial<StreamerStatsFile> | null>(this.path, null);
      if (!raw || typeof raw !== 'object' || !raw.days || typeof raw.days !== 'object') return;
      const cleaned: Record<string, Record<string, number>> = {};
      for (const [dateKey, bucket] of Object.entries(raw.days)) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey) || !bucket || typeof bucket !== 'object') continue;
        const inner: Record<string, number> = {};
        for (const [id, value] of Object.entries(bucket)) {
          if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
            inner[id] = value;
          }
        }
        if (Object.keys(inner).length > 0) cleaned[dateKey] = inner;
      }
      this.days = cleaned;
      this.prune(new Date());
    } catch (error) {
      this.logger.warn(
        { err: error instanceof Error ? error.message : String(error) },
        'Streamer-Laufzeitstatistik konnte nicht geladen werden',
      );
    }
  }

  private persist(): void {
    if (!this.path) {
      this.dirty = false;
      return;
    }
    try {
      writeJsonFile(this.path, { version: 1, days: this.days } satisfies StreamerStatsFile);
      this.dirty = false;
    } catch (error) {
      this.logger.warn(
        { err: error instanceof Error ? error.message : String(error) },
        'Streamer-Laufzeitstatistik konnte nicht gespeichert werden',
      );
    }
  }
}
