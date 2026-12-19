import type { FastifyInstance } from 'fastify';
import {
  ProgramFillerConfigSchema,
  ProgramSlotCreateSchema,
  ProgramSlotUpdateSchema,
  detectConflicts,
  detectGaps,
} from '../../core/program/schema.js';
import type { ProgramEngine } from '../../core/program/engine.js';
import type { ProgramPlanStore } from '../../core/program/store.js';

export interface ProgramRouteContext {
  store: ProgramPlanStore;
  engine: ProgramEngine;
}

export async function registerProgramRoutes(
  app: FastifyInstance,
  ctx: ProgramRouteContext,
): Promise<void> {
  const writeLimit = { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } };

  app.get('/api/program', async () => {
    const plan = ctx.store.getPlan();
    const state = ctx.engine.evaluate();
    return {
      plan,
      state,
      conflicts: detectConflicts(plan.slots),
      gaps: detectGaps(plan.slots),
      epg: ctx.engine.epgVariables(),
    };
  });

  app.post('/api/program/slots', writeLimit, async (request, reply) => {
    const body = ProgramSlotCreateSchema.parse(request.body);
    const slot = ctx.store.createSlot(body);
    return reply.code(201).send(slot);
  });

  app.put('/api/program/slots/:id', writeLimit, async (request) => {
    const { id } = request.params as { id: string };
    const patch = ProgramSlotUpdateSchema.parse(request.body);
    return ctx.store.updateSlot(id, patch);
  });

  app.delete('/api/program/slots/:id', writeLimit, async (request, reply) => {
    const { id } = request.params as { id: string };
    ctx.store.deleteSlot(id);
    return reply.code(204).send();
  });

  app.put('/api/program/filler', writeLimit, async (request) => {
    const patch = ProgramFillerConfigSchema.partial().parse(request.body);
    return ctx.store.updateFiller(patch);
  });
}
