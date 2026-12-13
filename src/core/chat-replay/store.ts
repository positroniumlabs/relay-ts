import { randomUUID } from 'node:crypto';
import { existsSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import type { Logger } from 'pino';
import { ensureDir, readJsonFile, writeJsonFile } from '../../utils/fs.js';
import { NotFoundError, ValidationError } from '../../utils/errors.js';
import { isSafeMediaFilename } from '../media/media-files.js';
import {
  parseChatTimestampMs,
  parseTokTrackerChatlog,
  type ReplayChatEntry,
} from './parser.js';

export type ChatlogAnchorMode = 'first_message' | 'custom';

export interface MediaChatlogBinding {
  filename: string;
  chatlog_id: string;
  enabled: boolean;
  streamer_username: string | null;
  session_id: number | string | null;
  anchor_mode: ChatlogAnchorMode;
  anchor_time: string;
  first_message_at: string;
  last_message_at: string;
  time_offset_seconds: number;
  message_count: number;
  duration_seconds: number;
  imported_at: string;
}

export interface MediaChatlogSampleMessage {
  id: string;
  t_seconds: number;
  username: string;
  display_name?: string;
  text: string;
  created_at: string;
  badges?: string[];
  tier?: string;
}

interface MediaChatlogIndexDocument {
  version: 1;
  bindings: Record<string, MediaChatlogBinding>;
}

const MAX_TIME_OFFSET_SECONDS = 86_400;

function isSafeChatlogId(id: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._-]{2,80}$/.test(id);
}

/**
 * Computes the effective millisecond shift of `first_message_at` relative to
 * video t=0, combining custom anchor timestamp and fine `time_offset_seconds`.
 */
export function computeBindingShiftMs(binding: MediaChatlogBinding): number {
  let anchorShiftMs = 0;
  if (binding.anchor_mode === 'custom') {
    const firstMs = parseChatTimestampMs(binding.first_message_at);
    const anchorMs = parseChatTimestampMs(binding.anchor_time);
    if (firstMs !== null && anchorMs !== null) {
      anchorShiftMs = firstMs - anchorMs;
    }
  }
  return anchorShiftMs + binding.time_offset_seconds * 1000;
}

/**
 * Persists imported TokTracker session chatlogs under `data/chatlogs/` and their
 * per-video linkage metadata in `data/media-chatlogs.json` (mode 0600).
 */
export class ChatReplayStore {
  private readonly indexPath: string;
  private readonly chatlogsDir: string;
  private bindings = new Map<string, MediaChatlogBinding>();

  constructor(
    dataDir: string,
    private readonly logger: Logger,
  ) {
    this.indexPath = join(dataDir, 'media-chatlogs.json');
    this.chatlogsDir = join(dataDir, 'chatlogs');
    this.load();
  }

  private load(): void {
    const doc = readJsonFile<Partial<MediaChatlogIndexDocument>>(this.indexPath, {});
    const rawBindings = doc.bindings;
    if (!rawBindings || typeof rawBindings !== 'object') return;
    for (const [filename, binding] of Object.entries(rawBindings)) {
      if (
        !binding ||
        typeof binding !== 'object' ||
        !isSafeMediaFilename(filename) ||
        typeof binding.chatlog_id !== 'string' ||
        !isSafeChatlogId(binding.chatlog_id)
      ) {
        continue;
      }
      this.bindings.set(filename, {
        filename,
        chatlog_id: binding.chatlog_id,
        enabled: binding.enabled !== false,
        streamer_username:
          typeof binding.streamer_username === 'string' ? binding.streamer_username : null,
        session_id:
          typeof binding.session_id === 'number' || typeof binding.session_id === 'string'
            ? binding.session_id
            : null,
        anchor_mode: binding.anchor_mode === 'custom' ? 'custom' : 'first_message',
        anchor_time:
          typeof binding.anchor_time === 'string'
            ? binding.anchor_time
            : String(binding.first_message_at ?? ''),
        first_message_at: String(binding.first_message_at ?? ''),
        last_message_at: String(binding.last_message_at ?? ''),
        time_offset_seconds:
          typeof binding.time_offset_seconds === 'number' &&
          Number.isFinite(binding.time_offset_seconds)
            ? binding.time_offset_seconds
            : 0,
        message_count:
          typeof binding.message_count === 'number' && Number.isFinite(binding.message_count)
            ? binding.message_count
            : 0,
        duration_seconds:
          typeof binding.duration_seconds === 'number' && Number.isFinite(binding.duration_seconds)
            ? binding.duration_seconds
            : 0,
        imported_at:
          typeof binding.imported_at === 'string'
            ? binding.imported_at
            : new Date().toISOString(),
      });
    }
  }

  private persist(): void {
    const bindings: Record<string, MediaChatlogBinding> = {};
    for (const [filename, binding] of this.bindings) {
      bindings[filename] = binding;
    }
    writeJsonFile(this.indexPath, { version: 1, bindings } satisfies MediaChatlogIndexDocument);
  }

  private chatlogFilePath(chatlogId: string): string {
    if (!isSafeChatlogId(chatlogId)) {
      throw new ValidationError('Ungültige Chatlog-ID');
    }
    return join(this.chatlogsDir, `${chatlogId}.json`);
  }

  getBinding(filename: string): MediaChatlogBinding | null {
    const binding = this.bindings.get(filename);
    return binding ? { ...binding } : null;
  }

  listBindings(): Record<string, MediaChatlogBinding> {
    const result: Record<string, MediaChatlogBinding> = {};
    for (const [filename, binding] of this.bindings) {
      result[filename] = { ...binding };
    }
    return result;
  }

  loadEntries(chatlogId: string): ReplayChatEntry[] {
    const filePath = this.chatlogFilePath(chatlogId);
    const parsed = readJsonFile<{ entries?: ReplayChatEntry[] } | ReplayChatEntry[]>(filePath, []);
    if (Array.isArray(parsed)) return parsed;
    return Array.isArray(parsed.entries) ? parsed.entries : [];
  }

  sampleMessages(filename: string, limit = 5): MediaChatlogSampleMessage[] {
    const binding = this.bindings.get(filename);
    if (!binding) return [];
    const entries = this.loadEntries(binding.chatlog_id);
    return entries.slice(0, Math.max(0, limit)).map((entry) => ({
      id: entry.id,
      t_seconds: Math.round(entry.t_ms / 100) / 10,
      username: entry.username,
      ...(entry.displayName ? { display_name: entry.displayName } : {}),
      text: entry.text,
      created_at: entry.created_at,
      ...(entry.badges ? { badges: entry.badges } : {}),
      ...(entry.tier ? { tier: entry.tier } : {}),
    }));
  }

  importForMedia(
    filename: string,
    rawPayload: unknown,
    options: {
      enabled?: boolean;
      anchor_mode?: ChatlogAnchorMode;
      anchor_time?: string;
      time_offset_seconds?: number;
    } = {},
  ): { binding: MediaChatlogBinding; sample_messages: MediaChatlogSampleMessage[] } {
    if (!isSafeMediaFilename(filename)) {
      throw new ValidationError('Ungültiger Media-Dateiname');
    }
    const parsed = parseTokTrackerChatlog(rawPayload);

    const anchorMode: ChatlogAnchorMode =
      options.anchor_mode === 'custom' ? 'custom' : 'first_message';
    let anchorTime = parsed.first_message_at;
    if (anchorMode === 'custom') {
      const customRaw = (options.anchor_time ?? '').trim();
      if (!customRaw || parseChatTimestampMs(customRaw) === null) {
        throw new ValidationError('Ungültige Anker-Startzeit (ISO-Zeitstempel erwartet)');
      }
      anchorTime = customRaw;
    }

    const offsetSeconds = clampOffset(options.time_offset_seconds ?? 0);
    const previous = this.bindings.get(filename);
    const chatlogId = `${Date.now()}-${randomUUID().slice(0, 8)}`;

    ensureDir(this.chatlogsDir);
    writeJsonFile(this.chatlogFilePath(chatlogId), {
      version: 1,
      entries: parsed.entries,
    });

    const binding: MediaChatlogBinding = {
      filename,
      chatlog_id: chatlogId,
      enabled: options.enabled ?? true,
      streamer_username: parsed.streamer_username,
      session_id: parsed.session_id,
      anchor_mode: anchorMode,
      anchor_time: anchorTime,
      first_message_at: parsed.first_message_at,
      last_message_at: parsed.last_message_at,
      time_offset_seconds: offsetSeconds,
      message_count: parsed.entries.length,
      duration_seconds: parsed.duration_seconds,
      imported_at: new Date().toISOString(),
    };
    this.bindings.set(filename, binding);
    this.persist();

    if (previous && previous.chatlog_id !== chatlogId) {
      this.cleanupUnusedChatlog(previous.chatlog_id);
    }

    this.logger.info(
      {
        filename,
        chatlogId,
        sessionId: binding.session_id,
        streamer: binding.streamer_username,
        messages: binding.message_count,
      },
      'TokTracker-Chatlog für Replay importiert',
    );
    return {
      binding: { ...binding },
      sample_messages: this.sampleMessages(filename, 5),
    };
  }

  updateBinding(
    filename: string,
    patch: {
      enabled?: boolean;
      time_offset_seconds?: number;
      anchor_mode?: ChatlogAnchorMode;
      anchor_time?: string;
    },
  ): MediaChatlogBinding {
    const existing = this.bindings.get(filename);
    if (!existing) {
      throw new NotFoundError(`Für "${filename}" ist kein Chatlog verknüpft`);
    }
    const nextAnchorMode = patch.anchor_mode ?? existing.anchor_mode;
    let nextAnchorTime = existing.anchor_time;
    if (nextAnchorMode === 'first_message') {
      nextAnchorTime = existing.first_message_at;
    } else if (patch.anchor_time !== undefined) {
      const trimmed = patch.anchor_time.trim();
      if (!trimmed || parseChatTimestampMs(trimmed) === null) {
        throw new ValidationError('Ungültige Anker-Startzeit (ISO-Zeitstempel erwartet)');
      }
      nextAnchorTime = trimmed;
    }
    const updated: MediaChatlogBinding = {
      ...existing,
      ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
      ...(patch.time_offset_seconds !== undefined
        ? { time_offset_seconds: clampOffset(patch.time_offset_seconds) }
        : {}),
      anchor_mode: nextAnchorMode,
      anchor_time: nextAnchorTime,
    };
    this.bindings.set(filename, updated);
    this.persist();
    return { ...updated };
  }

  removeBinding(filename: string): boolean {
    const existing = this.bindings.get(filename);
    if (!existing) return false;
    this.bindings.delete(filename);
    this.persist();
    this.cleanupUnusedChatlog(existing.chatlog_id);
    this.logger.info({ filename, chatlogId: existing.chatlog_id }, 'Replay-Chatlog entfernt');
    return true;
  }

  private cleanupUnusedChatlog(chatlogId: string): void {
    for (const binding of this.bindings.values()) {
      if (binding.chatlog_id === chatlogId) return;
    }
    const filePath = this.chatlogFilePath(chatlogId);
    if (existsSync(filePath)) {
      try {
        unlinkSync(filePath);
      } catch {
        /* ignore cleanup errors */
      }
    }
  }
}

function clampOffset(seconds: number): number {
  if (!Number.isFinite(seconds)) return 0;
  return Math.max(-MAX_TIME_OFFSET_SECONDS, Math.min(MAX_TIME_OFFSET_SECONDS, Math.round(seconds)));
}
