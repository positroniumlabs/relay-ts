import type { FastifyInstance } from 'fastify';
import { NotFoundError } from '../../utils/errors.js';
import type { ApiContext } from '../context.js';

export async function registerOverlayAlertRoutes(
  app: FastifyInstance,
  ctx: ApiContext,
): Promise<void> {
  const writeLimit = { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } };

  app.get('/api/overlays/alerts', async () => ctx.supervisor.getOverlayAlertsState());

  app.post('/api/overlays/alerts', writeLimit, async (request, reply) => {
    const alert = ctx.supervisor.createOverlayAlert(request.body ?? {});
    return reply.code(201).send({
      alert,
      state: ctx.supervisor.getOverlayAlertsState(),
    });
  });

  app.patch('/api/overlays/alerts/:id', writeLimit, async (request) => {
    const { id } = request.params as { id: string };
    const alert = ctx.supervisor.updateOverlayAlert(id, request.body ?? {});
    return { alert, state: ctx.supervisor.getOverlayAlertsState() };
  });

  app.delete('/api/overlays/alerts/:id', writeLimit, async (request) => {
    const { id } = request.params as { id: string };
    const removed = ctx.supervisor.deleteOverlayAlert(id);
    if (!removed) throw new NotFoundError('Media-Alert nicht gefunden');
    return { ok: true, state: ctx.supervisor.getOverlayAlertsState() };
  });

  app.post('/api/overlays/alerts/:id/trigger', writeLimit, async (request) => {
    const { id } = request.params as { id: string };
    const trigger = await ctx.supervisor.triggerOverlayAlert(id);
    if (!trigger) throw new NotFoundError('Media-Alert oder zugehöriges Asset nicht gefunden');
    return { ok: true, trigger, state: ctx.supervisor.getOverlayAlertsState() };
  });

  app.post('/api/overlays/alerts/stop', writeLimit, async () => {
    ctx.supervisor.stopOverlayMediaTriggers();
    return { ok: true, state: ctx.supervisor.getOverlayAlertsState() };
  });
}
