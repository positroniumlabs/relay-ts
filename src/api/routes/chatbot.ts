import { longBetAction } from '../../shared/longbets.js';
import { BetError } from '../../core/chatbot/longbets.js';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { isYouTubeChannelId, MAX_CHATBOT_POINT_ADJUSTMENT } from '../../shared/chatbot-points.js';
import { AppError, ValidationError, toErrorMessage } from '../../utils/errors.js';
import type { ApiContext } from '../context.js';

const StartBodySchema = z
  .object({
    video_id: z.string().trim().min(1).max(64).optional(),
  })
  .optional();

const AdjustUserBodySchema = z
  .object({
    display_name: z.string().trim().min(1).max(128).optional(),
    points: z.number().int().min(0).max(MAX_CHATBOT_POINT_ADJUSTMENT).optional(),
    delta: z.number().int().min(-MAX_CHATBOT_POINT_ADJUSTMENT).max(MAX_CHATBOT_POINT_ADJUSTMENT).optional(),
  })
  .refine((data) => (data.points !== undefined) !== (data.delta !== undefined), {
    message: 'Entweder points oder delta muss gesetzt sein.',
  });

const QuizBodySchema = z.object({
  seconds: z.number().int().min(5).max(300),
  prize: z.number().int().min(0).max(1_000_000),
  fastest_bonus: z.number().int().min(0).max(1_000_000).default(0),
  answer: z.enum(['A', 'B', 'C']),
  question: z.string().trim().min(1).max(100).regex(/^[^|]+$/),
  choices: z.tuple([
    z.string().trim().min(1).max(40).regex(/^[^|]+$/),
    z.string().trim().min(1).max(40).regex(/^[^|]+$/),
    z.string().trim().min(1).max(40).regex(/^[^|]+$/),
  ]),
}).refine(({ question, choices }) => [...question, ...choices.join('')].length <= 135, {
  message: 'Frage und Antworten dürfen zusammen höchstens 135 Zeichen lang sein.',
});

const TestToastBodySchema = z
  .object({
    text: z.string().trim().min(1).max(200).optional(),
  })
  .optional();

const SilvesterProstBodySchema = z
  .object({
    title: z.string().trim().min(1).max(60).optional(),
    seconds: z.number().int().min(15).max(300).optional(),
    bonus: z.number().int().min(1).max(100_000).optional(),
  })
  .optional();

const SilvesterTippStartBodySchema = z.object({
  metric: z.enum(['viewers', 'gifts']).default('viewers'),
  mode: z.enum(['duration', 'midnight']).default('duration'),
  seconds: z.number().int().min(30).max(3600).optional(),
  prize: z.number().int().min(1).max(1_000_000).optional(),
});

const SilvesterTippStopBodySchema = z
  .object({
    resolve: z.boolean().default(true),
  })
  .optional();

const LeaderboardQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  q: z.string().max(100).default(''),
});

const LogsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

const NightbotCallbackQuerySchema = z.object({
  code: z.string().max(2048).optional(),
  state: z.string().max(512).optional(),
  error: z.string().max(120).optional(),
});

const NightbotManualTokenBodySchema = z.object({
  access_token: z.string().trim().min(1).max(2048),
});

const NightbotTestBodySchema = z
  .object({
    text: z.string().trim().min(1).max(400).optional(),
  })
  .optional();

function requireChatbot(ctx: ApiContext) {
  if (!ctx.chatbot) {
    throw new AppError('chatbot_unavailable', 'Chatbot-Dienst ist nicht verfügbar.', 503);
  }
  return ctx.chatbot;
}

export async function registerChatbotRoutes(app: FastifyInstance, ctx: ApiContext): Promise<void> {
  app.get('/api/chatbot/status', async () => {
    const chatbot = requireChatbot(ctx);
    return {
      ...chatbot.status(),
      settings: ctx.settingsService.sanitized().chatbot,
    };
  });

  app.post('/api/chatbot/start', async (request) => {
    const chatbot = requireChatbot(ctx);
    const parsed = StartBodySchema.safeParse(request.body);
    if (!parsed.success) {
      throw new ValidationError('Ungültige Start-Parameter.');
    }
    try {
      return await chatbot.start(parsed.data?.video_id);
    } catch (error) {
      throw new AppError('chatbot_start_failed', toErrorMessage(error), 400);
    }
  });

  app.post('/api/chatbot/stop', async () => {
    const chatbot = requireChatbot(ctx);
    await chatbot.stop();
    return chatbot.status();
  });

  app.put('/api/chatbot/settings', async (request) => {
    const chatbot = requireChatbot(ctx);
    if (!request.body || typeof request.body !== 'object' || Array.isArray(request.body)) {
      throw new ValidationError('Ungültige Chatbot-Einstellungen.');
    }
    const { next, previous } = ctx.settingsService.update({ chatbot: request.body });
    await ctx.supervisor.applySettings(next, previous);
    if (Object.keys(request.body).length === 1 && 'regie_chat' in request.body) {
      await chatbot.applyRegieSettings();
    } else {
      await chatbot.applySettings();
    }
    return {
      settings: ctx.settingsService.sanitized().chatbot,
      status: chatbot.status(),
    };
  });

  app.get('/api/chatbot/leaderboard', async (request) => {
    const chatbot = requireChatbot(ctx);
    const parsed = LeaderboardQuerySchema.safeParse(request.query);
    if (!parsed.success) {
      throw new ValidationError('Ungültige Leaderboard-Abfrage.');
    }
    return {
      items: chatbot.leaderboard(parsed.data.limit, parsed.data.q),
      currency_name: ctx.settingsService.get().chatbot.currency_name,
    };
  });

  app.patch('/api/chatbot/users/:channelId', async (request) => {
    const chatbot = requireChatbot(ctx);
    const { channelId } = request.params as { channelId: string };
    if (!channelId || channelId.length > 128) {
      throw new ValidationError('Ungültige Channel-ID.');
    }
    const parsed = AdjustUserBodySchema.safeParse(request.body);
    if (!parsed.success) {
      throw new ValidationError(parsed.error.issues[0]?.message ?? 'Ungültige Punkte-Angabe.');
    }
    const existing = chatbot.store.get(channelId);
    if (!existing && !isYouTubeChannelId(channelId)) {
      throw new ValidationError('Für neue Zuschauer ist eine YouTube-Kanal-ID (UC…) erforderlich.');
    }
    const displayName = parsed.data.display_name ?? existing?.display_name ?? channelId;
    const updated =
      parsed.data.points !== undefined
        ? chatbot.setUserPoints(channelId, displayName, parsed.data.points)
        : chatbot.adjustUserPoints(channelId, displayName, parsed.data.delta ?? 0);
    return { user: updated };
  });

  app.get('/api/chatbot/users/:channelId/history', async (request) => {
    const chatbot = requireChatbot(ctx);
    const { channelId } = request.params as { channelId: string };
    return { items: chatbot.store.pointHistory(channelId) };
  });

  app.post('/api/chatbot/wishes/:id', async (request) => {
    const chatbot = requireChatbot(ctx);
    const { id } = request.params as { id: string };
    const body = z.object({ decision: z.enum(['accept', 'reject']) }).safeParse(request.body);
    if (!body.success) throw new ValidationError('Bitte Wunsch annehmen oder ablehnen.');
    if (!chatbot.store.resolveWish(id, body.data.decision)) {
      throw new AppError('wish_not_found', 'Dieser Wunsch ist nicht mehr offen.', 404);
    }
    await chatbot.store.flush();
    return { wishes: chatbot.store.pendingWishes() };
  });

  app.post('/api/chatbot/longbets', async (request) => {
    const chatbot = requireChatbot(ctx);
    const parsed = longBetAction.safeParse(request.body);
    if (!parsed.success) throw new ValidationError('Ungültige Wettaktion oder Einsatzgrenzen.');
    try {
      const message = await chatbot.manageLongBet(parsed.data);
      return { message };
    } catch (error) {
      if (error instanceof BetError) throw new ValidationError(error.message);
      throw error;
    }
  });

  app.post('/api/chatbot/poll', async () => {
    const chatbot = requireChatbot(ctx);
    const { enabled, reader_state } = chatbot.status();
    if (!enabled || reader_state !== 'connected') {
      throw new AppError('chatbot_not_connected', 'Der Chatbot ist noch nicht mit dem Livechat verbunden.', 409);
    }
    if (!chatbot.minigames.startPoll()) {
      throw new AppError('poll_unavailable', 'Abstimmungen sind deaktiviert oder es läuft bereits eine Abstimmung.', 409);
    }
    return { started: true };
  });

  app.post('/api/chatbot/silvester/prost', async (request) => {
    const chatbot = requireChatbot(ctx);
    const parsed = SilvesterProstBodySchema.safeParse(request.body);
    if (!parsed.success) {
      throw new ValidationError('Ungültige Parameter für die Prost-Runde.');
    }
    const { enabled, reader_state } = chatbot.status();
    if (!enabled || reader_state !== 'connected') {
      throw new AppError('chatbot_not_connected', 'Der Chatbot ist noch nicht mit dem Livechat verbunden.', 409);
    }
    if (!chatbot.silvester.startProst(parsed.data)) {
      throw new AppError('silvester_prost_unavailable', 'Silvester-Prost ist deaktiviert oder es läuft bereits eine Runde.', 409);
    }
    return { started: true, silvester: chatbot.silvester.status() };
  });

  app.post('/api/chatbot/silvester/tipp/start', async (request) => {
    const chatbot = requireChatbot(ctx);
    const parsed = SilvesterTippStartBodySchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      throw new ValidationError('Ungültige Parameter für das Silvester-Tippspiel.');
    }
    const { enabled, reader_state } = chatbot.status();
    if (!enabled || reader_state !== 'connected') {
      throw new AppError('chatbot_not_connected', 'Der Chatbot ist noch nicht mit dem Livechat verbunden.', 409);
    }
    if (!chatbot.silvester.startTipp(parsed.data)) {
      throw new AppError(
        'silvester_tipp_unavailable',
        'Live-Raum-Tipp ist deaktiviert, es läuft bereits eine Runde oder Mitternacht liegt außerhalb des 24h-Fensters.',
        409,
      );
    }
    return { started: true, silvester: chatbot.silvester.status() };
  });

  app.post('/api/chatbot/silvester/tipp/stop', async (request) => {
    const chatbot = requireChatbot(ctx);
    const parsed = SilvesterTippStopBodySchema.safeParse(request.body);
    const resolve = parsed.success ? (parsed.data?.resolve ?? true) : true;
    if (!chatbot.silvester.stopTipp(resolve)) {
      throw new AppError('silvester_tipp_not_active', 'Aktuell läuft kein Silvester-Live-Raum-Tipp.', 409);
    }
    return { stopped: true, silvester: chatbot.silvester.status() };
  });

  app.post('/api/chatbot/quiz', async (request) => {
    const chatbot = requireChatbot(ctx);
    const parsed = QuizBodySchema.safeParse(request.body);
    if (!parsed.success) {
      throw new ValidationError(parsed.error.issues[0]?.message ?? 'Ungültige Quiz-Frage oder Antwort.');
    }
    const { enabled, reader_state } = chatbot.status();
    if (!enabled || reader_state !== 'connected') {
      throw new AppError('chatbot_not_connected', 'Der Chatbot ist noch nicht mit dem Livechat verbunden.', 409);
    }
    if (chatbot.community.status().round) {
      throw new AppError('chatbot_round_active', 'Es läuft bereits eine Runde.', 409);
    }
    const { seconds, prize, fastest_bonus, answer, question, choices } = parsed.data;
    chatbot.community.startQuiz({ seconds, prize, fastestBonus: fastest_bonus, answer, question, choices });
    return chatbot.community.status();
  });

  app.get('/api/chatbot/logs', async (request) => {
    const chatbot = requireChatbot(ctx);
    const parsed = LogsQuerySchema.safeParse(request.query);
    const limit = parsed.success ? parsed.data.limit : 50;
    return { items: chatbot.logs(limit) };
  });

  app.post('/api/chatbot/test-toast', async (request) => {
    const chatbot = requireChatbot(ctx);
    const parsed = TestToastBodySchema.safeParse(request.body);
    const toast = chatbot.testToast(parsed.success ? parsed.data?.text : undefined);
    return { ok: true, toast };
  });

  app.get(
    '/api/chatbot/nightbot/oauth/start',
    { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } },
    async (request) => {
      const chatbot = requireChatbot(ctx);
      const forwardedHost = request.headers['x-forwarded-host'];
      const host =
        (Array.isArray(forwardedHost) ? forwardedHost[0] : forwardedHost) ?? request.headers.host;
      const forwardedProto = request.headers['x-forwarded-proto'];
      const proto =
        (Array.isArray(forwardedProto) ? forwardedProto[0] : forwardedProto)
          ?.split(',')[0]
          ?.trim() ||
        request.protocol ||
        'https';
      const redirectUriOverride =
        host && !/^(localhost|127\.0\.0\.1)(:|$)/i.test(host)
          ? `${proto}://${host}/api/chatbot/nightbot/oauth/callback`
          : host
            ? `http://${host}/api/chatbot/nightbot/oauth/callback`
            : undefined;
      return chatbot.nightbot.beginOAuth(redirectUriOverride);
    },
  );

  app.get(
    '/api/chatbot/nightbot/oauth/callback',
    { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const chatbot = requireChatbot(ctx);
      const parsed = NightbotCallbackQuerySchema.safeParse(request.query ?? {});
      if (!parsed.success) {
        throw new AppError('nightbot_invalid_callback', 'Ungültige Nightbot OAuth-Antwort.', 400);
      }
      const result = await chatbot.nightbot.completeOAuth(parsed.data);
      const target = result.ok
        ? '/#/chatbot?nightbot=connected'
        : `/#/chatbot?nightbot_error=${encodeURIComponent(result.reason)}`;
      return reply.code(302).header('location', target).header('cache-control', 'no-store').send();
    },
  );

  app.post('/api/chatbot/nightbot/token', async (request) => {
    const chatbot = requireChatbot(ctx);
    const parsed = NightbotManualTokenBodySchema.safeParse(request.body);
    if (!parsed.success) {
      throw new ValidationError('Bitte einen gültigen Nightbot Access-Token angeben.');
    }
    const nightbot = await chatbot.nightbot.setManualToken(parsed.data.access_token);
    return { nightbot, status: chatbot.status() };
  });

  app.post('/api/chatbot/nightbot/disconnect', async () => {
    const chatbot = requireChatbot(ctx);
    const nightbot = chatbot.nightbot.disconnect();
    return { nightbot, status: chatbot.status() };
  });

  app.post('/api/chatbot/nightbot/test', async (request) => {
    const chatbot = requireChatbot(ctx);
    const parsed = NightbotTestBodySchema.safeParse(request.body);
    const text =
      (parsed.success ? parsed.data?.text : undefined) ||
      'RELAY Nightbot-Test erfolgreich!';
    const chatId = ctx.settingsService.get().chatbot.nightbot.chat_id || undefined;
    await chatbot.nightbot.sendMessage(text, chatId);
    return { ok: true };
  });
}
