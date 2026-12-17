import {
  buildBackRow,
  buildPaginationRow,
  chunkButtons,
  makeCallbackButton,
  makeCopyTextButton,
  makeInlineKeyboard,
} from '../keyboards.js';
import type {
  TelegramCallbackQuery,
  TelegramDiscoveryItem,
  TelegramInlineKeyboardButton,
  TelegramStreamerSummary,
} from '../types.js';
import { escapeHtml, formatNumber, truncate } from '../views.js';
import { type BotHandlerContext, errorName } from './context.js';

const PAGE_SIZE = 6;

function formatMegabytes(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toLocaleString('de-DE', {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  })} MB`;
}

export function resolveStreamer(
  ctx: BotHandlerContext,
  ref: string | undefined,
): TelegramStreamerSummary | null {
  if (!ref) return null;
  const id = ctx.refs.resolve(ref, 'streamer');
  if (!id) return null;
  return ctx.control?.streamers().find((item) => item.id === id) ?? null;
}

export async function sendStreamers(
  ctx: BotHandlerContext,
  chatId: number,
  query: TelegramCallbackQuery | null = null,
  pageOverride?: number,
): Promise<void> {
  const control = ctx.control;
  if (!control) {
    await ctx.sendMessage(chatId, '⚠️ Steuerung ist nicht verfügbar.');
    return;
  }
  const streamers = control.streamers();
  const lines = ['🎛 <b>STREAMER</b>', ''];
  if (streamers.length === 0) {
    lines.push('Noch keine Streamer angelegt.');
  } else {
    const active = streamers.find((item) => item.status.active);
    lines.push(
      `Aktiv: <b>${active ? escapeHtml(active.name) : '–'}</b>`,
      `Gesamt: ${streamers.length} · aktiviert ${streamers.filter((item) => item.enabled).length}`,
    );
  }

  const totalPages = Math.max(1, Math.ceil(streamers.length / PAGE_SIZE));
  const page = Math.min(
    totalPages - 1,
    pageOverride !== undefined
      ? ctx.setPage(chatId, 'streamers', pageOverride)
      : ctx.getPage(chatId, 'streamers'),
  );
  const start = page * PAGE_SIZE;

  const rows: TelegramInlineKeyboardButton[][] = [];
  for (const item of streamers.slice(start, start + PAGE_SIZE)) {
    const ref = ctx.refs.get('streamer', item.id);
    const online =
      item.status.online === true ? '🟢' : item.status.online === false ? '⚫' : '⚪';
    const pref = item.preferred ? '★ ' : '';
    rows.push([
      makeCallbackButton(`${online} ${pref}${truncate(item.name, 22)}`, `str:edit:${ref}`),
      makeCallbackButton(item.status.active ? '⏹' : '▶️', item.status.active ? 'cmd:stop' : `str:start:${ref}`),
      makeCallbackButton(item.enabled ? '✅' : '⛔', `str:toggle:${ref}`),
    ]);
  }
  const pager = buildPaginationRow('str:page', page, totalPages);
  if (pager.length > 0) rows.push(pager);
  rows.push([makeCallbackButton('➕ Streamer anlegen', 'str:new')]);
  rows.push(buildBackRow());
  await ctx.showView(chatId, query, lines.join('\n'), makeInlineKeyboard(rows));
}

export async function sendStreamerDetail(
  ctx: BotHandlerContext,
  chatId: number,
  ref: string,
  query: TelegramCallbackQuery | null = null,
): Promise<void> {
  const streamer = resolveStreamer(ctx, ref);
  if (!streamer) {
    await ctx.showView(
      chatId,
      query,
      '⚠️ Streamer nicht gefunden.',
      makeInlineKeyboard([buildBackRow('◀️ Streamer', 'nav:streamers')]),
    );
    return;
  }
  const streamRef = ctx.refs.get('streamer', streamer.id);
  const online =
    streamer.status.online === true
      ? 'online'
      : streamer.status.online === false
        ? 'offline'
        : 'unbekannt';
  const lines = [
    `🎛 <b>${escapeHtml(streamer.name)}</b>`,
    '',
    `ID: <code>${escapeHtml(streamer.id)}</code>`,
    `HANDLE: <code>@${escapeHtml(streamer.tiktok.replace(/^@+/, ''))}</code>`,
    `QUALITÄT: ${escapeHtml(streamer.quality ?? 'best')}`,
    `STATUS: ${online}${streamer.status.active ? ' · aktiv' : ''}`,
    `AKTIVIERT: ${streamer.enabled ? 'ja' : 'nein'}`,
    ...(streamer.priority !== undefined ? [`PRIORITÄT: ${streamer.priority}`] : []),
    ...(streamer.tiktok_account ? [`KONTO: <code>${escapeHtml(streamer.tiktok_account)}</code>`] : []),
    `KEY: ${streamer.youtube_key_set ? 'gesetzt' : 'fehlt'}`,
  ];
  await ctx.showView(
    chatId,
    query,
    lines.join('\n'),
    makeInlineKeyboard([
      [
        makeCallbackButton('✏️ Name', `str:rename:${streamRef}`),
        makeCallbackButton('✏️ Handle', `str:rehandle:${streamRef}`),
        makeCopyTextButton('📋 Handle', `@${streamer.tiktok.replace(/^@+/, '')}`),
      ],
      [
        makeCallbackButton(`🎚 ${streamer.quality ?? 'best'}`, `str:q:${streamRef}`),
        makeCallbackButton(
          streamer.enabled ? '⛔ Deaktivieren' : '✅ Aktivieren',
          `str:toggle:${streamRef}`,
        ),
      ],
      [
        makeCallbackButton(
          streamer.status.active ? '⏹ Stoppen' : '▶️ Starten',
          streamer.status.active ? 'cmd:stop' : `str:start:${streamRef}`,
        ),
        makeCallbackButton('➕ In Queue', `str:queue:${streamRef}`),
        makeCallbackButton('🗑 Löschen', `str:del:${streamRef}`),
      ],
      buildBackRow('◀️ Streamer', 'nav:streamers'),
    ]),
  );
}

export async function sendPlaylists(
  ctx: BotHandlerContext,
  chatId: number,
  query: TelegramCallbackQuery | null = null,
  pageOverride?: number,
): Promise<void> {
  const playlists = ctx.control?.playlists() ?? [];
  const lines = ['🎬 <b>PLAYLISTS</b>', ''];
  if (playlists.length === 0) lines.push('Noch keine Playlists angelegt.');

  const totalPages = Math.max(1, Math.ceil(playlists.length / PAGE_SIZE));
  const page = Math.min(
    totalPages - 1,
    pageOverride !== undefined
      ? ctx.setPage(chatId, 'playlists', pageOverride)
      : ctx.getPage(chatId, 'playlists'),
  );
  const start = page * PAGE_SIZE;

  const rows: TelegramInlineKeyboardButton[][] = [];
  for (const playlist of playlists.slice(start, start + PAGE_SIZE)) {
    const ref = ctx.refs.get('playlist', playlist.id);
    rows.push([
      makeCallbackButton(
        `${playlist.active ? '▶️' : '▫️'} ${truncate(playlist.name, 24)} (${playlist.channels.length})`,
        `pl:view:${ref}`,
      ),
      makeCallbackButton('▶️', `pl:play:${ref}`),
      makeCallbackButton('🗑', `pl:del:${ref}`),
    ]);
  }
  const pager = buildPaginationRow('pl:page', page, totalPages);
  if (pager.length > 0) rows.push(pager);
  rows.push([makeCallbackButton('➕ Playlist anlegen', 'pl:new')]);
  rows.push(buildBackRow());
  await ctx.showView(chatId, query, lines.join('\n'), makeInlineKeyboard(rows));
}

export async function sendPlaylistDetail(
  ctx: BotHandlerContext,
  chatId: number,
  ref: string,
  query: TelegramCallbackQuery | null = null,
): Promise<void> {
  const id = ctx.refs.resolve(ref, 'playlist');
  const playlist = ctx.control?.playlists().find((item) => item.id === id);
  if (!playlist) {
    await ctx.showView(
      chatId,
      query,
      '⚠️ Playlist nicht gefunden.',
      makeInlineKeyboard([buildBackRow('◀️ Playlists', 'nav:playlists')]),
    );
    return;
  }
  const playlistRef = ctx.refs.get('playlist', playlist.id);
  const lines = [
    `🎬 <b>${escapeHtml(playlist.name)}</b>`,
    '',
    `ID: <code>${escapeHtml(playlist.id)}</code>`,
    `KANÄLE: ${playlist.channels.length}`,
    `AUTO-ADVANCE: ${playlist.auto_advance ? 'an' : 'aus'} · WRAP: ${playlist.wrap ? 'an' : 'aus'}`,
    playlist.active && playlist.index !== null
      ? `AKTIV: Kanal ${playlist.index + 1}/${playlist.channels.length}`
      : 'AKTIV: nein',
  ];
  if (playlist.channels.length > 0) {
    lines.push('', 'Kanäle:');
    playlist.channels.slice(0, 12).forEach((channel, index) => {
      lines.push(`${index + 1}. ${escapeHtml(channel)}`);
    });
  }
  const rows: TelegramInlineKeyboardButton[][] = [
    [
      makeCallbackButton('▶️ Starten', `pl:play:${playlistRef}`),
      makeCallbackButton('🗑 Löschen', `pl:del:${playlistRef}`),
    ],
    [
      makeCallbackButton('➕ Kanal', `pl:chan:${playlistRef}`),
      makeCallbackButton('➕ Video', `pl:file:${playlistRef}`),
    ],
    [
      makeCallbackButton(
        `Auto ${playlist.auto_advance ? '✅' : '⛔'}`,
        `pl:toggle:auto:${playlistRef}`,
      ),
      makeCallbackButton(
        `Wrap ${playlist.wrap ? '✅' : '⛔'}`,
        `pl:toggle:wrap:${playlistRef}`,
      ),
    ],
  ];
  for (const [index, channel] of playlist.channels.slice(0, 6).entries()) {
    rows.push([
      makeCallbackButton(`❌ ${truncate(channel, 28)}`, `pl:rmchan:${playlistRef}:${index}`),
    ]);
  }
  rows.push(buildBackRow('◀️ Playlists', 'nav:playlists'));
  await ctx.showView(chatId, query, lines.join('\n'), makeInlineKeyboard(rows));
}

export async function sendSoundboard(
  ctx: BotHandlerContext,
  chatId: number,
  query: TelegramCallbackQuery | null = null,
  pageOverride?: number,
): Promise<void> {
  const control = ctx.control;
  const state = control?.soundboardState?.();
  if (!state) {
    await ctx.showView(
      chatId,
      query,
      [
        '🔊 <b>SOUNDBOARD</b>',
        '',
        'Nutze <code>/sound &lt;name&gt;</code>, <code>/music &lt;name&gt;</code> oder <code>/soundstop</code>.',
      ].join('\n'),
      makeInlineKeyboard([buildBackRow()]),
    );
    return;
  }

  const totalPages = Math.max(1, Math.ceil(state.sounds.length / 8));
  const page = Math.min(
    totalPages - 1,
    pageOverride !== undefined
      ? ctx.setPage(chatId, 'soundboard', pageOverride)
      : ctx.getPage(chatId, 'soundboard'),
  );
  const start = page * 8;
  const visible = state.sounds.slice(start, start + 8);
  const playingMusic = state.playingMusicId
    ? state.sounds.find((s) => s.id === state.playingMusicId)?.name ?? state.playingMusicId
    : null;

  const lines = [
    `🔊 <b>SOUNDBOARD</b> · ${state.enabled ? 'aktiv' : 'deaktiviert'}`,
    playingMusic
      ? `🎵 Musikbett: <b>${escapeHtml(playingMusic)}</b>${state.musicPaused ? ' (pausiert)' : ''}`
      : '🎵 Musikbett: –',
  ];
  if (state.gains) {
    lines.push(
      `🎚 Pegel: Master ${state.gains.masterDb} dB · SFX ${state.gains.sfxDb} dB · Musik ${state.gains.musicDb} dB`,
    );
  }
  if (state.sounds.length === 0) {
    lines.push('', 'Noch keine Sounds hinterlegt.');
  }

  const padButtons = visible.map((sound) => {
    const ref = ctx.refs.get('sound', sound.id);
    const icon = sound.kind === 'music' ? '🎵' : '🔔';
    return makeCallbackButton(`${icon} ${truncate(sound.name, 16)}`, `sb:play:${ref}`);
  });
  const rows: TelegramInlineKeyboardButton[][] = chunkButtons(padButtons, 2);

  const pager = buildPaginationRow('sb:page', page, totalPages);
  if (pager.length > 0) rows.push(pager);

  rows.push([
    makeCallbackButton(state.musicPaused ? '▶️ Musik weiter' : '⏸ Musik pause', 'sb:pause'),
    makeCallbackButton('⏭ Nächster Track', 'sb:next'),
    makeCallbackButton('🔇 Alles stopp', 'sb:stop'),
  ]);
  rows.push(buildBackRow());

  await ctx.showView(chatId, query, lines.join('\n'), makeInlineKeyboard(rows));
}

export async function handleSoundCommand(
  ctx: BotHandlerContext,
  chatId: number,
  queryText: string,
  target: 'sfx' | 'music',
): Promise<void> {
  const control = ctx.control;
  if (!control?.soundboardPlay) {
    await ctx.sendMessage(chatId, '⚠️ Soundboard ist nicht verfügbar.');
    return;
  }
  if (!queryText) {
    await sendSoundboard(ctx, chatId);
    return;
  }
  try {
    const played = await control.soundboardPlay(queryText, target);
    await ctx.sendMessage(chatId, `🔊 Spiele <b>${escapeHtml(played.name)}</b>.`);
  } catch (error) {
    await ctx.sendMessage(
      chatId,
      `⚠️ ${escapeHtml(error instanceof Error ? error.message : String(error))}`,
    );
  }
}

export async function handleSoundStopCommand(
  ctx: BotHandlerContext,
  chatId: number,
): Promise<void> {
  const control = ctx.control;
  if (!control?.soundboardStop) {
    await ctx.sendMessage(chatId, '⚠️ Soundboard ist nicht verfügbar.');
    return;
  }
  await control.soundboardStop('all');
  await ctx.sendMessage(chatId, '🔇 Soundboard gestoppt.');
}

export async function sendDiscovery(
  ctx: BotHandlerContext,
  chatId: number,
  query: TelegramCallbackQuery | null = null,
  searchQuery?: string,
): Promise<void> {
  const control = ctx.control;
  if (!control?.discoveryTrending) {
    await ctx.showView(
      chatId,
      query,
      '🧭 <b>DISCOVERY</b>\n\nDiscovery-Dienst ist nicht verfügbar.',
      makeInlineKeyboard([buildBackRow()]),
    );
    return;
  }

  await ctx.sendChatAction(chatId, 'typing');
  let items: TelegramDiscoveryItem[];
  try {
    items = searchQuery && control.discoverySearch
      ? await control.discoverySearch(searchQuery)
      : await control.discoveryTrending();
  } catch (err) {
    await ctx.showView(
      chatId,
      query,
      `🧭 <b>DISCOVERY</b>\n\n⚠️ ${escapeHtml(errorName(err))}`,
      makeInlineKeyboard([buildBackRow()]),
    );
    return;
  }

  const lines = [
    searchQuery
      ? `🧭 <b>DISCOVERY SUCHE:</b> "${escapeHtml(searchQuery)}"`
      : '🧭 <b>DISCOVERY · TRENDING LIVE</b>',
    '',
  ];
  const rows: TelegramInlineKeyboardButton[][] = [];
  if (items.length === 0) {
    lines.push('Keine passenden Live-Kanäle gefunden.');
  } else {
    for (const item of items.slice(0, 6)) {
      const handle = item.handle.replace(/^@+/, '');
      const viewers = item.viewers != null ? ` · 👁 ${formatNumber(item.viewers)}` : '';
      const title = item.title ? ` — ${escapeHtml(truncate(item.title, 40))}` : '';
      lines.push(`• <b>@${escapeHtml(handle)}</b>${viewers}${title}`);
      const ref = ctx.refs.get('disc', handle);
      rows.push([
        makeCallbackButton(`▶️ @${truncate(handle, 16)}`, `disc:go:${ref}`),
        makeCallbackButton('➕ Queue', `disc:queue:${ref}`),
      ]);
    }
  }
  rows.push([
    makeCallbackButton('🔄 Neu laden', 'nav:discovery'),
    makeCallbackButton('🔎 Suchen', 'disc:search'),
  ]);
  rows.push(buildBackRow());
  await ctx.showView(chatId, query, lines.join('\n'), makeInlineKeyboard(rows));
}

export async function sendMedia(
  ctx: BotHandlerContext,
  chatId: number,
  query: TelegramCallbackQuery | null = null,
  pageOverride?: number,
): Promise<void> {
  const files = ctx.control?.media?.() ?? [];
  if (files.length === 0) {
    await ctx.showView(
      chatId,
      query,
      [
        '🎬 <b>LOKALE VIDEOS</b>',
        '',
        'Keine lokalen Videos in <code>data/media</code>.',
        '💡 Sende einfach ein MP4/WebM-Video direkt in diesen Chat zum Hochladen.',
      ].join('\n'),
      makeInlineKeyboard([buildBackRow()]),
    );
    return;
  }

  const totalPages = Math.max(1, Math.ceil(files.length / PAGE_SIZE));
  const page = Math.min(
    totalPages - 1,
    pageOverride !== undefined
      ? ctx.setPage(chatId, 'media', pageOverride)
      : ctx.getPage(chatId, 'media'),
  );
  const start = page * PAGE_SIZE;
  const visible = files.slice(start, start + PAGE_SIZE);

  const lines = [
    `🎬 <b>LOKALE VIDEOS</b> (${files.length})`,
    '<i>Tipp: Video direkt im Chat senden, um es in data/media hochzuladen.</i>',
    '',
  ];
  for (const file of visible) {
    lines.push(`• <code>${escapeHtml(file.filename)}</code> · ${formatMegabytes(file.size)}`);
  }

  const rows: TelegramInlineKeyboardButton[][] = visible.map((file) => {
    const ref = ctx.refs.get('media', file.filename);
    return [
      ...(ctx.control?.queuePlayNow ? [makeCallbackButton('▶️', `media:play:${ref}`)] : []),
      ...(ctx.control?.queueAdd ? [makeCallbackButton('➕', `media:queue:${ref}`)] : []),
      makeCallbackButton(`🗑 ${truncate(file.filename, 24)}`, `media:del:${ref}`),
    ];
  });
  const pager = buildPaginationRow('media:page', page, totalPages);
  if (pager.length > 0) rows.push(pager);
  rows.push(buildBackRow());
  await ctx.showView(chatId, query, lines.join('\n'), makeInlineKeyboard(rows));
}
