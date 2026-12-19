import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  MultiViewLayoutSchema,
  MultiViewSlotAudioSchema,
  MultiViewSlotSourceSchema,
  PipCornerSchema,
} from '../../core/multiview/schema.js';
import type { MultiViewController } from '../../core/multiview/controller.js';
import {
  MultiViewError,
  type MultiSourceCoordinator,
} from '../../core/supervisor/multi-source-coordinator.js';
import type { StreamerConfig } from '../../core/config/schema.js';

const LayoutBodySchema = z.object({
  layout: MultiViewLayoutSchema,
  pipCorner: PipCornerSchema.optional(),
  chatSource: z.enum(['primary', 'all']).optional(),
});

const AssignSlotBodySchema = z.union([
  MultiViewSlotSourceSchema,
  z.object({
    streamerId: z.string().trim().min(1).max(128),
    label: z.string().trim().max(128).optional(),
  }),
]);

const SwapBodySchema = z.object({
  a: z.number().int().min(0).max(3),
  b: z.number().int().min(0).max(3),
});

export interface MultiViewRouteDeps {
  coordinator?: MultiSourceCoordinator;
  controller?: MultiViewController;
  resolveStreamer?: (id: string) => StreamerConfig | undefined;
}

export async function registerMultiViewRoutes(
  app: FastifyInstance,
  controllerOrDeps: MultiViewController | MultiViewRouteDeps,
): Promise<void> {
  const deps: MultiViewRouteDeps =
    'getState' in controllerOrDeps ? { controller: controllerOrDeps } : controllerOrDeps;
  const writeLimit = { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } };

  const handleError = (err: unknown, reply: { code: (s: number) => { send: (b: unknown) => unknown } }) => {
    if (err instanceof MultiViewError) {
      return reply.code(err.statusCode).send({ error: err.message });
    }
    if (err instanceof RangeError) {
      return reply.code(400).send({ error: err.message });
    }
    throw err;
  };

  const getTarget = () => {
    if (deps.coordinator) return deps.coordinator;
    if (deps.controller) return deps.controller;
    throw new Error('MultiView nicht initialisiert');
  };

  app.get('/api/multiview', async () => {
    const target = getTarget();
    return {
      ...target.getState(),
      rects: target.layoutRects(),
      variables: target.overlayVariables(),
    };
  });

  app.put('/api/multiview/layout', writeLimit, async (request, reply) => {
    try {
      const body = LayoutBodySchema.parse(request.body);
      const target = getTarget();
      if (deps.coordinator) {
        await deps.coordinator.setLayout(body.layout, body.pipCorner);
        if (body.chatSource) deps.coordinator.setChatSource(body.chatSource);
      } else {
        deps.controller!.setLayout(body.layout, body.pipCorner);
        if (body.chatSource) deps.controller!.setChatSource(body.chatSource);
      }
      return {
        ...target.getState(),
        rects: target.layoutRects(),
      };
    } catch (err) {
      return handleError(err, reply);
    }
  });

  app.post('/api/multiview/slots/:index', writeLimit, async (request, reply) => {
    try {
      const index = Number((request.params as { index: string }).index);
      const body = AssignSlotBodySchema.parse(request.body);
      if ('kind' in body && body.kind === 'file') {
        if (deps.coordinator) {
          return await deps.coordinator.assignFileSlot(index, body.file, {
            loop: body.loop,
            label: body.label,
          });
        }
        return deps.controller!.assignFileSlot(index, body.file, body.label, body.loop);
      }
      if (deps.coordinator) {
        const streamer = deps.resolveStreamer?.(body.streamerId);
        if (!streamer) {
          throw new MultiViewError(404, `Streamer "${body.streamerId}" nicht gefunden.`);
        }
        return await deps.coordinator.assignSlot(index, streamer, body.label);
      }
      return deps.controller!.assignSlot(index, body.streamerId, body.label);
    } catch (err) {
      return handleError(err, reply);
    }
  });

  app.delete('/api/multiview/slots/:index', writeLimit, async (request, reply) => {
    try {
      const index = Number((request.params as { index: string }).index);
      if (deps.coordinator) {
        return await deps.coordinator.clearSlot(index);
      }
      return deps.controller!.clearSlot(index);
    } catch (err) {
      return handleError(err, reply);
    }
  });

  app.put('/api/multiview/slots/:index/audio', writeLimit, async (request, reply) => {
    try {
      const index = Number((request.params as { index: string }).index);
      const patch = MultiViewSlotAudioSchema.partial().parse(request.body);
      if (deps.coordinator) {
        return deps.coordinator.updateSlotAudio(index, patch);
      }
      return deps.controller!.updateSlotAudio(index, patch);
    } catch (err) {
      return handleError(err, reply);
    }
  });

  app.post('/api/multiview/swap', writeLimit, async (request, reply) => {
    try {
      const body = SwapBodySchema.parse(request.body);
      if (deps.coordinator) {
        return deps.coordinator.swapSlots(body.a, body.b);
      }
      return deps.controller!.swapSlots(body.a, body.b);
    } catch (err) {
      return handleError(err, reply);
    }
  });
}
