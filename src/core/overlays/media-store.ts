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
  OverlayMediaAssetSchema,
  type OverlayMediaAsset,
  type OverlayMediaPatch,
} from './media-types.js';
import { inspectOverlayMediaBuffer } from './media-decoder.js';

interface OverlayMediaIndex {
  version: 2;
  entries: OverlayMediaAsset[];
}

export interface LegacyMediaUpgradeItem {
  id: string;
  name: string;
  mode: 'pinned' | 'alert';
  visible: boolean;
  position_x: number;
  position_y: number;
  render_width: number;
  opacity: number;
  duration_ms: number;
  loop_count: number;
  fade_ms: number;
  soundboard_pad_id: string | null;
}

export class OverlayMediaStore {
  private readonly dir: string;
  private readonly indexPath: string;
  private readonly logger: Logger;
  private entries: OverlayMediaAsset[] = [];
  private legacyUpgrades: LegacyMediaUpgradeItem[] = [];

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
      const raw = JSON.parse(readFileSync(this.indexPath, 'utf8')) as {
        version?: number;
        entries?: unknown[];
      };
      const list = Array.isArray(raw.entries) ? raw.entries : [];
      const wasV1 = raw.version !== 2;
      const upgradedEntries: OverlayMediaAsset[] = [];
      this.legacyUpgrades = [];

      for (const item of list) {
        const parsed = OverlayMediaAssetSchema.safeParse(item);
        if (!parsed.success) continue;
        if (!existsSync(this.assetPath(parsed.data))) continue;
        upgradedEntries.push(parsed.data);

        if (wasV1 && item && typeof item === 'object') {
          const legacy = item as Record<string, unknown>;
          const mode = legacy.mode === 'pinned' ? 'pinned' : 'alert';
          this.legacyUpgrades.push({
            id: parsed.data.id,
            name: parsed.data.name,
            mode,
            visible: Boolean(legacy.visible),
            position_x: typeof legacy.position_x === 'number' ? legacy.position_x : 50,
            position_y: typeof legacy.position_y === 'number' ? legacy.position_y : 50,
            render_width: typeof legacy.render_width === 'number' ? legacy.render_width : 280,
            opacity: typeof legacy.opacity === 'number' ? legacy.opacity : 1,
            duration_ms: parsed.data.duration_ms,
            loop_count: typeof legacy.loop_count === 'number' ? legacy.loop_count : 0,
            fade_ms: typeof legacy.fade_ms === 'number' ? legacy.fade_ms : 200,
            soundboard_pad_id:
              typeof legacy.soundboard_pad_id === 'string' ? legacy.soundboard_pad_id : null,
          });
        }
      }
      this.entries = upgradedEntries;
      if (wasV1 && this.entries.length > 0) {
        this.persist();
      }
    } catch (error) {
      this.logger.warn({ error }, 'Overlay-Media-Index konnte nicht gelesen werden');
      this.entries = [];
    }
  }

  private persist(): void {
    mkdirSync(this.dir, { recursive: true });
    const tmp = `${this.indexPath}.tmp.${process.pid}`;
    const payload: OverlayMediaIndex = { version: 2, entries: this.entries };
    writeFileSync(tmp, JSON.stringify(payload, null, 2), { mode: 0o600 });
    renameSync(tmp, this.indexPath);
  }

  get directory(): string {
    return this.dir;
  }

  consumeLegacyUpgrades(): LegacyMediaUpgradeItem[] {
    const out = this.legacyUpgrades;
    this.legacyUpgrades = [];
    return out;
  }

  list(): OverlayMediaAsset[] {
    return this.entries.map((entry) => ({ ...entry }));
  }

  get(id: string): OverlayMediaAsset | undefined {
    const found = this.entries.find((entry) => entry.id === id);
    return found ? { ...found } : undefined;
  }

  assetPath(entry: Pick<OverlayMediaAsset, 'filename'>): string {
    return join(this.dir, basename(entry.filename));
  }

  async addFromBuffer(options: {
    buffer: Buffer;
    originalFilename: string;
    name?: string;
  }): Promise<OverlayMediaAsset> {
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

    const entry: OverlayMediaAsset = OverlayMediaAssetSchema.parse({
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
      created_at: new Date().toISOString(),
    });

    this.entries.push(entry);
    this.persist();
    return { ...entry };
  }

  update(id: string, patch: OverlayMediaPatch): OverlayMediaAsset | null {
    const idx = this.entries.findIndex((entry) => entry.id === id);
    if (idx < 0) return null;
    const current = this.entries[idx]!;
    const updated = OverlayMediaAssetSchema.parse({
      ...current,
      name: patch.name,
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
