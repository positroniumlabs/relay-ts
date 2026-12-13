import { randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, renameSync, statSync, unlinkSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { join } from 'node:path';
import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import type { ApiContext } from '../context.js';
import { ensureDir } from '../../utils/fs.js';
import { NotFoundError, ValidationError } from '../../utils/errors.js';
import {
  cleanupMediaThumbnails,
  ensureMediaThumbnail,
  listMediaFilesWithMeta,
  mediaDirectory,
  mediaFilePath,
  probeMediaFile,
  safeMediaNameFromOriginal,
  type MediaProbe,
} from '../../core/media/media-files.js';
import { filesystemUsage } from '../../core/diagnostics.js';

const DEFAULT_MAX_MEDIA_GB = 10;
const parsedMaxGb = Number(process.env.MEDIA_MAX_GB);
const MAX_MEDIA_GB = Number.isFinite(parsedMaxGb) && parsedMaxGb >= 1 ? parsedMaxGb : DEFAULT_MAX_MEDIA_GB;
const MAX_MEDIA_BYTES = MAX_MEDIA_GB * 1024 * 1024 * 1024;
const CHUNK_SIZE_BYTES = 16 * 1024 * 1024;
const MAX_CHUNK_BYTES = 32 * 1024 * 1024;
const MAX_CHATLOG_BYTES = 25 * 1024 * 1024;
const STREAM_HIGH_WATER_MARK = 4 * 1024 * 1024;
const UPLOAD_SESSION_TTL_MS = 60 * 60 * 1000;

const initUploadSchema = z.object({
  filename: z.string().trim().min(1).max(255),
  size: z.number().int().positive(),
});

const chatlogOptionsSchema = z.object({
  enabled: z.boolean().optional(),
  anchor_mode: z.enum(['first_message', 'custom']).optional(),
  anchor_time: z.string().trim().max(64).optional(),
  time_offset_seconds: z.number().finite().min(-86400).max(86400).optional(),
});

function parseRawChatlogPayloadText(rawText: string): unknown {
  const trimmed = rawText.trim().replace(/^\uFEFF/, '');
  if (!trimmed) throw new ValidationError('Chatlog-Datei ist leer');
  try {
    return JSON.parse(trimmed);
  } catch {
    const lines = trimmed
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    if (lines.length === 0) throw new ValidationError('Chatlog-Datei ist leer');
    try {
      return lines.map((line) => JSON.parse(line));
    } catch {
      throw new ValidationError('Ungültige Chatlog-JSON-Datei');
    }
  }
}

interface UploadSession {
  id: string;
  filename: string;
  size: number;
  tempPath: string;
  lastActivity: number;
}

function fileTooLargeMessage(): string {
  return `Datei ist größer als ${MAX_MEDIA_GB} GB`;
}

async function finalizeUploadedMedia(
  ctx: ApiContext,
  filename: string,
  filePath: string,
): Promise<{
  filename: string;
  size: number;
  modified_at: string;
  is_h264: boolean;
  codec: string | null;
  width: number | null;
  height: number | null;
  duration: number | null;
}> {
  const stat = statSync(filePath);
  let probe: MediaProbe = { isH264: false, codec: null, width: null, height: null, duration: null };
  try {
    probe = await probeMediaFile(ctx.config.media.ffmpegBin, filePath);
  } catch {
    /* probe is best-effort; playback re-probes as needed */
  }
  cleanupMediaThumbnails(ctx.config.paths.dataDir, filename);

  ctx.logger.info(
    { filename, size: stat.size, isH264: probe.isH264, height: probe.height },
    'Video hochgeladen',
  );
  return {
    filename,
    size: stat.size,
    modified_at: new Date(stat.mtimeMs).toISOString(),
    is_h264: probe.isH264,
    codec: probe.codec,
    width: probe.width,
    height: probe.height,
    duration: probe.duration,
  };
}

function contentType(filename: string): string {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.webm')) return 'video/webm';
  if (lower.endsWith('.mov')) return 'video/quicktime';
  if (lower.endsWith('.mkv')) return 'video/x-matroska';
  if (lower.endsWith('.m4v')) return 'video/x-m4v';
  return 'video/mp4';
}

export async function registerMediaRoutes(app: FastifyInstance, ctx: ApiContext): Promise<void> {
  const dir = mediaDirectory(ctx.config.paths.dataDir);
  ensureDir(dir);
  const writeLimit = { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } };
  const chunkLimit = { config: { rateLimit: { max: 2000, timeWindow: '1 minute' } } };
  const uploadSessions = new Map<string, UploadSession>();

  const removeSession = (session: UploadSession): void => {
    uploadSessions.delete(session.id);
    if (existsSync(session.tempPath)) {
      try {
        unlinkSync(session.tempPath);
      } catch {
        /* ignore cleanup errors */
      }
    }
  };

  const cleanupTimer = setInterval(() => {
    const cutoff = Date.now() - UPLOAD_SESSION_TTL_MS;
    for (const session of uploadSessions.values()) {
      if (session.lastActivity < cutoff) removeSession(session);
    }
  }, 5 * 60 * 1000);
  cleanupTimer.unref();

  app.addHook('onClose', async () => {
    clearInterval(cleanupTimer);
    for (const session of [...uploadSessions.values()]) {
      removeSession(session);
    }
  });

  app.get('/api/media', async () => {
    const files = await listMediaFilesWithMeta(ctx.config.paths.dataDir, ctx.config.media.ffmpegBin);
    const chatlogs = ctx.supervisor.listMediaChatlogs?.() ?? {};
    const enriched = files.map((file) => {
      const chatlog = chatlogs[file.filename];
      return chatlog ? { ...file, chatlog } : file;
    });
    const totalBytes = enriched.reduce((sum, file) => sum + file.size, 0);
    return {
      files: enriched,
      storage: {
        total_bytes: totalBytes,
        file_count: enriched.length,
        max_upload_bytes: MAX_MEDIA_BYTES,
        filesystem: filesystemUsage(dir),
      },
    };
  });

  app.post('/api/media', writeLimit, async (request, reply) => {
    request.raw.setTimeout?.(0);
    let upload;
    try {
      upload = await request.file({ limits: { fileSize: MAX_MEDIA_BYTES } });
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === 'FST_REQ_FILE_TOO_LARGE') {
        return reply.code(413).send({
          error: { code: 'file_too_large', message: fileTooLargeMessage() },
        });
      }
      throw error;
    }
    if (!upload) {
      return reply.code(400).send({
        error: { code: 'validation_failed', message: 'Keine Datei übermittelt' },
      });
    }

    const filename = safeMediaNameFromOriginal(upload.filename);
    if (!filename) {
      // Drain the stream so the connection can be reused/closed cleanly.
      upload.file.resume();
      return reply.code(400).send({
        error: {
          code: 'validation_failed',
          message: 'Ungültiges Dateiformat. Erlaubt: .mp4 .webm .mov .mkv .m4v',
        },
      });
    }

    const filePath = join(dir, filename);
    try {
      await pipeline(
        upload.file,
        createWriteStream(filePath, {
          mode: 0o600,
          flags: 'w',
          highWaterMark: STREAM_HIGH_WATER_MARK,
        }),
      );
    } catch (error) {
      upload.file.destroy();
      if (existsSync(filePath)) unlinkSync(filePath);
      throw error;
    }
    if (upload.file.truncated) {
      if (existsSync(filePath)) unlinkSync(filePath);
      return reply.code(413).send({
        error: { code: 'file_too_large', message: fileTooLargeMessage() },
      });
    }

    const file = await finalizeUploadedMedia(ctx, filename, filePath);
    return reply.code(201).send({ file });
  });

  app.post('/api/media/upload/init', writeLimit, async (request, reply) => {
    const parsed = initUploadSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: { code: 'validation_failed', message: 'Ungültige Upload-Parameter' },
      });
    }
    const { size } = parsed.data;
    if (size > MAX_MEDIA_BYTES) {
      return reply.code(413).send({
        error: { code: 'file_too_large', message: fileTooLargeMessage() },
      });
    }
    const filename = safeMediaNameFromOriginal(parsed.data.filename);
    if (!filename) {
      return reply.code(400).send({
        error: {
          code: 'validation_failed',
          message: 'Ungültiges Dateiformat. Erlaubt: .mp4 .webm .mov .mkv .m4v',
        },
      });
    }
    const fsUsage = filesystemUsage(dir);
    if (fsUsage && fsUsage.available_bytes < size) {
      return reply.code(400).send({
        error: {
          code: 'insufficient_storage',
          message: 'Nicht genügend freier Speicherplatz für diese Datei',
        },
      });
    }

    const id = randomUUID();
    const tempPath = join(dir, `.upload-${id}-${filename}`);
    const fh = await open(tempPath, 'w', 0o600);
    try {
      await fh.truncate(size);
    } finally {
      await fh.close();
    }

    uploadSessions.set(id, {
      id,
      filename,
      size,
      tempPath,
      lastActivity: Date.now(),
    });

    return reply.code(201).send({
      upload_id: id,
      filename,
      chunk_size: CHUNK_SIZE_BYTES,
      max_bytes: MAX_MEDIA_BYTES,
    });
  });

  await app.register(async (subapp) => {
    subapp.addContentTypeParser('application/octet-stream', (_req, payload, done) => {
      done(null, payload);
    });

    subapp.put(
      '/api/media/upload/:id/chunk',
      { bodyLimit: MAX_CHUNK_BYTES, ...chunkLimit },
      async (request, reply) => {
        const { id } = request.params as { id: string };
        const session = uploadSessions.get(id);
        if (!session) throw new NotFoundError('Upload-Session nicht gefunden oder abgelaufen');

        const rawOffset = Number((request.query as { offset?: string }).offset);
        if (!Number.isInteger(rawOffset) || rawOffset < 0 || rawOffset >= session.size) {
          throw new ValidationError('Ungültiger Chunk-Offset');
        }

        const contentLengthHeader = request.headers['content-length'];
        if (contentLengthHeader !== undefined) {
          const contentLength = Number(contentLengthHeader);
          if (
            !Number.isFinite(contentLength) ||
            contentLength < 0 ||
            contentLength > MAX_CHUNK_BYTES ||
            rawOffset + contentLength > session.size
          ) {
            throw new ValidationError('Chunk überschreitet Dateigröße oder Chunk-Limit');
          }
        }

        const stream = request.body as NodeJS.ReadableStream | undefined;
        if (!stream || typeof stream.pipe !== 'function') {
          throw new ValidationError('Erwartet application/octet-stream Chunk-Body');
        }

        session.lastActivity = Date.now();
        const ws = createWriteStream(session.tempPath, {
          flags: 'r+',
          start: rawOffset,
          highWaterMark: STREAM_HIGH_WATER_MARK,
        });
        await pipeline(stream, ws);
        if (rawOffset + ws.bytesWritten > session.size) {
          throw new ValidationError('Chunk überschreitet die vereinbarte Dateigröße');
        }
        session.lastActivity = Date.now();

        return reply.send({ ok: true, offset: rawOffset, bytes: ws.bytesWritten });
      },
    );
  });

  app.post('/api/media/upload/:id/complete', writeLimit, async (request, reply) => {
    const { id } = request.params as { id: string };
    const session = uploadSessions.get(id);
    if (!session) throw new NotFoundError('Upload-Session nicht gefunden oder abgelaufen');
    uploadSessions.delete(id);

    if (!existsSync(session.tempPath)) {
      throw new NotFoundError('Temporäre Upload-Datei fehlt');
    }

    const finalPath = join(dir, session.filename);
    try {
      renameSync(session.tempPath, finalPath);
    } catch (error) {
      if (existsSync(session.tempPath)) unlinkSync(session.tempPath);
      throw error;
    }

    const file = await finalizeUploadedMedia(ctx, session.filename, finalPath);
    return reply.code(201).send({ file });
  });

  app.delete('/api/media/upload/:id', writeLimit, async (request) => {
    const { id } = request.params as { id: string };
    const session = uploadSessions.get(id);
    if (session) {
      removeSession(session);
    }
    return { ok: true };
  });

  app.get('/api/media/:filename/thumbnail', async (request, reply) => {
    const { filename } = request.params as { filename: string };
    const path = mediaFilePath(ctx.config.paths.dataDir, filename);
    if (!path) throw new ValidationError('Ungültiger Dateiname');
    if (!existsSync(path)) throw new NotFoundError('Videodatei nicht gefunden');
    const thumb = await ensureMediaThumbnail(
      ctx.config.paths.dataDir,
      ctx.config.media.ffmpegBin,
      filename,
    );
    if (!thumb || !existsSync(thumb)) {
      throw new NotFoundError('Vorschaubild konnte nicht erzeugt werden');
    }
    const stat = statSync(thumb);
    reply.header('cache-control', 'private, max-age=86400');
    reply.header('content-length', String(stat.size));
    reply.type('image/jpeg');
    return reply.send(createReadStream(thumb));
  });

  app.get('/api/media/:filename', async (request, reply) => {
    const { filename } = request.params as { filename: string };
    const path = mediaFilePath(ctx.config.paths.dataDir, filename);
    if (!path) throw new ValidationError('Ungültiger Dateiname');
    if (!existsSync(path)) throw new NotFoundError('Videodatei nicht gefunden');
    const stat = statSync(path);
    reply.header('cache-control', 'no-store');
    reply.header('content-length', String(stat.size));
    reply.type(contentType(filename));
    return reply.send(createReadStream(path));
  });

  app.get('/api/media/:filename/chatlog', async (request) => {
    const { filename } = request.params as { filename: string };
    const path = mediaFilePath(ctx.config.paths.dataDir, filename);
    if (!path) throw new ValidationError('Ungültiger Dateiname');
    if (!existsSync(path)) throw new NotFoundError('Videodatei nicht gefunden');
    return ctx.supervisor.getMediaChatlog(filename);
  });

  app.post('/api/media/:filename/chatlog/import', writeLimit, async (request, reply) => {
    const { filename } = request.params as { filename: string };
    const path = mediaFilePath(ctx.config.paths.dataDir, filename);
    if (!path) throw new ValidationError('Ungültiger Dateiname');
    if (!existsSync(path)) throw new NotFoundError('Videodatei nicht gefunden');

    let rawPayload: unknown;
    let rawOptions: Record<string, unknown> = {};

    if (request.isMultipart?.()) {
      let fileBuffer: Buffer | null = null;
      const fields: Record<string, string> = {};
      try {
        for await (const part of request.parts({ limits: { fileSize: MAX_CHATLOG_BYTES } })) {
          if (part.type === 'file') {
            const buf = await part.toBuffer();
            if (!fileBuffer) fileBuffer = buf;
          } else if (typeof part.fieldname === 'string') {
            fields[part.fieldname] =
              typeof part.value === 'string' ? part.value : String(part.value ?? '');
          }
        }
      } catch (error) {
        const code = (error as { code?: string }).code;
        if (code === 'FST_REQ_FILE_TOO_LARGE') {
          return reply.code(413).send({
            error: {
              code: 'file_too_large',
              message: 'Chatlog-Datei ist zu groß (max. 25 MB)',
            },
          });
        }
        throw error;
      }
      if (!fileBuffer) throw new ValidationError('Keine Chatlog-Datei hochgeladen');
      rawPayload = parseRawChatlogPayloadText(fileBuffer.toString('utf8'));
      const offsetRaw = fields.time_offset_seconds?.trim();
      const parsedOffset = offsetRaw ? Number(offsetRaw) : undefined;
      rawOptions = {
        ...(fields.enabled !== undefined
          ? { enabled: fields.enabled === 'true' || fields.enabled === '1' }
          : {}),
        ...(fields.anchor_mode ? { anchor_mode: fields.anchor_mode } : {}),
        ...(fields.anchor_time ? { anchor_time: fields.anchor_time } : {}),
        ...(parsedOffset !== undefined && Number.isFinite(parsedOffset)
          ? { time_offset_seconds: parsedOffset }
          : {}),
      };
    } else {
      const body = request.body as Record<string, unknown> | unknown[] | undefined;
      if (!body || typeof body !== 'object') {
        throw new ValidationError('Chatlog-Daten fehlen');
      }
      if (Array.isArray(body)) {
        rawPayload = body;
      } else {
        rawPayload =
          body.payload ?? body.data ?? body.entries ?? body.messages ?? body.items ?? body;
        rawOptions = {
          ...(body.enabled !== undefined ? { enabled: body.enabled } : {}),
          ...(body.anchor_mode !== undefined ? { anchor_mode: body.anchor_mode } : {}),
          ...(body.anchor_time !== undefined ? { anchor_time: body.anchor_time } : {}),
          ...(body.time_offset_seconds !== undefined
            ? { time_offset_seconds: body.time_offset_seconds }
            : {}),
        };
      }
    }

    const parsedOptions = chatlogOptionsSchema.safeParse(rawOptions);
    if (!parsedOptions.success) {
      throw new ValidationError('Ungültige Chatlog-Optionen', parsedOptions.error.flatten());
    }

    const result = ctx.supervisor.importMediaChatlog(filename, rawPayload, parsedOptions.data);
    return reply.code(201).send(result);
  });

  app.patch('/api/media/:filename/chatlog', writeLimit, async (request) => {
    const { filename } = request.params as { filename: string };
    const path = mediaFilePath(ctx.config.paths.dataDir, filename);
    if (!path) throw new ValidationError('Ungültiger Dateiname');
    if (!existsSync(path)) throw new NotFoundError('Videodatei nicht gefunden');

    const parsed = chatlogOptionsSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      throw new ValidationError('Ungültige Chatlog-Konfiguration', parsed.error.flatten());
    }
    return ctx.supervisor.updateMediaChatlog(filename, parsed.data);
  });

  app.delete('/api/media/:filename/chatlog', writeLimit, async (request) => {
    const { filename } = request.params as { filename: string };
    const path = mediaFilePath(ctx.config.paths.dataDir, filename);
    if (!path) throw new ValidationError('Ungültiger Dateiname');
    const removed = ctx.supervisor.deleteMediaChatlog(filename);
    return { ok: true, removed };
  });

  app.delete('/api/media/:filename', writeLimit, async (request) => {
    const { filename } = request.params as { filename: string };
    const path = mediaFilePath(ctx.config.paths.dataDir, filename);
    if (!path) throw new ValidationError('Ungültiger Dateiname');
    if (!existsSync(path)) throw new NotFoundError('Videodatei nicht gefunden');
    unlinkSync(path);
    cleanupMediaThumbnails(ctx.config.paths.dataDir, filename);
    ctx.supervisor.deleteMediaChatlog?.(filename);
    ctx.logger.info({ filename }, 'Video gelöscht');
    return { ok: true };
  });
}
