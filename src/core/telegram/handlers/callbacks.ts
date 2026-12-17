import type { PendingAction } from '../confirmations.js';
import { makeCallbackButton, makeInlineKeyboard } from '../keyboards.js';
import { ensureUserTopics, sendTopicsOverview, topicsTargetForPin } from '../topic-manager.js';
import type { TelegramCallbackQuery } from '../types.js';
import { escapeHtml, truncate } from '../views.js';
import {
  resolveStreamer,
  sendDiscovery,
  sendMedia,
  sendPlaylistDetail,
  sendPlaylists,
  sendSoundboard,
  sendStreamerDetail,
  sendStreamers,
} from './catalog-views.js';
import { dispatchAction } from './commands.js';
import { type BotHandlerContext, errorName } from './context.js';
import { processUploadAction, sendYouTubeStreamerChoice } from './flows.js';
import {
  handlePinCommand,
  handleSceneCommand,
  runAction,
  sendMenu,
  sendOverlays,
  sendPreview,
  sendQueue,
  sendScreens,
  sendStatus,
} from './live-views.js';
import {
  exportLogsDocument,
  exportQuickClip,
  handleNotifyToggle,
  sendBackupArchive,
  sendDiagnostics,
  sendEarnings,
  sendLogsView,
  sendRecordings,
  sendSchedulesAndAutomations,
  sendSessions,
  sendSettings,
  sendYouTube,
} from './ops-views.js';

async function runPending(
  ctx: BotHandlerContext,
  chatId: number,
  action: PendingAction,
): Promise<void> {
  const control = ctx.control;
  if (!control) {
    await ctx.sendMessage(chatId, '⚠️ Steuerung ist nicht verfügbar.');
    return;
  }
  try {
    switch (action.type) {
      case 'stop':
        await control.stop();
        break;
      case 'revoke-session':
        control.revokeSession?.(action.id);
        break;
      case 'revoke-all-sessions':
        control.revokeAllSessions?.();
        break;
      case 'youtube-transition':
        await control.youtubeTransition?.(action.id, action.status);
        break;
      case 'youtube-publish':
        await control.youtubePublish?.(action.id);
        break;
      case 'youtube-title':
        await control.youtubeUpdateTitle?.(action.id, action.title);
        break;
      case 'media-delete':
        await control.mediaDelete?.(action.filename);
        break;
      case 'streamer-delete':
        await control.streamerDelete?.(action.id);
        break;
      case 'playlist-delete':
        await control.playlistDelete?.(action.id);
        break;
      case 'queue-clear':
        await control.queueClear?.();
        break;
      case 'playlist-remove-channel': {
        const playlist = control.playlists().find((item) => item.id === action.id);
        if (playlist) {
          const channels = playlist.channels.filter((_, index) => index !== action.index);
          await control.playlistUpdate?.(action.id, { channels });
        }
        break;
      }
    }
    await ctx.sendMessage(chatId, '✅ Ausgeführt.');
  } catch (error) {
    await ctx.sendMessage(chatId, `⚠️ ${escapeHtml(errorName(error))}`);
  }
}

async function handleSectionNavigation(
  ctx: BotHandlerContext,
  target: string,
  chatId: number,
  query: TelegramCallbackQuery,
): Promise<boolean> {
  switch (target) {
    case 'main':
      await sendMenu(ctx, chatId, query);
      return true;
    case 'status':
      await sendStatus(ctx, chatId, query);
      return true;
    case 'streamers':
      await sendStreamers(ctx, chatId, query);
      return true;
    case 'playlists':
      await sendPlaylists(ctx, chatId, query);
      return true;
    case 'screens':
      await sendScreens(ctx, chatId, query);
      return true;
    case 'overlays':
      await sendOverlays(ctx, chatId, query);
      return true;
    case 'earnings':
      await sendEarnings(ctx, chatId, undefined, query);
      return true;
    case 'youtube':
      await sendYouTube(ctx, chatId, query);
      return true;
    case 'settings':
      await sendSettings(ctx, chatId, query);
      return true;
    case 'sessions':
      await sendSessions(ctx, chatId, query);
      return true;
    case 'media':
      await sendMedia(ctx, chatId, query);
      return true;
    case 'logs':
      await sendLogsView(ctx, chatId, query);
      return true;
    case 'diagnostics':
      await sendDiagnostics(ctx, chatId, query);
      return true;
    case 'preview':
      await sendPreview(ctx, chatId, query);
      return true;
    case 'queue':
      await sendQueue(ctx, chatId, query);
      return true;
    case 'scene':
    case 'scenes':
      await handleSceneCommand(ctx, chatId, '', query);
      return true;
    case 'soundboard':
      await sendSoundboard(ctx, chatId, query);
      return true;
    case 'discovery':
      await sendDiscovery(ctx, chatId, query);
      return true;
    case 'recordings':
      await sendRecordings(ctx, chatId, query);
      return true;
    case 'schedules':
    case 'automations':
      await sendSchedulesAndAutomations(ctx, chatId, query);
      return true;
    case 'notify':
      await handleNotifyToggle(ctx, chatId, '', undefined, query);
      return true;
    case 'topics':
      await sendTopicsOverview(ctx, chatId, query);
      return true;
    default:
      return false;
  }
}

export async function handleCallback(
  ctx: BotHandlerContext,
  query: TelegramCallbackQuery,
): Promise<void> {
  const user = query.from;
  const isPrivate = query.message?.chat.type === 'private';
  const isOpsChat = Boolean(
    query.message && ctx.options.notify?.chatId && query.message.chat.id === ctx.options.notify.chatId,
  );
  if (!query.message || (!isPrivate && !isOpsChat) || !ctx.isAllowed(user)) {
    await ctx.answerCallback(query.id, 'Nicht autorisiert', true);
    ctx.logger.warn({ userId: user.id }, 'Telegram: unbefugter Callback ignoriert');
    return;
  }

  const [action = '', first, second, third] = (query.data ?? '').split(':');
  const chatId = query.message.chat.id;
  const control = ctx.control;

  if ((action === 'nav' || action === 'menu') && first) {
    await ctx.answerCallback(query.id, '');
    await handleSectionNavigation(ctx, first, chatId, query);
    return;
  }

  if (action === 'flow' && first === 'cancel') {
    ctx.conversations.clear(chatId, user.id);
    await ctx.answerCallback(query.id, 'Abgebrochen');
    await ctx.editMessage(query, '❌ Eingabe abgebrochen.');
    return;
  }

  if (action === 'upload' && (first === 'media' || first === 'pause' || first === 'discard')) {
    await ctx.answerCallback(query.id, first === 'discard' ? 'Verworfen' : 'Lade herunter…');
    try {
      const msg = await processUploadAction(ctx, chatId, user.id, first);
      await ctx.editMessage(query, `✅ ${msg}`);
    } catch (err) {
      await ctx.editMessage(query, `⚠️ ${escapeHtml(errorName(err))}`);
    }
    return;
  }

  if (action === 'pin' && first === 'refresh') {
    await ctx.answerCallback(query.id, 'Aktualisiert');
    await sendStatus(ctx, chatId, query);
    return;
  }
  if (action === 'pin' && first === 'create') {
    await ctx.answerCallback(query.id, 'Pinne Live-Dashboard…');
    await handlePinCommand(ctx, chatId, topicsTargetForPin(ctx, chatId, query.message.message_thread_id));
    return;
  }

  if (action === 'topics') {
    if (first === 'setup') {
      const res = await ensureUserTopics(ctx, chatId, { pinStatus: true, sendWelcome: true });
      await ctx.answerCallback(
        query.id,
        res.supported
          ? res.created.length > 0
            ? `${res.created.length} Topic(s) angelegt`
            : 'Alle Topics bereits vorhanden'
          : 'Threaded Mode in @BotFather nicht aktiv',
        !res.supported,
      );
      await sendTopicsOverview(ctx, chatId, query);
      return;
    }
    if (first === 'pin') {
      await ctx.answerCallback(query.id, 'Pinne Live-Dashboard…');
      await handlePinCommand(ctx, chatId, topicsTargetForPin(ctx, chatId, query.message.message_thread_id));
      return;
    }
    if (first === 'reset') {
      ctx.stateStore.clearTopics(chatId);
      const res = await ensureUserTopics(ctx, chatId, { pinStatus: true, sendWelcome: true });
      await ctx.answerCallback(query.id, `Topics neu eingerichtet (${res.created.length})`);
      await sendTopicsOverview(ctx, chatId, query);
      return;
    }
  }

  if (action === 'queue') {
    if (first === 'page') {
      await ctx.answerCallback(query.id, '');
      await sendQueue(ctx, chatId, query, Number(second ?? 0));
      return;
    }
    if (first === 'play') {
      const index = parseInt(second ?? '0', 10);
      await ctx.answerCallback(query.id, 'Starte Queue-Eintrag…');
      await control?.queuePlay?.(index);
      await sendQueue(ctx, chatId, query);
      return;
    }
    if (first === 'stop') {
      await ctx.answerCallback(query.id, 'Queue gestoppt');
      await control?.queueStop?.();
      await sendQueue(ctx, chatId, query);
      return;
    }
    if (first === 'next') {
      await ctx.answerCallback(query.id, 'Nächster Eintrag');
      await control?.queueNext?.();
      await sendQueue(ctx, chatId, query);
      return;
    }
    if (first === 'prev') {
      await ctx.answerCallback(query.id, 'Vorheriger Eintrag');
      await control?.queuePrevious?.();
      await sendQueue(ctx, chatId, query);
      return;
    }
    if (first === 'hold') {
      await ctx.answerCallback(query.id, 'Hold umgeschaltet');
      await control?.playbackHold?.();
      await sendQueue(ctx, chatId, query);
      return;
    }
    if (first === 'seek' && second) {
      const secs = parseInt(second, 10);
      await ctx.answerCallback(query.id, `Seek ${secs > 0 ? '+' : ''}${secs}s`);
      await control?.queueSeek?.(secs);
      return;
    }
    if (first === 'rm' && second) {
      const entryId = ctx.refs.resolve(second, 'queue');
      if (entryId) {
        await ctx.answerCallback(query.id, 'Eintrag entfernt');
        await control?.queueRemove?.(entryId);
        await sendQueue(ctx, chatId, query);
      }
      return;
    }
    if (first === 'add_str' || first === 'add_file') {
      await ctx.answerCallback(query.id, '');
      await ctx.promptInput(
        chatId,
        user.id,
        'queue-add-channel',
        '➕ <b>Zur Queue hinzufügen</b>\n\nStreamer-ID, TikTok-Handle oder <code>file:video.mp4</code> senden:',
        'streamer_id oder file:intro.mp4',
      );
      return;
    }
    if (first === 'clear') {
      await ctx.answerCallback(query.id, 'Bitte bestätigen');
      await ctx.confirmAction(chatId, user.id, 'Gesamte Regie-Queue leeren?', {
        type: 'queue-clear',
      });
      return;
    }
  }

  if (action === 'act') {
    if (first === 'screen' && second === 'pause') {
      await ctx.answerCallback(query.id, 'Pause aktiv');
      await control?.showScreen?.('pause');
      return;
    }
    if (first === 'streamer' && second === 'next') {
      await ctx.answerCallback(query.id, 'Nächster Streamer…');
      await control?.playlistNext?.();
      return;
    }
    if (first === 'stream' && second === 'stop') {
      await ctx.answerCallback(query.id, 'Stoppe Stream…');
      await control?.stop?.();
      return;
    }
    if (first === 'source' && second === 'reconnect') {
      await ctx.answerCallback(query.id, 'Reconnect ausgelöst');
      await control?.resume?.();
      return;
    }
    if (first === 'sink' && second === 'restart') {
      await ctx.answerCallback(query.id, 'Neustart Sink…');
      if (control?.restartSink) {
        await control.restartSink();
      } else {
        await control?.resume?.();
      }
      return;
    }
    if (first === 'preview') {
      await ctx.answerCallback(query.id, 'Lade Vorschau…');
      await sendPreview(ctx, chatId, query, second === 'studio' ? 'studio' : 'live');
      return;
    }
  }

  if (action === 'str') {
    if (first === 'page') {
      await ctx.answerCallback(query.id, '');
      await sendStreamers(ctx, chatId, query, Number(second ?? 0));
      return;
    }
    const id = ctx.refs.resolve(second ?? '', 'streamer');
    const streamer = id
      ? control?.streamers().find((item) => item.id === id) ?? null
      : null;
    await ctx.answerCallback(query.id, '');
    switch (first) {
      case 'new':
        await ctx.promptInput(
          chatId,
          user.id,
          'streamer-new-id',
          '➕ <b>Streamer anlegen</b>\n\n1/3 · ID/Slug senden (a-z, 0-9, _ und -).',
          'z. B. mein_streamer',
        );
        return;
      case 'start':
        if (streamer) {
          await runAction(ctx, chatId, (service) => service.start(streamer.id), `Start: ${streamer.name}`);
        }
        return;
      case 'queue':
        if (streamer && control?.queueAdd) {
          await control.queueAdd(streamer.id);
          await ctx.sendMessage(chatId, `➕ <b>${escapeHtml(streamer.name)}</b> in die Regie-Queue eingereiht.`);
        }
        return;
      case 'toggle':
        if (streamer) {
          await control?.streamerUpdate?.(streamer.id, { enabled: !streamer.enabled });
          await sendStreamerDetail(ctx, chatId, ctx.refs.get('streamer', streamer.id), query);
        }
        return;
      case 'q': {
        if (!streamer) return;
        const cycle = ['best', '1080p', '720p', '480p', '360p'];
        const next = cycle[(cycle.indexOf(streamer.quality ?? 'best') + 1) % cycle.length]!;
        await control?.streamerUpdate?.(streamer.id, { quality: next });
        await sendStreamerDetail(ctx, chatId, ctx.refs.get('streamer', streamer.id), query);
        return;
      }
      case 'edit':
        if (streamer) await sendStreamerDetail(ctx, chatId, ctx.refs.get('streamer', streamer.id), query);
        return;
      case 'rename':
        if (streamer) {
          await ctx.promptInput(
            chatId,
            user.id,
            'streamer-edit-name',
            `Neuer Name für <b>${escapeHtml(streamer.name)}</b>?`,
            streamer.name,
            { id: streamer.id },
          );
        }
        return;
      case 'rehandle':
        if (streamer) {
          await ctx.promptInput(
            chatId,
            user.id,
            'streamer-edit-handle',
            'Neuer TikTok-Handle? (@ optional)',
            `@${streamer.tiktok}`,
            { id: streamer.id },
          );
        }
        return;
      case 'del':
        if (streamer) {
          await ctx.confirmAction(chatId, user.id, `Streamer „${streamer.name}“ löschen?`, {
            type: 'streamer-delete',
            id: streamer.id,
          });
        }
        return;
    }
    return;
  }

  if (action === 'pl') {
    await ctx.answerCallback(query.id, '');
    if (first === 'page') {
      await sendPlaylists(ctx, chatId, query, Number(second ?? 0));
      return;
    }
    const playlistRefArg = first === 'toggle' ? third : second;
    const playlistId = ctx.refs.resolve(playlistRefArg ?? '', 'playlist');
    switch (first) {
      case 'new':
        await ctx.promptInput(
          chatId,
          user.id,
          'playlist-new-id',
          '➕ <b>Playlist anlegen</b>\n\n1/2 · ID/Slug senden.',
          'abend_playlist',
        );
        return;
      case 'view':
        await sendPlaylistDetail(ctx, chatId, second ?? '', query);
        return;
      case 'play':
        if (playlistId) await control?.playlistPlay?.(playlistId);
        await sendPlaylists(ctx, chatId, query);
        return;
      case 'del':
        if (playlistId) {
          const playlist = control?.playlists().find((item) => item.id === playlistId);
          await ctx.confirmAction(
            chatId,
            user.id,
            `Playlist „${playlist?.name ?? playlistId}“ löschen?`,
            { type: 'playlist-delete', id: playlistId },
          );
        }
        return;
      case 'toggle': {
        if (!playlistId || (second !== 'auto' && second !== 'wrap')) return;
        const playlist = control?.playlists().find((item) => item.id === playlistId);
        if (playlist) {
          await control?.playlistUpdate?.(playlistId, {
            [second === 'auto' ? 'auto_advance' : 'wrap']:
              !(second === 'auto' ? playlist.auto_advance : playlist.wrap),
          });
          await sendPlaylistDetail(ctx, chatId, ctx.refs.get('playlist', playlistId), query);
        }
        return;
      }
      case 'chan':
      case 'file': {
        if (!playlistId) return;
        const playlist = control?.playlists().find((item) => item.id === playlistId);
        if (!playlist) return;
        await ctx.promptInput(
          chatId,
          user.id,
          first === 'chan' ? 'playlist-add-channel' : 'playlist-add-file',
          first === 'chan'
            ? 'TikTok-Handle des Kanals senden:'
            : 'Dateiname aus data/media senden (z. B. intro.mp4):',
          first === 'chan' ? '@kanal' : 'intro.mp4',
          { id: playlistId, channels: playlist.channels.join('|') },
        );
        return;
      }
      case 'rmchan': {
        if (!playlistId) return;
        const playlist = control?.playlists().find((item) => item.id === playlistId);
        const index = Number(third);
        const channel = playlist?.channels[index];
        if (channel) {
          await ctx.confirmAction(chatId, user.id, `Kanal „${channel}“ entfernen?`, {
            type: 'playlist-remove-channel',
            id: playlistId,
            index,
          });
        }
        return;
      }
    }
    return;
  }

  if (action === 'sb') {
    if (first === 'page') {
      await ctx.answerCallback(query.id, '');
      await sendSoundboard(ctx, chatId, query, Number(second ?? 0));
      return;
    }
    if (first === 'play' && second) {
      const soundId = ctx.refs.resolve(second, 'sound');
      if (soundId && control?.soundboardPlay) {
        try {
          const played = await control.soundboardPlay(soundId);
          await ctx.answerCallback(query.id, `🔊 ${played.name}`);
          await sendSoundboard(ctx, chatId, query);
        } catch (err) {
          await ctx.answerCallback(query.id, errorName(err), true);
        }
      }
      return;
    }
    if (first === 'pause') {
      const paused = await control?.soundboardTogglePause?.();
      await ctx.answerCallback(query.id, paused ? 'Musik pausiert' : 'Musik läuft');
      await sendSoundboard(ctx, chatId, query);
      return;
    }
    if (first === 'next') {
      await control?.soundboardNextMusic?.();
      await ctx.answerCallback(query.id, 'Nächster Track');
      await sendSoundboard(ctx, chatId, query);
      return;
    }
    if (first === 'stop') {
      await control?.soundboardStop?.('all');
      await ctx.answerCallback(query.id, 'Soundboard gestoppt');
      await sendSoundboard(ctx, chatId, query);
      return;
    }
  }

  if (action === 'disc') {
    if (first === 'search') {
      await ctx.answerCallback(query.id, '');
      await ctx.promptInput(
        chatId,
        user.id,
        'discovery-search',
        '🔎 <b>Discovery-Suche</b>\n\nStichwort oder TikTok-Handle eingeben:',
        'z. B. gaming',
      );
      return;
    }
    const handle = ctx.refs.resolve(second ?? '', 'disc');
    if (first === 'go' && handle && control?.discoverySwitch) {
      await ctx.answerCallback(query.id, `Wechsle zu @${handle}…`);
      await control.discoverySwitch(handle);
      await sendStatus(ctx, chatId, query);
      return;
    }
    if (first === 'queue' && handle && control?.discoveryQueue) {
      await control.discoveryQueue(handle);
      await ctx.answerCallback(query.id, `@${handle} in Queue`);
      return;
    }
  }

  if (action === 'rec') {
    if (first === 'page') {
      await ctx.answerCallback(query.id, '');
      await sendRecordings(ctx, chatId, query, Number(second ?? 0));
      return;
    }
    if (first === 'marker') {
      await ctx.answerCallback(query.id, '');
      await ctx.promptInput(
        chatId,
        user.id,
        'recording-marker',
        '🔖 <b>Marker setzen</b>\n\nLabel für den Marker senden:',
        'Highlight',
      );
      return;
    }
    if (first === 'clip' && second) {
      const filename = ctx.refs.resolve(second, 'rec');
      if (filename) {
        await ctx.answerCallback(query.id, 'Erstelle 60s-Clip…');
        await exportQuickClip(ctx, chatId, filename, 0, 60);
      }
      return;
    }
  }

  if (action === 'sched') {
    const schedId = ctx.refs.resolve(second ?? '', 'sched');
    if (schedId && first === 'toggle') {
      await control?.toggleSchedule?.(schedId);
      await ctx.answerCallback(query.id, 'Zeitplan umgeschaltet');
      await sendSchedulesAndAutomations(ctx, chatId, query);
      return;
    }
    if (schedId && first === 'run') {
      await control?.runSchedule?.(schedId);
      await ctx.answerCallback(query.id, 'Zeitplan gestartet');
      return;
    }
  }

  if (action === 'auto') {
    const autoId = ctx.refs.resolve(second ?? '', 'auto');
    if (autoId && first === 'toggle') {
      await control?.toggleAutomation?.(autoId);
      await ctx.answerCallback(query.id, 'Automation umgeschaltet');
      await sendSchedulesAndAutomations(ctx, chatId, query);
      return;
    }
    if (autoId && first === 'run') {
      await control?.runAutomation?.(autoId);
      await ctx.answerCallback(query.id, 'Automation ausgeführt');
      return;
    }
  }

  if (action === 'set') {
    const settings = control?.settings?.();
    if (!settings) return;
    const key = second ?? '';
    const toggles: Record<string, [boolean, Record<string, unknown>]> = {
      auto_reconnect: [
        settings.auto_reconnect,
        { watchdog: { auto_reconnect: !settings.auto_reconnect } },
      ],
      pause_enabled: [settings.pause_enabled, { pause: { enabled: !settings.pause_enabled } }],
      startup_enabled: [
        settings.startup_enabled,
        { startup: { enabled: !settings.startup_enabled } },
      ],
      youtube_auto: [
        settings.youtube_auto_transition,
        { youtube: { auto_transition: !settings.youtube_auto_transition } },
      ],
    };
    if (first === 'toggle' && toggles[key]) {
      await ctx.answerCallback(query.id, 'Gespeichert');
      await control?.settingsUpdate?.(toggles[key]![1]);
      await sendSettings(ctx, chatId, query);
      return;
    }
    if (first === 'edit') {
      const flows: Record<string, [string, string, string]> = {
        delay: ['settings-delay', 'Delay in Sekunden (0–300)?', '20'],
        pause: ['settings-pause', 'Maximale Pause in Minuten (0 = unbegrenzt)?', '15'],
        startup: ['settings-startup', 'Startbildschirm-Dauer in Sekunden?', '10'],
        refresh: ['settings-refresh', 'Auto-Refresh-Intervall in Minuten?', '20'],
      };
      const flow = flows[key];
      if (flow) {
        await ctx.answerCallback(query.id, '');
        await ctx.promptInput(chatId, user.id, flow[0], flow[1], flow[2]);
      }
      return;
    }
    return;
  }

  if (action === 'media') {
    if (first === 'page') {
      await ctx.answerCallback(query.id, '');
      await sendMedia(ctx, chatId, query, Number(second ?? 0));
      return;
    }
    const filename = ctx.refs.resolve(second ?? '', 'media');
    if (first === 'play' && filename && control?.queuePlayNow) {
      await ctx.answerCallback(query.id, `Spiele ${filename}`);
      await control.queuePlayNow(`file:${filename}`);
      await sendStatus(ctx, chatId, query);
      return;
    }
    if (first === 'queue' && filename && control?.queueAdd) {
      await control.queueAdd(`file:${filename}`);
      await ctx.answerCallback(query.id, `${filename} in Queue`);
      return;
    }
    if (first === 'del' && filename) {
      await ctx.answerCallback(query.id, 'Bitte bestätigen');
      await ctx.confirmAction(chatId, user.id, `Video „${filename}“ löschen?`, {
        type: 'media-delete',
        filename,
      });
      return;
    }
    return;
  }

  if (action === 'log') {
    if (first === 'lvl') {
      await ctx.answerCallback(query.id, '');
      await sendLogsView(ctx, chatId, query, { level: second ?? 'all', page: 0 });
    } else if (first === 'page') {
      await ctx.answerCallback(query.id, '');
      await sendLogsView(ctx, chatId, query, { page: Number(second ?? 0) });
    } else if (first === 'export') {
      await ctx.answerCallback(query.id, 'Exportiere Logs…');
      await exportLogsDocument(ctx, chatId);
    } else if (first === 'search') {
      await ctx.answerCallback(query.id, '');
      await ctx.promptInput(
        chatId,
        user.id,
        'log-search',
        '🔎 Suchbegriff senden (leer = zurücksetzen):',
        'Fehler, ffmpeg, reconnect…',
      );
    }
    return;
  }

  if (action === 'diag') {
    if (first === 'refresh') {
      await ctx.answerCallback(query.id, 'Aktualisiert');
      await sendDiagnostics(ctx, chatId, query);
      return;
    }
    if (first === 'backup') {
      await ctx.answerCallback(query.id, 'Erstelle Backup…');
      await sendBackupArchive(ctx, chatId);
      return;
    }
  }

  if (action === 'yt') {
    const draft = ctx.youtubeDrafts.get(chatId);
    if (first === 'new') {
      await ctx.answerCallback(query.id, '');
      if (!control?.youtubeStatus?.().connected) {
        await sendYouTube(ctx, chatId, query);
        return;
      }
      await ctx.promptInput(
        chatId,
        user.id,
        'youtube-title',
        '➕ <b>Broadcast</b>\n\n1/3 · Titel senden:',
        'Mein Live-Stream',
      );
      return;
    }
    if (first === 'privacy' && draft && second) {
      await ctx.answerCallback(query.id, '');
      draft.privacy = second as 'public' | 'unlisted' | 'private';
      await sendYouTubeStreamerChoice(ctx, chatId);
      return;
    }
    if (first === 'create') {
      await ctx.answerCallback(query.id, '');
      if (!draft) return;
      const streamerId =
        second && second !== 'none' ? ctx.refs.resolve(second, 'streamer') : null;
      try {
        await control?.youtubeCreate?.({
          title: draft.title,
          scheduled_start: draft.start,
          privacy: draft.privacy,
          ...(streamerId ? { streamer_id: streamerId } : {}),
        });
        ctx.youtubeDrafts.delete(chatId);
        await ctx.sendMessage(chatId, '✅ Broadcast angelegt.');
      } catch (error) {
        await ctx.sendMessage(chatId, `⚠️ ${escapeHtml(errorName(error))}`);
      }
      await sendYouTube(ctx, chatId, query);
      return;
    }
    if (first === 'assign') {
      await ctx.answerCallback(query.id, '');
      const streamers = control?.streamers() ?? [];
      const rows = streamers.slice(0, 8).map((streamer) => [
        makeCallbackButton(
          `🔗 ${truncate(streamer.name, 30)}`,
          `yt:assigngo:${second ?? ''}:${ctx.refs.get('streamer', streamer.id)}`,
        ),
      ]);
      await ctx.sendMessage(chatId, '🔗 <b>Ingest zuordnen</b>', makeInlineKeyboard(rows));
      return;
    }
    if (first === 'assigngo') {
      await ctx.answerCallback(query.id, '');
      const broadcastId = ctx.refs.resolve(second ?? '', 'broadcast');
      const streamerId = ctx.refs.resolve(third ?? '', 'streamer');
      if (broadcastId && streamerId) {
        try {
          await control?.youtubeAssign?.(broadcastId, streamerId);
          await ctx.sendMessage(chatId, '✅ Ingest zugeordnet.');
        } catch (error) {
          await ctx.sendMessage(chatId, `⚠️ ${escapeHtml(errorName(error))}`);
        }
      }
      await sendYouTube(ctx, chatId, query);
      return;
    }
    return;
  }

  if (action === 'cmd' && first) {
    await ctx.answerCallback(query.id, 'Ausgeführt');
    await dispatchAction(ctx, chatId, first, user.id);
    return;
  }
  if (action === 'start' && first) {
    const resolved = resolveStreamer(ctx, first)?.id ?? first;
    await ctx.answerCallback(query.id, 'Starte…');
    await runAction(ctx, chatId, (c) => c.start(resolved), `Start angefordert: ${resolved}`);
    return;
  }
  if (action === 'notify' && first) {
    await ctx.answerCallback(query.id, 'Gespeichert');
    await handleNotifyToggle(ctx, chatId, first, second, query);
    return;
  }
  if (action === 'confirm' && first) {
    const pending = ctx.confirmations.consume(first, chatId, user.id);
    if (!pending) {
      await ctx.answerCallback(query.id, 'Abgelaufen', true);
      await ctx.editMessage(query, '⚠️ Diese Bestätigung ist abgelaufen.');
      return;
    }
    await ctx.answerCallback(query.id, 'Ausgeführt');
    await ctx.editMessage(query, '✅ Bestätigt.');
    await runPending(ctx, chatId, pending);
    return;
  }
  if (action === 'cancel' && first) {
    const cancelled = ctx.confirmations.cancel(first, chatId, user.id);
    await ctx.answerCallback(query.id, cancelled ? 'Abgebrochen' : 'Abgelaufen');
    if (cancelled) await ctx.editMessage(query, '❌ Abgebrochen.');
    return;
  }
  if (action === 'earn' && first) {
    await ctx.answerCallback(query.id, 'Zeitraum gesetzt');
    await sendEarnings(ctx, chatId, first, query);
    return;
  }
  if (action === 'scn' && first) {
    const sceneId = ctx.refs.resolve(first, 'scene');
    if (!sceneId || !control?.activateScene) {
      await ctx.answerCallback(query.id, 'Nicht gefunden', true);
      return;
    }
    try {
      await control.activateScene(sceneId);
      await ctx.answerCallback(query.id, 'Szene aktiviert');
      await handleSceneCommand(ctx, chatId, '', query);
    } catch (error) {
      await ctx.answerCallback(query.id, errorName(error), true);
    }
    return;
  }
  if (action === 'screen' && first && second) {
    await ctx.answerCallback(query.id, second === 'on' ? 'Startet…' : 'Beendet…');
    try {
      if (second === 'on') {
        await control?.showScreen?.(first === 'startup' ? 'startup' : 'pause');
      } else {
        await control?.hideScreen?.();
      }
    } catch (error) {
      await ctx.sendMessage(chatId, `⚠️ ${escapeHtml(errorName(error))}`);
    }
    await sendScreens(ctx, chatId, query);
    return;
  }
  if (action === 'ovl' && first) {
    await ctx.answerCallback(query.id, 'Umschalten…');
    try {
      await control?.toggleOverlay?.(first as 'chat' | 'clock' | 'text');
    } catch (error) {
      await ctx.sendMessage(chatId, `⚠️ ${escapeHtml(errorName(error))}`);
    }
    await sendOverlays(ctx, chatId, query);
    return;
  }
  if (action === 'revoke' && first) {
    const id = ctx.sessionRefs.get(first) ?? first;
    const session = control?.sessions?.().find((item) => item.id === id);
    await ctx.answerCallback(query.id, 'Bitte bestätigen');
    await ctx.confirmAction(
      chatId,
      user.id,
      `Session von ${session?.user ?? 'Unbekannt'} trennen?`,
      { type: 'revoke-session', id },
    );
    return;
  }
  if (action === 'revokeall') {
    await ctx.answerCallback(query.id, 'Bitte bestätigen');
    await ctx.confirmAction(chatId, user.id, 'Alle anderen Dashboard-Sessions trennen?', {
      type: 'revoke-all-sessions',
    });
    return;
  }
  if (action === 'ytlive' && first) {
    await ctx.answerCallback(query.id, 'Bitte bestätigen');
    await ctx.confirmAction(chatId, user.id, `Broadcast ${first} live schalten?`, {
      type: 'youtube-transition',
      id: first,
      status: 'live',
    });
    return;
  }
  if (action === 'ytend' && first) {
    await ctx.answerCallback(query.id, 'Bitte bestätigen');
    await ctx.confirmAction(chatId, user.id, `Broadcast ${first} beenden?`, {
      type: 'youtube-transition',
      id: first,
      status: 'complete',
    });
    return;
  }
  if (action === 'ytpub' && first) {
    await ctx.answerCallback(query.id, 'Bitte bestätigen');
    await ctx.confirmAction(chatId, user.id, `Broadcast ${first} öffentlich stellen?`, {
      type: 'youtube-publish',
      id: first,
    });
    return;
  }
  if (action === 'noop') {
    await ctx.answerCallback(query.id, '');
    return;
  }

  const token = first ?? '';
  if (!token || (action !== 'auth_ok' && action !== 'auth_no')) {
    await ctx.answerCallback(query.id, 'Ungültige Anfrage');
    return;
  }
  const info = ctx.auth.get(token);
  if (!info) {
    await ctx.answerCallback(query.id, 'Abgelaufen', true);
    await ctx.editMessage(query, '⚠️ Diese Login-Anfrage ist abgelaufen oder ungültig.');
    return;
  }

  if (action === 'auth_ok') {
    const approved = ctx.auth.approve(token, ctx.userLabel(user));
    if (!approved) {
      await ctx.answerCallback(query.id, 'Nicht mehr gültig', true);
      await ctx.editMessage(query, '⚠️ Diese Anfrage ist nicht mehr gültig.');
      return;
    }
    ctx.logger.info({ userId: user.id }, 'Telegram-Login freigegeben');
    await ctx.answerCallback(query.id, 'Freigegeben');
    await ctx.editMessage(
      query,
      '✅ <b>Anmeldung freigegeben.</b>\nDu kannst zum Browser zurückkehren.',
    );
    return;
  }

  ctx.auth.deny(token);
  ctx.logger.info({ userId: user.id }, 'Telegram-Login abgelehnt');
  await ctx.answerCallback(query.id, 'Abgelehnt');
  await ctx.editMessage(query, '❌ <b>Anmeldung abgelehnt.</b>');
}
