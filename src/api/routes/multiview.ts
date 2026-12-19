import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  MultiViewLayoutSchema,
  MultiViewSlotAudioSchema,
  PipCornerSchema,
} from '../../core/multiview/schema.js';
import type { MultiViewController } from '../../core/multiview/controller.js';

const LayoutBodySchema = z.object({
  layout: MultiViewLayoutSchema,
  pipCorner: PipCornerSchema.optional(),
  chatSource: z.enum(['primary', 'all']).optional(),
});

const AssignSlotBodySchema = z.object({
  streamerId: z.string().trim().min(1).max(128),
  label: z.string().trim().max(128).optional(),
});

const SwapBodySchema = z.object({
  a: z.number().int().min(0).max(3),
  b: z.number().int().min(0).max(3),
});

export async function registerMultiViewRoutes(
  app: FastifyInstance,
  controller: MultiViewController,
): Promise<void> {
  const writeLimit = { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } };

  app.get('/api/multiview', async () => ({
    ...controller.getState(),
    rects: controller.layoutRects(),
    variables: controller.overlayVariables(),
  }));

  app.put('/api/multiview/layout', writeLimit, async (request) => {
    const body = LayoutBodySchema.parse(request.body);
    controller.setLayout(body.layout, body.pipCorner);
    if (body.chatSource) controller.setChatSource(body.chatSource);
    return {
      ...controller.getState(),
      rects: controller.layoutRects(),
    };
  });

  app.post('/api/multiview/slots/:index', writeLimit, async (request) => {
    const index = Number((request.params as { index: string }).index);
    const body = AssignSlotBodySchema.parse(request.body);
    return controller.assignSlot(index, body.streamerId, body.label);
  });

  app.delete('/api/multiview/slots/:index', writeLimit, async (request) => {
    const index = Number((request.params as { index: string }).index);
    return controller.clearSlot(index);
  });

  app.put('/api/multiview/slots/:index/audio', writeLimit, async (request) => {
    const index = Number((request.params as { index: string }).index);
    const patch = MultiViewSlotAudioSchema.partial().parse(request.body);
    return controller.updateSlotAudio(index, patch);
  });

  app.post('/api/multiview/swap', writeLimit, async (request) => {
    const body = SwapBodySchema.parse(request.body);
    return controller.swapSlots(body.a, body.b);
  });
}
