import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ChatbotSettingsSchema } from '../../core/config/schema.js';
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

const TestToastBodySchema = z
  .object({
    text: z.string().trim().min(1).max(200).optional(),
  })
  .optional();

const LeaderboardQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  q: z.string().max(100).default(''),
});

const LogsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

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
      settings: ctx.settingsService.get().chatbot,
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
    const parsed = ChatbotSettingsSchema.safeParse(request.body);
    if (!parsed.success) {
      throw new ValidationError(
        parsed.error.issues[0]?.message ?? 'Ungültige Chatbot-Einstellungen.',
      );
    }
    const { next, previous } = ctx.settingsService.update({ chatbot: parsed.data });
    await ctx.supervisor.applySettings(next, previous);
    await chatbot.applySettings();
    return {
      settings: ctx.settingsService.get().chatbot,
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
}
