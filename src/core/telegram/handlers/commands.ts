import { buildMainMenuKeyboard } from '../keyboards.js';
import { ensureUserTopics, handleTopicsCommand, topicsTargetForPin } from '../topic-manager.js';
import type { TelegramMessage, TelegramUser } from '../types.js';
import { escapeHtml } from '../views.js';
import {
  handleSoundCommand,
  handleSoundStopCommand,
  sendDiscovery,
  sendMedia,
  sendPlaylists,
  sendSoundboard,
  sendStreamers,
} from './catalog-views.js';
import { type BotHandlerContext, errorName } from './context.js';
import { handleFlowInput, handleIncomingMedia } from './flows.js';
import {
  handlePinCommand,
  handleSceneCommand,
  handleUnpinCommand,
  runAction,
  sendMenu,
  sendOverlays,
  sendPreview,
  sendPreviewCompare,
  sendQueue,
  sendScreens,
  sendStatus,
} from './live-views.js';
import {
  exportQuickClip,
  handleMarkerCommand,
  handleNotifyCommand,
  handleTitleCommand,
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

export async function registerBotMetadata(ctx: BotHandlerContext): Promise<void> {
  try {
    await ctx.api.setMyCommands({
      commands: [
        { command: 'menu', description: 'Hauptmenü & Cockpit öffnen' },
        { command: 'status', description: 'Live-Status & Telemetrie' },
        { command: 'preview', description: 'Live-Vorschau (/preview compare)' },
        { command: 'streamers', description: 'Streamer starten/verwalten' },
        { command: 'playlists', description: 'Playlists verwalten' },
        { command: 'queue', description: 'Regie-Queue steuern' },
        { command: 'scene', description: 'Overlay-Szene wechseln' },
        { command: 'soundboard', description: 'Soundboard-Pads öffnen' },
        { command: 'discovery', description: 'TikTok Live Discovery' },
        { command: 'stop', description: 'Stream stoppen' },
        { command: 'pause', description: 'Pausenscreen an/aus' },
        { command: 'next', description: 'Nächster Kanal' },
        { command: 'prev', description: 'Vorheriger Kanal' },
        { command: 'screens', description: 'Start-/Pausenscreen' },
        { command: 'overlays', description: 'Overlays umschalten' },
        { command: 'recordings', description: 'Aufnahmen & Clips' },
        { command: 'marker', description: 'Aufnahme-Marker setzen' },
        { command: 'schedules', description: 'Zeitplan & Automationen' },
        { command: 'earnings', description: 'Einnahmen & Zeitraum' },
        { command: 'youtube', description: 'Streams & Broadcasts' },
        { command: 'title', description: 'YouTube-Titel anzeigen/ändern' },
        { command: 'media', description: 'Lokale Videos' },
        { command: 'logs', description: 'Logs mit Filter & Export' },
        { command: 'diagnostics', description: 'System-Diagnose' },
        { command: 'backup', description: 'Backup-Archiv laden' },
        { command: 'settings', description: 'Einstellungen anzeigen' },
        { command: 'sessions', description: 'Dashboard-Sessions' },
        { command: 'pin', description: 'Live-Dashboard anpinnen' },
        { command: 'unpin', description: 'Live-Dashboard lösen' },
        { command: 'notify', description: 'Benachrichtigungen' },
        { command: 'topics', description: 'Privatchat-Topics verwalten' },
        { command: 'help', description: 'Befehlsübersicht' },
      ],
    });

    await ctx.api.setMyShortDescription({
      short_description: 'RELAY Restreamer Leitstand — Live-Regie, Vorschau, Soundboard & Alerts.',
    });
    await ctx.api.setMyDescription({
      description:
        'Mobiler Leitstand für RELAY (TikTok → YouTube). Steuere Streams, Regie-Queue, Overlays, Soundboard, Discovery und Aufnahmen direkt per Inline-Cockpit oder Mini App.',
    });

    if (ctx.options.dashboardUrl) {
      await ctx.api.setChatMenuButton({
        menu_button: {
          type: 'web_app',
          text: 'RELAY Cockpit',
          web_app: { url: ctx.options.dashboardUrl },
        },
      });
    }
  } catch {
    /* bot metadata setup is best-effort */
  }
}

export async function dispatchAction(
  ctx: BotHandlerContext,
  chatId: number,
  action: string,
  userId = 0,
): Promise<void> {
  switch (action) {
    case 'status':
      return sendStatus(ctx, chatId);
    case 'menu':
      return sendMenu(ctx, chatId);
    case 'preview':
      return sendPreview(ctx, chatId);
    case 'streamers':
      return sendStreamers(ctx, chatId);
    case 'playlists':
      return sendPlaylists(ctx, chatId);
    case 'queue':
      return sendQueue(ctx, chatId);
    case 'scenes':
    case 'scene':
      return handleSceneCommand(ctx, chatId, '');
    case 'soundboard':
      return sendSoundboard(ctx, chatId);
    case 'discovery':
      return sendDiscovery(ctx, chatId);
    case 'recordings':
      return sendRecordings(ctx, chatId);
    case 'schedules':
      return sendSchedulesAndAutomations(ctx, chatId);
    case 'logs':
      return sendLogsView(ctx, chatId);
    case 'diagnostics':
      return sendDiagnostics(ctx, chatId);
    case 'notify':
      return handleNotifyCommand(ctx, chatId, []);
    case 'settings':
      return sendSettings(ctx, chatId);
    case 'earnings':
      return sendEarnings(ctx, chatId);
    case 'sessions':
      return sendSessions(ctx, chatId);
    case 'media':
      return sendMedia(ctx, chatId);
    case 'youtube':
      return sendYouTube(ctx, chatId);
    case 'screens':
      return sendScreens(ctx, chatId);
    case 'overlays':
      return sendOverlays(ctx, chatId);
    case 'stop':
      return ctx.confirmAction(chatId, userId, 'Stream wirklich stoppen?', { type: 'stop' });
    case 'next':
      return runAction(ctx, chatId, (control) => control.playlistNext(), 'Nächster Kanal.');
    case 'prev':
      return runAction(ctx, chatId, (control) => control.playlistPrevious(), 'Vorheriger Kanal.');
    case 'pause':
      return runAction(
        ctx,
        chatId,
        (control) => (control.status().state === 'paused' ? control.resume() : control.pause()),
        'Pause umgeschaltet.',
      );
    case 'resume':
      return runAction(ctx, chatId, (control) => control.resume(), 'Stream fortgesetzt.');
    default:
      await ctx.sendMessage(chatId, 'Unbekannte Aktion.');
  }
}

async function handleLoginRequest(
  ctx: BotHandlerContext,
  chatId: number,
  user: TelegramUser,
  token: string,
): Promise<void> {
  const info = ctx.auth.get(token);
  if (!info || info.status !== 'pending') {
    await ctx.sendMessage(chatId, '⚠️ Diese Login-Anfrage ist abgelaufen oder ungültig.');
    return;
  }
  const text = [
    '🔐 <b>LOGIN-ANFRAGE</b>',
    '',
    '<b>RELAY DASHBOARD</b>',
    `USER: ${escapeHtml(ctx.userLabel(user))}`,
    `ID: <code>${user.id}</code>`,
    `ANFRAGE: ${escapeHtml(info.clientInfo || 'Web-Browser')}`,
    'GÜLTIG: 10 MINUTEN',
    '',
    'Möchtest du diese Anmeldung freigeben?',
  ].join('\n');
  await ctx.sendMessage(chatId, text, {
    inline_keyboard: [
      [
        { text: '✅ ANMELDEN FREIGEBEN', callback_data: `auth_ok:${token}` },
        { text: '❌ ABLEHNEN', callback_data: `auth_no:${token}` },
      ],
    ],
  });
}

async function handleStartCommand(
  ctx: BotHandlerContext,
  chatId: number,
  user: TelegramUser,
  args: string[],
  isPrivate: boolean,
): Promise<void> {
  const argument = args[0] ?? '';
  if (argument.startsWith('login_')) {
    if (!isPrivate) {
      await ctx.sendMessage(chatId, '🔐 Bitte öffne den Login-Link im privaten Bot-Chat.');
      return;
    }
    await handleLoginRequest(ctx, chatId, user, argument.slice('login_'.length));
    return;
  }
  if (isPrivate && ctx.hasTopicsEnabled) {
    await ensureUserTopics(ctx, chatId, { pinStatus: true, sendWelcome: true }).catch(() => undefined);
  }
  const snap = ctx.control?.status() ?? null;
  await ctx.sendMessage(
    chatId,
    [
      '🔐 <b>RELAY DASHBOARD</b>',
      '',
      'Mit <b>/menu</b> steuerst du den Stream direkt aus Telegram.',
      ...(ctx.hasTopicsEnabled
        ? ['Mit <b>/topics</b> siehst du alle eingerichteten Themen-Bereiche im Privatchat.']
        : []),
      'Für die Anmeldung öffne die Website und wähle <b>Mit Telegram anmelden</b>.',
      '',
      `Deine ID: <code>${user.id}</code>`,
    ].join('\n'),
    buildMainMenuKeyboard(ctx.options.dashboardUrl, snap),
  );
}

export async function handleMessage(
  ctx: BotHandlerContext,
  message: TelegramMessage,
): Promise<void> {
  const user = message.from;
  const isPrivate = message.chat.type === 'private';
  const isOpsChat = Boolean(ctx.options.notify?.chatId && message.chat.id === ctx.options.notify.chatId);
  if (!user || (!isPrivate && !isOpsChat) || !ctx.isAllowed(user)) {
    if (user) ctx.logger.warn({ userId: user.id }, 'Telegram: unbefugter Zugriff ignoriert');
    return;
  }

  const chatId = message.chat.id;

  if (message.video || message.document || message.photo) {
    if (await handleIncomingMedia(ctx, message)) return;
  }

  const text = (message.text ?? '').trim();
  const [rawCommand = '', ...args] = text.split(/\s+/);
  const command = rawCommand.split('@')[0]?.toLowerCase() ?? '';

  if (text && !text.startsWith('/')) {
    const handled = await handleFlowInput(ctx, chatId, user.id, text);
    if (handled) return;
  }

  if (command === '/cancel') {
    ctx.conversations.clear(chatId, user.id);
    ctx.pendingUploads.delete(user.id);
    await ctx.sendMessage(chatId, '❌ Aktive Eingabe abgebrochen.');
    return;
  }

  if (command.startsWith('/')) {
    void ctx.react(chatId, message.message_id, '⚡');
  }

  try {
    switch (command) {
      case '/id':
        await ctx.sendMessage(chatId, `Deine Telegram-ID: <code>${user.id}</code>`);
        return;
      case '/help':
        await ctx.sendMessage(
          chatId,
          [
            '📖 <b>RELAY BEFEHLE</b>',
            '',
            '<b>Regie:</b> /menu, /status, /preview [compare], /go [id], /stop, /pause, /resume, /next, /prev, /queue, /scene [name]',
            '<b>Medien & Audio:</b> /streamers, /playlists, /soundboard, /sound &lt;name&gt;, /music &lt;name&gt;, /soundstop, /media, /discovery [suche]',
            '<b>Aufnahme & YouTube:</b> /recordings, /marker [text], /clip &lt;datei&gt; [start] [ende], /youtube, /title [neu]',
            '<b>System:</b> /schedules, /earnings [periode], /logs, /diagnostics, /backup, /settings, /sessions, /pin, /unpin, /notify, /topics, /cancel',
            '',
            '💡 <i>Videos oder Bilder kannst du direkt in den Chat senden, um sie hochzuladen. Inline-Suche funktioniert mit @Botname.</i>',
          ].join('\n'),
        );
        return;
      case '/status':
        await sendStatus(ctx, chatId);
        return;
      case '/menu':
        await sendMenu(ctx, chatId);
        return;
      case '/streamers':
        await sendStreamers(ctx, chatId);
        return;
      case '/playlists':
        await sendPlaylists(ctx, chatId);
        return;
      case '/logs':
        await sendLogsView(ctx, chatId);
        return;
      case '/diagnostics':
        await sendDiagnostics(ctx, chatId);
        return;
      case '/backup':
        await sendBackupArchive(ctx, chatId);
        return;
      case '/go':
        if (!args[0]) {
          await sendStreamers(ctx, chatId);
          return;
        }
        await runAction(ctx, chatId, (control) => control.start(args[0]!), `Start angefordert: ${args[0]}`);
        return;
      case '/stop':
        await dispatchAction(ctx, chatId, 'stop', user.id);
        return;
      case '/next':
        await dispatchAction(ctx, chatId, 'next', user.id);
        return;
      case '/prev':
        await dispatchAction(ctx, chatId, 'prev', user.id);
        return;
      case '/pause':
        await dispatchAction(ctx, chatId, 'pause', user.id);
        return;
      case '/resume':
        await dispatchAction(ctx, chatId, 'resume', user.id);
        return;
      case '/settings':
        await sendSettings(ctx, chatId);
        return;
      case '/earnings':
        await sendEarnings(ctx, chatId, args[0]);
        return;
      case '/title':
        await handleTitleCommand(ctx, chatId, user.id, text.slice('/title'.length).trim());
        return;
      case '/sessions':
        await sendSessions(ctx, chatId);
        return;
      case '/media':
        await sendMedia(ctx, chatId);
        return;
      case '/youtube':
        await sendYouTube(ctx, chatId);
        return;
      case '/screens':
        await sendScreens(ctx, chatId);
        return;
      case '/overlays':
        await sendOverlays(ctx, chatId);
        return;
      case '/scene':
        await handleSceneCommand(ctx, chatId, text.slice('/scene'.length).trim());
        return;
      case '/preview':
        if (args[0]?.toLowerCase() === 'compare') {
          await sendPreviewCompare(ctx, chatId);
        } else if (args[0]?.toLowerCase() === 'studio') {
          await sendPreview(ctx, chatId, null, 'studio');
        } else {
          await sendPreview(ctx, chatId, null, 'live');
        }
        return;
      case '/queue':
        await sendQueue(ctx, chatId);
        return;
      case '/pin':
        await handlePinCommand(ctx, chatId, topicsTargetForPin(ctx, chatId, message.message_thread_id));
        return;
      case '/unpin':
        await handleUnpinCommand(ctx, chatId);
        return;
      case '/marker':
        await handleMarkerCommand(ctx, chatId, text.slice('/marker'.length).trim());
        return;
      case '/recordings':
        await sendRecordings(ctx, chatId);
        return;
      case '/clip': {
        const filename = args[0];
        if (!filename) {
          await sendRecordings(ctx, chatId);
          return;
        }
        const start = Number(args[1] ?? 0);
        const end = Number(args[2] ?? start + 60);
        await exportQuickClip(
          ctx,
          chatId,
          filename,
          Number.isFinite(start) ? start : 0,
          Number.isFinite(end) ? end : 60,
        );
        return;
      }
      case '/soundboard':
        await sendSoundboard(ctx, chatId);
        return;
      case '/sound':
        await handleSoundCommand(ctx, chatId, text.slice('/sound'.length).trim(), 'sfx');
        return;
      case '/music':
        await handleSoundCommand(ctx, chatId, text.slice('/music'.length).trim(), 'music');
        return;
      case '/soundstop':
        await handleSoundStopCommand(ctx, chatId);
        return;
      case '/discovery':
        await sendDiscovery(ctx, chatId, null, text.slice('/discovery'.length).trim() || undefined);
        return;
      case '/schedules':
      case '/automations':
        await sendSchedulesAndAutomations(ctx, chatId);
        return;
      case '/notify':
        await handleNotifyCommand(ctx, chatId, args);
        return;
      case '/topics':
        await handleTopicsCommand(ctx, chatId, args, message.message_thread_id);
        return;
      case '/start':
        await handleStartCommand(ctx, chatId, user, args, isPrivate);
        return;
      default:
        await ctx.sendMessage(
          chatId,
          'Nutze <b>/menu</b> für die Steuerung, <b>/help</b> für alle Befehle oder öffne das Dashboard für die Telegram-Anmeldung.',
        );
    }
  } catch (err) {
    void ctx.react(chatId, message.message_id, '👎');
    await ctx.sendMessage(chatId, `⚠️ ${escapeHtml(errorName(err))}`);
  }
}
