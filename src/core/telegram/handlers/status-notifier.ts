import type { StatusSnapshot } from '../../events.js';
import { isMessageNotModifiedError } from '../api.js';
import {
  buildActionableAlertKeyboard,
  buildPinnedStatusKeyboard,
} from '../keyboards.js';
import type { NotifyCategory } from '../notify-store.js';
import type { TelegramInlineKeyboardMarkup } from '../types.js';
import { escapeHtml, renderLiveStatusCard } from '../views.js';
import type { BotHandlerContext } from './context.js';
import { hashPinnedPayload } from './live-views.js';

const PINNED_UPDATE_INTERVAL_MS = 15_000;

export class StatusNotifier {
  private lastStatus: StatusSnapshot | null = null;
  private lastNotifyAt = new Map<string, number>();
  private lastPinnedHash = '';
  private lastPinnedAt = 0;

  constructor(private readonly ctx: BotHandlerContext) {}

  handleStatusEvent(status: StatusSnapshot): void {
    const previous = this.lastStatus;
    this.lastStatus = status;

    const settings = this.ctx.options.notify?.store.get();
    if (previous && settings?.enabled) {
      if (status.state !== previous.state) {
        const name = status.active_streamer_name ?? status.active_streamer_id ?? 'Stream';
        if (status.state === 'live') {
          this.notify(
            'live',
            `🟢 <b>LIVE</b>\n${escapeHtml(name)} ist jetzt live.`,
            undefined,
            true,
          );
        } else if (status.state === 'reconnecting') {
          this.notify(
            'reconnect',
            `🔄 <b>RECONNECT</b>\n${escapeHtml(name)} – Verbindung wird wiederhergestellt.`,
            undefined,
            true,
          );
        } else if (status.state === 'paused' && previous.state !== 'paused') {
          this.notify(
            'reconnect',
            `🟡 <b>PAUSE</b>\n${escapeHtml(name)} – Quelle offline, Pausenscreen läuft.`,
            buildActionableAlertKeyboard('source_offline'),
            false,
          );
        } else if (status.state === 'error') {
          this.notify(
            'error',
            `🔴 <b>FEHLER</b>\n${escapeHtml(status.watchdog.last_error ?? 'Unbekannter Fehler')}`,
            buildActionableAlertKeyboard('sink_error'),
            false,
          );
        } else if (status.state === 'idle' && previous.state !== 'idle') {
          const category = previous.state === 'paused' ? 'reconnect' : 'live';
          this.notify(
            category,
            `⚫ <b>STREAM BEENDET</b>\n${escapeHtml(name)}`,
            undefined,
            true,
          );
        }
      }

      const lastError = status.watchdog.last_error;
      if (lastError && lastError !== previous.watchdog.last_error) {
        this.notify(
          'error',
          `⚠️ ${escapeHtml(lastError)}`,
          buildActionableAlertKeyboard('source_stall'),
          false,
        );
      }
    }

    this.maybeUpdatePinned(status, previous?.state !== status.state);
  }

  private maybeUpdatePinned(status: StatusSnapshot, stateChanged: boolean): void {
    const pinned = this.ctx.stateStore.getPinned();
    if (!pinned) return;

    const now = Date.now();
    if (!stateChanged && now - this.lastPinnedAt < PINNED_UPDATE_INTERVAL_MS) {
      return;
    }

    const card = renderLiveStatusCard(status, {
      dashboardUrl: this.ctx.options.dashboardUrl,
      streamerName: status.active_streamer_name ?? status.active_streamer_id ?? undefined,
    });
    const hash = hashPinnedPayload(status, card);
    if (hash === this.lastPinnedHash) return;

    this.lastPinnedHash = hash;
    this.lastPinnedAt = now;

    const keyboard = buildPinnedStatusKeyboard(status, this.ctx.options.dashboardUrl);
    void this.ctx.api
      .editMessageText({
        chat_id: pinned.chatId,
        message_id: pinned.messageId,
        text: card,
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
        reply_markup: keyboard,
      })
      .catch((err) => {
        if (isMessageNotModifiedError(err)) return;
        const desc = err instanceof Error ? err.message.toLowerCase() : '';
        if (desc.includes('message to edit not found') || desc.includes('message_id_invalid')) {
          this.ctx.stateStore.setPinned(null);
        }
      });
  }

  private notify(
    category: NotifyCategory,
    text: string,
    replyMarkup?: TelegramInlineKeyboardMarkup,
    silent = false,
  ): void {
    const settings = this.ctx.options.notify?.store.get();
    if (!settings?.enabled || !settings[category]) return;
    const now = Date.now();
    const last = this.lastNotifyAt.get(category) ?? 0;
    if (now - last < 10_000) return;
    this.lastNotifyAt.set(category, now);
    const chatId = this.ctx.options.notify?.chatId ?? [...this.ctx.allowed][0];
    if (!chatId) return;
    void this.ctx.sendMessage(chatId, text, replyMarkup, {
      disableNotification: silent,
      threadId: this.ctx.options.notify?.threadId ?? undefined,
    });
  }
}
