import { AsyncLocalStorage } from 'node:async_hooks';
import type { Logger } from 'pino';
import type { TelegramApiClient } from '../api.js';
import { isMessageNotModifiedError, isThreadNotFoundError } from '../api.js';
import type { TelegramAuthStore } from '../auth-store.js';
import { ConfirmationStore, type PendingAction } from '../confirmations.js';
import { ConversationStore } from '../conversations.js';
import { buildConfirmationKeyboard, makeForceReply } from '../keyboards.js';
import type { RefStore } from '../refs.js';
import type { TelegramBotStateStore } from '../state.js';
import type {
  TelegramBotOptions,
  TelegramCallbackQuery,
  TelegramChatAction,
  TelegramControl,
  TelegramInlineKeyboardMarkup,
  TelegramMessage,
  TelegramReplyMarkup,
  TelegramUser,
} from '../types.js';
import { escapeHtml } from '../views.js';

export interface YouTubeDraft {
  title: string;
  start: string;
  privacy: 'public' | 'unlisted' | 'private';
}

export interface PendingUpload {
  fileId: string;
  filename: string;
  kind: 'video' | 'image';
  size: number;
}

export function errorName(error: unknown): string {
  if (error instanceof Error) {
    if (error.name === 'AbortError' || error.message === 'timeout') return 'timeout';
    return error.message.slice(0, 160);
  }
  return String(error).slice(0, 160);
}

interface ThreadContext {
  chatId: number;
  threadId?: number;
}

export class BotHandlerContext {
  public readonly allowed: Set<number>;
  public readonly confirmations = new ConfirmationStore();
  public readonly conversations = new ConversationStore();
  public readonly logFilters = new Map<number, { level?: string; q?: string; page: number }>();
  public readonly listPages = new Map<string, number>();
  public readonly sessionRefs = new Map<string, string>();
  public readonly youtubeDrafts = new Map<number, YouTubeDraft>();
  public readonly pendingUploads = new Map<number, PendingUpload>();
  public hasTopicsEnabled = false;
  public botUsername = '';
  private sessionRefSeq = 0;
  private readonly threadStorage = new AsyncLocalStorage<ThreadContext>();

  constructor(
    public readonly api: TelegramApiClient,
    public readonly options: TelegramBotOptions,
    public readonly auth: TelegramAuthStore,
    public readonly logger: Logger,
    public readonly refs: RefStore,
    public readonly stateStore: TelegramBotStateStore,
  ) {
    this.allowed = new Set(options.allowedUserIds);
  }

  get control(): TelegramControl | undefined {
    return this.options.control;
  }

  isAllowed(user: TelegramUser): boolean {
    return !user.is_bot && this.allowed.has(user.id);
  }

  userLabel(user: TelegramUser): string {
    if (user.username) return `@${user.username}`;
    return [user.first_name, user.last_name].filter(Boolean).join(' ') || 'Telegram';
  }

  runInThread<T>(chatId: number, threadId: number | undefined, fn: () => Promise<T>): Promise<T> {
    return this.threadStorage.run({ chatId, threadId }, fn);
  }

  currentThreadId(chatId?: number): number | undefined {
    const active = this.threadStorage.getStore();
    if (!active) return undefined;
    if (chatId !== undefined && active.chatId !== chatId) return undefined;
    return active.threadId;
  }

  nextSessionRef(sessionId: string): string {
    const ref = `s${++this.sessionRefSeq}`;
    this.sessionRefs.set(ref, sessionId);
    return ref;
  }

  getPage(chatId: number, key: string): number {
    return this.listPages.get(`${chatId}:${key}`) ?? 0;
  }

  setPage(chatId: number, key: string, page: number): number {
    const normalized = Math.max(0, page);
    this.listPages.set(`${chatId}:${key}`, normalized);
    return normalized;
  }

  private resolveThreadId(chatId: number, explicit?: number): number | undefined {
    return explicit ?? this.currentThreadId(chatId);
  }

  async sendChatAction(
    chatId: number,
    action: TelegramChatAction,
    threadId?: number,
  ): Promise<void> {
    const resolvedThread = this.resolveThreadId(chatId, threadId);
    try {
      await this.api.sendChatAction({
        chat_id: chatId,
        ...(resolvedThread ? { message_thread_id: resolvedThread } : {}),
        action,
      });
    } catch {
      /* action indicator is best-effort */
    }
  }

  async react(chatId: number, messageId: number | undefined, emoji: string): Promise<void> {
    if (!messageId) return;
    try {
      await this.api.setMessageReaction({
        chat_id: chatId,
        message_id: messageId,
        reaction: [{ type: 'emoji', emoji }],
      });
    } catch {
      /* reactions are best-effort */
    }
  }

  async sendMessage(
    chatId: number,
    text: string,
    replyMarkup?: TelegramReplyMarkup,
    opts?: {
      disableNotification?: boolean;
      threadId?: number;
      replyToMessageId?: number;
    },
  ): Promise<TelegramMessage | null> {
    const resolvedThread = this.resolveThreadId(chatId, opts?.threadId);
    const send = (thread?: number) =>
      this.api.sendMessage({
        chat_id: chatId,
        ...(thread ? { message_thread_id: thread } : {}),
        text,
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
        ...(opts?.disableNotification ? { disable_notification: true } : {}),
        ...(opts?.replyToMessageId
          ? { reply_parameters: { message_id: opts.replyToMessageId, allow_sending_without_reply: true } }
          : {}),
        ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
      });
    try {
      return await send(resolvedThread);
    } catch (error) {
      if (resolvedThread && isThreadNotFoundError(error)) {
        this.stateStore.invalidateThreadId(chatId, resolvedThread);
        try {
          return await send(undefined);
        } catch (retryErr) {
          this.logger.warn({ err: errorName(retryErr) }, 'Telegram-Nachricht fehlgeschlagen');
          return null;
        }
      }
      this.logger.warn({ err: errorName(error) }, 'Telegram-Nachricht fehlgeschlagen');
      return null;
    }
  }

  async sendPhoto(
    params: Parameters<TelegramApiClient['sendPhoto']>[0],
  ): Promise<TelegramMessage> {
    const resolvedThread = this.resolveThreadId(params.chat_id, params.message_thread_id);
    try {
      return await this.api.sendPhoto({
        ...params,
        ...(resolvedThread ? { message_thread_id: resolvedThread } : {}),
      });
    } catch (error) {
      if (resolvedThread && isThreadNotFoundError(error)) {
        this.stateStore.invalidateThreadId(params.chat_id, resolvedThread);
        const { message_thread_id: _ignored, ...rest } = params;
        return this.api.sendPhoto(rest);
      }
      throw error;
    }
  }

  async sendVideo(
    params: Parameters<TelegramApiClient['sendVideo']>[0],
  ): Promise<TelegramMessage> {
    const resolvedThread = this.resolveThreadId(params.chat_id, params.message_thread_id);
    try {
      return await this.api.sendVideo({
        ...params,
        ...(resolvedThread ? { message_thread_id: resolvedThread } : {}),
      });
    } catch (error) {
      if (resolvedThread && isThreadNotFoundError(error)) {
        this.stateStore.invalidateThreadId(params.chat_id, resolvedThread);
        const { message_thread_id: _ignored, ...rest } = params;
        return this.api.sendVideo(rest);
      }
      throw error;
    }
  }

  async sendDocument(
    params: Parameters<TelegramApiClient['sendDocument']>[0],
  ): Promise<TelegramMessage> {
    const resolvedThread = this.resolveThreadId(params.chat_id, params.message_thread_id);
    try {
      return await this.api.sendDocument({
        ...params,
        ...(resolvedThread ? { message_thread_id: resolvedThread } : {}),
      });
    } catch (error) {
      if (resolvedThread && isThreadNotFoundError(error)) {
        this.stateStore.invalidateThreadId(params.chat_id, resolvedThread);
        const { message_thread_id: _ignored, ...rest } = params;
        return this.api.sendDocument(rest);
      }
      throw error;
    }
  }

  async sendMediaGroup(
    params: Parameters<TelegramApiClient['sendMediaGroup']>[0],
  ): Promise<TelegramMessage[]> {
    const resolvedThread = this.resolveThreadId(params.chat_id, params.message_thread_id);
    try {
      return await this.api.sendMediaGroup({
        ...params,
        ...(resolvedThread ? { message_thread_id: resolvedThread } : {}),
      });
    } catch (error) {
      if (resolvedThread && isThreadNotFoundError(error)) {
        this.stateStore.invalidateThreadId(params.chat_id, resolvedThread);
        const { message_thread_id: _ignored, ...rest } = params;
        return this.api.sendMediaGroup(rest);
      }
      throw error;
    }
  }

  async editMessage(
    query: TelegramCallbackQuery,
    text: string,
    replyMarkup?: TelegramInlineKeyboardMarkup,
  ): Promise<void> {
    const message = query.message;
    if (!message) return;
    if (message.photo && message.photo.length > 0) {
      try {
        await this.api.deleteMessage({ chat_id: message.chat.id, message_id: message.message_id });
      } catch {
        /* ignore if message is too old to delete */
      }
      await this.sendMessage(message.chat.id, text, replyMarkup, {
        threadId: message.message_thread_id,
      });
      return;
    }
    try {
      await this.api.editMessageText({
        chat_id: message.chat.id,
        message_id: message.message_id,
        text,
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
        ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
      });
    } catch (error) {
      if (isMessageNotModifiedError(error)) return;
      this.logger.warn({ err: errorName(error) }, 'Telegram-Nachricht nicht bearbeitet');
    }
  }

  async showView(
    chatId: number,
    query: TelegramCallbackQuery | null,
    text: string,
    keyboard: TelegramInlineKeyboardMarkup,
  ): Promise<void> {
    if (query) {
      await this.editMessage(query, text, keyboard);
    } else {
      await this.sendMessage(chatId, text, keyboard);
    }
  }

  async answerCallback(id: string, text: string, showAlert = false): Promise<void> {
    try {
      await this.api.answerCallbackQuery({
        callback_query_id: id,
        ...(text ? { text: text.slice(0, 200) } : {}),
        ...(showAlert ? { show_alert: true } : {}),
      });
    } catch {
      /* callback answer is best-effort */
    }
  }

  async confirmAction(
    chatId: number,
    userId: number,
    label: string,
    action: PendingAction,
  ): Promise<void> {
    const nonce = this.confirmations.create(chatId, userId, action);
    await this.sendMessage(
      chatId,
      `⚠️ <b>BESTÄTIGUNG</b>\n\n${escapeHtml(label)}`,
      buildConfirmationKeyboard(`confirm:${nonce}`, `cancel:${nonce}`),
    );
  }

  async promptInput(
    chatId: number,
    userId: number,
    flow: string,
    promptText: string,
    placeholder: string,
    data: Record<string, string> = {},
  ): Promise<void> {
    this.conversations.start(chatId, userId, flow, data);
    await this.sendMessage(
      chatId,
      `${promptText}\n<i>Zum Abbrechen „abbrechen“ oder /cancel senden.</i>`,
      makeForceReply(placeholder),
    );
  }
}
