import { normalizeHandle } from '../../utils/format.js';
import { ValidationError } from '../../utils/errors.js';

export interface ReplayChatEntry {
  /** Offset in milliseconds relative to `first_message_at`. */
  t_ms: number;
  id: string;
  username: string;
  displayName?: string;
  text: string;
  badges?: string[];
  tier?: string;
  created_at: string;
}

export interface ParsedTokTrackerChatlog {
  entries: ReplayChatEntry[];
  streamer_username: string | null;
  session_id: number | string | null;
  first_message_at: string;
  last_message_at: string;
  duration_seconds: number;
}

/**
 * Parses timestamps consistently whether numeric (epoch s/ms), ISO with offset
 * (`Z` / `+01:00`), or naive ISO without timezone (`2026-12-12T19:47:59`, as
 * exported by TokTracker). Naive ISO strings are normalized as UTC so relative
 * offsets (`msg_ms - anchor_ms`) are immune to server timezone & DST shifts.
 */
export function parseChatTimestampMs(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value < 1e12 ? value * 1000 : value;
  }
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    const num = Number(trimmed);
    if (!Number.isFinite(num)) return null;
    return num < 1e12 ? num * 1000 : num;
  }
  const isoCandidate = trimmed.includes(' ') && !trimmed.includes('T')
    ? trimmed.replace(' ', 'T')
    : trimmed;
  const hasZone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(isoCandidate);
  const normalized = hasZone ? isoCandidate : `${isoCandidate}Z`;
  const parsed = Date.parse(normalized);
  if (Number.isFinite(parsed)) return parsed;
  const fallback = Date.parse(trimmed);
  return Number.isFinite(fallback) ? fallback : null;
}

function unwrapInputItems(rawInput: unknown): unknown[] {
  let payload: unknown = rawInput;
  if (typeof rawInput === 'string') {
    const trimmed = rawInput.trim();
    if (!trimmed) return [];
    try {
      payload = JSON.parse(trimmed) as unknown;
    } catch {
      // Fallback: NDJSON (one JSON object per line)
      const lines = trimmed
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
      const parsedLines: unknown[] = [];
      for (const line of lines) {
        try {
          parsedLines.push(JSON.parse(line) as unknown);
        } catch {
          throw new ValidationError('Chatlog-Datei ist kein gültiges JSON oder JSONL');
        }
      }
      payload = parsedLines;
    }
  }
  if (Array.isArray(payload)) return payload;
  if (!payload || typeof payload !== 'object') return [];
  const record = payload as Record<string, unknown>;
  for (const key of ['messages', 'comments', 'chat', 'items', 'data', 'result', 'results']) {
    const candidate = record[key];
    if (Array.isArray(candidate)) return candidate;
  }
  return [];
}

/**
 * Parses a TokTracker session chat export (or compatible chat JSON/NDJSON) into
 * compact, chronologically sorted replay entries anchored at `first_message_at`.
 */
export function parseTokTrackerChatlog(rawInput: unknown): ParsedTokTrackerChatlog {
  const items = unwrapInputItems(rawInput);
  if (items.length === 0) {
    throw new ValidationError('Chatlog enthält keine Einträge');
  }

  interface RawRow {
    ms: number;
    seq: number;
    createdAtRaw: string;
    id: string;
    username: string;
    displayName?: string;
    text: string;
    badges?: string[];
    tier?: string;
    streamer?: string;
    sessionId?: number | string;
  }

  const rows: RawRow[] = [];
  let detectedStreamer: string | null = null;
  let detectedSessionId: number | string | null = null;

  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    if (!item || typeof item !== 'object') continue;
    const record = item as Record<string, unknown>;

    const textRaw = record.comment ?? record.text ?? record.message ?? record.content ?? record.msg;
    if (typeof textRaw !== 'string' || !textRaw.trim()) continue;

    const tsRaw =
      record.created_at ?? record.createTime ?? record.timestamp ?? record.time ?? record.ts;
    const ms = parseChatTimestampMs(tsRaw);
    if (ms === null) continue;

    const streamerRaw = record.streamer_username ?? record.streamer ?? record.channel;
    const streamerNorm = typeof streamerRaw === 'string' ? normalizeHandle(streamerRaw) : '';
    if (!detectedStreamer && streamerNorm) detectedStreamer = streamerNorm;

    const sessionRaw = record.session_id ?? record.sessionId;
    if (
      detectedSessionId === null &&
      ((typeof sessionRaw === 'number' && Number.isFinite(sessionRaw)) ||
        (typeof sessionRaw === 'string' && sessionRaw.trim()))
    ) {
      detectedSessionId = typeof sessionRaw === 'string' ? sessionRaw.trim() : sessionRaw;
    }

    const userRaw =
      record.username ??
      record.uniqueId ??
      record.unique_id ??
      record.nickname ??
      record.display_name ??
      record.displayName ??
      record.author;
    const displayRaw = record.nickname ?? record.display_name ?? record.displayName;
    const username = (typeof userRaw === 'string' && userRaw.trim() ? userRaw.trim() : 'Chat').slice(
      0,
      40,
    );
    const displayName =
      typeof displayRaw === 'string' && displayRaw.trim()
        ? displayRaw.trim().slice(0, 60)
        : undefined;

    const badges: string[] = [];
    const badgeValue = record.badges ?? record.user_badges;
    if (Array.isArray(badgeValue)) {
      for (const b of badgeValue) {
        if (typeof b === 'string' && b.trim()) badges.push(b.trim());
      }
    } else if (typeof badgeValue === 'string' && badgeValue.trim()) {
      badges.push(badgeValue.trim());
    }
    if (record.is_whale === 1 || record.is_whale === true || record.isWhale === true) {
      if (!badges.includes('whale')) badges.push('whale');
    }

    const tierRaw = record.whale_tier ?? record.whaleTier ?? record.tier;
    const tier =
      typeof tierRaw === 'string' && tierRaw.trim() ? tierRaw.trim().toLowerCase() : undefined;

    const rawId =
      record.id ?? record.msgId ?? record.messageId ?? record.message_id ?? record.commentId;
    const id = rawId !== undefined && rawId !== null ? String(rawId) : `replay-${i}-${ms}`;
    const createdAtRaw =
      typeof tsRaw === 'string' && tsRaw.trim() ? tsRaw.trim() : new Date(ms).toISOString();

    rows.push({
      ms,
      seq: i,
      createdAtRaw,
      id,
      username,
      ...(displayName ? { displayName } : {}),
      text: textRaw.slice(0, 300),
      ...(badges.length > 0 ? { badges } : {}),
      ...(tier ? { tier } : {}),
      ...(streamerNorm ? { streamer: streamerNorm } : {}),
      ...(sessionRaw !== undefined && sessionRaw !== null
        ? { sessionId: typeof sessionRaw === 'number' ? sessionRaw : String(sessionRaw) }
        : {}),
    });
  }

  if (rows.length === 0) {
    throw new ValidationError(
      'Keine gültigen Chat-Nachrichten mit Zeitstempel und Kommentar gefunden',
    );
  }

  rows.sort((a, b) => (a.ms !== b.ms ? a.ms - b.ms : a.seq - b.seq));

  const firstMs = rows[0]!.ms;
  const lastMs = rows[rows.length - 1]!.ms;
  const seenIds = new Set<string>();
  const entries: ReplayChatEntry[] = [];

  for (const row of rows) {
    let uniqueId = row.id;
    if (seenIds.has(uniqueId)) {
      uniqueId = `${row.id}-${row.seq}`;
    }
    seenIds.add(uniqueId);
    entries.push({
      t_ms: row.ms - firstMs,
      id: uniqueId,
      username: row.username,
      ...(row.displayName ? { displayName: row.displayName } : {}),
      text: row.text,
      ...(row.badges ? { badges: row.badges } : {}),
      ...(row.tier ? { tier: row.tier } : {}),
      created_at: row.createdAtRaw,
    });
  }

  return {
    entries,
    streamer_username: detectedStreamer,
    session_id: detectedSessionId,
    first_message_at: rows[0]!.createdAtRaw,
    last_message_at: rows[rows.length - 1]!.createdAtRaw,
    duration_seconds: Math.max(0, Math.round((lastMs - firstMs) / 1000)),
  };
}
