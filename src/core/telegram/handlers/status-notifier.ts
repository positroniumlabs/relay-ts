import type { StatusSnapshot, SystemEvent } from '../../events.js';
import type { GiftAlertEvent } from '../../earnings/gift-feed.js';
import type { StreamerView } from '../../store/streamer-store.js';
import type { YouTubeAutomationHistoryEntry } from '../../youtube/service.js';
import { isMessageNotModifiedError } from '../api.js';
import {
  buildActionableAlertKeyboard,
  buildPinnedStatusKeyboard,
  makeCallbackButton,
  makeInlineKeyboard,
} from '../keyboards.js';
import type { NotifyCategory } from '../notify-store.js';
import { topicForNotifyCategory } from '../topics.js';
import type { TelegramInlineKeyboardMarkup } from '../types.js';
import { escapeHtml, formatBytes, renderLiveStatusCard } from '../views.js';
import type { BotHandlerContext } from './context.js';
import { hashPinnedPayload } from './live-views.js';

const PINNED_UPDATE_INTERVAL_MS = 15_000;

export class StatusNotifier {
  private lastStatus: StatusSnapshot | null = null;
  private lastStreamerOnline = new Map<string, boolean | null>();
  private streamersBaselineLoaded = false;
  private lastSceneId: string | null | undefined = undefined;
  private lastNotifyAt = new Map<string, number>();
  private lastPinnedHash = '';
  private lastPinnedAt = 0;

  constructor(private readonly ctx: BotHandlerContext) {}

  handleSystemEvent(event: SystemEvent): void {
    switch (event.type) {
      case 'status':
        this.handleStatusEvent(event.data);
        return;
      case 'streamers':
        this.handleStreamersEvent(event.data);
        return;
      case 'youtube_automation':
        this.handleYouTubeAutomationEvent(event.data.event);
        return;
      case 'scene':
        this.handleSceneEvent(event.data);
        return;
      case 'gift_alert':
        this.handleGiftEvent(event.data);
        return;
      default:
        return;
    }
  }

  handleStatusEvent(status: StatusSnapshot): void {
    const previous = this.lastStatus;
    this.lastStatus = status;

    const settings = this.ctx.options.notify?.store.get();
    if (previous && settings?.enabled) {
      this.evaluateStateTransitions(previous, status);
      this.evaluateErrors(previous, status);
      this.evaluateSilence(previous, status);
      this.evaluateRecording(previous, status);
      this.evaluatePlaylistAndMedia(previous, status);
    }

    this.maybeUpdatePinned(status, previous?.state !== status.state);
  }

  private evaluateStateTransitions(previous: StatusSnapshot, status: StatusSnapshot): void {
    const name = status.active_streamer_name ?? status.active_streamer_id ?? 'Stream';

    if (status.state !== previous.state) {
      if (status.state === 'live') {
        this.notify('live', `🟢 <b>LIVE</b>\n${escapeHtml(name)} ist jetzt live.`, undefined, true);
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
        const category: NotifyCategory = previous.state === 'paused' ? 'reconnect' : 'live';
        this.notify(category, `⚫ <b>STREAM BEENDET</b>\n${escapeHtml(name)}`, undefined, true);
      }
    } else if (
      status.state === 'live' &&
      status.active_streamer_id &&
      status.active_streamer_id !== previous.active_streamer_id
    ) {
      this.notify(
        'live',
        `🔀 <b>STREAMER-WECHSEL</b>\nJetzt live: <b>${escapeHtml(name)}</b>`,
        undefined,
        true,
      );
    }

    const dpNow = Boolean(status.disconnect_protection?.active);
    const dpPrev = Boolean(previous.disconnect_protection?.active);
    if (dpNow && !dpPrev) {
      this.notify(
        'reconnect',
        `🛡 <b>DISCONNECT-SCHUTZ AKTIV</b>\n${escapeHtml(name)} – Bild wird gehalten.`,
        buildActionableAlertKeyboard('source_stall'),
        false,
      );
    }
  }

  private evaluateErrors(previous: StatusSnapshot, status: StatusSnapshot): void {
    const lastError = status.watchdog.last_error;
    if (lastError && lastError !== previous.watchdog.last_error) {
      this.notify(
        'error',
        `⚠️ ${escapeHtml(lastError)}`,
        buildActionableAlertKeyboard('source_stall'),
        false,
      );
    }

    const sinkErr = status.sink?.last_error;
    if (sinkErr && sinkErr !== previous.sink?.last_error) {
      this.notify(
        'error',
        `🔴 <b>SINK-FEHLER</b>\n${escapeHtml(sinkErr)}`,
        buildActionableAlertKeyboard('sink_error'),
        false,
      );
    }
  }

  private evaluateSilence(previous: StatusSnapshot, status: StatusSnapshot): void {
    const nowSilent = Boolean(status.sink?.silence_active);
    const prevSilent = Boolean(previous.sink?.silence_active);
    if (nowSilent && !prevSilent) {
      this.notify(
        'silence',
        '🔇 <b>AUDIO-STILLE ERKANNT</b>\nAm YouTube-Sink kommt aktuell kein Ton an.',
        buildActionableAlertKeyboard('sink_error'),
        false,
      );
    } else if (!nowSilent && prevSilent) {
      this.notify(
        'silence',
        '🔊 <b>AUDIO WIEDER DA</b>\nTon-Signal am Sink ist wieder aktiv.',
        undefined,
        true,
      );
    }
  }

  private evaluateRecording(previous: StatusSnapshot, status: StatusSnapshot): void {
    const recNow = status.recording;
    const recPrev = previous.recording;
    if (!recNow) return;

    if (recNow.active && !recPrev?.active) {
      this.notify(
        'recording',
        `⏺ <b>AUFNAHME GESTARTET</b>\n<code>${escapeHtml(recNow.filename ?? 'recording.mkv')}</code>`,
        undefined,
        true,
      );
    } else if (!recNow.active && recPrev?.active) {
      this.notify(
        'recording',
        `⏹ <b>AUFNAHME BEENDET</b>\n<code>${escapeHtml(recPrev.filename ?? '')}</code> (${formatBytes(recPrev.bytes)})`,
        undefined,
        true,
      );
    }

    if (recNow.disk_warning && recNow.disk_warning !== recPrev?.disk_warning) {
      this.notify(
        'recording',
        `⚠️ <b>SPEICHER-WARNUNG</b>\n${escapeHtml(recNow.disk_warning)}`,
        undefined,
        false,
      );
    }

    if (recNow.last_error && recNow.last_error !== recPrev?.last_error) {
      this.notify(
        'recording',
        `🔴 <b>AUFNAHME-FEHLER</b>\n${escapeHtml(recNow.last_error)}`,
        undefined,
        false,
      );
    }
  }

  private evaluatePlaylistAndMedia(previous: StatusSnapshot, status: StatusSnapshot): void {
    const plNow = status.active_playlist;
    const plPrev = previous.active_playlist;
    if (plNow && plPrev && plNow.id === plPrev.id && plNow.index !== plPrev.index) {
      this.notify(
        'scene_playlist',
        `📋 <b>PLAYLIST WEITER</b>\n${escapeHtml(plNow.name)} · Eintrag ${plNow.index + 1}/${plNow.total}`,
        undefined,
        true,
      );
      return;
    }

    if (status.media?.file && status.media.file !== previous.media?.file) {
      this.notify(
        'scene_playlist',
        `🎞 <b>VIDEO GESTARTET</b>\n<code>${escapeHtml(status.media.file)}</code>`,
        undefined,
        true,
      );
    }
  }

  private handleStreamersEvent(streamers: StreamerView[]): void {
    if (!this.streamersBaselineLoaded) {
      this.streamersBaselineLoaded = true;
      for (const s of streamers) {
        this.lastStreamerOnline.set(s.id, s.status.online);
      }
      return;
    }

    for (const s of streamers) {
      const prev = this.lastStreamerOnline.get(s.id);
      const curr = s.status.online;
      this.lastStreamerOnline.set(s.id, curr);
      if (!s.enabled || curr === prev || curr === null) continue;

      if (curr === true) {
        const ref = this.ctx.refs.get('streamer', s.id);
        this.notify(
          'streamer_online',
          `📡 <b>TIKTOK LIVE</b>\n${s.preferred ? '★ ' : ''}<b>${escapeHtml(s.name)}</b> (<code>@${escapeHtml(s.tiktok)}</code>) ist online gegangen.`,
          makeInlineKeyboard([
            [
              makeCallbackButton('▶️ Jetzt starten', `str:start:${ref}`),
              makeCallbackButton('➕ In Queue', `str:queue:${ref}`),
            ],
          ]),
          !s.preferred,
        );
      } else if (prev === true && curr === false) {
        this.notify(
          'streamer_online',
          `⚫ <b>TIKTOK OFFLINE</b>\n<b>${escapeHtml(s.name)}</b> ist offline.`,
          undefined,
          true,
        );
      }
    }
  }

  private handleYouTubeAutomationEvent(entry: YouTubeAutomationHistoryEntry): void {
    if (entry.status === 'pending') return;
    const isErr = entry.status === 'error' || entry.status === 'warning';
    const icon = entry.status === 'error' ? '🔴' : entry.status === 'warning' ? '⚠️' : '📺';
    const titleLine = entry.broadcast_title
      ? `\nBroadcast: <b>${escapeHtml(entry.broadcast_title)}</b>`
      : '';
    this.notify(
      'youtube',
      `${icon} <b>YOUTUBE AUTOLIVE</b>${titleLine}\n${escapeHtml(entry.message)}`,
      undefined,
      !isErr,
    );
  }

  private handleSceneEvent(data: {
    active_scene_id: string | null;
    active_scene_name: string | null;
  }): void {
    if (this.lastSceneId === undefined) {
      this.lastSceneId = data.active_scene_id;
      return;
    }
    if (data.active_scene_id === this.lastSceneId) return;
    this.lastSceneId = data.active_scene_id;
    if (!data.active_scene_name) return;
    this.notify(
      'scene_playlist',
      `🎨 <b>SZENE GEWECHSELT</b>\nAktiv: <b>${escapeHtml(data.active_scene_name)}</b>`,
      undefined,
      true,
    );
  }

  private handleGiftEvent(gift: GiftAlertEvent): void {
    if (gift.is_test) return;
    const sender = gift.display_name || gift.user;
    this.notify(
      'gifts_earnings',
      `🎁 <b>GIFT-ALERT</b>\n<b>${escapeHtml(sender)}</b> → ${gift.count}× <b>${escapeHtml(gift.gift)}</b> (${gift.coins} Coins)`,
      undefined,
      true,
    );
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

  private resolveNotifyTargets(): number[] {
    if (this.ctx.options.notify?.chatId) {
      return [this.ctx.options.notify.chatId];
    }
    const topicChats = this.ctx.stateStore
      .listTopicChatIds()
      .filter((id) => this.ctx.allowed.has(id));
    if (topicChats.length > 0) return topicChats;
    const first = [...this.ctx.allowed][0];
    return first ? [first] : [];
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
    const cooldownMs = (settings.cooldown_seconds ?? 10) * 1000;
    if (cooldownMs > 0) {
      const last = this.lastNotifyAt.get(category) ?? 0;
      if (now - last < cooldownMs) return;
      this.lastNotifyAt.set(category, now);
    }
    const targets = this.resolveNotifyTargets();
    if (targets.length === 0) return;
    const topicKey = topicForNotifyCategory(category);
    for (const chatId of targets) {
      const threadId =
        this.ctx.stateStore.getTopicThreadId(chatId, topicKey) ??
        this.ctx.options.notify?.threadId ??
        undefined;
      void this.ctx.sendMessage(chatId, text, replyMarkup, {
        disableNotification: settings.silent_all || silent,
        threadId,
      });
    }
  }
}
