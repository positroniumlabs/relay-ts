import { makeCallbackButton, makeInlineKeyboard } from '../keyboards.js';
import type { TelegramInlineQuery, TelegramInlineQueryResultArticle } from '../types.js';
import { escapeHtml, renderLiveStatusCard } from '../views.js';
import type { BotHandlerContext } from './context.js';

export async function handleInlineQuery(
  ctx: BotHandlerContext,
  query: TelegramInlineQuery,
): Promise<void> {
  if (!ctx.isAllowed(query.from)) {
    await ctx.api.answerInlineQuery({
      inline_query_id: query.id,
      results: [],
      cache_time: 5,
      is_personal: true,
    });
    return;
  }

  const control = ctx.control;
  const search = query.query.trim().toLowerCase();
  const results: TelegramInlineQueryResultArticle[] = [];

  if (control) {
    const snap = control.status();
    if (!search || 'status live relay'.includes(search)) {
      results.push({
        type: 'article',
        id: 'status-card',
        title: `🛰 RELAY Status (${snap.state.toUpperCase()})`,
        description: snap.active_streamer_name
          ? `Aktiv: ${snap.active_streamer_name}`
          : 'Aktuellen Live-Status senden',
        input_message_content: {
          message_text: renderLiveStatusCard(snap, { dashboardUrl: ctx.options.dashboardUrl }),
          parse_mode: 'HTML',
          link_preview_options: { is_disabled: true },
        },
      });
    }

    for (const streamer of control.streamers()) {
      if (results.length >= 25) break;
      const match =
        !search ||
        streamer.name.toLowerCase().includes(search) ||
        streamer.tiktok.toLowerCase().includes(search) ||
        streamer.id.toLowerCase().includes(search);
      if (!match) continue;
      const ref = ctx.refs.get('streamer', streamer.id);
      const badge = streamer.status.online ? '🟢 Live' : '⚪ Offline';
      results.push({
        type: 'article',
        id: `str-${streamer.id}`,
        title: `${badge} · ${streamer.name}`,
        description: `@${streamer.tiktok} · Streamer starten oder verwalten`,
        input_message_content: {
          message_text: `🎛 <b>${escapeHtml(streamer.name)}</b> (<code>@${escapeHtml(streamer.tiktok)}</code>)`,
          parse_mode: 'HTML',
        },
        reply_markup: makeInlineKeyboard([
          [
            makeCallbackButton('▶️ Jetzt starten', `str:start:${ref}`),
            makeCallbackButton('➕ In Queue', `str:queue:${ref}`),
          ],
        ]),
      });
    }

    for (const scene of control.scenes?.() ?? []) {
      if (results.length >= 35) break;
      if (search && !scene.name.toLowerCase().includes(search)) continue;
      const ref = ctx.refs.get('scene', scene.id);
      results.push({
        type: 'article',
        id: `scn-${scene.id}`,
        title: `🎨 Szene: ${scene.name}`,
        description: scene.active ? 'Aktive Overlay-Szene' : 'Overlay-Szene aktivieren',
        input_message_content: {
          message_text: `🎨 <b>Szene:</b> ${escapeHtml(scene.name)}`,
          parse_mode: 'HTML',
        },
        reply_markup: makeInlineKeyboard([
          [makeCallbackButton('✨ Szene aktivieren', `scn:${ref}`)],
        ]),
      });
    }

    for (const sound of control.soundboardState?.()?.sounds ?? []) {
      if (results.length >= 45) break;
      if (search && !sound.name.toLowerCase().includes(search)) continue;
      const ref = ctx.refs.get('sound', sound.id);
      results.push({
        type: 'article',
        id: `sb-${sound.id}`,
        title: `${sound.kind === 'music' ? '🎵' : '🔔'} Sound: ${sound.name}`,
        description: sound.kind === 'music' ? 'Musikbett abspielen' : 'SFX abspielen',
        input_message_content: {
          message_text: `🔊 <b>Soundboard:</b> ${escapeHtml(sound.name)}`,
          parse_mode: 'HTML',
        },
        reply_markup: makeInlineKeyboard([
          [makeCallbackButton('▶️ Abspielen', `sb:play:${ref}`)],
        ]),
      });
    }
  }

  await ctx.api.answerInlineQuery({
    inline_query_id: query.id,
    results: results.slice(0, 50),
    cache_time: 2,
    is_personal: true,
  });
}
