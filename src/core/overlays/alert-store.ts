import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Logger } from 'pino';
import {
  MediaAlertCreateSchema,
  MediaAlertEntrySchema,
  MediaAlertPatchSchema,
  type MediaAlertEntry,
} from './media-types.js';
import { NotFoundError, ValidationError } from '../../utils/errors.js';

interface MediaAlertsFile {
  version: 1;
  alerts: MediaAlertEntry[];
}

export class MediaAlertStore {
  private readonly path: string;
  private readonly logger: Logger;
  private alerts: MediaAlertEntry[] = [];

  constructor(path: string, logger: Logger) {
    this.path = path;
    this.logger = logger;
    mkdirSync(dirname(this.path), { recursive: true });
    this.load();
  }

  private load(): void {
    if (!existsSync(this.path)) {
      this.alerts = [];
      return;
    }
    try {
      const raw = JSON.parse(readFileSync(this.path, 'utf8')) as Partial<MediaAlertsFile>;
      const list = Array.isArray(raw.alerts) ? raw.alerts : [];
      this.alerts = list
        .map((item) => MediaAlertEntrySchema.safeParse(item))
        .filter((res): res is { success: true; data: MediaAlertEntry } => res.success)
        .map((res) => res.data);
    } catch (error) {
      this.logger.warn({ error }, 'Media-Alerts-Datei konnte nicht gelesen werden');
      this.alerts = [];
    }
  }

  private persist(): void {
    mkdirSync(dirname(this.path), { recursive: true });
    const tmp = `${this.path}.tmp.${process.pid}`;
    const payload: MediaAlertsFile = { version: 1, alerts: this.alerts };
    writeFileSync(tmp, JSON.stringify(payload, null, 2), { mode: 0o600 });
    renameSync(tmp, this.path);
  }

  list(): MediaAlertEntry[] {
    return this.alerts.map((entry) => ({ ...entry }));
  }

  get(id: string): MediaAlertEntry | undefined {
    const found = this.alerts.find((entry) => entry.id === id);
    return found ? { ...found } : undefined;
  }

  create(
    rawInput: unknown,
    assetDefaults?: { name: string; duration_ms: number },
  ): MediaAlertEntry {
    const parsed = MediaAlertCreateSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new ValidationError(parsed.error.issues[0]?.message ?? 'Ungültiger Media-Alert');
    }
    const entry = MediaAlertEntrySchema.parse({
      id: randomUUID().slice(0, 12),
      name: parsed.data.name || assetDefaults?.name || 'Media-Alert',
      asset_id: parsed.data.asset_id,
      position_x: parsed.data.position_x,
      position_y: parsed.data.position_y,
      width_pct: parsed.data.width_pct,
      opacity: parsed.data.opacity,
      duration_ms: parsed.data.duration_ms ?? assetDefaults?.duration_ms ?? 4000,
      loop_count: parsed.data.loop_count,
      fade_ms: parsed.data.fade_ms,
      soundboard_pad_id: parsed.data.soundboard_pad_id ?? null,
      created_at: new Date().toISOString(),
    });
    this.alerts.push(entry);
    this.persist();
    return { ...entry };
  }

  update(id: string, rawPatch: unknown): MediaAlertEntry {
    const idx = this.alerts.findIndex((entry) => entry.id === id);
    if (idx < 0) throw new NotFoundError('Media-Alert nicht gefunden');
    const parsed = MediaAlertPatchSchema.safeParse(rawPatch);
    if (!parsed.success) {
      throw new ValidationError(parsed.error.issues[0]?.message ?? 'Ungültige Parameter');
    }
    const updated = MediaAlertEntrySchema.parse({
      ...this.alerts[idx]!,
      ...parsed.data,
    });
    this.alerts[idx] = updated;
    this.persist();
    return { ...updated };
  }

  delete(id: string): boolean {
    const idx = this.alerts.findIndex((entry) => entry.id === id);
    if (idx < 0) return false;
    this.alerts.splice(idx, 1);
    this.persist();
    return true;
  }

  deleteByAsset(assetId: string): number {
    const prev = this.alerts.length;
    this.alerts = this.alerts.filter((entry) => entry.asset_id !== assetId);
    const removed = prev - this.alerts.length;
    if (removed > 0) this.persist();
    return removed;
  }
}
