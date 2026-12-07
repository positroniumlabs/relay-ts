import { createReadStream, existsSync } from 'node:fs';
import { basename } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { NotFoundError, ValidationError } from '../../utils/errors.js';
import {
  MAX_OVERLAY_MEDIA_BYTES,
  OverlayMediaModeSchema,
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

    const query = (request.query ?? {}) as { name?: string; mode?: string; layer_id?: string };
    const modeParsed = query.mode ? OverlayMediaModeSchema.safeParse(query.mode) : null;
    const entry = await ctx.supervisor.overlayMediaStore.addFromBuffer({
      buffer,
      originalFilename: basename(upload.filename || 'overlay.png'),
      name: query.name,
      mode: modeParsed?.success ? modeParsed.data : 'alert',
      layerId: typeof query.layer_id === 'string' && query.layer_id.trim() ? query.layer_id.trim().slice(0, 64) : null,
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
    const removed = ctx.supervisor.overlayMediaStore.delete(id);
    if (!removed) throw new NotFoundError('Overlay-Medium nicht gefunden');
    ctx.supervisor.invalidateOverlayMedia(id);
    return { ok: true, state: ctx.supervisor.getOverlayMediaState() };
  });

  app.post('/api/overlays/media/:id/show', writeLimit, async (request) => {
    const { id } = request.params as { id: string };
    const updated = ctx.supervisor.overlayMediaStore.update(id, { mode: 'pinned', visible: true });
    if (!updated) throw new NotFoundError('Overlay-Medium nicht gefunden');
    ctx.supervisor.invalidateOverlayMedia(id);
    return { entry: updated, state: ctx.supervisor.getOverlayMediaState() };
  });

  app.post('/api/overlays/media/:id/hide', writeLimit, async (request) => {
    const { id } = request.params as { id: string };
    const updated = ctx.supervisor.overlayMediaStore.update(id, { visible: false });
    if (!updated) throw new NotFoundError('Overlay-Medium nicht gefunden');
    ctx.supervisor.invalidateOverlayMedia(id);
    return { entry: updated, state: ctx.supervisor.getOverlayMediaState() };
  });

  app.post('/api/overlays/media/:id/trigger', writeLimit, async (request) => {
    const { id } = request.params as { id: string };
    const trigger = await ctx.supervisor.triggerOverlayMedia(id);
    if (!trigger) throw new NotFoundError('Overlay-Medium nicht gefunden');
    return { ok: true, trigger, state: ctx.supervisor.getOverlayMediaState() };
  });

  app.post('/api/overlays/media/stop', writeLimit, async () => {
    ctx.supervisor.stopOverlayMediaTriggers();
    for (const entry of ctx.supervisor.overlayMediaStore.list()) {
      if (entry.mode === 'pinned' && entry.visible) {
        ctx.supervisor.overlayMediaStore.update(entry.id, { visible: false });
      }
    }
    ctx.supervisor.invalidateOverlayMedia();
    return { ok: true, state: ctx.supervisor.getOverlayMediaState() };
  });
}
