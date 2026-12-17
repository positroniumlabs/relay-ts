import type { Logger } from 'pino';
import type {
  TelegramBotCommand,
  TelegramChatAction,
  TelegramFile,
  TelegramForumTopic,
  TelegramInlineKeyboardMarkup,
  TelegramInlineQueryResultArticle,
  TelegramMenuButton,
  TelegramMessage,
  TelegramReactionType,
  TelegramReplyMarkup,
  TelegramResponse,
  TelegramUpdate,
  TelegramUser,
  TelegramWebhookInfo,
} from './types.js';

export class TelegramApiError extends Error {
  constructor(
    public readonly method: string,
    public readonly errorCode: number,
    public readonly description: string,
    public readonly retryAfter?: number,
  ) {
    super(`Telegram API ${method} failed (${errorCode}): ${description}`);
    this.name = 'TelegramApiError';
  }
}

export function isMessageNotModifiedError(error: unknown): boolean {
  return (
    error instanceof TelegramApiError &&
    error.errorCode === 400 &&
    error.description.toLowerCase().includes('message is not modified')
  );
}

export function isThreadNotFoundError(error: unknown): boolean {
  if (!(error instanceof TelegramApiError) || error.errorCode !== 400) return false;
  const msg = error.description.toLowerCase();
  return (
    msg.includes('message thread not found') ||
    msg.includes('thread_id_invalid') ||
    msg.includes('topic_deleted') ||
    msg.includes('topic_closed')
  );
}

export interface TelegramApiClientOptions {
  /** Base signal aborted when the bot shuts down. */
  shutdownSignal?: AbortSignal;
  /** Default request timeout in milliseconds. */
  defaultTimeoutMs?: number;
  /** Max automatic retries on HTTP 429 rate-limit responses. */
  maxRateLimitRetries?: number;
  /** Cap automatic retry_after wait in ms to avoid hanging shutdowns. */
  maxRetryWaitMs?: number;
}

function sleepWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new Error('Aborted'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new Error('Aborted'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function mergeSignals(a?: AbortSignal, b?: AbortSignal): { signal?: AbortSignal; cleanup: () => void } {
  if (!a && !b) return { signal: undefined, cleanup: () => {} };
  if (!a) return { signal: b, cleanup: () => {} };
  if (!b) return { signal: a, cleanup: () => {} };
  const controller = new AbortController();
  const onAbortA = () => controller.abort(a.reason);
  const onAbortB = () => controller.abort(b.reason);
  if (a.aborted) controller.abort(a.reason);
  else if (b.aborted) controller.abort(b.reason);
  else {
    a.addEventListener('abort', onAbortA, { once: true });
    b.addEventListener('abort', onAbortB, { once: true });
  }
  return {
    signal: controller.signal,
    cleanup: () => {
      a.removeEventListener('abort', onAbortA);
      b.removeEventListener('abort', onAbortB);
    },
  };
}

export class TelegramApiClient {
  private readonly baseUrl: string;
  private readonly fileBaseUrl: string;
  private readonly defaultTimeoutMs: number;
  private readonly maxRateLimitRetries: number;
  private readonly maxRetryWaitMs: number;

  constructor(
    token: string,
    private readonly logger: Logger,
    private readonly clientOptions: TelegramApiClientOptions = {},
  ) {
    this.baseUrl = `https://api.telegram.org/bot${token}`;
    this.fileBaseUrl = `https://api.telegram.org/file/bot${token}`;
    this.defaultTimeoutMs = clientOptions.defaultTimeoutMs ?? 15_000;
    this.maxRateLimitRetries = clientOptions.maxRateLimitRetries ?? 0;
    this.maxRetryWaitMs = clientOptions.maxRetryWaitMs ?? 10_000;
  }

  async call<T>(
    method: string,
    body?: Record<string, unknown>,
    signal?: AbortSignal,
    timeoutMs?: number,
  ): Promise<T> {
    return this.executeWithRetry<T>(method, async (attemptSignal) => {
      const url = `${this.baseUrl}/${method}`;
      const init: RequestInit = {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
        signal: attemptSignal,
      };
      return this.fetchJson<T>(method, url, init, attemptSignal);
    }, signal, timeoutMs);
  }

  async callMultipart<T>(
    method: string,
    fields: Record<string, unknown>,
    files:
      | { fieldName: string; filename: string; buffer: Buffer; contentType?: string }
      | Array<{ fieldName: string; filename: string; buffer: Buffer; contentType?: string }>,
    signal?: AbortSignal,
    timeoutMs?: number,
  ): Promise<T> {
    const fileList = Array.isArray(files) ? files : [files];
    return this.executeWithRetry<T>(method, async (attemptSignal) => {
      const url = `${this.baseUrl}/${method}`;
      const formData = new FormData();

      for (const [key, val] of Object.entries(fields)) {
        if (val === undefined || val === null) continue;
        if (typeof val === 'object') {
          formData.append(key, JSON.stringify(val));
        } else {
          formData.append(key, String(val));
        }
      }

      for (const file of fileList) {
        const blob = new Blob([file.buffer], {
          type: file.contentType ?? 'application/octet-stream',
        });
        formData.append(file.fieldName, blob, file.filename);
      }

      const init: RequestInit = {
        method: 'POST',
        body: formData,
        signal: attemptSignal,
      };
      return this.fetchJson<T>(method, url, init, attemptSignal);
    }, signal, timeoutMs);
  }

  private async executeWithRetry<T>(
    method: string,
    fn: (attemptSignal?: AbortSignal) => Promise<T>,
    callerSignal?: AbortSignal,
    timeoutMs?: number,
  ): Promise<T> {
    const effectiveTimeout = timeoutMs ?? this.defaultTimeoutMs;
    let attempt = 0;

    while (true) {
      const timeoutController = effectiveTimeout > 0 ? new AbortController() : null;
      const timer = timeoutController
        ? setTimeout(() => timeoutController.abort(new Error('timeout')), effectiveTimeout)
        : null;
      const baseMerged = mergeSignals(this.clientOptions.shutdownSignal, callerSignal);
      const finalMerged = mergeSignals(baseMerged.signal, timeoutController?.signal);

      try {
        return await fn(finalMerged.signal);
      } catch (error) {
        if (
          error instanceof TelegramApiError &&
          error.errorCode === 429 &&
          attempt < this.maxRateLimitRetries &&
          error.retryAfter &&
          error.retryAfter > 0
        ) {
          const waitMs = Math.min(error.retryAfter * 1000, this.maxRetryWaitMs);
          attempt += 1;
          await sleepWithSignal(waitMs, baseMerged.signal);
          continue;
        }
        throw error;
      } finally {
        if (timer) clearTimeout(timer);
        finalMerged.cleanup();
        baseMerged.cleanup();
      }
    }
  }

  private async fetchJson<T>(
    method: string,
    url: string,
    init: RequestInit,
    signal?: AbortSignal,
  ): Promise<T> {
    let response: Response;
    try {
      response = await fetch(url, init);
    } catch (err) {
      if (signal?.aborted) throw err;
      throw new Error(`Telegram network request to ${method} failed: ${(err as Error).message}`, {
        cause: err,
      });
    }

    const payload = (await response.json()) as TelegramResponse<T>;
    if (!response.ok || !payload.ok) {
      const code = payload.error_code ?? response.status;
      const desc = payload.description ?? response.statusText;
      const retryAfter = payload.parameters?.retry_after;
      if (code === 429) {
        this.logger.warn(
          { method, retryAfter },
          'telegram rate-limited (429): retry_after=%ds',
          retryAfter ?? 0,
        );
      }
      throw new TelegramApiError(method, code, desc, retryAfter);
    }

    return payload.result as T;
  }

  async getMe(): Promise<TelegramUser> {
    return this.call<TelegramUser>('getMe', {});
  }

  async getUpdates(
    params: { offset?: number; timeout?: number; allowed_updates?: string[] },
    signal?: AbortSignal,
  ): Promise<TelegramUpdate[]> {
    return this.call<TelegramUpdate[]>('getUpdates', params, signal, ((params.timeout ?? 25) + 10) * 1000);
  }

  async setWebhook(params: {
    url: string;
    secret_token?: string;
    allowed_updates?: string[];
    drop_pending_updates?: boolean;
  }): Promise<boolean> {
    return this.call<boolean>('setWebhook', params);
  }

  async deleteWebhook(params?: { drop_pending_updates?: boolean }): Promise<boolean> {
    return this.call<boolean>('deleteWebhook', params ?? {});
  }

  async getWebhookInfo(): Promise<TelegramWebhookInfo> {
    return this.call<TelegramWebhookInfo>('getWebhookInfo', {});
  }

  async sendMessage(params: {
    chat_id: number;
    message_thread_id?: number;
    text: string;
    parse_mode?: 'HTML' | 'MarkdownV2';
    reply_markup?: TelegramReplyMarkup;
    disable_notification?: boolean;
    link_preview_options?: { is_disabled?: boolean };
    reply_parameters?: { message_id: number; allow_sending_without_reply?: boolean };
  }): Promise<TelegramMessage> {
    return this.call<TelegramMessage>('sendMessage', params);
  }

  async editMessageText(params: {
    chat_id?: number;
    message_id?: number;
    inline_message_id?: string;
    text: string;
    parse_mode?: 'HTML' | 'MarkdownV2';
    reply_markup?: TelegramInlineKeyboardMarkup;
    link_preview_options?: { is_disabled?: boolean };
  }): Promise<TelegramMessage | boolean> {
    return this.call<TelegramMessage | boolean>('editMessageText', params);
  }

  async editMessageReplyMarkup(params: {
    chat_id?: number;
    message_id?: number;
    inline_message_id?: string;
    reply_markup?: TelegramInlineKeyboardMarkup;
  }): Promise<TelegramMessage | boolean> {
    return this.call<TelegramMessage | boolean>('editMessageReplyMarkup', params);
  }

  async deleteMessage(params: { chat_id: number; message_id: number }): Promise<boolean> {
    return this.call<boolean>('deleteMessage', params);
  }

  async createForumTopic(params: {
    chat_id: number;
    name: string;
    icon_color?: number;
    icon_custom_emoji_id?: string;
  }): Promise<TelegramForumTopic> {
    return this.call<TelegramForumTopic>('createForumTopic', params);
  }

  async editForumTopic(params: {
    chat_id: number;
    message_thread_id: number;
    name?: string;
    icon_custom_emoji_id?: string;
  }): Promise<boolean> {
    return this.call<boolean>('editForumTopic', params);
  }

  async closeForumTopic(params: {
    chat_id: number;
    message_thread_id: number;
  }): Promise<boolean> {
    return this.call<boolean>('closeForumTopic', params);
  }

  async reopenForumTopic(params: {
    chat_id: number;
    message_thread_id: number;
  }): Promise<boolean> {
    return this.call<boolean>('reopenForumTopic', params);
  }

  async deleteForumTopic(params: {
    chat_id: number;
    message_thread_id: number;
  }): Promise<boolean> {
    return this.call<boolean>('deleteForumTopic', params);
  }

  async sendPhoto(params: {
    chat_id: number;
    message_thread_id?: number;
    photo: Buffer | string;
    filename?: string;
    caption?: string;
    parse_mode?: 'HTML' | 'MarkdownV2';
    reply_markup?: TelegramReplyMarkup;
    disable_notification?: boolean;
  }): Promise<TelegramMessage> {
    if (Buffer.isBuffer(params.photo)) {
      const { photo, filename, ...rest } = params;
      return this.callMultipart<TelegramMessage>('sendPhoto', rest, {
        fieldName: 'photo',
        filename: filename ?? 'preview.png',
        buffer: photo,
        contentType: filename?.endsWith('.jpg') ? 'image/jpeg' : 'image/png',
      });
    }
    return this.call<TelegramMessage>('sendPhoto', params as Record<string, unknown>);
  }

  async sendVideo(params: {
    chat_id: number;
    message_thread_id?: number;
    video: Buffer | string;
    filename?: string;
    caption?: string;
    parse_mode?: 'HTML' | 'MarkdownV2';
    supports_streaming?: boolean;
    reply_markup?: TelegramReplyMarkup;
    disable_notification?: boolean;
  }): Promise<TelegramMessage> {
    if (Buffer.isBuffer(params.video)) {
      const { video, filename, ...rest } = params;
      return this.callMultipart<TelegramMessage>(
        'sendVideo',
        rest,
        {
          fieldName: 'video',
          filename: filename ?? 'clip.mp4',
          buffer: video,
          contentType: 'video/mp4',
        },
        undefined,
        60_000,
      );
    }
    return this.call<TelegramMessage>('sendVideo', params as Record<string, unknown>);
  }

  async sendDocument(params: {
    chat_id: number;
    message_thread_id?: number;
    document: Buffer | string;
    filename?: string;
    caption?: string;
    parse_mode?: 'HTML' | 'MarkdownV2';
    reply_markup?: TelegramReplyMarkup;
    disable_notification?: boolean;
  }): Promise<TelegramMessage> {
    if (Buffer.isBuffer(params.document)) {
      const { document, filename, ...rest } = params;
      return this.callMultipart<TelegramMessage>(
        'sendDocument',
        rest,
        {
          fieldName: 'document',
          filename: filename ?? 'file.txt',
          buffer: document,
          contentType: 'application/octet-stream',
        },
        undefined,
        60_000,
      );
    }
    return this.call<TelegramMessage>('sendDocument', params as Record<string, unknown>);
  }

  async sendAudio(params: {
    chat_id: number;
    message_thread_id?: number;
    audio: Buffer | string;
    filename?: string;
    caption?: string;
    parse_mode?: 'HTML' | 'MarkdownV2';
    title?: string;
    reply_markup?: TelegramReplyMarkup;
    disable_notification?: boolean;
  }): Promise<TelegramMessage> {
    if (Buffer.isBuffer(params.audio)) {
      const { audio, filename, ...rest } = params;
      return this.callMultipart<TelegramMessage>('sendAudio', rest, {
        fieldName: 'audio',
        filename: filename ?? 'sound.mp3',
        buffer: audio,
        contentType: 'audio/mpeg',
      });
    }
    return this.call<TelegramMessage>('sendAudio', params as Record<string, unknown>);
  }

  async sendMediaGroup(params: {
    chat_id: number;
    message_thread_id?: number;
    disable_notification?: boolean;
    media: Array<{
      type: 'photo';
      media: Buffer | string;
      filename?: string;
      caption?: string;
      parse_mode?: 'HTML' | 'MarkdownV2';
    }>;
  }): Promise<TelegramMessage[]> {
    const files: Array<{ fieldName: string; filename: string; buffer: Buffer; contentType?: string }> = [];
    const mediaPayload = params.media.map((item, idx) => {
      if (Buffer.isBuffer(item.media)) {
        const fieldName = `media_${idx}`;
        files.push({
          fieldName,
          filename: item.filename ?? `preview_${idx}.png`,
          buffer: item.media,
          contentType: 'image/png',
        });
        return {
          type: item.type,
          media: `attach://${fieldName}`,
          caption: item.caption,
          parse_mode: item.parse_mode,
        };
      }
      return {
        type: item.type,
        media: item.media,
        caption: item.caption,
        parse_mode: item.parse_mode,
      };
    });

    if (files.length > 0) {
      return this.callMultipart<TelegramMessage[]>(
        'sendMediaGroup',
        {
          chat_id: params.chat_id,
          message_thread_id: params.message_thread_id,
          disable_notification: params.disable_notification,
          media: mediaPayload,
        },
        files,
      );
    }

    return this.call<TelegramMessage[]>('sendMediaGroup', {
      chat_id: params.chat_id,
      message_thread_id: params.message_thread_id,
      disable_notification: params.disable_notification,
      media: mediaPayload,
    });
  }

  async editMessageMedia(params: {
    chat_id?: number;
    message_id?: number;
    inline_message_id?: string;
    media: {
      type: 'photo';
      media: Buffer | string;
      filename?: string;
      caption?: string;
      parse_mode?: 'HTML' | 'MarkdownV2';
    };
    reply_markup?: TelegramInlineKeyboardMarkup;
  }): Promise<TelegramMessage | boolean> {
    if (Buffer.isBuffer(params.media.media)) {
      const attachName = 'attach://media_file';
      const fileBuffer = params.media.media;
      const filename = params.media.filename ?? 'preview.png';

      const mediaPayload = {
        type: params.media.type,
        media: attachName,
        caption: params.media.caption,
        parse_mode: params.media.parse_mode,
      };

      const fields: Record<string, unknown> = {
        chat_id: params.chat_id,
        message_id: params.message_id,
        inline_message_id: params.inline_message_id,
        media: mediaPayload,
        reply_markup: params.reply_markup,
      };

      return this.callMultipart<TelegramMessage | boolean>('editMessageMedia', fields, {
        fieldName: 'media_file',
        filename,
        buffer: fileBuffer,
        contentType: filename.endsWith('.jpg') ? 'image/jpeg' : 'image/png',
      });
    }

    return this.call<TelegramMessage | boolean>('editMessageMedia', params as Record<string, unknown>);
  }

  async sendChatAction(params: {
    chat_id: number;
    message_thread_id?: number;
    action: TelegramChatAction;
  }): Promise<boolean> {
    return this.call<boolean>('sendChatAction', params);
  }

  async setMessageReaction(params: {
    chat_id: number;
    message_id: number;
    reaction?: TelegramReactionType[];
    is_big?: boolean;
  }): Promise<boolean> {
    return this.call<boolean>('setMessageReaction', params);
  }

  async answerCallbackQuery(params: {
    callback_query_id: string;
    text?: string;
    show_alert?: boolean;
  }): Promise<boolean> {
    return this.call<boolean>('answerCallbackQuery', params);
  }

  async answerInlineQuery(params: {
    inline_query_id: string;
    results: TelegramInlineQueryResultArticle[];
    cache_time?: number;
    is_personal?: boolean;
    next_offset?: string;
  }): Promise<boolean> {
    return this.call<boolean>('answerInlineQuery', params);
  }

  async setMyCommands(params: {
    commands: TelegramBotCommand[];
    scope?: Record<string, unknown>;
    language_code?: string;
  }): Promise<boolean> {
    return this.call<boolean>('setMyCommands', params);
  }

  async setMyDescription(params: {
    description: string;
    language_code?: string;
  }): Promise<boolean> {
    return this.call<boolean>('setMyDescription', params);
  }

  async setMyShortDescription(params: {
    short_description: string;
    language_code?: string;
  }): Promise<boolean> {
    return this.call<boolean>('setMyShortDescription', params);
  }

  async setChatMenuButton(params: {
    chat_id?: number;
    menu_button: TelegramMenuButton;
  }): Promise<boolean> {
    return this.call<boolean>('setChatMenuButton', params);
  }

  async pinChatMessage(params: {
    chat_id: number;
    message_id: number;
    disable_notification?: boolean;
  }): Promise<boolean> {
    return this.call<boolean>('pinChatMessage', params);
  }

  async unpinChatMessage(params: { chat_id: number; message_id?: number }): Promise<boolean> {
    return this.call<boolean>('unpinChatMessage', params);
  }

  async getFile(fileId: string): Promise<TelegramFile> {
    return this.call<TelegramFile>('getFile', { file_id: fileId });
  }

  async downloadFile(filePath: string, maxBytes = 50 * 1024 * 1024): Promise<Buffer> {
    const url = `${this.fileBaseUrl}/${filePath.replace(/^\/+/, '')}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error('timeout')), 60_000);
    const merged = mergeSignals(this.clientOptions.shutdownSignal, controller.signal);
    try {
      const response = await fetch(url, { signal: merged.signal });
      if (!response.ok) {
        throw new Error(`Telegram file download failed (${response.status})`);
      }
      const lenHeader = Number(response.headers.get('content-length') ?? 0);
      if (lenHeader > maxBytes) {
        throw new Error(`Datei überschreitet das Limit von ${Math.round(maxBytes / (1024 * 1024))} MB`);
      }
      const arrayBuf = await response.arrayBuffer();
      if (arrayBuf.byteLength > maxBytes) {
        throw new Error(`Datei überschreitet das Limit von ${Math.round(maxBytes / (1024 * 1024))} MB`);
      }
      return Buffer.from(arrayBuf);
    } finally {
      clearTimeout(timer);
      merged.cleanup();
    }
  }
}
