import {
  OverlayLayerSchema,
  type OverlayLayer,
} from '../config/schema.js';
import { NotFoundError, ValidationError } from '../../utils/errors.js';

function slugifyLayerId(name: string): string {
  const clean = name
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return clean || 'layer';
}

export function nextAvailableLayerId(existing: OverlayLayer[], preferred = 'layer'): string {
  const taken = new Set(existing.map((l) => l.id));
  const base = slugifyLayerId(preferred);
  if (!taken.has(base)) return base;
  let counter = 2;
  while (taken.has(`${base}-${counter}`)) counter += 1;
  return `${base}-${counter}`;
}

export function createOverlayLayer(
  existing: OverlayLayer[],
  input: Record<string, unknown>,
): { layer: OverlayLayer; layers: OverlayLayer[] } {
  if (existing.length >= 40) {
    throw new ValidationError('Maximal 40 Overlay-Ebenen erlaubt');
  }
  const maxZ = existing.reduce((acc, item) => Math.max(acc, item.z_index), 0);
  const name = typeof input.name === 'string' && input.name.trim() ? input.name.trim() : 'Neue Ebene';
  const rawId =
    typeof input.id === 'string' && input.id.trim()
      ? input.id.trim()
      : nextAvailableLayerId(existing, name);
  if (existing.some((item) => item.id === rawId)) {
    throw new ValidationError(`Layer-ID „${rawId}“ existiert bereits`);
  }
  const layer = OverlayLayerSchema.parse({
    ...input,
    id: rawId,
    name,
    z_index: typeof input.z_index === 'number' ? input.z_index : maxZ + 10,
  });
  return {
    layer,
    layers: [...existing, layer],
  };
}

export function mergeOverlayLayerPatch(
  existing: OverlayLayer[],
  id: string,
  patch: Record<string, unknown>,
): { layer: OverlayLayer; layers: OverlayLayer[] } {
  const idx = existing.findIndex((item) => item.id === id);
  if (idx === -1) {
    throw new NotFoundError(`Overlay-Ebene „${id}“ nicht gefunden`);
  }
  const current = existing[idx]!;
  const nextStyle =
    patch.style && typeof patch.style === 'object'
      ? { ...current.style, ...(patch.style as Record<string, unknown>) }
      : current.style;
  const nextAnimation =
    patch.animation && typeof patch.animation === 'object'
      ? { ...current.animation, ...(patch.animation as Record<string, unknown>) }
      : current.animation;

  const updated = OverlayLayerSchema.parse({
    ...current,
    ...patch,
    id: current.id,
    style: nextStyle,
    animation: nextAnimation,
  });

  const layers = [...existing];
  layers[idx] = updated;
  return { layer: updated, layers };
}

export function deleteOverlayLayer(existing: OverlayLayer[], id: string): OverlayLayer[] {
  const next = existing.filter((item) => item.id !== id);
  if (next.length === existing.length) {
    throw new NotFoundError(`Overlay-Ebene „${id}“ nicht gefunden`);
  }
  return next;
}

export function reorderOverlayLayers(existing: OverlayLayer[], ids: string[]): OverlayLayer[] {
  const byId = new Map(existing.map((item) => [item.id, item]));
  const seen = new Set<string>();
  const ordered: OverlayLayer[] = [];

  for (const id of ids) {
    const item = byId.get(id);
    if (item && !seen.has(id)) {
      seen.add(id);
      ordered.push(item);
    }
  }
  for (const item of existing) {
    if (!seen.has(item.id)) ordered.push(item);
  }

  return ordered.map((item, idx) => ({
    ...item,
    z_index: (idx + 1) * 10,
  }));
}

export function importOverlayLayers(
  existing: OverlayLayer[],
  incoming: unknown[],
  mode: 'replace' | 'merge',
): OverlayLayer[] {
  const parsed = incoming.map((entry, idx) => {
    const raw = entry && typeof entry === 'object' ? (entry as Record<string, unknown>) : {};
    const fallbackId = nextAvailableLayerId(existing, `import-${idx + 1}`);
    return OverlayLayerSchema.parse({
      ...raw,
      id: typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : fallbackId,
    });
  });

  if (mode === 'replace') {
    if (parsed.length > 40) throw new ValidationError('Maximal 40 Overlay-Ebenen erlaubt');
    const seen = new Set<string>();
    return parsed.map((item) => {
      if (!seen.has(item.id)) {
        seen.add(item.id);
        return item;
      }
      const nextId = nextAvailableLayerId([...seen].map((id) => ({ ...item, id })), item.name);
      seen.add(nextId);
      return { ...item, id: nextId };
    });
  }

  const next = [...existing];
  for (const item of parsed) {
    const existingIdx = next.findIndex((entry) => entry.id === item.id);
    if (existingIdx >= 0) {
      next[existingIdx] = item;
    } else {
      next.push(item);
    }
  }
  if (next.length > 40) throw new ValidationError('Maximal 40 Overlay-Ebenen erlaubt');
  return next;
}
