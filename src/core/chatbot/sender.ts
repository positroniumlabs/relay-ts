import type { Logger } from 'pino';
import { YouTubeApiError, insertLiveChatMessage } from '../youtube/client.js';
import type { YouTubeQuotaTracker } from '../youtube/quota-tracker.js';
import { ptDateKey } from '../youtube/service-types.js';
import type { OutboundReply } from './games.js';
import { NIGHTBOT_MAX_MESSAGE_LENGTH, NIGHTBOT_MIN_SEND_INTERVAL_MS, NightbotApiError } from './nightbot.js';
import {
  YOUTUBE_CHAT_MAX_LENGTH,
  YOUTUBE_LIVE_CHAT_INSERT_COST,
  type ChatBotPriority,
  type ChatbotConfig,
} from './types.js';

const PRIORITY_RANK: Record<ChatBotPriority, number> = {
  heist_result: 4,
  mod: 3,
  reward: 2,
  game: 1,
  info: 0,
};

const MAX_QUEUE_SIZE = 50;
const MAX_RECENT_LOGS = 100;
const MAX_SENT_IDS = 500;

export interface ChatBotLogEntry {
  at_ms: number;
  direction: 'out' | 'dropped' | 'dry_run';
  command: string;
  triggered_by: string;
  text: string;
  reason?: string;
}

export interface ChatBotSenderStats {
  sent_today: number;
  quota_used_today: number;
  daily_quota_budget: number;
  dropped_budget: number;
  dropped_queue: number;
  queue_depth: number;
  dry_run_count: number;
  reset_date_pt: string;
}

export interface ChatBotSenderOptions {
  logger: Logger;
  quotaTracker: YouTubeQuotaTracker;
  getConfig: () => ChatbotConfig;
  getTarget: () => Promise<{ accessToken: string; liveChatId: string } | null>;
  sendNightbotMessage?: (text: string, chatId?: string) => Promise<void>;
  onBeforeSend?: (text: string) => void;
  onSentMessageId?: (messageId: string) => void;
  insertMessageImpl?: typeof insertLiveChatMessage;
  now?: () => number;
}

/**
 * Truncates a string to at most `maxLength` Unicode codepoints without splitting surrogate pairs
 * (important for emoji-heavy `!slots` replies hitting YouTube's 200-char limit).
 */
export function truncateChatMessage(text: string, maxLength = YOUTUBE_CHAT_MAX_LENGTH): string {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  const points = Array.from(cleaned);
  if (points.length <= maxLength) return cleaned;
  return `${points.slice(0, Math.max(0, maxLength - 1)).join('')}…`;
}

/**
 * Priority outbound dispatcher for `liveChatMessages.insert` with:
 * - hard `daily_quota_budget` guard (reserves headroom for RELAY broadcast management)
 * - `dry_run` mode (0 API units, logs to dashboard ring buffer)
 * - global rate limiting (`globalCooldownSeconds`)
 * - 200-char truncation & echo-ID tracking
 */
export class ChatBotSender {
  private readonly now: () => number;
  private readonly insertImpl: typeof insertLiveChatMessage;
  private readonly queue: OutboundReply[] = [];
  private readonly logs: ChatBotLogEntry[] = [];
  private readonly sentIds = new Set<string>();
  private readonly sentIdOrder: string[] = [];
  private readonly retriedItems = new WeakSet<OutboundReply>();

  private quotaDatePt: string;
  private quotaUsedToday = 0;
  private sentToday = 0;
  private droppedBudget = 0;
  private droppedQueue = 0;
  private dryRunCount = 0;
  private lastSendAtMs = 0;
  private nightbotRetryAtMs = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private draining = false;

  constructor(private readonly options: ChatBotSenderOptions) {
    this.now = options.now ?? (() => Date.now());
    this.insertImpl = options.insertMessageImpl ?? insertLiveChatMessage;
    this.quotaDatePt = ptDateKey(this.now());
  }

  private ensureDate(): void {
    const today = ptDateKey(this.now());
    if (today !== this.quotaDatePt) {
      this.quotaDatePt = today;
      this.quotaUsedToday = 0;
      this.sentToday = 0;
      this.droppedBudget = 0;
      this.droppedQueue = 0;
    }
  }

  wasSentByBot(messageId: string): boolean {
    return this.sentIds.has(messageId);
  }

  queueDepth(): number {
    this.discardStale();
    return this.queue.length;
  }

  getStats(): ChatBotSenderStats {
    this.ensureDate();
    return {
      sent_today: this.sentToday,
      quota_used_today: this.quotaUsedToday,
      daily_quota_budget: this.options.getConfig().dailyQuotaBudget,
      dropped_budget: this.droppedBudget,
      dropped_queue: this.droppedQueue,
      queue_depth: this.queueDepth(),
      dry_run_count: this.dryRunCount,
      reset_date_pt: this.quotaDatePt,
    };
  }

  getLogs(limit = 50): ChatBotLogEntry[] {
    return this.logs.slice(-Math.max(1, limit)).reverse();
  }

  enqueue(reply: OutboundReply): void {
    this.ensureDate();
    const config = this.options.getConfig();
    const maxLength = config.chatProvider === 'nightbot' && reply.command === 'shop'
      ? NIGHTBOT_MAX_MESSAGE_LENGTH
      : YOUTUBE_CHAT_MAX_LENGTH;
    const text = truncateChatMessage(reply.text, maxLength);
    if (!text) return;

    const normalized: OutboundReply = { ...reply, text };

    if (config.dryRun) {
      this.dryRunCount += 1;
      this.recordLog({
        at_ms: this.now(),
        direction: 'dry_run',
        command: normalized.command,
        triggered_by: normalized.triggeredBy,
        text: normalized.text,
      });
      this.options.logger.info(
        { command: normalized.command, text: normalized.text },
        'Chatbot dry-run reply',
      );
      return;
    }

    // Batch confirmations waiting for the same Nightbot send slot.
    if (config.chatProvider === 'nightbot' && normalized.command === 'longbet_join') {
      const previous = this.queue.at(-1);
      if (previous?.command === normalized.command) {
        const combined = previous.text + ' · ' + normalized.text;
        if (Array.from(combined).length <= 190) {
          previous.text = combined;
          return;
        }
      }
    }

    this.discardStale();
    if (this.queue.length >= MAX_QUEUE_SIZE) {
      // Drop the lowest-priority queued item if the incoming reply outranks it.
      let lowestIndex = 0;
      for (let i = 1; i < this.queue.length; i++) {
        if (PRIORITY_RANK[this.queue[i]!.priority] < PRIORITY_RANK[this.queue[lowestIndex]!.priority]) {
          lowestIndex = i;
        }
      }
      if (PRIORITY_RANK[normalized.priority] > PRIORITY_RANK[this.queue[lowestIndex]!.priority]) {
        const evicted = this.queue.splice(lowestIndex, 1)[0]!;
        this.droppedQueue += 1;
        this.recordLog({
          at_ms: this.now(),
          direction: 'dropped',
          command: evicted.command,
          triggered_by: evicted.triggeredBy,
          text: evicted.text,
          reason: 'queue_full',
        });
      } else {
        this.droppedQueue += 1;
        this.recordLog({
          at_ms: this.now(),
          direction: 'dropped',
          command: normalized.command,
          triggered_by: normalized.triggeredBy,
          text: normalized.text,
          reason: 'queue_full',
        });
        return;
      }
    }

    this.queue.push(normalized);
    this.scheduleDrain();
  }

  /** Immediately attempts to send queued messages (useful in tests). */
  async flush(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    while (this.queue.length > 0) {
      await this.drainOne();
    }
  }

  stop(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.queue.length = 0;
  }

  private scheduleDrain(): void {
    if (this.timer || this.draining || this.queue.length === 0) return;
    const config = this.options.getConfig();
    const nightbot = config.chatProvider === 'nightbot';
    const minIntervalMs = Math.max(config.globalCooldownSeconds * 1000, nightbot ? NIGHTBOT_MIN_SEND_INTERVAL_MS : 0);
    const nextSend = Math.max(this.lastSendAtMs + minIntervalMs, nightbot ? this.nightbotRetryAtMs : 0);
    const waitMs = Math.max(0, nextSend - this.now());

    this.timer = setTimeout(() => {
      this.timer = null;
      void this.drainOne().finally(() => {
        if (this.queue.length > 0) this.scheduleDrain();
      });
    }, waitMs);
    this.timer.unref?.();
  }

  private popHighestPriority(): OutboundReply | undefined {
    if (this.queue.length === 0) return undefined;
    let bestIndex = 0;
    for (let i = 1; i < this.queue.length; i++) {
      if (PRIORITY_RANK[this.queue[i]!.priority] > PRIORITY_RANK[this.queue[bestIndex]!.priority]) {
        bestIndex = i;
      }
    }
    return this.queue.splice(bestIndex, 1)[0];
  }

  private discardStale(): void {
    for (let i = this.queue.length - 1; i >= 0; i--) {
      if (this.queue[i]!.isCurrent?.() === false) this.queue.splice(i, 1);
    }
  }

  private async drainOne(): Promise<void> {
    if (this.draining) return;
    this.ensureDate();
    this.discardStale();
    const item = this.popHighestPriority();
    if (!item) return;

    const config = this.options.getConfig();
    if (config.chatProvider === 'nightbot') {
      await this.drainNightbot(item, config);
      return;
    }

    const globalStatus = this.options.quotaTracker.status();
    if (
      globalStatus.exhausted ||
      (config.dailyQuotaBudget > 0 &&
        this.quotaUsedToday + YOUTUBE_LIVE_CHAT_INSERT_COST > config.dailyQuotaBudget)
    ) {
      this.droppedBudget += 1;
      this.recordLog({
        at_ms: this.now(),
        direction: 'dropped',
        command: item.command,
        triggered_by: item.triggeredBy,
        text: item.text,
        reason: globalStatus.exhausted ? 'quota_exhausted' : 'chatbot_budget_reached',
      });
      return;
    }

    this.draining = true;
    try {
      const target = await this.options.getTarget();
      if (!target) {
        this.recordLog({
          at_ms: this.now(),
          direction: 'dropped',
          command: item.command,
          triggered_by: item.triggeredBy,
          text: item.text,
          reason: 'no_active_live_chat',
        });
        return;
      }

      if (item.isCurrent?.() === false) return;
      const result = await this.insertImpl(target.accessToken, target.liveChatId, item.text);
      this.lastSendAtMs = this.now();
      this.sentToday += 1;
      this.quotaUsedToday += YOUTUBE_LIVE_CHAT_INSERT_COST;
      this.options.quotaTracker.recordQuota(YOUTUBE_LIVE_CHAT_INSERT_COST);

      if (result.id) {
        this.rememberSentId(result.id);
        this.options.onSentMessageId?.(result.id);
      }

      this.recordLog({
        at_ms: this.lastSendAtMs,
        direction: 'out',
        command: item.command,
        triggered_by: item.triggeredBy,
        text: item.text,
      });
    } catch (error) {
      this.options.quotaTracker.markQuotaIfExhausted(error);
      const reason =
        error instanceof YouTubeApiError
          ? error.reason
          : error instanceof Error
            ? error.message
            : String(error);
      this.options.logger.warn(
        { err: reason, command: item.command },
        'Chatbot failed to send YouTube live chat message',
      );
      this.recordLog({
        at_ms: this.now(),
        direction: 'dropped',
        command: item.command,
        triggered_by: item.triggeredBy,
        text: item.text,
        reason,
      });
    } finally {
      this.draining = false;
    }
  }

  private async drainNightbot(item: OutboundReply, config: ChatbotConfig): Promise<void> {
    if (!this.options.sendNightbotMessage) {
      this.recordLog({
        at_ms: this.now(),
        direction: 'dropped',
        command: item.command,
        triggered_by: item.triggeredBy,
        text: item.text,
        reason: 'nightbot_unavailable',
      });
      return;
    }

    // Bundle only at dispatch so refunded receipts can expire independently.
    const batch = [item];
    let combinedText = item.text;
    const joining = item.command === 'heist_join' || item.command === 'raid_join';
    const retry = this.retriedItems.has(item);
    const limit = item.priority === 'reward' ? NIGHTBOT_MAX_MESSAGE_LENGTH : YOUTUBE_CHAT_MAX_LENGTH;
    if (joining || item.priority === 'info' || item.priority === 'reward') {
      while (joining || batch.length < 3) {
        const nextIdx = this.queue.findIndex(
          (queued) =>
            (joining ? queued.command === item.command : queued.priority === item.priority) &&
            this.retriedItems.has(queued) === retry &&
            Array.from(`${combinedText} · ${queued.text}`).length <= limit,
        );
        if (nextIdx < 0) break;
        const nextItem = this.queue.splice(nextIdx, 1)[0]!;
        combinedText += ` · ${nextItem.text}`;
        batch.push(nextItem);
      }
    }

    this.draining = true;
    try {
      this.options.onBeforeSend?.(combinedText);
      await this.options.sendNightbotMessage(
        combinedText,
        config.nightbot.chatId || undefined,
      );
      this.lastSendAtMs = this.now();
      this.sentToday += 1;
      this.recordLog({
        at_ms: this.lastSendAtMs,
        direction: 'out',
        command: item.command,
        triggered_by: item.triggeredBy,
        text: combinedText,
        ...(batch.length > 1 ? { reason: `bundled:${batch.length}` } : {}),
      });
    } catch (error) {
      if (error instanceof NightbotApiError && error.statusCode === 429) {
        this.lastSendAtMs = this.now();
        this.nightbotRetryAtMs = this.lastSendAtMs + Math.max(NIGHTBOT_MIN_SEND_INTERVAL_MS, error.retryAfterMs ?? 0);
        this.discardStale();
        if (!retry && this.queue.length + batch.length <= MAX_QUEUE_SIZE) {
          for (const reply of batch) this.retriedItems.add(reply);
          this.queue.push(...batch);
          return;
        }
      }
      const reason =
        error instanceof NightbotApiError
          ? error.nightbotMessage
          : error instanceof Error
            ? error.message
            : String(error);
      this.options.logger.warn(
        { err: reason, command: item.command },
        'Chatbot failed to send Nightbot message',
      );
      this.recordLog({
        at_ms: this.now(),
        direction: 'dropped',
        command: item.command,
        triggered_by: item.triggeredBy,
        text: combinedText,
        reason,
      });
    } finally {
      this.draining = false;
    }
  }

  private rememberSentId(id: string): void {
    if (this.sentIds.has(id)) return;
    this.sentIds.add(id);
    this.sentIdOrder.push(id);
    if (this.sentIdOrder.length > MAX_SENT_IDS) {
      const oldest = this.sentIdOrder.shift();
      if (oldest) this.sentIds.delete(oldest);
    }
  }

  private recordLog(entry: ChatBotLogEntry): void {
    this.logs.push(entry);
    if (this.logs.length > MAX_RECENT_LOGS) {
      this.logs.shift();
    }
  }
}
