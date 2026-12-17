import { readFile } from 'node:fs/promises';
import {
  buildBackRow,
  buildPaginationRow,
  chunkButtons,
  makeCallbackButton,
  makeCopyTextButton,
  makeInlineKeyboard,
  makeWebAppButton,
} from '../keyboards.js';
import {
  isNotifyCategory,
  NOTIFY_CATEGORIES,
  type NotifyPreset,
  type TelegramNotifySettings,
} from '../notify-store.js';
import type {
  TelegramCallbackQuery,
  TelegramInlineKeyboardButton,
  TelegramYouTubeBroadcast,
} from '../types.js';
import {
  escapeHtml,
  formatBytes,
  formatExpandableQuote,
  formatNumber,
  formatTimestamp,
  truncate,
} from '../views.js';
import { type BotHandlerContext, errorName } from './context.js';

export async function sendEarnings(
  ctx: BotHandlerContext,
  chatId: number,
  period?: string,
  query: TelegramCallbackQuery | null = null,
): Promise<void> {
  const control = ctx.control;
  if (!control?.earnings) {
    await ctx.sendMessage(chatId, '⚠️ Einnahmen sind nicht verfügbar.');
    return;
  }
  const periods = ['today', '24h', '7d', '30d', 'all'] as const;
  if (period && (periods as readonly string[]).includes(period)) {
    try {
      await control.setEarningsPeriod?.(period as (typeof periods)[number]);
    } catch (error) {
      await ctx.sendMessage(chatId, `⚠️ ${escapeHtml(errorName(error))}`);
      return;
    }
  }
  const earnings = control.earnings();
  const active = period && (periods as readonly string[]).includes(period) ? period : null;
  const buttons = periods.map((value) =>
    makeCallbackButton(`${active === value ? '• ' : ''}${value}`, `earn:${value}`),
  );
  if (!earnings) {
    await ctx.showView(
      chatId,
      query,
      '💰 <b>EINNAHMEN</b>\n\nNicht konfiguriert. Quelle im Dashboard unter Einstellungen hinterlegen.',
      makeInlineKeyboard([buttons, buildBackRow()]),
    );
    return;
  }
  await ctx.showView(
    chatId,
    query,
    [
      `💰 <b>EINNAHMEN · ${escapeHtml(earnings.period_label.toUpperCase())}</b>`,
      '',
      `NETTO: <b>${formatNumber(earnings.net, 2)} ${earnings.currency === 'USD' ? '$' : '€'}</b>`,
      `COINS: ${formatNumber(earnings.coins)}`,
      `ZUSCHAUER: ${formatNumber(earnings.viewers)}`,
      `GIFTS: ${formatNumber(earnings.gifts)}`,
      `STAND: ${formatTimestamp(earnings.updated_at)}`,
    ].join('\n'),
    makeInlineKeyboard([buttons, buildBackRow()]),
  );
}

export async function sendSettings(
  ctx: BotHandlerContext,
  chatId: number,
  query: TelegramCallbackQuery | null = null,
): Promise<void> {
  const settings = ctx.control?.settings?.();
  if (!settings) {
    await ctx.sendMessage(chatId, '⚠️ Einstellungen sind nicht verfügbar.');
    return;
  }
  const yes = (value: boolean): string => (value ? 'an' : 'aus');
  await ctx.showView(
    chatId,
    query,
    [
      '⚙️ <b>EINSTELLUNGEN</b>',
      '',
      `DELAY: ${settings.delay_seconds} s`,
      `PAUSE: ${yes(settings.pause_enabled)} · max ${settings.pause_max_minutes} min · Grace ${settings.pause_grace_seconds} s`,
      `STARTUP: ${yes(settings.startup_enabled)} · ${settings.startup_seconds} s`,
      `AUTO-RECONNECT: ${yes(settings.auto_reconnect)}`,
      `AUTO-REFRESH: ${settings.auto_refresh_minutes} min`,
      `EARNINGS: ${escapeHtml(settings.earnings_period)} · ${escapeHtml(settings.earnings_view)}`,
      `YOUTUBE-AUTO: ${yes(settings.youtube_auto_transition)}`,
      '',
      `Overlays: Chat ${yes(settings.overlay_chat)} · Uhr ${yes(settings.overlay_clock)} · Text ${yes(settings.overlay_text)}`,
    ].join('\n'),
    makeInlineKeyboard([
      [
        makeCallbackButton(`Delay ${settings.delay_seconds}s`, 'set:edit:delay'),
        makeCallbackButton(`Pause ${settings.pause_max_minutes}m`, 'set:edit:pause'),
        makeCallbackButton(`Start ${settings.startup_seconds}s`, 'set:edit:startup'),
      ],
      [
        makeCallbackButton(`${settings.auto_reconnect ? '✅' : '⛔'} Auto-Reconnect`, 'set:toggle:auto_reconnect'),
        makeCallbackButton(`${settings.pause_enabled ? '✅' : '⛔'} Pause-Screen`, 'set:toggle:pause_enabled'),
        makeCallbackButton(`${settings.startup_enabled ? '✅' : '⛔'} Start-Screen`, 'set:toggle:startup_enabled'),
      ],
      [
        makeCallbackButton(`${settings.youtube_auto_transition ? '✅' : '⛔'} YouTube-Auto`, 'set:toggle:youtube_auto'),
        makeCallbackButton(`Refresh ${settings.auto_refresh_minutes}m`, 'set:edit:refresh'),
      ],
      buildBackRow(),
    ]),
  );
}

export async function sendSessions(
  ctx: BotHandlerContext,
  chatId: number,
  query: TelegramCallbackQuery | null = null,
): Promise<void> {
  const sessions = ctx.control?.sessions?.() ?? [];
  if (sessions.length === 0) {
    await ctx.showView(
      chatId,
      query,
      '🔐 Keine aktiven Dashboard-Sessions.',
      makeInlineKeyboard([buildBackRow()]),
    );
    return;
  }
  const lines = ['🔐 <b>DASHBOARD-SESSIONS</b>', ''];
  sessions.slice(0, 10).forEach((session, index) => {
    lines.push(
      `${index + 1}. ${escapeHtml(session.user)} · ${escapeHtml(session.provider)} · ${formatTimestamp(session.last_seen_at)}`,
    );
  });
  const rows: TelegramInlineKeyboardButton[][] = sessions.slice(0, 6).map((session) => {
    const ref = ctx.nextSessionRef(session.id);
    return [makeCallbackButton(`Trennen: ${truncate(session.user, 28)}`, `revoke:${ref}`)];
  });
  rows.push([makeCallbackButton('Alle anderen trennen', 'revokeall')]);
  rows.push(buildBackRow());
  await ctx.showView(chatId, query, lines.join('\n'), makeInlineKeyboard(rows));
}

export async function sendYouTube(
  ctx: BotHandlerContext,
  chatId: number,
  query: TelegramCallbackQuery | null = null,
): Promise<void> {
  const control = ctx.control;
  if (!control?.youtubeStatus) {
    await ctx.sendMessage(chatId, '⚠️ YouTube-Verwaltung ist nicht verfügbar.');
    return;
  }
  const status = control.youtubeStatus();
  const base = ctx.options.dashboardUrl?.replace(/\/+$/, '');
  if (!status.connected) {
    await ctx.showView(
      chatId,
      query,
      [
        '📺 <b>YOUTUBE</b>',
        '',
        'Kein Konto verbunden.',
        base
          ? `Verbinden: ${escapeHtml(base)}/#/youtube`
          : 'Konto im Dashboard unter YouTube verbinden.',
      ].join('\n'),
      makeInlineKeyboard([
        ...(base ? [[makeWebAppButton('🔗 Im Cockpit verbinden', `${base}/#/youtube`)]] : []),
        buildBackRow(),
      ]),
    );
    return;
  }
  const broadcasts = (await control.youtubeBroadcasts?.()) ?? [];
  if (broadcasts.length === 0) {
    await ctx.showView(
      chatId,
      query,
      `📺 <b>YOUTUBE</b>\n\nKanal: ${escapeHtml(status.channel_title || '–')}\nKeine Broadcasts gefunden.`,
      makeInlineKeyboard([
        [makeCallbackButton('➕ Broadcast anlegen', 'yt:new')],
        buildBackRow(),
      ]),
    );
    return;
  }
  const labels: Record<string, string> = {
    live: 'LIVE',
    ready: 'BEREIT',
    testing: 'TEST',
    created: 'GEPLANT',
    complete: 'BEENDET',
    revoked: 'WIDERRUFEN',
  };
  const rows: TelegramInlineKeyboardButton[][] = [];
  for (const item of broadcasts.slice(0, 6)) {
    const ref = ctx.refs.get('broadcast', item.id);
    rows.push([
      makeCallbackButton(
        `${labels[item.status] ?? item.status} · ${truncate(item.title, 26)}`,
        'noop',
      ),
    ]);
    const actions: TelegramInlineKeyboardButton[] = [];
    if (['created', 'ready', 'testing'].includes(item.status)) {
      actions.push(makeCallbackButton('▶️ Live', `ytlive:${item.id}`));
    }
    if (['live', 'testing'].includes(item.status)) {
      actions.push(makeCallbackButton('⏹ Ende', `ytend:${item.id}`));
    }
    if (item.privacy !== 'public' && item.status !== 'complete') {
      actions.push(makeCallbackButton('🌐 Öffentlich', `ytpub:${item.id}`));
    }
    actions.push(makeCallbackButton('🔗 Ingest', `yt:assign:${ref}`));
    rows.push(actions);
  }
  rows.push([makeCallbackButton('➕ Broadcast anlegen', 'yt:new')]);
  rows.push(buildBackRow());
  await ctx.showView(
    chatId,
    query,
    [
      '📺 <b>YOUTUBE</b>',
      `Kanal: ${escapeHtml(status.channel_title || '–')}`,
      '',
      'Aktionen werden vor dem Ausführen bestätigt. Titel ändern mit <code>/title &lt;Text&gt;</code>.',
    ].join('\n'),
    makeInlineKeyboard(rows),
  );
}

export async function handleTitleCommand(
  ctx: BotHandlerContext,
  chatId: number,
  userId: number,
  newTitle: string,
): Promise<void> {
  const control = ctx.control;
  if (!control) {
    await ctx.sendMessage(chatId, '⚠️ Steuerung ist nicht verfügbar.');
    return;
  }
  const ytStatus = control.youtubeStatus?.();
  const template = control.titleTemplate?.() ?? '';
  if (!ytStatus?.connected) {
    const lines = ['🏷 <b>STREAM-TITEL</b>', '', 'YouTube ist nicht verbunden.'];
    if (template) lines.push(`VORLAGE: <code>${escapeHtml(template)}</code>`);
    await ctx.sendMessage(chatId, lines.join('\n'));
    return;
  }

  let broadcasts: TelegramYouTubeBroadcast[] = [];
  try {
    broadcasts = (await control.youtubeBroadcasts?.()) ?? [];
  } catch (error) {
    await ctx.sendMessage(
      chatId,
      `⚠️ Broadcasts konnten nicht geladen werden: ${escapeHtml(errorName(error))}`,
    );
    return;
  }

  const priority = ['live', 'testing', 'ready', 'created'];
  const target =
    priority
      .map((state) => broadcasts.find((item) => item.status === state))
      .find((item): item is TelegramYouTubeBroadcast => Boolean(item)) ?? null;

  if (!newTitle) {
    const lines = ['🏷 <b>STREAM-TITEL</b>', ''];
    if (target) {
      lines.push(`AKTUELL: <b>${escapeHtml(target.title)}</b>`);
      lines.push(`STATUS: ${escapeHtml(target.status.toUpperCase())}`);
    } else {
      lines.push('Kein aktiver oder geplanter Broadcast gefunden.');
    }
    if (template) lines.push(`VORLAGE: <code>${escapeHtml(template)}</code>`);
    lines.push('', 'Ändern mit: <code>/title Neuer Stream-Titel</code>');
    await ctx.sendMessage(
      chatId,
      lines.join('\n'),
      target ? makeInlineKeyboard([[makeCopyTextButton('📋 Titel kopieren', target.title)]]) : undefined,
    );
    return;
  }

  if (newTitle.length > 100) {
    await ctx.sendMessage(chatId, '⚠️ Titel darf maximal 100 Zeichen lang sein.');
    return;
  }
  if (!target) {
    await ctx.sendMessage(chatId, '⚠️ Kein aktiver oder geplanter Broadcast gefunden.');
    return;
  }
  if (!control.youtubeUpdateTitle) {
    await ctx.sendMessage(chatId, '⚠️ Titel-Änderung ist nicht verfügbar.');
    return;
  }

  await ctx.confirmAction(
    chatId,
    userId,
    `Broadcast-Titel von „${truncate(target.title, 40)}“ ändern in „${newTitle}“?`,
    { type: 'youtube-title', id: target.id, title: newTitle },
  );
}

export async function sendLogsView(
  ctx: BotHandlerContext,
  chatId: number,
  query: TelegramCallbackQuery | null = null,
  patch: { level?: string; q?: string; page?: number } = {},
): Promise<void> {
  const control = ctx.control;
  if (!control) {
    await ctx.sendMessage(chatId, '⚠️ Logs sind nicht verfügbar.');
    return;
  }
  const current = ctx.logFilters.get(chatId) ?? { page: 0 };
  const next = {
    level: patch.level !== undefined ? patch.level : current.level,
    q: patch.q !== undefined ? patch.q : current.q,
    page: patch.page !== undefined ? Math.max(0, patch.page) : current.page,
  };
  ctx.logFilters.set(chatId, next);
  const pageSize = 12;
  const limit = pageSize * (next.page + 1);
  const filter = {
    limit,
    level:
      next.level && next.level !== 'all'
        ? (next.level as 'debug' | 'info' | 'warn' | 'error')
        : undefined,
    q: next.q,
  };
  const entries = control.queryLogs?.(filter) ?? control.logs(limit);
  const visible = entries.slice(-pageSize);
  const body = visible
    .map((entry) => `${entry.time.slice(11, 19)} ${entry.level.toUpperCase()} ${entry.msg}`)
    .join('\n');
  const quoteBody = body.slice(-3400) || 'Keine Einträge';
  const lines = [
    '📜 <b>LOGS</b>',
    `FILTER: ${next.level ?? 'alle'}${next.q ? ` · "${escapeHtml(next.q)}"` : ''} · SEITE ${next.page + 1}`,
    '',
    formatExpandableQuote(quoteBody),
  ];
  const levelButton = (value: string, label: string): TelegramInlineKeyboardButton =>
    makeCallbackButton(`${(next.level ?? 'all') === value ? '• ' : ''}${label}`, `log:lvl:${value}:0`);

  await ctx.showView(
    chatId,
    query,
    lines.join('\n'),
    makeInlineKeyboard([
      [
        levelButton('all', 'Alle'),
        levelButton('info', 'Info'),
        levelButton('warn', 'Warn'),
        levelButton('error', 'Error'),
      ],
      [
        makeCallbackButton('🔎 Suche', 'log:search'),
        makeCallbackButton('◀️ Neuer', `log:page:${Math.max(0, next.page - 1)}`),
        makeCallbackButton('Älter ▶️', `log:page:${next.page + 1}`),
      ],
      [
        makeCallbackButton('📥 Als Datei senden', 'log:export'),
        makeCallbackButton('🩺 Diagnose', 'menu:diagnostics'),
      ],
      buildBackRow(),
    ]),
  );
}

export async function exportLogsDocument(
  ctx: BotHandlerContext,
  chatId: number,
): Promise<void> {
  const control = ctx.control;
  if (!control) return;
  await ctx.sendChatAction(chatId, 'upload_document');
  const current = ctx.logFilters.get(chatId);
  const filter = {
    limit: 500,
    level:
      current?.level && current.level !== 'all'
        ? (current.level as 'debug' | 'info' | 'warn' | 'error')
        : undefined,
    q: current?.q,
  };
  let filename = `relay-logs-${new Date().toISOString().slice(0, 10)}.log`;
  let content: string;
  if (control.exportLogsText) {
    const res = control.exportLogsText(filter);
    filename = res.filename;
    content = res.content;
  } else {
    const entries = control.queryLogs?.(filter) ?? control.logs(200);
    content = entries.map((e) => `${e.time} [${e.level.toUpperCase()}] ${e.msg}`).join('\n');
  }
  await ctx.api.sendDocument({
    chat_id: chatId,
    document: Buffer.from(content || 'Keine Log-Einträge', 'utf8'),
    filename,
    caption: '📜 <b>RELAY Log-Export</b>',
    parse_mode: 'HTML',
  });
}

export async function sendDiagnostics(
  ctx: BotHandlerContext,
  chatId: number,
  query: TelegramCallbackQuery | null = null,
): Promise<void> {
  const control = ctx.control;
  if (!control?.diagnostics) {
    await sendLogsView(ctx, chatId, query);
    return;
  }
  await ctx.sendChatAction(chatId, 'typing');
  try {
    const diag = await control.diagnostics();
    const summaryJson = JSON.stringify(diag, null, 2).slice(0, 3200);
    const lines = [
      '🩺 <b>SYSTEM-DIAGNOSE</b>',
      '',
      formatExpandableQuote(summaryJson),
    ];
    const rows: TelegramInlineKeyboardButton[][] = [
      [
        makeCallbackButton('🔄 Aktualisieren', 'diag:refresh'),
        makeCallbackButton('📜 Logs öffnen', 'nav:logs'),
      ],
      [
        ...(control.createBackup ? [makeCallbackButton('💾 Backup senden', 'diag:backup')] : []),
        ...(control.restartSink ? [makeCallbackButton('🔁 Sink neustarten', 'act:sink:restart')] : []),
      ],
      buildBackRow(),
    ];
    await ctx.showView(chatId, query, lines.join('\n'), makeInlineKeyboard(rows));
  } catch (err) {
    await ctx.showView(
      chatId,
      query,
      `🩺 <b>DIAGNOSE</b>\n\n⚠️ ${escapeHtml(errorName(err))}`,
      makeInlineKeyboard([buildBackRow()]),
    );
  }
}

export async function sendBackupArchive(
  ctx: BotHandlerContext,
  chatId: number,
): Promise<void> {
  const control = ctx.control;
  if (!control?.createBackup) {
    await ctx.sendMessage(chatId, '⚠️ Backup-Export ist nicht verfügbar.');
    return;
  }
  await ctx.sendChatAction(chatId, 'upload_document');
  try {
    const archive = await control.createBackup();
    const buffer = await readFile(archive.archivePath);
    await ctx.api.sendDocument({
      chat_id: chatId,
      document: buffer,
      filename: archive.filename,
      caption: `💾 <b>RELAY Backup</b> · ${formatBytes(archive.size)}`,
      parse_mode: 'HTML',
    });
  } catch (err) {
    await ctx.sendMessage(chatId, `⚠️ Backup fehlgeschlagen: ${escapeHtml(errorName(err))}`);
  }
}

export async function sendRecordings(
  ctx: BotHandlerContext,
  chatId: number,
  query: TelegramCallbackQuery | null = null,
  pageOverride?: number,
): Promise<void> {
  const control = ctx.control;
  if (!control?.recordings) {
    await ctx.showView(
      chatId,
      query,
      '⏺ <b>AUFNAHMEN & CLIPS</b>\n\nNutze <code>/marker [Text]</code> während einer Aufnahme.',
      makeInlineKeyboard([buildBackRow()]),
    );
    return;
  }
  const files = await control.recordings();
  if (files.length === 0) {
    await ctx.showView(
      chatId,
      query,
      '⏺ <b>AUFNAHMEN</b>\n\nKeine Aufzeichnungen vorhanden.',
      makeInlineKeyboard([buildBackRow()]),
    );
    return;
  }

  const pageSize = 5;
  const totalPages = Math.max(1, Math.ceil(files.length / pageSize));
  const page = Math.min(
    totalPages - 1,
    pageOverride !== undefined
      ? ctx.setPage(chatId, 'recordings', pageOverride)
      : ctx.getPage(chatId, 'recordings'),
  );
  const visible = files.slice(page * pageSize, page * pageSize + pageSize);

  const lines = [`⏺ <b>AUFNAHMEN</b> (${files.length})`, ''];
  const rows: TelegramInlineKeyboardButton[][] = [];
  for (const file of visible) {
    lines.push(
      `• ${file.active ? '🔴 ' : ''}<code>${escapeHtml(file.filename)}</code> · ${formatBytes(file.size)}`,
    );
    const ref = ctx.refs.get('rec', file.filename);
    rows.push([
      makeCallbackButton(`✂️ 60s-Clip: ${truncate(file.filename, 18)}`, `rec:clip:${ref}`),
      makeCopyTextButton('📋 Name', file.filename),
    ]);
  }
  const pager = buildPaginationRow('rec:page', page, totalPages);
  if (pager.length > 0) rows.push(pager);
  rows.push([makeCallbackButton('🔖 Marker setzen', 'rec:marker')]);
  rows.push(buildBackRow());
  await ctx.showView(chatId, query, lines.join('\n'), makeInlineKeyboard(rows));
}

export async function exportQuickClip(
  ctx: BotHandlerContext,
  chatId: number,
  filename: string,
  startSeconds = 0,
  endSeconds = 60,
): Promise<void> {
  const control = ctx.control;
  if (!control?.createClip) {
    await ctx.sendMessage(chatId, '⚠️ Clip-Export ist nicht verfügbar.');
    return;
  }
  await ctx.sendChatAction(chatId, 'upload_video');
  try {
    const clip = await control.createClip(filename, startSeconds, endSeconds, true);
    const buffer = await readFile(clip.path);
    if (buffer.byteLength <= 48 * 1024 * 1024) {
      await ctx.api.sendVideo({
        chat_id: chatId,
        video: buffer,
        filename: clip.filename,
        supports_streaming: true,
        caption: `✂️ <b>Clip</b> · <code>${escapeHtml(clip.filename)}</code> (${formatBytes(clip.size)})`,
        parse_mode: 'HTML',
        reply_markup: makeInlineKeyboard([[makeCopyTextButton('📋 Dateiname', clip.filename)]]),
      });
    } else {
      await ctx.sendMessage(
        chatId,
        `✅ Clip gespeichert in Mediathek: <code>${escapeHtml(clip.filename)}</code> (${formatBytes(clip.size)}, zu groß für Direktversand).`,
      );
    }
  } catch (err) {
    await ctx.sendMessage(chatId, `⚠️ Clip fehlgeschlagen: ${escapeHtml(errorName(err))}`);
  }
}

export async function handleMarkerCommand(
  ctx: BotHandlerContext,
  chatId: number,
  rawLabel: string,
): Promise<void> {
  const label = rawLabel.trim() || 'Highlight';
  if (!ctx.control?.addMarker) {
    await ctx.sendMessage(chatId, '❌ Marker-Funktion nicht verfügbar.');
    return;
  }
  const marker = await ctx.control.addMarker(label);
  if (!marker) {
    await ctx.sendMessage(chatId, 'ℹ️ Aktuell läuft keine Aufzeichnung.');
    return;
  }
  const minutes = Math.floor(marker.offset_seconds / 60);
  const seconds = Math.floor(marker.offset_seconds % 60);
  const mmss = `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  await ctx.sendMessage(
    chatId,
    `🔖 <b>Marker gesetzt</b>\n„${escapeHtml(marker.label)}“ bei <code>${mmss}</code>`,
  );
}

export async function sendSchedulesAndAutomations(
  ctx: BotHandlerContext,
  chatId: number,
  query: TelegramCallbackQuery | null = null,
): Promise<void> {
  const control = ctx.control;
  const schedules = control?.schedules?.() ?? [];
  const automations = control?.automations?.() ?? [];

  const lines = ['🗓 <b>ZEITPLAN & AUTOMATIONEN</b>', ''];
  const rows: TelegramInlineKeyboardButton[][] = [];

  if (schedules.length > 0) {
    lines.push('<b>Zeitpläne:</b>');
    for (const s of schedules.slice(0, 6)) {
      lines.push(`• ${s.enabled ? '✅' : '⛔'} ${escapeHtml(s.name)} (${escapeHtml(s.time)})`);
      const ref = ctx.refs.get('sched', s.id);
      rows.push([
        makeCallbackButton(`${s.enabled ? '✅' : '⛔'} ${truncate(s.name, 18)}`, `sched:toggle:${ref}`),
        makeCallbackButton('▶️ Jetzt', `sched:run:${ref}`),
      ]);
    }
    lines.push('');
  }

  if (automations.length > 0) {
    lines.push('<b>Automationen:</b>');
    for (const a of automations.slice(0, 6)) {
      lines.push(`• ${a.enabled ? '✅' : '⛔'} ${escapeHtml(a.name)}`);
      const ref = ctx.refs.get('auto', a.id);
      rows.push([
        makeCallbackButton(`${a.enabled ? '✅' : '⛔'} ${truncate(a.name, 18)}`, `auto:toggle:${ref}`),
        makeCallbackButton('⚡ Ausführen', `auto:run:${ref}`),
      ]);
    }
  }

  if (schedules.length === 0 && automations.length === 0) {
    lines.push('Noch keine Zeitpläne oder Automationen konfiguriert.');
  }

  rows.push(buildBackRow());
  await ctx.showView(chatId, query, lines.join('\n'), makeInlineKeyboard(rows));
}

export async function handleNotifyCommand(
  ctx: BotHandlerContext,
  chatId: number,
  args: string[],
): Promise<void> {
  const store = ctx.options.notify?.store;
  if (!store) {
    await ctx.sendMessage(chatId, '⚠️ Benachrichtigungen sind nicht konfiguriert.');
    return;
  }
  const verb = (args[0] ?? '').toLowerCase();
  const value = (args[1] ?? '').toLowerCase();
  if (verb === 'on' || verb === 'off') {
    store.update({ enabled: verb === 'on' });
  } else if (verb === 'silent' && (value === 'on' || value === 'off')) {
    store.update({ silent_all: value === 'on' });
  } else if (verb === 'cooldown' && value) {
    const secs = Number(value);
    if (Number.isFinite(secs) && secs >= 0) {
      store.update({ cooldown_seconds: secs });
    }
  } else if (verb === 'preset' && (value === 'default' || value === 'alerts' || value === 'all')) {
    store.applyPreset(value);
  } else if (isNotifyCategory(verb) && (value === 'on' || value === 'off')) {
    store.update({ [verb]: value === 'on' } as Partial<TelegramNotifySettings>);
  }
  await sendNotifyMenu(ctx, chatId);
}

const COOLDOWN_STEPS = [5, 10, 30, 60, 0] as const;

export async function handleNotifyToggle(
  ctx: BotHandlerContext,
  chatId: number,
  category: string,
  value: string | undefined,
  query: TelegramCallbackQuery | null = null,
): Promise<void> {
  const store = ctx.options.notify?.store;
  if (!store) return;
  const enabled = value === 'on';
  if (category === 'enabled') {
    store.update({ enabled });
  } else if (category === 'silent_all') {
    store.update({ silent_all: enabled });
  } else if (category === 'cooldown') {
    const current = store.get().cooldown_seconds;
    const idx = COOLDOWN_STEPS.indexOf(current as (typeof COOLDOWN_STEPS)[number]);
    const next = COOLDOWN_STEPS[(idx + 1) % COOLDOWN_STEPS.length] ?? 10;
    store.update({ cooldown_seconds: next });
  } else if (category === 'preset' && (value === 'default' || value === 'alerts' || value === 'all')) {
    store.applyPreset(value as NotifyPreset);
  } else if (isNotifyCategory(category)) {
    store.update({ [category]: enabled } as Partial<TelegramNotifySettings>);
  }
  await sendNotifyMenu(ctx, chatId, query);
}

export async function sendNotifyMenu(
  ctx: BotHandlerContext,
  chatId: number,
  query: TelegramCallbackQuery | null = null,
): Promise<void> {
  const store = ctx.options.notify?.store;
  if (!store) {
    await ctx.sendMessage(chatId, '⚠️ Benachrichtigungen sind nicht konfiguriert.');
    return;
  }
  const settings = store.get();
  const categoryLines = NOTIFY_CATEGORIES.map(
    (meta) => `${settings[meta.key] ? '✅' : '⛔'} <b>${escapeHtml(meta.label)}</b> — <i>${escapeHtml(meta.description)}</i>`,
  );
  const categoryButtons = chunkButtons(
    NOTIFY_CATEGORIES.map((meta) =>
      makeCallbackButton(
        `${settings[meta.key] ? '✅' : '⛔'} ${meta.shortLabel}`,
        `notify:${meta.key}:${settings[meta.key] ? 'off' : 'on'}`,
      ),
    ),
    3,
  );

  await ctx.showView(
    chatId,
    query,
    [
      '🔔 <b>BENACHRICHTIGUNGEN</b>',
      '',
      `Gesamt: <b>${settings.enabled ? 'AN' : 'AUS'}</b> · Ton: <b>${settings.silent_all ? 'Stumm' : 'Normal'}</b> · Cooldown: <b>${settings.cooldown_seconds}s</b>`,
      '',
      ...categoryLines,
      '',
      'Tippe zum Umschalten oder nutze <code>/notify &lt;kategorie&gt; on|off</code>.',
    ].join('\n'),
    makeInlineKeyboard([
      [
        makeCallbackButton(
          settings.enabled ? '🔕 Alle aus' : '🔔 Alle an',
          `notify:enabled:${settings.enabled ? 'off' : 'on'}`,
        ),
        makeCallbackButton(
          settings.silent_all ? '🔈 Ton: Stumm' : '🔊 Ton: Normal',
          `notify:silent_all:${settings.silent_all ? 'off' : 'on'}`,
        ),
        makeCallbackButton(`⏱ ${settings.cooldown_seconds}s`, 'notify:cooldown:cycle'),
      ],
      ...categoryButtons,
      [
        makeCallbackButton('🎛 Standard', 'notify:preset:default'),
        makeCallbackButton('🚨 Nur Alarme', 'notify:preset:alerts'),
        makeCallbackButton('🔔 Alles an', 'notify:preset:all'),
      ],
      buildBackRow(),
    ]),
  );
}
