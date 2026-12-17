import { createHash } from 'node:crypto';
import type { StatusSnapshot } from '../../events.js';
import { isMessageNotModifiedError } from '../api.js';
import {
  buildBackRow,
  buildMainMenuKeyboard,
  buildPaginationRow,
  buildPinnedStatusKeyboard,
  makeCallbackButton,
  makeInlineKeyboard,
  makeWebAppButton,
} from '../keyboards.js';
import type { TelegramCallbackQuery, TelegramControl, TelegramInlineKeyboardButton } from '../types.js';
import {
  escapeHtml,
  formatBitrate,
  formatDuration,
  formatUptime,
  renderLiveStatusCard,
  truncate,
} from '../views.js';
import { type BotHandlerContext, errorName } from './context.js';

const QUEUE_PAGE_SIZE = 6;

export async function sendMenu(
  ctx: BotHandlerContext,
  chatId: number,
  query: TelegramCallbackQuery | null = null,
): Promise<void> {
  const snap = ctx.control?.status() ?? null;
  await ctx.showView(
    chatId,
    query,
    [
      '🎛 <b>RELAY STEUERUNG</b>',
      snap
        ? `Status: <b>${escapeHtml(snap.state.toUpperCase())}</b>${
            snap.active_streamer_name ? ` · ${escapeHtml(snap.active_streamer_name)}` : ''
          }`
        : 'Alles direkt aus Telegram. Destruktive Aktionen fragen nach.',
    ].join('\n'),
    buildMainMenuKeyboard(ctx.options.dashboardUrl, snap),
  );
}

export async function sendStatus(
  ctx: BotHandlerContext,
  chatId: number,
  query: TelegramCallbackQuery | null = null,
): Promise<void> {
  const control = ctx.control;
  if (!control) {
    await ctx.sendMessage(chatId, '⚠️ Steuerung ist nicht verfügbar.');
    return;
  }
  const status = control.status();
  const labels: Record<string, string> = {
    idle: 'BEREIT',
    starting: 'STARTET',
    live: 'LIVE',
    reconnecting: 'VERBINDE',
    paused: 'PAUSE',
    stopping: 'STOPPT',
    error: 'FEHLER',
  };
  const header = [
    '🛰 <b>RELAY STATUS</b>',
    `STATE: <b>${labels[status.state] ?? status.state.toUpperCase()}</b> · UPTIME: ${formatUptime(status.uptime_seconds)}`,
    '',
  ].join('\n');
  const card = renderLiveStatusCard(status, {
    dashboardUrl: ctx.options.dashboardUrl,
    streamerName: status.active_streamer_name ?? status.active_streamer_id ?? undefined,
  });

  const isPaused = status.state === 'paused' || status.manual_screen === 'pause';
  const rows: TelegramInlineKeyboardButton[][] = [
    [
      makeCallbackButton('🔄 Aktualisieren', 'cmd:status'),
      makeCallbackButton('📸 Vorschau', 'nav:preview'),
    ],
    ...(status.state !== 'idle'
      ? [
          [
            makeCallbackButton(isPaused ? '▶️ Weiter' : '⏸ Pause', 'cmd:pause'),
            makeCallbackButton('⏭ Nächster', 'cmd:next'),
            makeCallbackButton('⏹ Stopp', 'cmd:stop'),
          ],
        ]
      : []),
    [
      makeCallbackButton('📌 Anpinnen', 'pin:create'),
      makeCallbackButton('🎛 Menü', 'nav:main'),
    ],
  ];

  await ctx.showView(chatId, query, `${header}${card}`, makeInlineKeyboard(rows));
}

export async function runAction(
  ctx: BotHandlerContext,
  chatId: number,
  action: (control: TelegramControl) => Promise<unknown>,
  success: string,
): Promise<void> {
  const control = ctx.control;
  if (!control) {
    await ctx.sendMessage(chatId, '⚠️ Steuerung ist nicht verfügbar.');
    return;
  }
  try {
    await action(control);
    await ctx.sendMessage(chatId, `✅ ${escapeHtml(success)}`);
    await sendStatus(ctx, chatId);
  } catch (error) {
    await ctx.sendMessage(chatId, `⚠️ ${escapeHtml(errorName(error))}`);
  }
}

export async function sendPreview(
  ctx: BotHandlerContext,
  chatId: number,
  query: TelegramCallbackQuery | null = null,
  mode: 'live' | 'studio' = 'live',
): Promise<void> {
  await ctx.sendChatAction(chatId, 'upload_photo');
  const control = ctx.control;
  let frame: Buffer | null = null;
  try {
    frame =
      mode === 'studio' && control?.studioPreviewFrame
        ? (await control.studioPreviewFrame()) ?? null
        : (await control?.previewFrame?.()) ?? null;
  } catch (err) {
    ctx.logger.warn({ err: errorName(err) }, 'Telegram previewFrame fehlgeschlagen');
  }

  const base = ctx.options.dashboardUrl?.replace(/\/+$/, '');
  const status = control?.status();
  const streamer = status?.active_streamer_name ?? status?.active_streamer_id ?? 'Keiner';
  const bitrate = formatBitrate(status?.sink?.bitrate_kbps ?? status?.source?.bitrate_kbps);
  const viewers =
    status?.chat?.viewers != null ? ` · 👁 ${status.chat.viewers}` : '';
  const caption = [
    mode === 'studio' ? '🎨 <b>RELAY Studio-Vorschau</b>' : '📸 <b>RELAY Live-Vorschau</b>',
    `👤 <b>${escapeHtml(streamer)}</b> · ${bitrate}${viewers} · ⏱ <code>${formatDuration(status?.uptime_seconds ?? 0)}</code>`,
  ].join('\n');

  const isPaused = status?.state === 'paused' || status?.manual_screen === 'pause';
  const rows: TelegramInlineKeyboardButton[][] = [
    [
      makeCallbackButton('🔄 Neu laden', `act:preview:${mode}`),
      ...(control?.studioPreviewFrame
        ? [
            makeCallbackButton(
              mode === 'studio' ? '📡 Live-Frame' : '🎨 Studio-Canvas',
              `act:preview:${mode === 'studio' ? 'live' : 'studio'}`,
            ),
          ]
        : []),
    ],
    ...(status && status.state !== 'idle'
      ? [
          [
            makeCallbackButton(isPaused ? '▶️ Weiter' : '⏸ Pause', 'cmd:pause'),
            makeCallbackButton('⏭ Nächster', 'cmd:next'),
            makeCallbackButton('⏹ Stopp', 'cmd:stop'),
          ],
        ]
      : []),
    [
      ...(base ? [makeWebAppButton('🚀 Cockpit öffnen', base)] : []),
      ...buildBackRow(),
    ],
  ];
  const keyboard = makeInlineKeyboard(rows);

  if (frame && Buffer.isBuffer(frame)) {
    const canEditPhotoInPlace = Boolean(query?.message?.photo?.length);
    if (canEditPhotoInPlace && query?.message) {
      try {
        await ctx.api.editMessageMedia({
          chat_id: chatId,
          message_id: query.message.message_id,
          media: {
            type: 'photo',
            media: frame,
            filename: 'preview.png',
            caption,
            parse_mode: 'HTML',
          },
          reply_markup: keyboard,
        });
        return;
      } catch (err) {
        if (isMessageNotModifiedError(err)) return;
        ctx.logger.warn({ err: errorName(err) }, 'editMessageMedia fehlgeschlagen, sende neues Foto');
      }
    }

    if (query?.message && !query.message.photo?.length) {
      try {
        await ctx.api.deleteMessage({
          chat_id: query.message.chat.id,
          message_id: query.message.message_id,
        });
      } catch {
        /* best-effort cleanup */
      }
    }

    try {
      await ctx.sendPhoto({
        chat_id: chatId,
        photo: frame,
        filename: 'preview.png',
        caption,
        parse_mode: 'HTML',
        reply_markup: keyboard,
      });
    } catch (err) {
      ctx.logger.warn({ err: errorName(err) }, 'Telegram sendPhoto fehlgeschlagen');
    }
    return;
  }

  await ctx.showView(
    chatId,
    query,
    [
      caption,
      '',
      '<i>Kein Live-Frame verfügbar (Stream idle oder Quelle getrennt).</i>',
    ].join('\n'),
    keyboard,
  );
}

export async function sendPreviewCompare(
  ctx: BotHandlerContext,
  chatId: number,
): Promise<void> {
  const control = ctx.control;
  if (!control?.previewFrame || !control?.studioPreviewFrame) {
    await sendPreview(ctx, chatId, null, 'live');
    return;
  }
  await ctx.sendChatAction(chatId, 'upload_photo');
  const [liveFrame, studioFrame] = await Promise.all([
    Promise.resolve(control.previewFrame()).catch(() => null),
    Promise.resolve(control.studioPreviewFrame!()).catch(() => null),
  ]);
  const media: Array<{
    type: 'photo';
    media: Buffer;
    filename: string;
    caption: string;
    parse_mode: 'HTML';
  }> = [];
  if (liveFrame) {
    media.push({
      type: 'photo',
      media: liveFrame,
      filename: 'live.png',
      caption: '📡 <b>Live-Stream-Ausgabe</b>',
      parse_mode: 'HTML',
    });
  }
  if (studioFrame) {
    media.push({
      type: 'photo',
      media: studioFrame,
      filename: 'studio.png',
      caption: '🎨 <b>Overlay-Studio-Canvas</b>',
      parse_mode: 'HTML',
    });
  }
  if (media.length === 0) {
    await ctx.sendMessage(chatId, '⚠️ Keine Vorschau-Frames verfügbar.');
    return;
  }
  try {
    await ctx.sendMediaGroup({ chat_id: chatId, media });
  } catch (err) {
    ctx.logger.warn({ err: errorName(err) }, 'sendMediaGroup fehlgeschlagen');
  }
}

export async function sendQueue(
  ctx: BotHandlerContext,
  chatId: number,
  query: TelegramCallbackQuery | null = null,
  pageOverride?: number,
): Promise<void> {
  const control = ctx.control;
  const queue = control?.queue?.();
  const base = ctx.options.dashboardUrl?.replace(/\/+$/, '');

  if (!queue || queue.entries.length === 0) {
    const emptyRows: TelegramInlineKeyboardButton[][] = [
      [
        makeCallbackButton('➕ Streamer einreihen', 'queue:add_str'),
        makeCallbackButton('➕ Video einreihen', 'queue:add_file'),
      ],
      ...(base ? [[makeWebAppButton('🚀 Im Cockpit füllen', base)]] : []),
      buildBackRow(),
    ];
    await ctx.showView(
      chatId,
      query,
      '🎬 <b>REGIE-QUEUE</b>\n\nDie Queue ist aktuell leer.',
      makeInlineKeyboard(emptyRows),
    );
    return;
  }

  const totalPages = Math.max(1, Math.ceil(queue.entries.length / QUEUE_PAGE_SIZE));
  const page = Math.min(
    totalPages - 1,
    pageOverride !== undefined ? ctx.setPage(chatId, 'queue', pageOverride) : ctx.getPage(chatId, 'queue'),
  );
  const startIdx = page * QUEUE_PAGE_SIZE;
  const slice = queue.entries.slice(startIdx, startIdx + QUEUE_PAGE_SIZE);

  const lines: string[] = [
    `🎬 <b>REGIE-QUEUE</b> · ${queue.entries.length} Einträge`,
    queue.playing ? '▶️ <i>Wiedergabe aktiv</i>' : '⏸ <i>Pausiert</i>',
    '',
  ];

  const keyboardRows: TelegramInlineKeyboardButton[][] = [];

  if (queue.playing) {
    keyboardRows.push([
      makeCallbackButton('⏮ -30s', 'queue:seek:-30'),
      makeCallbackButton('⏭ +30s', 'queue:seek:30'),
      makeCallbackButton('⏮ Zurück', 'queue:prev'),
      makeCallbackButton('⏭ Nächster', 'queue:next'),
    ]);
  }

  slice.forEach((entry, offset) => {
    const idx = startIdx + offset;
    const isCurrent = queue.index === idx;
    const marker = isCurrent ? '▶️ ' : `${idx + 1}. `;
    const dur = entry.duration_seconds ? ` (${formatDuration(entry.duration_seconds)})` : '';
    lines.push(`${marker}<b>${escapeHtml(entry.label || entry.channel)}</b>${dur}`);

    const ref = ctx.refs.get('queue', entry.id);
    keyboardRows.push([
      makeCallbackButton(
        `${isCurrent ? '⏹' : '▶️'} ${truncate(entry.label || entry.channel, 20)}`,
        `queue:${isCurrent ? 'stop' : 'play'}:${idx}`,
      ),
      makeCallbackButton('🗑', `queue:rm:${ref}`),
    ]);
  });

  const pager = buildPaginationRow('queue:page', page, totalPages);
  if (pager.length > 0) keyboardRows.push(pager);

  keyboardRows.push([
    makeCallbackButton(queue.playing ? '⏸ Hold' : '▶️ Play', 'queue:hold'),
    makeCallbackButton('➕ Kanal/Video', 'queue:add_str'),
    makeCallbackButton('🗑 Leeren', 'queue:clear'),
  ]);
  keyboardRows.push(buildBackRow());

  await ctx.showView(chatId, query, lines.join('\n'), makeInlineKeyboard(keyboardRows));
}

export async function sendScreens(
  ctx: BotHandlerContext,
  chatId: number,
  query: TelegramCallbackQuery | null = null,
): Promise<void> {
  const control = ctx.control;
  if (!control?.showScreen || !control.hideScreen) {
    await ctx.sendMessage(chatId, '⚠️ Screens sind nicht verfügbar.');
    return;
  }
  const current = control.status().manual_screen;
  await ctx.showView(
    chatId,
    query,
    [
      '🖥 <b>SCREENS</b>',
      '',
      `AKTIV: <b>${current ? escapeHtml(current) : 'keiner'}</b>`,
      'Pause und Startbildschirm können jederzeit überlagern und unbegrenzt halten.',
    ].join('\n'),
    makeInlineKeyboard([
      [
        makeCallbackButton('⏸ Pause an', 'screen:pause:on'),
        makeCallbackButton('▶️ Pause aus', 'screen:pause:off'),
      ],
      [
        makeCallbackButton('🚀 Start an', 'screen:startup:on'),
        makeCallbackButton('⏹ Start aus', 'screen:startup:off'),
      ],
      buildBackRow(),
    ]),
  );
}

export async function sendOverlays(
  ctx: BotHandlerContext,
  chatId: number,
  query: TelegramCallbackQuery | null = null,
): Promise<void> {
  const settings = ctx.control?.settings?.();
  if (!settings) {
    await ctx.sendMessage(chatId, '⚠️ Overlays sind nicht verfügbar.');
    return;
  }
  const mark = (enabled: boolean): string => (enabled ? '✅' : '⛔');
  const base = ctx.options.dashboardUrl?.replace(/\/+$/, '');
  const rows: TelegramInlineKeyboardButton[][] = [
    [
      makeCallbackButton(`${mark(settings.overlay_chat)} Chat`, 'ovl:chat'),
      makeCallbackButton(`${mark(settings.overlay_clock)} Uhr`, 'ovl:clock'),
      makeCallbackButton(`${mark(settings.overlay_text)} Text`, 'ovl:text'),
    ],
    [makeCallbackButton('🎨 Szenen öffnen', 'nav:scene')],
  ];
  if (base) {
    rows.push([makeWebAppButton('🖌 Overlay-Studio öffnen', `${base}/#/overlays`)]);
  }
  rows.push(buildBackRow());

  await ctx.showView(
    chatId,
    query,
    [
      '🎚 <b>OVERLAYS</b>',
      '',
      'Änderungen werden live auf das Overlay angewendet.',
      'Positionen, Animationen und Ebenen Pro bearbeitest du im Overlay-Studio.',
    ].join('\n'),
    makeInlineKeyboard(rows),
  );
}

export async function handleSceneCommand(
  ctx: BotHandlerContext,
  chatId: number,
  arg: string,
  query: TelegramCallbackQuery | null = null,
): Promise<void> {
  const control = ctx.control;
  if (!control?.scenes || !control.activateScene) {
    await ctx.sendMessage(chatId, '⚠️ Szenen sind nicht verfügbar.');
    return;
  }
  const items = control.scenes();
  const trimmed = arg.trim();
  if (trimmed) {
    const match =
      items.find((item) => item.id.toLowerCase() === trimmed.toLowerCase()) ??
      items.find((item) => item.name.toLowerCase() === trimmed.toLowerCase()) ??
      items.find((item) => item.name.toLowerCase().includes(trimmed.toLowerCase()));
    if (!match) {
      await ctx.sendMessage(
        chatId,
        `⚠️ Keine passende Szene für „${escapeHtml(trimmed)}“ gefunden.`,
      );
      return;
    }
    await control.activateScene(match.id);
    await ctx.sendMessage(chatId, `🎬 Szene <b>${escapeHtml(match.name)}</b> aktiviert.`);
    return;
  }
  if (items.length === 0) {
    await ctx.showView(
      chatId,
      query,
      '🎬 <b>SZENEN</b>\n\nNoch keine Szenen gespeichert. Lege Profile im Overlay-Studio an.',
      makeInlineKeyboard([buildBackRow()]),
    );
    return;
  }
  const rows: TelegramInlineKeyboardButton[][] = [];
  for (let i = 0; i < items.length; i += 2) {
    rows.push(
      items.slice(i, i + 2).map((item) => {
        const ref = ctx.refs.get('scene', item.id);
        return makeCallbackButton(
          `${item.active ? '✅ ' : ''}${truncate(item.name, 22)}`,
          `scn:${ref}`,
        );
      }),
    );
  }
  rows.push(buildBackRow());
  await ctx.showView(
    chatId,
    query,
    [
      '🎬 <b>OVERLAY-SZENEN</b>',
      '',
      'Tippe auf eine Szene zum Aktivieren (inkl. Video-Layout):',
    ].join('\n'),
    makeInlineKeyboard(rows),
  );
}

export async function handlePinCommand(
  ctx: BotHandlerContext,
  chatId: number,
  threadId?: number,
  options?: { silent?: boolean },
): Promise<void> {
  const snap = ctx.control?.status();
  if (!snap) {
    if (!options?.silent) {
      await ctx.sendMessage(chatId, '⚠️ Kein Status verfügbar.');
    }
    return;
  }
  const resolvedThread = threadId ?? ctx.currentThreadId(chatId) ?? ctx.stateStore.getTopicThreadId(chatId, 'status');
  const text = renderLiveStatusCard(snap, {
    dashboardUrl: ctx.options.dashboardUrl,
    streamerName: snap.active_streamer_name ?? snap.active_streamer_id ?? undefined,
  });
  const keyboard = buildPinnedStatusKeyboard(snap, ctx.options.dashboardUrl);
  try {
    const res = await ctx.sendMessage(chatId, text, keyboard, {
      threadId: resolvedThread,
      disableNotification: options?.silent,
    });
    if (res?.message_id) {
      ctx.stateStore.setPinned({
        chatId,
        messageId: res.message_id,
        ...(resolvedThread ? { threadId: resolvedThread } : {}),
      });
      await ctx.api
        .pinChatMessage({
          chat_id: chatId,
          message_id: res.message_id,
          disable_notification: true,
        })
        .catch(() => undefined);
      if (!options?.silent) {
        await ctx.sendMessage(chatId, '📌 Live-Dashboard angepinnt (aktualisiert automatisch).', undefined, {
          threadId: resolvedThread,
        });
      }
    }
  } catch (err) {
    ctx.logger.warn({ err: errorName(err) }, 'Telegram pinChatMessage fehlgeschlagen');
  }
}

export async function handleUnpinCommand(
  ctx: BotHandlerContext,
  chatId: number,
): Promise<void> {
  const pinned = ctx.stateStore.getPinned();
  if (!pinned) {
    await ctx.sendMessage(chatId, '📌 Aktuell ist kein Live-Dashboard angepinnt.');
    return;
  }
  try {
    await ctx.api.unpinChatMessage({
      chat_id: pinned.chatId,
      message_id: pinned.messageId,
    });
    ctx.stateStore.setPinned(null);
    await ctx.sendMessage(chatId, '✅ Live-Dashboard gelöst.');
  } catch {
    ctx.stateStore.setPinned(null);
  }
}

export function hashPinnedPayload(snap: StatusSnapshot, text: string): string {
  return createHash('sha1')
    .update(`${snap.state}|${snap.manual_screen ?? ''}|${text}`)
    .digest('hex');
}
