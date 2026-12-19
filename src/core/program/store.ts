import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { NotFoundError } from '../../utils/errors.js';
import {
  ProgramFillerConfigSchema,
  ProgramPlanSchema,
  ProgramSlotSchema,
  type ProgramFillerConfig,
  type ProgramPlan,
  type ProgramSlot,
  type ProgramSlotCreate,
  type ProgramSlotUpdate,
} from './schema.js';

/**
 * Atomic JSON store for the TV Program Plan (`data/program-plan.json`, mode 0600).
 */
export class ProgramPlanStore {
  private plan: ProgramPlan;

  constructor(private readonly filePath: string) {
    this.plan = this.load();
  }

  private load(): ProgramPlan {
    if (!existsSync(this.filePath)) {
      return ProgramPlanSchema.parse({});
    }
    try {
      const raw = JSON.parse(readFileSync(this.filePath, 'utf8')) as unknown;
      return ProgramPlanSchema.parse(raw);
    } catch {
      return ProgramPlanSchema.parse({});
    }
  }

  private persist(): void {
    this.plan.updated_at = new Date().toISOString();
    mkdirSync(dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(this.plan, null, 2)}\n`, { mode: 0o600 });
    renameSync(tmp, this.filePath);
  }

  getPlan(): ProgramPlan {
    return structuredClone(this.plan);
  }

  listSlots(): ProgramSlot[] {
    return structuredClone(this.plan.slots);
  }

  createSlot(input: ProgramSlotCreate): ProgramSlot {
    const slot = ProgramSlotSchema.parse({ ...input, id: randomUUID() });
    this.plan.slots.push(slot);
    this.persist();
    return structuredClone(slot);
  }

  updateSlot(id: string, patch: ProgramSlotUpdate): ProgramSlot {
    const idx = this.plan.slots.findIndex((s) => s.id === id);
    if (idx < 0) throw new NotFoundError('Programm-Slot nicht gefunden');
    const updated = ProgramSlotSchema.parse({ ...this.plan.slots[idx], ...patch, id });
    this.plan.slots[idx] = updated;
    this.persist();
    return structuredClone(updated);
  }

  deleteSlot(id: string): void {
    const idx = this.plan.slots.findIndex((s) => s.id === id);
    if (idx < 0) throw new NotFoundError('Programm-Slot nicht gefunden');
    this.plan.slots.splice(idx, 1);
    this.persist();
  }

  updateFiller(patch: Partial<ProgramFillerConfig>): ProgramFillerConfig {
    this.plan.filler = ProgramFillerConfigSchema.parse({ ...this.plan.filler, ...patch });
    this.persist();
    return structuredClone(this.plan.filler);
  }

  updateAutomation(autoEnabled: boolean): boolean {
    this.plan.auto_enabled = autoEnabled;
    this.persist();
    return this.plan.auto_enabled;
  }
}
