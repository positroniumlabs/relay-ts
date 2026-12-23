import type { ChatbotMessageTemplates } from '../../shared/chatbot-templates.js';
import { LongBetBook } from './longbets.js';
import { randomUUID } from 'node:crypto';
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
  daily_day?: number;
  daily_streak?: number;
  last_seen_at: number;
  last_interval_award_at: number;
  last_message_award_at: number;
}

export interface ChatbotPointEntry {
  at_ms: number;
  delta: number;
  balance: number;
  reason: string;
}

const berlinDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Berlin' });
const POINT_HISTORY_LIMIT = 100;

interface RewardDebit {
  channelId: string;
  displayName: string;
  amount: number;
}

interface StreamerWish extends RewardDebit {
  id: string;
  handle: string;
  createdAt: number;
}

interface ChatbotPointsDocument {
  longbets?: ReturnType<LongBetBook['snapshot']>;
  wishes?: StreamerWish[];
  version: 1;
  users: ChatbotUserRecord[];
  history?: Record<string, ChatbotPointEntry[]>;
  pending_rewards?: RewardDebit[][];
}

export interface ActivityAwardOptions {
  nowMs: number;
  intervalMs: number;
  pointsPerInterval: number;
  pointsPerMessage: number;
  messageAwardCooldownMs: number;
  multiplier?: number;
}

export type ChatbotIdentifierLookup =
  | { status: 'found'; user: ChatbotUserRecord }
  | { status: 'not_found' }
  | { status: 'ambiguous' };

export type ChatbotTransferResult =
  | { ok: true; from: ChatbotUserRecord; to: ChatbotUserRecord }
  | {
      ok: false;
      reason: 'invalid_amount' | 'self' | 'not_found' | 'insufficient_funds';
      balance: number;
    };

export interface ChatbotPointsStoreOptions {
  onLongBetsChange?: () => void;
  onBalanceChange?: () => void;
  getTemplates?: () => ChatbotMessageTemplates | undefined;
  getCurrency?: () => string;
}

/**
 * Atomic JSON store (`0600`) for YouTube chatbot loyalty points, keyed by stable
 * YouTube `channelId` (`UC...`). Starts empty (0 points) by design.
 */
export class ChatbotPointsStore {
  readonly longbets = new LongBetBook({
    balance: channel => this.getPoints(channel),
    post: (channel, delta, reason, now) => {
      const user = this.users.get(channel) ?? this.ensureUser(channel, channel, now);
      this.applyBalance(user, user.points + delta, now, reason);
    },
    changed: () => {
      this.scheduleSave();
      this.options.onLongBetsChange?.();
      this.notifyBalanceChange();
    },
    templates: () => this.options.getTemplates?.(),
    currency: () => this.options.getCurrency?.() ?? 'Coins',
  });
  private readonly wishes = new Map<string, StreamerWish>();
  private readonly pendingRewards = new Map<number, RewardDebit[]>();
  private nextRewardId = 0;
  private readonly history = new Map<string, ChatbotPointEntry[]>();
  private readonly users = new Map<string, ChatbotUserRecord>();
  private savePromise = Promise.resolve(true);
  private dirty = false;

  constructor(
    private readonly path: string,
    private readonly logger: Logger,
    private readonly options: ChatbotPointsStoreOptions = {},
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
          daily_day: sanitizeNonNegativeInt(user.daily_day),
          daily_streak: sanitizeNonNegativeInt(user.daily_streak),
          last_seen_at: sanitizeNonNegativeInt(user.last_seen_at),
          last_interval_award_at: sanitizeNonNegativeInt(user.last_interval_award_at),
          last_message_award_at: sanitizeNonNegativeInt(user.last_message_award_at),
        });
      }
      for (const [channelId, entries] of Object.entries(parsed.history ?? {})) {
        if (this.users.has(channelId) && Array.isArray(entries)) {
          this.history.set(channelId, entries.slice(-POINT_HISTORY_LIMIT));
        }
      }
      this.longbets.load(parsed.longbets ?? []);
      for (const wish of parsed.wishes ?? []) {
        if (wish && this.users.has(wish.channelId) && Number.isSafeInteger(wish.amount) && wish.amount > 0) {
          this.wishes.set(wish.id, wish);
        }
      }
      for (const debits of parsed.pending_rewards ?? []) {
        if (Array.isArray(debits)) this.refundReward(debits, Date.now());
      }
      if (parsed.pending_rewards?.length) this.scheduleSave();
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

  pointHistory(channelId: string): ChatbotPointEntry[] {
    return (this.history.get(channelId) ?? []).slice().reverse().map((entry) => ({ ...entry }));
  }

  private applyBalance(record: ChatbotUserRecord, balance: number, atMs: number, reason: string): void {
    const delta = balance - record.points;
    record.points = balance;
    if (delta === 0) return;
    const entries = this.history.get(record.channel_id) ?? [];
    entries.push({ at_ms: atMs, delta, balance, reason });
    if (entries.length > POINT_HISTORY_LIMIT) entries.shift();
    this.history.set(record.channel_id, entries);
  }

  reserveReward(debits: RewardDebit[], reason: string, nowMs: number): number {
    const id = ++this.nextRewardId;
    this.pendingRewards.set(id, debits);
    for (const debit of debits) {
      this.adjustPoints(debit.channelId, debit.displayName, -debit.amount, nowMs, reason);
    }
    return id;
  }

  settleReward(id: number, success: boolean, nowMs: number): void {
    const debits = this.pendingRewards.get(id);
    if (!debits) return;
    this.pendingRewards.delete(id);
    if (!success) this.refundReward(debits, nowMs);
    this.scheduleSave();
    if (!success) this.notifyBalanceChange();
  }

  private refundReward(debits: RewardDebit[], nowMs: number): void {
    for (const debit of debits) {
      const record = this.users.get(debit?.channelId);
      if (record && Number.isSafeInteger(debit.amount) && debit.amount > 0) {
        this.applyBalance(record, record.points + debit.amount, nowMs, 'refund');
      }
    }
  }

  setPoints(channelId: string, displayName: string, points: number, nowMs = Date.now()): ChatbotUserRecord {
    const record = this.ensureUser(channelId, displayName, nowMs);
    this.applyBalance(record, sanitizeNonNegativeInt(points), nowMs, 'setpoints');
    record.last_seen_at = nowMs;
    this.scheduleSave();
    this.notifyBalanceChange();
    return { ...record };
  }

  pendingWishes() {
    return [...this.wishes.values()].map(({ id, handle, displayName, amount, createdAt }) =>
      ({ id, handle, displayName, amount, createdAt }));
  }

  // Persist the request and its debit in the same atomic points snapshot.
  submitWish(channelId: string, displayName: string, handle: string, amount: number, now: number) {
    for (const wish of this.wishes.values()) {
      if (wish.handle === handle) return 'duplicate';
      if (wish.channelId === channelId) return 'pending';
    }
    if (this.wishes.size >= 100) return 'full';
    if (this.getPoints(channelId) < amount) return 'insufficient';
    const id = randomUUID();
    this.wishes.set(id, { id, channelId, displayName, handle, amount, createdAt: now });
    this.adjustPoints(channelId, displayName, -amount, now, 'wunsch');
    return 'submitted';
  }

  resolveWish(id: string, decision: 'accept' | 'reject', now = Date.now()) {
    const wish = this.wishes.get(id);
    if (!wish) return false;
    this.wishes.delete(id);
    if (decision === 'reject') {
      this.adjustPoints(wish.channelId, wish.displayName, wish.amount, now, 'refund');
    } else this.scheduleSave();
    return true;
  }

  dailyBonus(channelId: string, name: string, now: number, base: number, bonus: number, claim: boolean) {
    const record = this.ensureUser(channelId, name, now);
    // Compare Berlin calendar days independently of daylight saving transitions.
    const date = berlinDate.format(now);
    const day = Date.parse(date) / 86_400_000;
    const last = record.daily_day ?? -Infinity;
    let streak = day - last <= 1 ? record.daily_streak ?? 0 : 0;
    let points = 0;
    if (claim && day > last) {
      points = base + Math.min(streak, 6) * bonus;
      record.daily_day = day;
      record.daily_streak = ++streak;
      this.adjustPoints(channelId, name, points, now, 'daily');
    }
    return { streak, points };
  }

  adjustPoints(
    channelId: string,
    displayName: string,
    delta: number,
    nowMs = Date.now(),
    reason = 'addpoints',
  ): ChatbotUserRecord {
    const record = this.ensureUser(channelId, displayName, nowMs);
    this.applyBalance(record, Math.max(0, record.points + Math.trunc(delta)), nowMs, reason);
    record.last_seen_at = nowMs;
    this.scheduleSave();
    this.notifyBalanceChange();
    return { ...record };
  }

  creditAirdrop(channelIds: string[], amount: number, nowMs: number): number | null {
    if (!Number.isSafeInteger(amount) || amount <= 0) return null;
    const recipients: ChatbotUserRecord[] = [];
    for (const channelId of new Set(channelIds)) {
      const record = this.users.get(channelId);
      if (!record) continue;
      if (!Number.isSafeInteger(record.points + amount)) return null;
      recipients.push(record);
    }
    for (const record of recipients) {
      this.applyBalance(record, record.points + amount, nowMs, 'airdrop');
    }
    if (recipients.length > 0) {
      this.scheduleSave();
      this.notifyBalanceChange();
    }
    return recipients.length;
  }

  /**
   * Transfers `amount` points from `fromChannelId` to an existing user `toChannelId`.
   * Never creates a new database entry for the recipient.
   */
  transferPoints(
    fromChannelId: string,
    fromDisplayName: string,
    toChannelId: string,
    amount: number,
    nowMs = Date.now(),
  ): ChatbotTransferResult {
    if (!Number.isSafeInteger(amount) || amount <= 0) {
      return { ok: false, reason: 'invalid_amount', balance: this.getPoints(fromChannelId) };
    }
    const toRecord = this.users.get(toChannelId);
    if (!toRecord) {
      return { ok: false, reason: 'not_found', balance: this.getPoints(fromChannelId) };
    }
    if (fromChannelId === toChannelId) {
      return { ok: false, reason: 'self', balance: this.getPoints(fromChannelId) };
    }
    const fromRecord = this.users.get(fromChannelId);
    const balance = fromRecord?.points ?? 0;
    if (!fromRecord || balance < amount) {
      return { ok: false, reason: 'insufficient_funds', balance };
    }

    if (fromDisplayName && fromRecord.display_name !== fromDisplayName) {
      fromRecord.display_name = fromDisplayName;
    }
    fromRecord.last_seen_at = nowMs;
    this.applyBalance(fromRecord, fromRecord.points - amount, nowMs, 'give_out');
    this.applyBalance(toRecord, toRecord.points + amount, nowMs, 'give_in');
    this.scheduleSave();
    this.notifyBalanceChange();
    return { ok: true, from: { ...fromRecord }, to: { ...toRecord } };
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
    const prevName = this.users.get(channelId)?.display_name;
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
      this.applyBalance(record, record.points + awarded, options.nowMs, 'activity');
    }
    this.scheduleSave();
    if (awarded > 0 || (prevName !== undefined && prevName !== record.display_name)) {
      this.notifyBalanceChange();
    }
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
    reason = 'game',
  ): ChatbotUserRecord {
    const record = this.ensureUser(channelId, displayName, nowMs);
    record.games_played += 1;
    record.total_wagered += sanitizeNonNegativeInt(wager);
    if (netDelta > 0) {
      record.wins += 1;
    } else if (netDelta < 0) {
      record.losses += 1;
    }
    this.applyBalance(record, Math.max(0, record.points + Math.trunc(netDelta)), nowMs, reason);
    record.last_seen_at = nowMs;
    this.scheduleSave();
    this.notifyBalanceChange();
    return { ...record };
  }

  lookupIdentifier(identifier: string): ChatbotIdentifierLookup {
    const trimmed = identifier.trim();
    if (!trimmed) return { status: 'not_found' };
    const direct = this.users.get(trimmed);
    if (direct) return { status: 'found', user: { ...direct } };

    const normalized = trimmed.replace(/^@/, '').replace(/\s+/g, ' ').toLowerCase();
    let match: ChatbotUserRecord | undefined;
    for (const user of this.users.values()) {
      const name = user.display_name.trim().replace(/^@/, '').replace(/\s+/g, ' ').toLowerCase();
      if (name !== normalized) continue;
      if (match) return { status: 'ambiguous' };
      match = user;
    }
    return match ? { status: 'found', user: { ...match } } : { status: 'not_found' };
  }

  /** Finds a user by channel ID or unique case-insensitive display name. */
  findByIdentifier(identifier: string): ChatbotUserRecord | undefined {
    const result = this.lookupIdentifier(identifier);
    return result.status === 'found' ? result.user : undefined;
  }

  private notifyBalanceChange(): void {
    this.options.onBalanceChange?.();
  }

  leaderboard(
    limit = 10,
    query = '',
    exclude?: (user: ChatbotUserRecord) => boolean,
  ): ChatbotUserRecord[] {
    const q = query.trim().toLowerCase();
    const list = [...this.users.values()].filter((user) => {
      if (exclude?.(user)) return false;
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
      if (!this.dirty) return true;
      this.dirty = false;
      const snapshot: ChatbotPointsDocument = {
        version: 1,
        users: [...this.users.values()].map((user) => ({ ...user })),
        history: Object.fromEntries([...this.history].map(([id, entries]) => [id, [...entries]])),
        longbets: this.longbets.snapshot(),
        wishes: [...this.wishes.values()],
        pending_rewards: [...this.pendingRewards.values()],
      };
      try {
        await writeJsonFileAsync(this.path, snapshot);
        return true;
      } catch (error) {
        this.dirty = true;
        this.logger.warn(
          { err: error instanceof Error ? error.message : String(error), path: this.path },
          'Chatbot points store could not be written',
        );
        return false;
      }
    });
  }

  async flush(requireSaved = false): Promise<void> {
    const saved = await this.savePromise;
    if (requireSaved && !saved) throw new Error('Chatbot points store has unsaved changes');
  }
}

function sanitizeNonNegativeInt(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  return Math.max(0, Math.trunc(value));
}
