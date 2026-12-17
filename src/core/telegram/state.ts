import { existsSync } from 'node:fs';
import type { Logger } from 'pino';
import { readJsonFile, writeJsonFile } from '../../utils/fs.js';
import { isTelegramTopicKey, type TelegramTopicKey } from './topics.js';

export interface PinnedDashboardRef {
  chatId: number;
  messageId: number;
  threadId?: number;
}

export type ChatTopicsMap = Partial<Record<TelegramTopicKey, number>>;

export interface PersistedTelegramState {
  pinnedMessage: PinnedDashboardRef | null;
  topics: Record<string, ChatTopicsMap>;
}

/**
 * Persists lightweight Telegram bot runtime state (pinned live dashboard
 * message and per-chat private-topic thread IDs) across restarts.
 */
export class TelegramBotStateStore {
  private loaded = false;
  private state: PersistedTelegramState = { pinnedMessage: null, topics: {} };

  constructor(
    private readonly filePath: string | null,
    private readonly logger: Logger,
  ) {}

  getPinned(): PinnedDashboardRef | null {
    this.load();
    return this.state.pinnedMessage ? { ...this.state.pinnedMessage } : null;
  }

  setPinned(ref: PinnedDashboardRef | null): void {
    this.load();
    this.state.pinnedMessage = ref ? { ...ref } : null;
    this.persist();
  }

  getTopics(chatId: number): ChatTopicsMap {
    this.load();
    return { ...(this.state.topics[String(chatId)] ?? {}) };
  }

  getTopicThreadId(chatId: number, key: TelegramTopicKey): number | undefined {
    this.load();
    return this.state.topics[String(chatId)]?.[key];
  }

  setTopicThreadId(chatId: number, key: TelegramTopicKey, threadId: number | null): void {
    this.load();
    const idKey = String(chatId);
    const current = { ...(this.state.topics[idKey] ?? {}) };
    if (threadId === null || !Number.isFinite(threadId) || threadId <= 0) {
      delete current[key];
    } else {
      current[key] = threadId;
    }
    if (Object.keys(current).length === 0) {
      delete this.state.topics[idKey];
    } else {
      this.state.topics[idKey] = current;
    }
    this.persist();
  }

  setTopics(chatId: number, map: ChatTopicsMap): void {
    this.load();
    const idKey = String(chatId);
    const clean: ChatTopicsMap = {};
    for (const [k, v] of Object.entries(map)) {
      if (isTelegramTopicKey(k) && typeof v === 'number' && Number.isFinite(v) && v > 0) {
        clean[k] = v;
      }
    }
    if (Object.keys(clean).length === 0) {
      delete this.state.topics[idKey];
    } else {
      this.state.topics[idKey] = clean;
    }
    this.persist();
  }

  clearTopics(chatId: number): void {
    this.load();
    delete this.state.topics[String(chatId)];
    this.persist();
  }

  invalidateThreadId(chatId: number, threadId: number): TelegramTopicKey[] {
    this.load();
    const idKey = String(chatId);
    const current = this.state.topics[idKey];
    if (!current) return [];
    const removed: TelegramTopicKey[] = [];
    for (const [k, v] of Object.entries(current)) {
      if (isTelegramTopicKey(k) && v === threadId) {
        removed.push(k);
        delete current[k];
      }
    }
    if (removed.length > 0) {
      if (Object.keys(current).length === 0) delete this.state.topics[idKey];
      this.persist();
    }
    return removed;
  }

  listTopicChatIds(): number[] {
    this.load();
    return Object.keys(this.state.topics)
      .map(Number)
      .filter((id) => Number.isFinite(id) && Object.keys(this.state.topics[String(id)] ?? {}).length > 0);
  }

  private load(): void {
    if (this.loaded) return;
    this.loaded = true;
    if (!this.filePath || !existsSync(this.filePath)) return;
    const raw = readJsonFile<Partial<PersistedTelegramState> | null>(this.filePath, null);
    if (!raw || typeof raw !== 'object') return;
    const p = raw.pinnedMessage;
    if (
      p &&
      typeof p === 'object' &&
      typeof p.chatId === 'number' &&
      typeof p.messageId === 'number'
    ) {
      this.state.pinnedMessage = {
        chatId: p.chatId,
        messageId: p.messageId,
        ...(typeof p.threadId === 'number' ? { threadId: p.threadId } : {}),
      };
    }
    if (raw.topics && typeof raw.topics === 'object') {
      const parsedTopics: Record<string, ChatTopicsMap> = {};
      for (const [chatKey, map] of Object.entries(raw.topics)) {
        if (!map || typeof map !== 'object') continue;
        const clean: ChatTopicsMap = {};
        for (const [topicKey, threadId] of Object.entries(map)) {
          if (
            isTelegramTopicKey(topicKey) &&
            typeof threadId === 'number' &&
            Number.isFinite(threadId) &&
            threadId > 0
          ) {
            clean[topicKey] = threadId;
          }
        }
        if (Object.keys(clean).length > 0) {
          parsedTopics[chatKey] = clean;
        }
      }
      this.state.topics = parsedTopics;
    }
  }

  private persist(): void {
    if (!this.filePath) return;
    try {
      writeJsonFile(this.filePath, this.state);
    } catch (error) {
      this.logger.warn(
        { err: error instanceof Error ? error.message : String(error) },
        'Telegram-Status konnte nicht gespeichert werden',
      );
    }
  }
}
