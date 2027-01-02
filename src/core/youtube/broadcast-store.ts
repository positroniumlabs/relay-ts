import { existsSync, readFileSync } from 'node:fs';
import { rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { Logger } from 'pino';
import { TimestampEntrySchema, type TimestampEntry } from './timestamps.js';
import { ensureDir } from '../../utils/fs.js';

export interface RelayBroadcastRecord {
  id: string;
  stream_id: string;
  title: string;
  scheduled_start: string;
  actual_start?: string;
  created_at: string;
  status: string;
  /** Last streamer ID associated with this broadcast (persisted across restarts). */
  streamer_id?: string;
  /** Timestamp (epoch ms) of the last automatic metadata update. */
  last_metadata_update_at?: number;
}

interface BroadcastDocument {
  version: 1;
  broadcasts: RelayBroadcastRecord[];
  timelines?: Record<string, TimestampEntry[]>;
}

/**
 * Local registry of broadcasts created through RELAY. Auto-start and auto-stop
 * must never touch broadcasts created in YouTube Studio (Quick Live), and a
 * restart must still know which IDs belong to RELAY.
 */
export class YouTubeBroadcastStore {
  // Assist may track a Studio broadcast. Never grant it RELAY ownership via records/ids().
  private readonly timelines = new Map<string, TimestampEntry[]>();

  timeline(id: string): TimestampEntry[] {
    return [...(this.timelines.get(id) ?? [])];
  }

  saveTimeline(id: string, entries: TimestampEntry[]): void {
    this.timelines.set(id, [...entries]);
    this.save();
  }

  private records = new Map<string, RelayBroadcastRecord>();

  constructor(
    private readonly path: string,
    private readonly logger: Logger,
  ) {
    this.load();
  }

  list(): RelayBroadcastRecord[] {
    return [...this.records.values()];
  }

  ids(): Set<string> {
    return new Set(this.records.keys());
  }

  get(id: string): RelayBroadcastRecord | undefined {
    const record = this.records.get(id);
    return record ? { ...record } : undefined;
  }

  upsert(record: RelayBroadcastRecord): void {
    this.records.set(record.id, { ...record });
    this.save();
  }

  updateStatus(id: string, status: string): void {
    const record = this.records.get(id);
    if (!record) return;
    record.status = status;
    this.save();
  }

  updateStream(id: string, streamId: string): void {
    const record = this.records.get(id);
    if (!record) return;
    record.stream_id = streamId;
    this.save();
  }

  updateMetadataTracking(
    id: string,
    patch: { streamer_id?: string; last_metadata_update_at?: number; actual_start?: string },
  ): void {
    const record = this.records.get(id);
    if (!record) return;
    let changed = false;
    if (patch.streamer_id !== undefined && record.streamer_id !== patch.streamer_id) {
      record.streamer_id = patch.streamer_id;
      changed = true;
    }
    if (
      patch.last_metadata_update_at !== undefined &&
      record.last_metadata_update_at !== patch.last_metadata_update_at
    ) {
      record.last_metadata_update_at = patch.last_metadata_update_at;
      changed = true;
    }
    if (patch.actual_start !== undefined && record.actual_start !== patch.actual_start) {
      record.actual_start = patch.actual_start;
      changed = true;
    }
    if (changed) this.save();
  }

  remove(id: string): void {
    const removed = this.timelines.delete(id);
    if (!this.records.delete(id) && !removed) return;
    this.save();
  }

  private load(): void {
    if (!existsSync(this.path)) return;
    try {
      const parsed = JSON.parse(readFileSync(this.path, 'utf8')) as Partial<BroadcastDocument>;
      for (const [id, rows] of Object.entries(parsed.timelines ?? {})) {
        const entries = TimestampEntrySchema.array().safeParse(rows);
        if (entries.success) this.timelines.set(id, entries.data);
      }
      for (const record of parsed.broadcasts ?? []) {
        if (
          record &&
          typeof record.id === 'string' &&
          typeof record.stream_id === 'string' &&
          typeof record.created_at === 'string'
        ) {
          this.records.set(record.id, {
            id: record.id,
            stream_id: record.stream_id,
            title: typeof record.title === 'string' ? record.title : '',
            scheduled_start:
              typeof record.scheduled_start === 'string' ? record.scheduled_start : '',
            ...(typeof record.actual_start === 'string' ? { actual_start: record.actual_start } : {}),
            created_at: record.created_at,
            status: typeof record.status === 'string' ? record.status : 'created',
            ...(typeof record.streamer_id === 'string' ? { streamer_id: record.streamer_id } : {}),
            ...(typeof record.last_metadata_update_at === 'number' &&
            Number.isFinite(record.last_metadata_update_at)
              ? { last_metadata_update_at: record.last_metadata_update_at }
              : {}),
          });
        }
      }
    } catch (error) {
      this.logger.warn(
        { err: error instanceof Error ? error.message : String(error) },
        'YouTube-Broadcast-Registry konnte nicht gelesen werden',
      );
    }
  }

  private savePromise: Promise<void> = Promise.resolve();

  private save(): void {
    const document: BroadcastDocument = {
      version: 1,
      broadcasts: this.list(),
      timelines: Object.fromEntries(this.timelines),
    };
    this.savePromise = this.savePromise.then(async () => {
      try {
        ensureDir(dirname(this.path));
        const temporary = `${this.path}.tmp`;
        await writeFile(temporary, JSON.stringify(document, null, 2), { mode: 0o600 });
        await rename(temporary, this.path);
      } catch (error) {
        this.logger.warn(
          { err: error instanceof Error ? error.message : String(error) },
          'YouTube-Broadcast-Registry konnte nicht geschrieben werden',
        );
      }
    });
  }

  async flush(): Promise<void> {
    await this.savePromise;
  }
}
