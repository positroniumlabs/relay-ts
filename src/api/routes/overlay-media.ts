import { createReadStream, existsSync } from 'node:fs';
import { basename } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { ConflictError, NotFoundError, ValidationError } from '../../utils/errors.js';
import {
  MAX_OVERLAY_MEDIA_BYTES,
  OverlayMediaPatchSchema,
} from '../../core/overlays/media-types.js';
import type { ApiContext } from '../context.js';

export async function registerOverlayMediaRoutes(
  app: FastifyInstance,
  ctx: ApiContext,
): Promise<void> {
  const writeLimit = { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } };

  app.get('/api/overlays/media', async () => ctx.supervisor.getOverlayMediaState());

  app.post('/api/overlays/media', writeLimit, async (request, reply) => {
    let upload;
    try {
      upload = await request.file();
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === 'FST_REQ_FILE_TOO_LARGE') {
        return reply.code(413).send({
          error: { code: 'file_too_large', message: 'Datei ist größer als 20 MB' },
        });
      }
      throw error;
    }
    if (!upload) {
      throw new ValidationError('Keine Datei übermittelt');
    }
    const buffer = await upload.toBuffer().catch((error) => {
      const code = (error as { code?: string }).code;
      if (code === 'FST_REQ_FILE_TOO_LARGE') return null;
      throw error;
    });
    if (!buffer) {
      return reply.code(413).send({
        error: { code: 'file_too_large', message: 'Datei ist größer als 20 MB' },
      });
    }
    if (buffer.length === 0) {
      throw new ValidationError('Datei ist leer');
    }
    if (buffer.length > MAX_OVERLAY_MEDIA_BYTES) {
      return reply.code(413).send({
        error: { code: 'file_too_large', message: 'Datei ist größer als 20 MB' },
      });
    }

    const query = (request.query ?? {}) as { name?: string };
    const entry = await ctx.supervisor.overlayMediaStore.addFromBuffer({
      buffer,
      originalFilename: basename(upload.filename || 'overlay.png'),
      name: query.name,
    });
    ctx.supervisor.invalidateOverlayMedia(entry.id);
    return reply.code(201).send({
      entry,
      state: ctx.supervisor.getOverlayMediaState(),
    });
  });

  app.get('/api/overlays/media/:id/file', async (request, reply) => {
    const { id } = request.params as { id: string };
    const entry = ctx.supervisor.overlayMediaStore.get(id);
    if (!entry) throw new NotFoundError('Overlay-Medium nicht gefunden');
    const filePath = ctx.supervisor.overlayMediaStore.assetPath(entry);
    if (!existsSync(filePath)) throw new NotFoundError('Overlay-Datei fehlt');
    reply.header('Content-Type', entry.mime);
    reply.header('Cache-Control', 'public, max-age=3600');
    return reply.send(createReadStream(filePath));
  });

  app.patch('/api/overlays/media/:id', writeLimit, async (request) => {
    const { id } = request.params as { id: string };
    const parsed = OverlayMediaPatchSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      throw new ValidationError(parsed.error.issues[0]?.message ?? 'Ungültige Parameter');
    }
    const updated = ctx.supervisor.overlayMediaStore.update(id, parsed.data);
    if (!updated) throw new NotFoundError('Overlay-Medium nicht gefunden');
    ctx.supervisor.invalidateOverlayMedia(id);
    return { entry: updated, state: ctx.supervisor.getOverlayMediaState() };
  });

  app.delete('/api/overlays/media/:id', writeLimit, async (request) => {
    const { id } = request.params as { id: string };
    const query = (request.query ?? {}) as { force?: string };
    const force = query.force === 'true' || query.force === '1';
    const state = ctx.supervisor.getOverlayMediaState();
    const usage = state.usage?.[id];
    const totalRefs = (usage?.layers ?? 0) + (usage?.scenes ?? 0) + (usage?.alerts ?? 0);
    if (totalRefs > 0 && !force) {
      throw new ConflictError(
        `Asset wird noch verwendet (${usage?.layers ?? 0} Ebene(n), ${usage?.scenes ?? 0} Szene(n), ${usage?.alerts ?? 0} Alert(s)). Mit ?force=true trotzdem löschen.`,
      );
    }
    const removed = ctx.supervisor.deleteOverlayMediaAsset(id);
    if (!removed) throw new NotFoundError('Overlay-Medium nicht gefunden');
    return { ok: true, state: ctx.supervisor.getOverlayMediaState() };
  });
}
