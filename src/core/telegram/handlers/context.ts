import type { Logger } from 'pino';
import type { TelegramApiClient } from '../api.js';
import { isMessageNotModifiedError } from '../api.js';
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

export class BotHandlerContext {
  public readonly allowed: Set<number>;
  public readonly confirmations = new ConfirmationStore();
  public readonly conversations = new ConversationStore();
  public readonly logFilters = new Map<number, { level?: string; q?: string; page: number }>();
  public readonly listPages = new Map<string, number>();
  public readonly sessionRefs = new Map<string, string>();
  public readonly youtubeDrafts = new Map<number, YouTubeDraft>();
  public readonly pendingUploads = new Map<number, PendingUpload>();
  private sessionRefSeq = 0;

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

  async sendChatAction(
    chatId: number,
    action: TelegramChatAction,
    threadId?: number,
  ): Promise<void> {
    try {
      await this.api.sendChatAction({
        chat_id: chatId,
        ...(threadId ? { message_thread_id: threadId } : {}),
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
    try {
      return await this.api.sendMessage({
        chat_id: chatId,
        ...(opts?.threadId ? { message_thread_id: opts.threadId } : {}),
        text,
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
        ...(opts?.disableNotification ? { disable_notification: true } : {}),
        ...(opts?.replyToMessageId
          ? { reply_parameters: { message_id: opts.replyToMessageId, allow_sending_without_reply: true } }
          : {}),
        ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
      });
    } catch (error) {
      this.logger.warn({ err: errorName(error) }, 'Telegram-Nachricht fehlgeschlagen');
      return null;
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
