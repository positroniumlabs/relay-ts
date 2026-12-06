import { normalizeHandle } from '../../utils/format.js';

export interface GiftAlertEvent {
  id: string;
  streamer_username: string;
  streamer_display_name: string | null;
  user: string;
  display_name: string | null;
  gift: string;
  gift_id: number | null;
  gift_icon_url: string | null;
  count: number;
  combo_count: number;
  diamond_count: number;
  coins: number;
  group_id: string | null;
  created_at: string;
  is_test?: boolean;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function pickStr(record: Record<string, unknown>, keys: string[]): string | null {
  for (const key of keys) {
    const val = record[key];
    if (typeof val === 'string' && val.trim()) return val.trim();
    if (typeof val === 'number' && Number.isFinite(val)) return String(val);
  }
  return null;
}

function pickNum(record: Record<string, unknown>, keys: string[]): number | null {
  for (const key of keys) {
    const val = record[key];
    if (typeof val === 'number' && Number.isFinite(val)) return val;
    if (typeof val === 'string' && val.trim()) {
      const parsed = Number(val);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return null;
}

/**
 * Extracts chronological TokTracker `recent_gifts` entries from `/api/public/overview`
 * or dedicated gift feed responses.
 */
export function extractRecentGifts(payload: unknown): GiftAlertEvent[] {
  let list: unknown[] | null = null;
  if (Array.isArray(payload)) {
    list = payload;
  } else {
    const record = asRecord(payload);
    if (!record) return [];
    const candidate = record.recent_gifts ?? record.recentGifts ?? record.gifts;
    if (Array.isArray(candidate)) list = candidate;
  }
  if (!list || list.length === 0) return [];

  const parsed: { sortKey: number; event: GiftAlertEvent }[] = [];
  for (const raw of list) {
    const rec = asRecord(raw);
    if (!rec) continue;
    const streamerRaw =
      pickStr(rec, ['streamer_username', 'streamerUsername', 'streamer', 'room_handle']) ?? '';
    const streamerUsername = normalizeHandle(streamerRaw);
    const user =
      pickStr(rec, ['sender_nickname', 'senderNickname', 'sender_username', 'senderUsername', 'username', 'user']) ??
      'Zuschauer';
    const gift = pickStr(rec, ['gift_name', 'giftName', 'gift', 'name']) ?? 'Geschenk';
    const comboCount = Math.max(1, Math.round(pickNum(rec, ['combo_count', 'comboCount', 'repeat_count', 'repeatCount', 'count']) ?? 1));
    const diamondCount = Math.max(0, Math.round(pickNum(rec, ['diamond_count', 'diamondCount']) ?? 0));
    const totalCoins = Math.max(
      0,
      Math.round(pickNum(rec, ['total_coins', 'totalCoins', 'coins']) ?? diamondCount * comboCount),
    );
    const numId = pickNum(rec, ['id']);
    const uid = pickStr(rec, ['event_uid', 'eventUid', 'uid']) ?? (numId !== null ? String(numId) : null);
    const createdAt = pickStr(rec, ['created_at', 'createdAt', 'timestamp']) ?? new Date().toISOString();
    const id = uid ?? `${streamerUsername}:${user}:${gift}:${createdAt}:${totalCoins}`;

    const ts = Date.parse(createdAt);
    const sortKey = Number.isFinite(ts) ? ts : (numId ?? parsed.length);

    parsed.push({
      sortKey,
      event: {
        id,
        streamer_username: streamerUsername,
        streamer_display_name: pickStr(rec, ['streamer_display_name', 'streamerDisplayName']),
        user,
        display_name: pickStr(rec, ['sender_nickname', 'senderNickname']),
        gift,
        gift_id: pickNum(rec, ['gift_id', 'giftId']),
        gift_icon_url: pickStr(rec, ['gift_icon_url', 'giftIconUrl', 'icon_url']),
        count: comboCount,
        combo_count: comboCount,
        diamond_count: diamondCount > 0 ? diamondCount : totalCoins,
        coins: totalCoins,
        group_id: pickStr(rec, ['group_id', 'groupId']),
        created_at: createdAt,
      },
    });
  }

  parsed.sort((a, b) => a.sortKey - b.sortKey);
  return parsed.map((item) => item.event);
}

/**
 * Stateful TokTracker gift stream tracker.
 *
 * - Seeds a startup watermark on the first poll (and on streamer switch) so historical
 *   `recent_gifts` never replay as stale live alerts.
 * - Deduplicates via `event.id` and tracks incremental `combo_count` / `total_coins` on active `group_id`s.
 */
export class GiftFeedTracker {
  private static readonly MAX_SEEN = 500;
  private initializedKey: string | null = null;
  private readonly seenIds = new Set<string>();
  private readonly seenOrder: string[] = [];
  private readonly groupProgress = new Map<string, { coins: number; count: number; updatedAt: number }>();

  reset(): void {
    this.initializedKey = null;
    this.seenIds.clear();
    this.seenOrder.length = 0;
    this.groupProgress.clear();
  }

  private rememberId(id: string): void {
    if (this.seenIds.has(id)) return;
    this.seenIds.add(id);
    this.seenOrder.push(id);
    while (this.seenOrder.length > GiftFeedTracker.MAX_SEEN) {
      const oldest = this.seenOrder.shift();
      if (oldest) this.seenIds.delete(oldest);
    }
  }

  private pruneGroups(nowMs: number): void {
    for (const [key, entry] of this.groupProgress.entries()) {
      if (nowMs - entry.updatedAt > 120_000) this.groupProgress.delete(key);
    }
  }

  ingest(
    events: GiftAlertEvent[],
    activeHandle: string | null,
    options: { matchAllStreamers?: boolean; nowMs?: number } = {},
  ): GiftAlertEvent[] {
    const nowMs = options.nowMs ?? Date.now();
    const cleanTarget = activeHandle ? normalizeHandle(activeHandle) : '';
    const scopeKey = options.matchAllStreamers ? '*' : cleanTarget;

    if (!scopeKey) return [];

    // First poll or streamer switch: establish watermark without firing historical alerts
    if (this.initializedKey !== scopeKey) {
      this.initializedKey = scopeKey;
      for (const ev of events) {
        this.rememberId(ev.id);
        if (ev.group_id) {
          this.groupProgress.set(`${ev.streamer_username}:${ev.group_id}`, {
            coins: ev.coins,
            count: ev.combo_count,
            updatedAt: nowMs,
          });
        }
      }
      return [];
    }

    this.pruneGroups(nowMs);
    const fresh: GiftAlertEvent[] = [];

    for (const ev of events) {
      if (!options.matchAllStreamers && ev.streamer_username && ev.streamer_username !== cleanTarget) {
        this.rememberId(ev.id);
        continue;
      }
      if (this.seenIds.has(ev.id)) continue;
      this.rememberId(ev.id);

      if (ev.group_id) {
        const gKey = `${ev.streamer_username}:${ev.group_id}`;
        const prev = this.groupProgress.get(gKey);
        if (prev) {
          const deltaCoins = Math.max(0, ev.coins - prev.coins);
          const deltaCount = Math.max(0, ev.combo_count - prev.count);
          this.groupProgress.set(gKey, {
            coins: Math.max(prev.coins, ev.coins),
            count: Math.max(prev.count, ev.combo_count),
            updatedAt: nowMs,
          });
          if (deltaCoins === 0 && deltaCount === 0) continue;
          fresh.push({
            ...ev,
            coins: deltaCoins > 0 ? deltaCoins : ev.coins,
            count: deltaCount > 0 ? deltaCount : ev.count,
          });
          continue;
        }
        this.groupProgress.set(gKey, { coins: ev.coins, count: ev.combo_count, updatedAt: nowMs });
      }

      fresh.push(ev);
    }

    return fresh;
  }
}
