import type { StatusSnapshot } from '../events.js';
import type {
  TelegramForceReply,
  TelegramInlineKeyboardButton,
  TelegramInlineKeyboardMarkup,
} from './types.js';

export function makeCallbackButton(
  text: string,
  callback_data: string,
): TelegramInlineKeyboardButton {
  return { text, callback_data };
}

export function makeUrlButton(
  text: string,
  url: string,
): TelegramInlineKeyboardButton {
  return { text, url };
}

export function makeWebAppButton(
  text: string,
  url: string,
): TelegramInlineKeyboardButton {
  return { text, web_app: { url } };
}

export function makeCopyTextButton(
  text: string,
  copyText: string,
): TelegramInlineKeyboardButton {
  return { text, copy_text: { text: copyText } };
}

export function makeInlineQueryButton(
  text: string,
  query = '',
): TelegramInlineKeyboardButton {
  return { text, switch_inline_query_current_chat: query };
}

export function makeInlineKeyboard(
  rows: TelegramInlineKeyboardButton[][],
): TelegramInlineKeyboardMarkup {
  return { inline_keyboard: rows };
}

export function makeForceReply(placeholder: string): TelegramForceReply {
  return {
    force_reply: true,
    input_field_placeholder: placeholder.slice(0, 64),
    selective: true,
  };
}

export function chunkButtons<T>(items: T[], size: number): T[][] {
  const result: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    result.push(items.slice(i, i + size));
  }
  return result;
}

export function buildBackRow(
  label = '◀️ Menü',
  target = 'nav:main',
): TelegramInlineKeyboardButton[] {
  return [makeCallbackButton(label, target)];
}

export function buildPaginationRow(
  prefix: string,
  page: number,
  totalPages: number,
): TelegramInlineKeyboardButton[] {
  if (totalPages <= 1) return [];
  const row: TelegramInlineKeyboardButton[] = [];
  if (page > 0) {
    row.push(makeCallbackButton('◀️ Zurück', `${prefix}:${page - 1}`));
  }
  row.push(makeCallbackButton(`${page + 1}/${totalPages}`, 'noop'));
  if (page + 1 < totalPages) {
    row.push(makeCallbackButton('Weiter ▶️', `${prefix}:${page + 1}`));
  }
  return row;
}

/**
 * Builds the top-level main menu keyboard with quick navigation,
 * including Telegram Web App buttons if a dashboard URL is available.
 */
export function buildMainMenuKeyboard(
  dashboardUrl?: string,
  snap?: StatusSnapshot | null,
): TelegramInlineKeyboardMarkup {
  const isPaused = snap?.state === 'paused' || snap?.manual_screen === 'pause';
  const isActive = Boolean(snap && snap.state !== 'idle');

  const rows: TelegramInlineKeyboardButton[][] = [];

  if (isActive) {
    rows.push([
      makeCallbackButton(isPaused ? '▶️ Weiter' : '⏸ Pause', 'cmd:pause'),
      makeCallbackButton('⏭ Nächster', 'cmd:next'),
      makeCallbackButton('⏹ Stopp', 'cmd:stop'),
    ]);
  }

  rows.push(
    [
      makeCallbackButton('📡 Status', 'menu:status'),
      makeCallbackButton('📸 Vorschau', 'menu:preview'),
    ],
    [
      makeCallbackButton('📺 Sender', 'menu:streamers'),
      makeCallbackButton('📋 Playlists', 'menu:playlists'),
    ],
    [
      makeCallbackButton('🎬 Regie-Queue', 'menu:queue'),
      makeCallbackButton('🎨 Szenen', 'menu:scenes'),
    ],
    [
      makeCallbackButton('🔊 Soundboard', 'menu:soundboard'),
      makeCallbackButton('🧭 Discovery', 'menu:discovery'),
    ],
    [
      makeCallbackButton('🖥 Screens', 'menu:screens'),
      makeCallbackButton('🎚 Overlays', 'menu:overlays'),
    ],
    [
      makeCallbackButton('⏺ Aufnahmen', 'menu:recordings'),
      makeCallbackButton('🗓 Programm', 'menu:schedules'),
    ],
    [
      makeCallbackButton('💰 Einnahmen', 'menu:earnings'),
      makeCallbackButton('📺 YouTube', 'menu:youtube'),
    ],
    [
      makeCallbackButton('🎬 Medien', 'menu:media'),
      makeCallbackButton('🩺 Diagnose & Logs', 'menu:diagnostics'),
    ],
    [
      makeCallbackButton('⚙️ Einstellungen', 'menu:settings'),
      makeCallbackButton('🔔 Alerts', 'menu:notify'),
    ],
    [
      makeCallbackButton('🗂 Topics', 'menu:topics'),
      makeInlineQueryButton('🔎 Schnellsuche (@Bot)', ''),
    ],
  );

  if (dashboardUrl) {
    const clean = dashboardUrl.replace(/\/+$/, '');
    rows.push([
      makeWebAppButton('🚀 Web Cockpit öffnen', clean),
      makeWebAppButton('🎛 Stream-Deck', `${clean}/#/deck`),
    ]);
  }

  return makeInlineKeyboard(rows);
}

/**
 * Builds direct inline controls attached to the pinned live dashboard message.
 */
export function buildPinnedStatusKeyboard(
  snap: StatusSnapshot,
  dashboardUrl?: string,
): TelegramInlineKeyboardMarkup {
  const isPaused = snap.state === 'paused' || snap.manual_screen === 'pause';
  const rows: TelegramInlineKeyboardButton[][] = [
    [
      makeCallbackButton('🔄 Refresh', 'pin:refresh'),
      makeCallbackButton('📸 Vorschau', 'nav:preview'),
    ],
    [
      makeCallbackButton(isPaused ? '▶️ Weiter' : '⏸ Pause', 'cmd:pause'),
      makeCallbackButton('⏭ Nächster', 'cmd:next'),
      makeCallbackButton('⏹ Stopp', 'cmd:stop'),
    ],
  ];
  if (dashboardUrl) {
    const clean = dashboardUrl.replace(/\/+$/, '');
    rows.push([
      makeWebAppButton('🚀 Web Cockpit', clean),
      makeCallbackButton('🎛 Menü', 'nav:main'),
    ]);
  } else {
    rows.push([makeCallbackButton('🎛 Menü', 'nav:main')]);
  }
  return makeInlineKeyboard(rows);
}

/**
 * Builds actionable recovery buttons for stream alerts (e.g. source stalls/offline).
 */
export function buildActionableAlertKeyboard(
  alertType: 'source_offline' | 'source_stall' | 'sink_error' | 'dts_errors',
): TelegramInlineKeyboardMarkup {
  const rows: TelegramInlineKeyboardButton[][] = [];

  if (alertType === 'source_offline' || alertType === 'source_stall') {
    rows.push([
      makeCallbackButton('⏸ Pause halten', 'act:screen:pause'),
      makeCallbackButton('⏭ Nächster Sender', 'act:streamer:next'),
    ]);
    rows.push([
      makeCallbackButton('🔄 Reconnect', 'act:source:reconnect'),
      makeCallbackButton('⏹ Stream stoppen', 'act:stream:stop'),
    ]);
  } else if (alertType === 'sink_error' || alertType === 'dts_errors') {
    rows.push([
      makeCallbackButton('🔄 Sink neustarten', 'act:sink:restart'),
      makeCallbackButton('⏸ Pause schalten', 'act:screen:pause'),
    ]);
    rows.push([
      makeCallbackButton('⏹ Not-Stopp', 'act:stream:stop'),
    ]);
  }

  return makeInlineKeyboard(rows);
}

/**
 * Builds interactive confirmation dialog keyboard.
 */
export function buildConfirmationKeyboard(
  confirmRef: string,
  cancelRef: string,
  confirmLabel = '✅ Ja, ausführen',
  cancelLabel = '❌ Abbrechen',
): TelegramInlineKeyboardMarkup {
  return makeInlineKeyboard([
    [
      makeCallbackButton(confirmLabel, confirmRef),
      makeCallbackButton(cancelLabel, cancelRef),
    ],
  ]);
}

export function buildCancelFlowKeyboard(
  cancelCallback = 'flow:cancel',
): TelegramInlineKeyboardMarkup {
  return makeInlineKeyboard([[makeCallbackButton('❌ Eingabe abbrechen', cancelCallback)]]);
}
