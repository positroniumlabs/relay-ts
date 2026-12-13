import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import type { ApiContext } from '../context.js';
import { isValidTimeZone } from '../../core/scheduler/scheduler.js';

const StartCountdownBody = z.object({
  mode: z.enum(['relative', 'datetime']),
  duration_seconds: z.number().int().min(10).max(30 * 86_400).optional(),
  target_at: z.string().trim().max(64).optional(),
  timezone: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .refine(isValidTimeZone, 'Ungültige Zeitzone')
    .optional(),
  label: z.string().trim().max(80).optional(),
  complete_youtube_broadcast: z.boolean().optional(),
  disable_autolive: z.boolean().optional(),
});

const AdjustCountdownBody = z.object({
  delta_seconds: z.number().int().min(-30 * 86_400).max(30 * 86_400),
});

export async function registerCountdownRoutes(app: FastifyInstance, ctx: ApiContext): Promise<void> {
  const writeLimit = { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } };

  app.get('/api/countdown', async () => {
    return ctx.supervisor.countdownSnapshot?.() ?? {
      active: false,
      mode: 'relative',
      label: 'Stream endet in',
      target_at: null,
      remaining_seconds: null,
      total_seconds: null,
      timezone: 'Europe/Berlin',
      complete_youtube_broadcast: true,
      disable_autolive: true,
    };
  });

  app.post('/api/countdown/start', writeLimit, async (request) => {
    const body = StartCountdownBody.parse(request.body ?? {});
    const countdown = ctx.supervisor.startCountdown(body);
    return { ok: true, countdown, status: ctx.supervisor.buildStatus() };
  });

  app.post('/api/countdown/adjust', writeLimit, async (request) => {
    const body = AdjustCountdownBody.parse(request.body ?? {});
    const countdown = ctx.supervisor.adjustCountdown(body.delta_seconds);
    return { ok: true, countdown, status: ctx.supervisor.buildStatus() };
  });

  app.post('/api/countdown/cancel', writeLimit, async () => {
    const countdown = ctx.supervisor.cancelCountdown();
    return { ok: true, countdown, status: ctx.supervisor.buildStatus() };
  });

  app.post('/api/countdown/trigger', writeLimit, async () => {
    const countdown = await ctx.supervisor.triggerCountdownNow();
    return { ok: true, countdown, status: ctx.supervisor.buildStatus() };
  });
}
