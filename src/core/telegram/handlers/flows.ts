import { makeCallbackButton, makeInlineKeyboard } from '../keyboards.js';
import type { TelegramMessage } from '../types.js';
import { escapeHtml, formatBytes, truncate } from '../views.js';
import {
  sendDiscovery,
  sendPlaylistDetail,
  sendPlaylists,
  sendStreamerDetail,
  sendStreamers,
} from './catalog-views.js';
import { type BotHandlerContext, errorName } from './context.js';
import { handleMarkerCommand, sendLogsView, sendQueue, sendSettings } from './ops-views-bridge.js';

export async function sendYouTubePrivacy(ctx: BotHandlerContext, chatId: number): Promise<void> {
  await ctx.sendMessage(
    chatId,
    '🔒 <b>Sichtbarkeit</b>\n\nStandard ist „nicht gelistet“; du kannst später mit einem Klick veröffentlichen.',
    makeInlineKeyboard([
      [
        makeCallbackButton('Nicht gelistet', 'yt:privacy:unlisted'),
        makeCallbackButton('Privat', 'yt:privacy:private'),
        makeCallbackButton('Öffentlich', 'yt:privacy:public'),
      ],
    ]),
  );
}

export async function sendYouTubeStreamerChoice(
  ctx: BotHandlerContext,
  chatId: number,
): Promise<void> {
  const streamers = ctx.control?.streamers() ?? [];
  const rows = streamers.slice(0, 8).map((streamer) => {
    const ref = ctx.refs.get('streamer', streamer.id);
    return [makeCallbackButton(`🔗 ${truncate(streamer.name, 30)}`, `yt:create:${ref}`)];
  });
  rows.push([makeCallbackButton('Neuen YouTube-Ingest anlegen', 'yt:create:none')]);
  await ctx.sendMessage(chatId, '🔗 <b>Ingest wählen</b>', makeInlineKeyboard(rows));
}

export async function handleFlowInput(
  ctx: BotHandlerContext,
  chatId: number,
  userId: number,
  input: string,
): Promise<boolean> {
  const conversation = ctx.conversations.get(chatId, userId);
  if (!conversation) return false;
  const control = ctx.control;
  const value = input.trim();
  if (value.toLowerCase() === 'abbrechen' || value.toLowerCase() === '/cancel') {
    ctx.conversations.clear(chatId, userId);
    await ctx.sendMessage(chatId, '❌ Abgebrochen.');
    return true;
  }
  const data = conversation.data;
  const done = async (message: string): Promise<void> => {
    ctx.conversations.clear(chatId, userId);
    await ctx.sendMessage(chatId, message);
  };
  try {
    switch (conversation.flow) {
      case 'streamer-new-id':
        if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(value)) {
          await ctx.sendMessage(chatId, '⚠️ ID: nur a-z, 0-9, _ und - (max. 64).');
          return true;
        }
        await ctx.promptInput(
          chatId,
          userId,
          'streamer-new-name',
          '2/3 · Name des Streamers?',
          'Anzeigename',
          { id: value },
        );
        return true;
      case 'streamer-new-name':
        await ctx.promptInput(
          chatId,
          userId,
          'streamer-new-handle',
          '3/3 · TikTok-Handle? (@ optional)',
          '@tiktok_handle',
          { ...data, name: value },
        );
        return true;
      case 'streamer-new-handle':
        await control?.streamerCreate?.({
          id: data.id,
          name: data.name,
          tiktok: value.replace(/^@+/, ''),
          quality: 'best',
          enabled: true,
        });
        await done('✅ Streamer angelegt.');
        await sendStreamers(ctx, chatId);
        return true;
      case 'streamer-edit-name':
        await control?.streamerUpdate?.(data.id!, { name: value });
        await done('✅ Name gespeichert.');
        await sendStreamerDetail(ctx, chatId, ctx.refs.get('streamer', data.id!));
        return true;
      case 'streamer-edit-handle':
        await control?.streamerUpdate?.(data.id!, { tiktok: value.replace(/^@+/, '') });
        await done('✅ Handle gespeichert.');
        await sendStreamerDetail(ctx, chatId, ctx.refs.get('streamer', data.id!));
        return true;
      case 'playlist-new-id':
        if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(value)) {
          await ctx.sendMessage(chatId, '⚠️ ID: nur a-z, 0-9, _ und - (max. 64).');
          return true;
        }
        await ctx.promptInput(
          chatId,
          userId,
          'playlist-new-name',
          '2/2 · Name der Playlist?',
          'Playlist-Name',
          { id: value },
        );
        return true;
      case 'playlist-new-name':
        await control?.playlistCreate?.({
          id: data.id,
          name: value,
          channels: [],
          auto_advance: true,
          wrap: false,
        });
        await done('✅ Playlist angelegt.');
        await sendPlaylists(ctx, chatId);
        return true;
      case 'playlist-add-channel':
        await control?.playlistUpdate?.(data.id!, {
          channels: [...(data.channels ?? '').split('|').filter(Boolean), value],
        });
        await done('✅ Kanal hinzugefügt.');
        await sendPlaylistDetail(ctx, chatId, ctx.refs.get('playlist', data.id!));
        return true;
      case 'playlist-add-file':
        if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(value)) {
          await ctx.sendMessage(chatId, '⚠️ Ungültiger Dateiname.');
          return true;
        }
        await control?.playlistUpdate?.(data.id!, {
          channels: [...(data.channels ?? '').split('|').filter(Boolean), `file:${value}`],
        });
        await done('✅ Video hinzugefügt.');
        await sendPlaylistDetail(ctx, chatId, ctx.refs.get('playlist', data.id!));
        return true;
      case 'queue-add-channel':
        if (control?.queueAdd) {
          await control.queueAdd(value);
          await done(`✅ Zur Regie-Queue hinzugefügt: <code>${escapeHtml(value)}</code>`);
          await sendQueue(ctx, chatId);
        }
        return true;
      case 'settings-delay':
      case 'settings-pause':
      case 'settings-startup':
      case 'settings-refresh': {
        const number = Number(value);
        if (!Number.isFinite(number) || number < 0) {
          await ctx.sendMessage(chatId, '⚠️ Bitte eine Zahl ≥ 0 senden.');
          return true;
        }
        const patch =
          conversation.flow === 'settings-delay'
            ? { delay_buffer: { size: Math.round(number) } }
            : conversation.flow === 'settings-pause'
              ? { pause: { max_minutes: Math.round(number) } }
              : conversation.flow === 'settings-startup'
                ? { startup: { duration_seconds: Math.round(number) } }
                : { auto_refresh: { interval: Math.round(number) } };
        await control?.settingsUpdate?.(patch);
        await done('✅ Einstellung gespeichert.');
        await sendSettings(ctx, chatId);
        return true;
      }
      case 'log-search':
        await done('✅ Filter gesetzt.');
        await sendLogsView(ctx, chatId, null, { q: value, page: 0 });
        return true;
      case 'discovery-search':
        ctx.conversations.clear(chatId, userId);
        await sendDiscovery(ctx, chatId, null, value);
        return true;
      case 'recording-marker':
        ctx.conversations.clear(chatId, userId);
        await handleMarkerCommand(ctx, chatId, value);
        return true;
      case 'youtube-title':
        await ctx.promptInput(
          chatId,
          userId,
          'youtube-start',
          '2/3 · Startzeit? ISO (2026-11-18T20:00) oder Minuten ab jetzt (+30).',
          '+30 oder 2026-12-20T20:00',
          { title: value },
        );
        return true;
      case 'youtube-start': {
        const date = value.startsWith('+')
          ? new Date(Date.now() + Number(value.slice(1)) * 60_000)
          : new Date(value);
        if (Number.isNaN(date.getTime())) {
          await ctx.sendMessage(chatId, '⚠️ Startzeit ist ungültig.');
          return true;
        }
        ctx.youtubeDrafts.set(chatId, {
          title: data.title!,
          start: date.toISOString(),
          privacy: 'unlisted',
        });
        ctx.conversations.clear(chatId, userId);
        await sendYouTubePrivacy(ctx, chatId);
        return true;
      }
      default:
        return false;
    }
  } catch (error) {
    await done(`⚠️ ${escapeHtml(errorName(error))}`);
    return true;
  }
}

export async function handleIncomingMedia(
  ctx: BotHandlerContext,
  message: TelegramMessage,
): Promise<boolean> {
  const chatId = message.chat.id;
  const userId = message.from?.id ?? 0;

  let fileId: string | undefined;
  let filename = 'upload.bin';
  let kind: 'video' | 'image' | null = null;
  let size = 0;

  if (message.video) {
    fileId = message.video.file_id;
    filename = message.video.file_name || `telegram-${Date.now()}.mp4`;
    kind = 'video';
    size = message.video.file_size ?? 0;
  } else if (message.document) {
    const mime = message.document.mime_type ?? '';
    const name = message.document.file_name ?? '';
    if (mime.startsWith('video/') || /\.(mp4|webm|mov|mkv|m4v)$/i.test(name)) {
      fileId = message.document.file_id;
      filename = name || `telegram-${Date.now()}.mp4`;
      kind = 'video';
      size = message.document.file_size ?? 0;
    } else if (mime.startsWith('image/') || /\.(png|jpe?g|webp|gif)$/i.test(name)) {
      fileId = message.document.file_id;
      filename = name || `pause-${Date.now()}.png`;
      kind = 'image';
      size = message.document.file_size ?? 0;
    }
  } else if (message.photo && message.photo.length > 0) {
    const largest = message.photo[message.photo.length - 1]!;
    fileId = largest.file_id;
    filename = `pause-${Date.now()}.jpg`;
    kind = 'image';
    size = largest.file_size ?? 0;
  }

  if (!fileId || !kind) return false;

  if (!ctx.control?.saveUploadedMedia && !ctx.control?.saveUploadedPauseAsset) {
    await ctx.sendMessage(chatId, '⚠️ Datei-Upload via Telegram ist nicht verfügbar.');
    return true;
  }

  ctx.pendingUploads.set(userId, { fileId, filename, kind, size });

  const buttons = [];
  if (kind === 'video' && ctx.control.saveUploadedMedia) {
    buttons.push(makeCallbackButton('🎬 In Mediathek speichern', 'upload:media'));
  }
  if (ctx.control.saveUploadedPauseAsset) {
    buttons.push(makeCallbackButton('⏸ Als Pause-Asset', 'upload:pause'));
  }
  buttons.push(makeCallbackButton('❌ Verwerfen', 'upload:discard'));

  await ctx.sendMessage(
    chatId,
    [
      '📥 <b>DATEI EMPFANGEN</b>',
      `Datei: <code>${escapeHtml(filename)}</code>${size > 0 ? ` (${formatBytes(size)})` : ''}`,
      '',
      'Wohin soll die Datei gespeichert werden?',
    ].join('\n'),
    makeInlineKeyboard([buttons]),
    { replyToMessageId: message.message_id },
  );
  return true;
}

export async function processUploadAction(
  ctx: BotHandlerContext,
  chatId: number,
  userId: number,
  target: 'media' | 'pause' | 'discard',
): Promise<string> {
  const pending = ctx.pendingUploads.get(userId);
  if (!pending) return 'Kein ausstehender Upload.';
  ctx.pendingUploads.delete(userId);
  if (target === 'discard') return 'Upload verworfen.';

  await ctx.sendChatAction(chatId, 'typing');
  const fileInfo = await ctx.api.getFile(pending.fileId);
  if (!fileInfo.file_path) {
    throw new Error('Telegram lieferte keinen Dateipfad.');
  }
  const buffer = await ctx.api.downloadFile(fileInfo.file_path);

  if (target === 'media') {
    if (!ctx.control?.saveUploadedMedia) throw new Error('Mediathek-Upload nicht verfügbar.');
    const saved = await ctx.control.saveUploadedMedia(pending.filename, buffer);
    return `🎬 Video gespeichert: <code>${escapeHtml(saved.filename)}</code> (${formatBytes(saved.size)})`;
  }

  if (!ctx.control?.saveUploadedPauseAsset) throw new Error('Pause-Asset-Upload nicht verfügbar.');
  const saved = await ctx.control.saveUploadedPauseAsset(pending.filename, buffer);
  return `⏸ Pause-Asset gespeichert: <code>${escapeHtml(saved.filename)}</code> (${escapeHtml(saved.kind)})`;
}
