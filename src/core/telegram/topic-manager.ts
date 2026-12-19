import { buildMainMenuKeyboard, buildBackRow, makeCallbackButton, makeInlineKeyboard } from './keyboards.js';
import type { TelegramCallbackQuery, TelegramInlineKeyboardButton } from './types.js';
import { escapeHtml, renderLiveStatusCard } from './views.js';
import { type BotHandlerContext, errorName } from './handlers/context.js';
import { handlePinCommand } from './handlers/live-views.js';
import {
  TELEGRAM_TOPICS,
  isTelegramTopicKey,
  topicDeepLink,
  topicSpec,
  type TelegramTopicKey,
} from './topics.js';

export interface EnsureTopicsResult {
  supported: boolean;
  created: TelegramTopicKey[];
  topics: Partial<Record<TelegramTopicKey, number>>;
}

/**
 * Ensures all RELAY private-chat topics exist for `chatId` when the bot has
 * Telegram's Threaded Mode enabled (`has_topics_enabled: true`).
 */
export async function ensureUserTopics(
  ctx: BotHandlerContext,
  chatId: number,
  options?: { pinStatus?: boolean; sendWelcome?: boolean },
): Promise<EnsureTopicsResult> {
  if (!ctx.hasTopicsEnabled) {
    return { supported: false, created: [], topics: ctx.stateStore.getTopics(chatId) };
  }

  const current = ctx.stateStore.getTopics(chatId);
  const created: TelegramTopicKey[] = [];

  for (const spec of TELEGRAM_TOPICS) {
    if (current[spec.key]) continue;
    try {
      const topic = await ctx.api.createForumTopic({
        chat_id: chatId,
        name: spec.name,
        icon_color: spec.iconColor,
      });
      if (topic?.message_thread_id) {
        ctx.stateStore.setTopicThreadId(chatId, spec.key, topic.message_thread_id);
        current[spec.key] = topic.message_thread_id;
        created.push(spec.key);
      }
    } catch (error) {
      ctx.logger.warn(
        { chatId, topic: spec.key, err: errorName(error) },
        'Telegram Privatchat-Topic konnte nicht erstellt werden',
      );
      break;
    }
  }

  const statusThreadId = current.status;
  if (
    statusThreadId &&
    (options?.pinStatus || created.includes('status')) &&
    !ctx.stateStore.getPinned()
  ) {
    await handlePinCommand(ctx, chatId, statusThreadId, { silent: true }).catch(() => undefined);
  }

  const controlThreadId = current.control;
  if (controlThreadId && options?.sendWelcome && created.includes('control')) {
    const snap = ctx.control?.status() ?? null;
    await ctx.sendMessage(
      chatId,
      [
        '🎛 <b>RELAY STEUERUNG</b>',
        '',
        'Dieses Topic ist dein Regie-Cockpit.',
        'Nutze <b>/menu</b>, <b>/streamers</b>, <b>/queue</b>, <b>/youtube</b> oder die Buttons unten.',
      ].join('\n'),
      buildMainMenuKeyboard(ctx.options.dashboardUrl, snap),
      { threadId: controlThreadId, disableNotification: true },
    );
  }

  return { supported: true, created, topics: current };
}

/**
 * Provision topics for all allowed users on startup when Threaded Mode is enabled.
 */
export async function ensureAllAllowedUserTopics(ctx: BotHandlerContext): Promise<void> {
  if (!ctx.hasTopicsEnabled) return;
  for (const userId of ctx.allowed) {
    await ensureUserTopics(ctx, userId, { pinStatus: true, sendWelcome: true }).catch(() => undefined);
  }
}

export async function sendTopicsOverview(
  ctx: BotHandlerContext,
  chatId: number,
  query: TelegramCallbackQuery | null = null,
): Promise<void> {
  const topics = ctx.stateStore.getTopics(chatId);
  const lines: string[] = ['🗂 <b>PRIVATCHAT-TOPICS</b>', ''];

  if (!ctx.hasTopicsEnabled) {
    lines.push(
      '⚠️ <b>Threaded Mode ist im Bot noch nicht aktiv.</b>',
      'Aktiviere in <b>@BotFather</b> unter <i>Bot Settings → Threaded Mode</i> die Themen-Ansicht und starte den Bot neu (oder nutze <code>/topics bind &lt;bereich&gt;</code>).',
      '',
    );
  } else {
    lines.push('Threaded Mode ist aktiv. Bereiche im Privatchat:', '');
  }

  for (const spec of TELEGRAM_TOPICS) {
    const threadId = topics[spec.key];
    const link = threadId ? topicDeepLink(ctx.botUsername, threadId) : null;
    const status = threadId
      ? link
        ? `✅ <a href="${escapeHtml(link)}">öffnen</a> (<code>#${threadId}</code>)`
        : `✅ aktiv (<code>#${threadId}</code>)`
      : '⚪ nicht angelegt';
    lines.push(`• <b>${escapeHtml(spec.name)}</b> (<code>${spec.key}</code>) · ${status}`);
    lines.push(`  <i>${escapeHtml(spec.description)}</i>`);
  }

  lines.push(
    '',
    '<i>Tipp: Befehle antworten immer in dem Topic, in dem du schreibst. Automatische Events landen direkt im passenden Bereichs-Topic.</i>',
  );

  const rows: TelegramInlineKeyboardButton[][] = [];
  if (ctx.hasTopicsEnabled) {
    rows.push([
      makeCallbackButton('✨ Topics anlegen / prüfen', 'topics:setup'),
      makeCallbackButton('📌 Status anpinnen', 'topics:pin'),
    ]);
    rows.push([makeCallbackButton('🔄 Topics zurücksetzen', 'topics:reset')]);
  }
  rows.push(buildBackRow());

  await ctx.showView(chatId, query, lines.join('\n'), makeInlineKeyboard(rows));
}

export async function handleTopicsCommand(
  ctx: BotHandlerContext,
  chatId: number,
  args: string[],
  threadId?: number,
): Promise<void> {
  const sub = (args[0] ?? '').toLowerCase();

  if (sub === 'setup') {
    if (!ctx.hasTopicsEnabled) {
      await ctx.sendMessage(
        chatId,
        '⚠️ Threaded Mode ist für diesen Bot nicht aktiviert. Aktiviere in <b>@BotFather → Bot Settings → Threaded Mode</b>.',
      );
      return;
    }
    const res = await ensureUserTopics(ctx, chatId, { pinStatus: true, sendWelcome: true });
    const summary =
      res.created.length > 0
        ? `✅ ${res.created.length} Topic(s) angelegt: ${res.created.map((k) => escapeHtml(topicSpec(k).name)).join(', ')}`
        : '✅ Alle Bereichs-Topics sind bereits eingerichtet.';
    await ctx.sendMessage(chatId, summary);
    await sendTopicsOverview(ctx, chatId);
    return;
  }

  if (sub === 'bind') {
    const keyRaw = (args[1] ?? '').toLowerCase();
    if (!isTelegramTopicKey(keyRaw)) {
      await ctx.sendMessage(
        chatId,
        'Nutze: <code>/topics bind &lt;status|control|alerts|online|youtube|media&gt;</code> direkt im gewünschten Topic.',
      );
      return;
    }
    if (!threadId) {
      await ctx.sendMessage(
        chatId,
        '⚠️ Bitte sende diesen Befehl direkt innerhalb des gewünschten Topics.',
      );
      return;
    }
    ctx.stateStore.setTopicThreadId(chatId, keyRaw, threadId);
    await ctx.sendMessage(
      chatId,
      `✅ Dieses Topic (<code>#${threadId}</code>) ist jetzt mit <b>${escapeHtml(topicSpec(keyRaw).name)}</b> verknüpft.`,
    );
    return;
  }

  if (sub === 'reset') {
    ctx.stateStore.clearTopics(chatId);
    if (ctx.hasTopicsEnabled) {
      const res = await ensureUserTopics(ctx, chatId, { pinStatus: true, sendWelcome: true });
      await ctx.sendMessage(
        chatId,
        `🔄 Topics neu eingerichtet (${res.created.length} erstellt).`,
      );
      await sendTopicsOverview(ctx, chatId);
    } else {
      await ctx.sendMessage(chatId, '🔄 Topic-Zuordnungen gelöscht.');
    }
    return;
  }

  if (sub === 'pin') {
    const targetThread = topicsTargetForPin(ctx, chatId, threadId);
    await handlePinCommand(ctx, chatId, targetThread);
    return;
  }

  await sendTopicsOverview(ctx, chatId);
}

export function topicsTargetForPin(
  ctx: BotHandlerContext,
  chatId: number,
  explicitThreadId?: number,
): number | undefined {
  return explicitThreadId ?? ctx.stateStore.getTopicThreadId(chatId, 'status');
}

export function renderTopicCardHint(
  ctx: BotHandlerContext,
  _chatId: number,
): string | null {
  const snap = ctx.control?.status();
  if (!snap) return null;
  return renderLiveStatusCard(snap, {
    dashboardUrl: ctx.options.dashboardUrl,
    streamerName: snap.active_streamer_name ?? snap.active_streamer_id ?? undefined,
  });
}
