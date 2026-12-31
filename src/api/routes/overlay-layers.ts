import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { formatZodError } from '../../core/config/schema.js';
import { ValidationError } from '../../utils/errors.js';
import type { ApiContext } from '../context.js';

const ReorderLayersBody = z.object({
  ids: z.array(z.string().min(1)).max(40),
});

const ImportLayersBody = z.object({
  mode: z.enum(['replace', 'merge']).default('merge'),
  layers: z.array(z.unknown()).max(40),
});

const SilvesterBurstBody = z
  .object({
    kind: z.enum(['firework', 'mega_salvo', 'champagne', 'confetti']).default('firework'),
    label: z.string().trim().max(48).optional(),
    color: z.string().trim().max(32).optional(),
    count: z.number().int().min(1).max(10).optional(),
  })
  .optional();

export async function registerOverlayLayerRoutes(
  app: FastifyInstance,
  ctx: ApiContext,
): Promise<void> {
  const writeLimit = { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } };

  app.get('/api/overlays/layers', async () => ({
    layers: ctx.supervisor.getOverlayLayers(),
    stats: ctx.supervisor.getOverlayLayerStats(),
  }));

  app.post('/api/overlays/layers', writeLimit, async (request, reply) => {
    const body = request.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new ValidationError('Ebenen-Daten müssen ein Objekt sein');
    }
    const result = await ctx.supervisor.createOverlayLayerEntry(body as Record<string, unknown>);
    return reply.code(201).send(result);
  });

  app.patch('/api/overlays/layers/:id', writeLimit, async (request) => {
    const { id } = request.params as { id: string };
    const body = request.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new ValidationError('Patch-Daten müssen ein Objekt sein');
    }
    return ctx.supervisor.patchOverlayLayer(id, body as Record<string, unknown>);
  });

  app.delete('/api/overlays/layers/:id', writeLimit, async (request) => {
    const { id } = request.params as { id: string };
    const layers = await ctx.supervisor.removeOverlayLayer(id);
    return { ok: true, layers };
  });

  app.post('/api/overlays/layers/reorder', writeLimit, async (request) => {
    const parsed = ReorderLayersBody.safeParse(request.body);
    if (!parsed.success) {
      throw new ValidationError(
        `Ungültige Reihenfolge: ${formatZodError(parsed.error)}`,
        parsed.error.issues,
      );
    }
    const layers = await ctx.supervisor.reorderOverlayLayersById(parsed.data.ids);
    return { layers };
  });

  app.post('/api/overlays/layers/import', writeLimit, async (request) => {
    const parsed = ImportLayersBody.safeParse(request.body);
    if (!parsed.success) {
      throw new ValidationError(
        `Ungültiges Ebenen-Paket: ${formatZodError(parsed.error)}`,
        parsed.error.issues,
      );
    }
    const layers = await ctx.supervisor.importOverlayLayerPack(
      parsed.data.layers,
      parsed.data.mode,
    );
    return { layers };
  });

  app.post('/api/overlays/silvester/burst', writeLimit, async (request) => {
    const parsed = SilvesterBurstBody.safeParse(request.body);
    if (!parsed.success) {
      throw new ValidationError(
        `Ungültige Silvester-Effekt-Parameter: ${formatZodError(parsed.error)}`,
        parsed.error.issues,
      );
    }
    const burst = {
      id: `manual-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      kind: parsed.data?.kind ?? 'firework',
      label: parsed.data?.label,
      color: parsed.data?.color,
      count: parsed.data?.count,
      triggeredAtMs: Date.now(),
    } as const;
    ctx.supervisor.triggerSilvesterBurst(burst);
    return { ok: true, burst };
  });
}
