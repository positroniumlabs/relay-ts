import { randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, extname, join } from 'node:path';
import type { Logger } from 'pino';
import {
  OverlayMediaEntrySchema,
  type OverlayMediaEntry,
  type OverlayMediaPatch,
} from './media-types.js';
import { inspectOverlayMediaBuffer } from './media-decoder.js';

interface OverlayMediaIndex {
  version: 1;
  entries: OverlayMediaEntry[];
}

export class OverlayMediaStore {
  private readonly dir: string;
  private readonly indexPath: string;
  private readonly logger: Logger;
  private entries: OverlayMediaEntry[] = [];

  constructor(dir: string, logger: Logger) {
    this.dir = dir;
    this.indexPath = join(dir, 'index.json');
    this.logger = logger;
    mkdirSync(this.dir, { recursive: true });
    this.load();
  }

  private load(): void {
    if (!existsSync(this.indexPath)) {
      this.entries = [];
      return;
    }
    try {
      const raw = JSON.parse(readFileSync(this.indexPath, 'utf8')) as Partial<OverlayMediaIndex>;
      const list = Array.isArray(raw.entries) ? raw.entries : [];
      this.entries = list
        .map((item) => OverlayMediaEntrySchema.safeParse(item))
        .filter((res): res is { success: true; data: OverlayMediaEntry } => res.success)
        .map((res) => res.data)
        .filter((entry) => existsSync(this.assetPath(entry)));
    } catch (error) {
      this.logger.warn({ error }, 'Overlay-Media-Index konnte nicht gelesen werden');
      this.entries = [];
    }
  }

  private persist(): void {
    mkdirSync(this.dir, { recursive: true });
    const tmp = `${this.indexPath}.tmp.${process.pid}`;
    const payload: OverlayMediaIndex = { version: 1, entries: this.entries };
    writeFileSync(tmp, JSON.stringify(payload, null, 2), { mode: 0o600 });
    renameSync(tmp, this.indexPath);
  }

  get directory(): string {
    return this.dir;
  }

  list(): OverlayMediaEntry[] {
    return this.entries.map((entry) => ({ ...entry }));
  }

  get(id: string): OverlayMediaEntry | undefined {
    const found = this.entries.find((entry) => entry.id === id);
    return found ? { ...found } : undefined;
  }

  assetPath(entry: OverlayMediaEntry): string {
    return join(this.dir, basename(entry.filename));
  }

  async addFromBuffer(options: {
    buffer: Buffer;
    originalFilename: string;
    name?: string;
    mode?: 'pinned' | 'alert';
    layerId?: string | null;
  }): Promise<OverlayMediaEntry> {
    const inspected = await inspectOverlayMediaBuffer(options.buffer, options.originalFilename);
    const id = randomUUID().slice(0, 12);
    const safeStem =
      basename(options.originalFilename, extname(options.originalFilename))
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 48) || 'overlay';
    const filename = `${safeStem}-${id}${inspected.extension}`;
    const filePath = join(this.dir, filename);
    writeFileSync(filePath, options.buffer, { mode: 0o600 });

    const displayName =
      options.name?.trim() ||
      basename(options.originalFilename, extname(options.originalFilename)).slice(0, 80) ||
      'Overlay';

    const entry: OverlayMediaEntry = OverlayMediaEntrySchema.parse({
      id,
      name: displayName,
      filename,
      mime: inspected.mime,
      size: options.buffer.length,
      width: inspected.width,
      height: inspected.height,
      animated: inspected.animated,
      frame_count: inspected.frameCount,
      duration_ms: inspected.defaultDurationMs,
      mode: options.mode ?? 'alert',
      visible: false,
      position_x: 50,
      position_y: 50,
      render_width: Math.min(480, Math.max(160, Math.min(inspected.width, 320))),
      opacity: 1,
      loop_count: 0,
      fade_ms: 200,
      z_index: 10,
      soundboard_pad_id: null,
      layer_id: options.layerId?.trim() || null,
      created_at: new Date().toISOString(),
    });

    this.entries.push(entry);
    this.persist();
    return { ...entry };
  }

  update(id: string, patch: OverlayMediaPatch): OverlayMediaEntry | null {
    const idx = this.entries.findIndex((entry) => entry.id === id);
    if (idx < 0) return null;
    const current = this.entries[idx]!;
    const updated = OverlayMediaEntrySchema.parse({
      ...current,
      ...patch,
    });
    this.entries[idx] = updated;
    this.persist();
    return { ...updated };
  }

  delete(id: string): boolean {
    const idx = this.entries.findIndex((entry) => entry.id === id);
    if (idx < 0) return false;
    const [removed] = this.entries.splice(idx, 1);
    this.persist();
    if (removed) {
      try {
        const p = this.assetPath(removed);
        if (existsSync(p)) unlinkSync(p);
      } catch {
        // ignore unlink errors
      }
    }
    return true;
  }
}
