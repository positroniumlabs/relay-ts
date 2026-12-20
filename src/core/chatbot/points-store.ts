import { existsSync, readFileSync } from 'node:fs';
import type { Logger } from 'pino';
import { writeJsonFileAsync } from '../../utils/fs.js';

export interface ChatbotUserRecord {
  channel_id: string;
  display_name: string;
  points: number;
  messages: number;
  games_played: number;
  wins: number;
  losses: number;
  total_wagered: number;
  last_seen_at: number;
  last_interval_award_at: number;
  last_message_award_at: number;
}

interface ChatbotPointsDocument {
  version: 1;
  users: ChatbotUserRecord[];
}

export interface ActivityAwardOptions {
  nowMs: number;
  intervalMs: number;
  pointsPerInterval: number;
  pointsPerMessage: number;
  messageAwardCooldownMs: number;
  multiplier?: number;
}

/**
 * Atomic JSON store (`0600`) for YouTube chatbot loyalty points, keyed by stable
 * YouTube `channelId` (`UC...`). Starts empty (0 points) by design.
 */
export class ChatbotPointsStore {
  private readonly users = new Map<string, ChatbotUserRecord>();
  private savePromise: Promise<void> = Promise.resolve();
  private dirty = false;

  constructor(
    private readonly path: string,
    private readonly logger: Logger,
  ) {
    this.load();
  }

  private load(): void {
    if (!existsSync(this.path)) return;
    try {
      const parsed = JSON.parse(readFileSync(this.path, 'utf8')) as Partial<ChatbotPointsDocument>;
      for (const user of parsed.users ?? []) {
        if (!user || typeof user.channel_id !== 'string' || !user.channel_id) continue;
        this.users.set(user.channel_id, {
          channel_id: user.channel_id,
          display_name: typeof user.display_name === 'string' ? user.display_name : 'YouTube',
          points: sanitizeNonNegativeInt(user.points),
          messages: sanitizeNonNegativeInt(user.messages),
          games_played: sanitizeNonNegativeInt(user.games_played),
          wins: sanitizeNonNegativeInt(user.wins),
          losses: sanitizeNonNegativeInt(user.losses),
          total_wagered: sanitizeNonNegativeInt(user.total_wagered),
          last_seen_at: sanitizeNonNegativeInt(user.last_seen_at),
          last_interval_award_at: sanitizeNonNegativeInt(user.last_interval_award_at),
          last_message_award_at: sanitizeNonNegativeInt(user.last_message_award_at),
        });
      }
    } catch (error) {
      this.logger.warn(
        { err: error instanceof Error ? error.message : String(error), path: this.path },
        'Chatbot points store could not be read; starting empty',
      );
    }
  }

  private ensureUser(channelId: string, displayName: string, nowMs: number): ChatbotUserRecord {
    let record = this.users.get(channelId);
    if (!record) {
      record = {
        channel_id: channelId,
        display_name: displayName || 'YouTube',
        points: 0,
        messages: 0,
        games_played: 0,
        wins: 0,
        losses: 0,
        total_wagered: 0,
        last_seen_at: nowMs,
        last_interval_award_at: 0,
        last_message_award_at: 0,
      };
      this.users.set(channelId, record);
    } else if (displayName && record.display_name !== displayName) {
      record.display_name = displayName;
    }
    return record;
  }

  get(channelId: string): ChatbotUserRecord | undefined {
    const record = this.users.get(channelId);
    return record ? { ...record } : undefined;
  }

  getPoints(channelId: string): number {
    return this.users.get(channelId)?.points ?? 0;
  }

  size(): number {
    return this.users.size;
  }

  setPoints(channelId: string, displayName: string, points: number, nowMs = Date.now()): ChatbotUserRecord {
    const record = this.ensureUser(channelId, displayName, nowMs);
    record.points = sanitizeNonNegativeInt(points);
    record.last_seen_at = nowMs;
    this.scheduleSave();
    return { ...record };
  }

  adjustPoints(
    channelId: string,
    displayName: string,
    delta: number,
    nowMs = Date.now(),
  ): ChatbotUserRecord {
    const record = this.ensureUser(channelId, displayName, nowMs);
    record.points = Math.max(0, record.points + Math.trunc(delta));
    record.last_seen_at = nowMs;
    this.scheduleSave();
    return { ...record };
  }

  /**
   * Records a chat message and awards activity-based points (interval + optional per-message).
   * Returns the total points awarded for this message.
   */
  recordActivity(
    channelId: string,
    displayName: string,
    options: ActivityAwardOptions,
  ): number {
    const record = this.ensureUser(channelId, displayName, options.nowMs);
    const mult = options.multiplier && options.multiplier > 0 ? options.multiplier : 1;
    let awarded = 0;

    record.messages += 1;
    record.last_seen_at = options.nowMs;

    if (
      options.pointsPerInterval > 0 &&
      options.intervalMs > 0 &&
      (record.last_interval_award_at === 0 ||
        options.nowMs - record.last_interval_award_at >= options.intervalMs)
    ) {
      awarded += Math.max(0, Math.round(options.pointsPerInterval * mult));
      record.last_interval_award_at = options.nowMs;
    }

    if (
      options.pointsPerMessage > 0 &&
      (record.last_message_award_at === 0 ||
        options.nowMs - record.last_message_award_at >= options.messageAwardCooldownMs)
    ) {
      awarded += Math.max(0, Math.round(options.pointsPerMessage * mult));
      record.last_message_award_at = options.nowMs;
    }

    if (awarded > 0) {
      record.points += awarded;
    }
    this.scheduleSave();
    return awarded;
  }

  /**
   * Records a completed game wager and applies `netDelta` (positive on win, negative on loss).
   */
  recordGameResult(
    channelId: string,
    displayName: string,
    wager: number,
    netDelta: number,
    nowMs = Date.now(),
  ): ChatbotUserRecord {
    const record = this.ensureUser(channelId, displayName, nowMs);
    record.games_played += 1;
    record.total_wagered += sanitizeNonNegativeInt(wager);
    if (netDelta > 0) {
      record.wins += 1;
    } else if (netDelta < 0) {
      record.losses += 1;
    }
    record.points = Math.max(0, record.points + Math.trunc(netDelta));
    record.last_seen_at = nowMs;
    this.scheduleSave();
    return { ...record };
  }

  /** Finds a user by channel ID or unique case-insensitive display name. */
  findByIdentifier(identifier: string): ChatbotUserRecord | undefined {
    const trimmed = identifier.trim();
    if (!trimmed) return undefined;
    const direct = this.users.get(trimmed);
    if (direct) return { ...direct };

    const normalized = trimmed.replace(/^@/, '').toLowerCase();
    let match: ChatbotUserRecord | undefined;
    for (const user of this.users.values()) {
      const name = user.display_name.trim().replace(/^@/, '').replace(/\s+/g, ' ').toLowerCase();
      if (name !== normalized) continue;
      if (match) return undefined;
      match = user;
    }
    return match ? { ...match } : undefined;
  }

  leaderboard(limit = 10, query = ''): ChatbotUserRecord[] {
    const q = query.trim().toLowerCase();
    const list = [...this.users.values()].filter((user) => {
      if (!q) return true;
      return (
        user.display_name.toLowerCase().includes(q) || user.channel_id.toLowerCase().includes(q)
      );
    });
    list.sort((a, b) => b.points - a.points || b.last_seen_at - a.last_seen_at);
    return list.slice(0, Math.max(1, limit)).map((user) => ({ ...user }));
  }

  private scheduleSave(): void {
    this.dirty = true;
    this.savePromise = this.savePromise.then(async () => {
      if (!this.dirty) return;
      this.dirty = false;
      const snapshot: ChatbotPointsDocument = {
        version: 1,
        users: [...this.users.values()].map((user) => ({ ...user })),
      };
      try {
        await writeJsonFileAsync(this.path, snapshot);
      } catch (error) {
        this.dirty = true;
        this.logger.warn(
          { err: error instanceof Error ? error.message : String(error), path: this.path },
          'Chatbot points store could not be written',
        );
      }
    });
  }

  async flush(): Promise<void> {
    await this.savePromise;
  }
}

function sanitizeNonNegativeInt(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  return Math.max(0, Math.trunc(value));
}
