import type { FastifyInstance } from 'fastify';
import { AppError } from '../../utils/errors.js';
import {
  ProgramAutomationUpdateSchema,
  ProgramFillerConfigSchema,
  ProgramSlotCreateSchema,
  ProgramSlotUpdateSchema,
  detectConflicts,
  detectGaps,
} from '../../core/program/schema.js';
import type { ApiContext } from '../context.js';

export async function registerProgramRoutes(
  app: FastifyInstance,
  ctx: ApiContext,
): Promise<void> {
  const writeLimit = { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } };
  const requireProgram = () => {
    if (!ctx.program) {
      throw new AppError('program_unavailable', 'TV-Programm-Planer nicht verfügbar', 503);
    }
    return ctx.program;
  };

  app.get('/api/program', async () => {
    const program = requireProgram();
    const plan = program.store.getPlan();
    const state = program.engine.evaluate();
    return {
      plan,
      state,
      controller: program.controller?.getState() ?? null,
      conflicts: detectConflicts(plan.slots),
      gaps: detectGaps(plan.slots),
      epg: program.engine.epgVariables(),
    };
  });

  app.put('/api/program/automation', writeLimit, async (request) => {
    const program = requireProgram();
    const { auto_enabled } = ProgramAutomationUpdateSchema.parse(request.body);
    program.store.updateAutomation(auto_enabled);
    const controller = program.controller ? await program.controller.tick() : null;
    return {
      auto_enabled,
      controller,
    };
  });

  app.post('/api/program/slots', writeLimit, async (request, reply) => {
    const program = requireProgram();
    const body = ProgramSlotCreateSchema.parse(request.body);
    const slot = program.store.createSlot(body);
    return reply.code(201).send(slot);
  });

  app.put('/api/program/slots/:id', writeLimit, async (request) => {
    const program = requireProgram();
    const { id } = request.params as { id: string };
    const patch = ProgramSlotUpdateSchema.parse(request.body);
    return program.store.updateSlot(id, patch);
  });

  app.delete('/api/program/slots/:id', writeLimit, async (request, reply) => {
    const program = requireProgram();
    const { id } = request.params as { id: string };
    program.store.deleteSlot(id);
    return reply.code(204).send();
  });

  app.put('/api/program/filler', writeLimit, async (request) => {
    const program = requireProgram();
    const patch = ProgramFillerConfigSchema.partial().parse(request.body);
    return program.store.updateFiller(patch);
  });
}
