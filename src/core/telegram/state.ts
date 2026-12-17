import { existsSync } from 'node:fs';
import type { Logger } from 'pino';
import { readJsonFile, writeJsonFile } from '../../utils/fs.js';

export interface PinnedDashboardRef {
  chatId: number;
  messageId: number;
  threadId?: number;
}

export interface PersistedTelegramState {
  pinnedMessage: PinnedDashboardRef | null;
}

/**
 * Persists lightweight Telegram bot runtime state (such as the pinned live
 * dashboard message) across restarts without storing secrets.
 */
export class TelegramBotStateStore {
  private loaded = false;
  private state: PersistedTelegramState = { pinnedMessage: null };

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
