import { timingSafeEqual } from 'node:crypto';
import type { Logger } from 'pino';
import type { StatusSnapshot } from '../events.js';
import { TelegramApiClient } from './api.js';
import { handleCallback } from './handlers/callbacks.js';
import { handleMessage, registerBotMetadata } from './handlers/commands.js';
import { BotHandlerContext, errorName } from './handlers/context.js';
import { handleInlineQuery } from './handlers/inline.js';
import { StatusNotifier } from './handlers/status-notifier.js';
import { RefStore } from './refs.js';
import { TelegramBotStateStore } from './state.js';
import { ensureAllAllowedUserTopics } from './topic-manager.js';
import type { TelegramTopicKey } from './topics.js';
import type {
  TelegramBotOptions,
  TelegramCallbackQuery,
  TelegramInlineQuery,
  TelegramMessage,
  TelegramUpdate,
} from './types.js';
import { escapeHtml } from './views.js';

export * from './types.js';
export { TelegramApiClient, TelegramApiError, isMessageNotModifiedError } from './api.js';
export * from './keyboards.js';
export * from './views.js';

const ALLOWED_UPDATES = [
  'message',
  'edited_message',
  'callback_query',
  'inline_query',
  'message_reaction',
];

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Modular Telegram Bot orchestrator for RELAY.
 *
 * Supports long-polling and optional webhook delivery, strictly enforcing
 * numeric user ID allow-lists and private-chat boundaries for auth flows.
 */
export class TelegramBot {
  private readonly logger: Logger;
  private readonly options: TelegramBotOptions;
  private readonly refs = new RefStore();
  private readonly stateStore: TelegramBotStateStore;
  private stopController = new AbortController();
  private api: TelegramApiClient;
  private ctx: BotHandlerContext;
  private notifier: StatusNotifier;

  private username = '';
  private offset = 0;
  private stopped = true;
  private loopPromise: Promise<void> | null = null;
  private subscription?: { unsubscribe(): void };

  constructor(options: TelegramBotOptions) {
    this.options = options;
    this.logger = options.logger;
    this.stateStore = new TelegramBotStateStore(options.stateFile ?? null, options.logger);
    this.api = this.createApiClient();
    this.ctx = new BotHandlerContext(
      this.api,
      this.options,
      this.options.auth,
      this.logger,
      this.refs,
      this.stateStore,
    );
    this.notifier = new StatusNotifier(this.ctx);
  }

  private createApiClient(): TelegramApiClient {
    return new TelegramApiClient(this.options.token, this.logger, {
      shutdownSignal: this.stopController.signal,
    });
  }

  get botUsername(): string {
    return this.username;
  }

  get connected(): boolean {
    return Boolean(this.username);
  }

  get webhookMode(): boolean {
    return Boolean(this.options.webhook?.url);
  }

  verifyWebhookSecret(secretHeader: string | undefined): boolean {
    const expected = this.options.webhook?.secretToken;
    if (!expected || !secretHeader) return false;
    const a = Buffer.from(secretHeader, 'utf8');
    const b = Buffer.from(expected, 'utf8');
    return a.length === b.length && timingSafeEqual(a, b);
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.stopController = new AbortController();
    this.api = this.createApiClient();
    this.ctx = new BotHandlerContext(
      this.api,
      this.options,
      this.options.auth,
      this.logger,
      this.refs,
      this.stateStore,
    );
    this.notifier = new StatusNotifier(this.ctx);
    this.subscription = this.options.bus?.observe().subscribe((event) => {
      this.notifier.handleSystemEvent(event);
    });
    if (this.options.webhook?.url) {
      this.loopPromise = this.initWebhook();
    } else {
      this.loopPromise = this.loop();
    }
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.stopController.abort();
    this.subscription?.unsubscribe();
    this.subscription = undefined;
    const loop = this.loopPromise;
    this.loopPromise = null;
    if (loop) await loop.catch(() => undefined);
  }

  async handleWebhookUpdate(update: TelegramUpdate): Promise<void> {
    if (this.stopped) return;
    await this.handleUpdate(update);
  }

  async sendAutomationMessage(params: {
    text: string;
    silent?: boolean;
    withPreview?: boolean;
    topic?: TelegramTopicKey;
  }): Promise<boolean> {
    const chatId = this.options.notify?.chatId ?? this.options.allowedUserIds[0];
    if (!chatId) return false;
    const preferredTopic = params.topic ?? 'alerts';
    const threadId =
      this.stateStore.getTopicThreadId(chatId, preferredTopic) ??
      this.stateStore.getTopicThreadId(chatId, 'youtube') ??
      this.options.notify?.threadId ??
      undefined;

    if (params.withPreview && this.options.control?.previewFrame) {
      try {
        const frame = await this.options.control.previewFrame();
        if (frame) {
          await this.ctx.sendPhoto({
            chat_id: chatId,
            ...(threadId ? { message_thread_id: threadId } : {}),
            photo: frame,
            filename: 'automation-preview.png',
            caption: escapeHtml(params.text).slice(0, 1024),
            parse_mode: 'HTML',
            ...(params.silent ? { disable_notification: true } : {}),
          });
          return true;
        }
      } catch (err) {
        this.logger.warn({ err: errorName(err) }, 'Telegram Automation-Foto fehlgeschlagen');
      }
    }

    const msg = await this.ctx.sendMessage(
      chatId,
      escapeHtml(params.text),
      undefined,
      {
        disableNotification: params.silent,
        threadId,
      },
    );
    return Boolean(msg);
  }

  private async initWebhook(): Promise<void> {
    try {
      await this.loadIdentity();
      if (this.options.webhook?.url) {
        await this.api.setWebhook({
          url: this.options.webhook.url,
          secret_token: this.options.webhook.secretToken,
          allowed_updates: ALLOWED_UPDATES,
        });
        this.logger.info(
          { url: this.options.webhook.url },
          'Telegram-Bot Webhook registriert',
        );
      }
    } catch (error) {
      if (this.stopped) return;
      this.logger.warn(
        { err: errorName(error) },
        'Telegram Webhook-Setup fehlgeschlagen, falle auf Long-Polling zurück',
      );
      await this.loop();
    }
  }

  private async loop(): Promise<void> {
    let backoff = 2000;
    let webhookCleared = false;
    while (!this.stopped) {
      try {
        if (!this.username) await this.loadIdentity();
        if (!webhookCleared) {
          await this.api.deleteWebhook().catch(() => {});
          webhookCleared = true;
        }
        const updates = await this.api.getUpdates(
          {
            offset: this.offset,
            timeout: 25,
            allowed_updates: ALLOWED_UPDATES,
          },
          this.stopController.signal,
        );
        backoff = 2000;
        if (Array.isArray(updates)) {
          for (const update of updates) {
            this.offset = Math.max(this.offset, update.update_id + 1);
            await this.handleUpdate(update);
          }
        }
      } catch (error) {
        if (this.stopped) break;
        this.logger.warn({ err: errorName(error) }, 'Telegram-Bot: Abruf fehlgeschlagen');
        await sleep(backoff);
        backoff = Math.min(backoff * 2, 30_000);
      }
    }
  }

  private async loadIdentity(): Promise<void> {
    const me = await this.api.getMe();
    if (!me?.username) throw new Error('Bot hat keinen Benutzernamen');
    this.username = me.username;
    this.ctx.botUsername = me.username;
    this.ctx.hasTopicsEnabled = Boolean(me.has_topics_enabled);
    this.logger.info(
      {
        bot: `@${this.username}`,
        allowedUsers: this.ctx.allowed.size,
        topicsEnabled: this.ctx.hasTopicsEnabled,
      },
      'Telegram-Bot verbunden',
    );
    await registerBotMetadata(this.ctx);
    await ensureAllAllowedUserTopics(this.ctx).catch(() => undefined);
  }

  private async handleUpdate(update: TelegramUpdate): Promise<void> {
    if (update.message) {
      await this.handleMessage(update.message);
      return;
    }
    if (update.edited_message) {
      await this.handleMessage(update.edited_message);
      return;
    }
    if (update.callback_query) {
      await this.handleCallback(update.callback_query);
      return;
    }
    if (update.inline_query) {
      await this.handleInlineQuery(update.inline_query);
    }
  }

  private async handleMessage(message: TelegramMessage): Promise<void> {
    await this.ctx.runInThread(message.chat.id, message.message_thread_id, () =>
      handleMessage(this.ctx, message),
    );
  }

  private async handleCallback(query: TelegramCallbackQuery): Promise<void> {
    const chatId = query.message?.chat.id ?? 0;
    const threadId = query.message?.message_thread_id;
    await this.ctx.runInThread(chatId, threadId, () => handleCallback(this.ctx, query));
  }

  private async handleInlineQuery(query: TelegramInlineQuery): Promise<void> {
    await handleInlineQuery(this.ctx, query);
  }

  private handleStatusEvent(status: StatusSnapshot): void {
    this.notifier.handleStatusEvent(status);
  }
}
