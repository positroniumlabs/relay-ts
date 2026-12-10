import type { Logger } from 'pino';
import type { AiAgentSettings, YouTubeAutopilotSettings } from '../config/schema.js';
import { toErrorMessage } from '../../utils/errors.js';
import { completeWithLlm, isAiProviderConfigured, parseLlmJson } from './llm-client.js';

export interface BroadcastMetadataContext {
  streamerName: string;
  streamerHandle: string;
  streamTitle?: string;
  partNumber?: number;
  now?: Date;
  recentTopics?: string[];
  viewerCount?: number | null;
}

export interface GeneratedBroadcastMetadata {
  title: string;
  description: string;
  reasoning: string;
  source: 'ai' | 'rule';
}

export interface AiAdviceContext {
  situation: string;
  streamState: string;
  streamerName?: string | null;
  activeBroadcastTitle?: string | null;
  uptimeSeconds: number;
  reconnects: number;
  sinkErrors: number;
  availableStreamers: Array<{ id: string; name: string; online: boolean | null; priority: number }>;
}

export interface AiAdviceResult {
  summary: string;
  recommendation: string;
  suggestedAction?: 'keep' | 'switch_streamer' | 'fallback_playlist' | 'rotate_broadcast' | 'complete';
  suggestedStreamerId?: string;
  source: 'ai' | 'rule';
}

export interface AiConnectionTestResult {
  ok: boolean;
  configured: boolean;
  provider: AiAgentSettings['provider'];
  model: string;
  latency_ms?: number;
  sample_title?: string;
  error?: string;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function applyBlockedWords(text: string, blockedWords: string[]): string {
  let out = text;
  for (const raw of blockedWords) {
    const word = raw.trim();
    if (!word) continue;
    out = out.replace(new RegExp(escapeRegExp(word), 'gi'), '');
  }
  return out.replace(/\s{2,}/g, ' ').trim();
}

export function renderAutopilotTemplate(
  template: string,
  ctx: BroadcastMetadataContext,
): string {
  const now = ctx.now ?? new Date();
  const dateStr = now.toLocaleDateString('de-DE', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    timeZone: 'Europe/Berlin',
  });
  const timeStr = now.toLocaleTimeString('de-DE', {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Europe/Berlin',
  });
  const handle = ctx.streamerHandle.replace(/^@/, '');
  const partSuffix = ctx.partNumber && ctx.partNumber > 1 ? `Teil ${ctx.partNumber}` : '';
  const values: Record<string, string> = {
    streamer: ctx.streamerName || handle || 'TikTok Live',
    name: ctx.streamerName || handle || 'TikTok Live',
    handle: handle || 'tiktok',
    title: ctx.streamTitle?.trim() || `${ctx.streamerName || 'TikTok'} Live`,
    date: dateStr,
    time: timeStr,
    part: partSuffix,
  };
  return template.replace(/\{([a-z0-9_]+)\}/gi, (match, key: string) => {
    const lower = key.toLowerCase();
    return lower in values ? (values[lower] ?? '') : match;
  });
}

function clampYouTubeTitle(raw: string, fallback: string): string {
  const cleaned = raw.replace(/[\r\n]+/g, ' ').trim();
  const candidate = cleaned || fallback;
  return candidate.length <= 100 ? candidate : `${candidate.slice(0, 97).trimEnd()}…`;
}

function clampYouTubeDescription(raw: string): string {
  const cleaned = raw.trim();
  return cleaned.length <= 5000 ? cleaned : `${cleaned.slice(0, 4997).trimEnd()}…`;
}

export class DirectorAgent {
  constructor(
    private readonly getAiSettings: () => AiAgentSettings,
    private readonly getAutopilotSettings: () => YouTubeAutopilotSettings,
    private readonly logger: Logger,
  ) {}

  status(): {
    enabled: boolean;
    configured: boolean;
    provider: AiAgentSettings['provider'];
    model: string;
  } {
    const ai = this.getAiSettings();
    return {
      enabled: ai.enabled,
      configured: isAiProviderConfigured(ai),
      provider: ai.provider,
      model: ai.model,
    };
  }

  buildDeterministicMetadata(ctx: BroadcastMetadataContext): GeneratedBroadcastMetadata {
    const ap = this.getAutopilotSettings();
    const ai = this.getAiSettings();
    const fallbackTitle = `${ctx.streamerName || 'TikTok'} – LIVE`;
    const renderedTitle = renderAutopilotTemplate(
      ap.title_template || '{streamer} – TikTok Live ({date})',
      ctx,
    );
    const renderedDesc = renderAutopilotTemplate(
      ap.description_template || 'Live-Restream von {streamer} (@{handle}) über RELAY.',
      ctx,
    );
    return {
      title: clampYouTubeTitle(applyBlockedWords(renderedTitle, ai.blocked_words), fallbackTitle),
      description: clampYouTubeDescription(applyBlockedWords(renderedDesc, ai.blocked_words)),
      reasoning: 'Deterministische Vorlage (Templates)',
      source: 'rule',
    };
  }

  async generateBroadcastMetadata(
    ctx: BroadcastMetadataContext,
    options?: { useAi?: boolean },
  ): Promise<GeneratedBroadcastMetadata> {
    const baseline = this.buildDeterministicMetadata(ctx);
    const ai = this.getAiSettings();
    const ap = this.getAutopilotSettings();
    const shouldUseAi = options?.useAi ?? (ap.ai_enabled && ai.enabled);

    if (!shouldUseAi || !isAiProviderConfigured(ai)) {
      return baseline;
    }

    const userPrompt = [
      'Erzeuge einen passenden YouTube-Livestream-Titel (max. 95 Zeichen) und eine kurze Beschreibung (max. 600 Zeichen) als JSON.',
      `Streamer: ${ctx.streamerName} (@${ctx.streamerHandle.replace(/^@/, '')})`,
      ctx.streamTitle ? `Aktueller TikTok-Titel: ${ctx.streamTitle}` : '',
      ctx.partNumber && ctx.partNumber > 1 ? `Teil / Rotation: #${ctx.partNumber}` : '',
      ctx.viewerCount != null ? `Aktuelle Zuschauer: ${ctx.viewerCount}` : '',
      ctx.recentTopics?.length ? `Aktuelle Chat-Themen: ${ctx.recentTopics.slice(0, 5).join(', ')}` : '',
      `Standard-Titel als Orientierung: ${baseline.title}`,
      ai.blocked_words.length > 0
        ? `Verbotene Begriffe (niemals verwenden): ${ai.blocked_words.join(', ')}`
        : '',
      'Antworte ausschließlich als JSON-Objekt: {"title": "...", "description": "...", "reasoning": "..."}',
    ]
      .filter(Boolean)
      .join('\n');

    try {
      const result = await completeWithLlm(ai, {
        systemPrompt: ai.system_prompt,
        userPrompt,
        maxTokens: 350,
        jsonMode: true,
      });
      const parsed = parseLlmJson<{
        title?: unknown;
        description?: unknown;
        reasoning?: unknown;
      }>(result.text);
      if (!parsed || typeof parsed.title !== 'string' || !parsed.title.trim()) {
        throw new Error('Ungültiges JSON-Format vom KI-Modell');
      }
      const safeTitle = clampYouTubeTitle(
        applyBlockedWords(parsed.title, ai.blocked_words),
        baseline.title,
      );
      const rawDesc =
        typeof parsed.description === 'string' && parsed.description.trim()
          ? parsed.description
          : baseline.description;
      const safeDesc = clampYouTubeDescription(applyBlockedWords(rawDesc, ai.blocked_words));
      const reasoning =
        typeof parsed.reasoning === 'string' && parsed.reasoning.trim()
          ? parsed.reasoning.trim()
          : `KI-Generierung (${result.provider}/${result.model})`;
      return {
        title: safeTitle,
        description: safeDesc,
        reasoning,
        source: 'ai',
      };
    } catch (error) {
      this.logger.warn(
        { err: toErrorMessage(error), provider: ai.provider },
        'KI-Metadaten-Generierung fehlgeschlagen – nutze deterministischen Fallback',
      );
      return baseline;
    }
  }

  async analyzeAndSuggest(ctx: AiAdviceContext): Promise<AiAdviceResult> {
    const ai = this.getAiSettings();
    const onlineCandidate = ctx.availableStreamers
      .filter((s) => s.online === true)
      .sort((a, b) => a.priority - b.priority)[0];

    const fallback: AiAdviceResult = onlineCandidate
      ? {
          summary: `Regel-Analyse (${ctx.situation}): Stream-Status ${ctx.streamState}.`,
          recommendation: `Bevorzugter Online-Streamer verfügbar: ${onlineCandidate.name}.`,
          suggestedAction: 'switch_streamer',
          suggestedStreamerId: onlineCandidate.id,
          source: 'rule',
        }
      : {
          summary: `Regel-Analyse (${ctx.situation}): Kein alternativer Online-Streamer gefunden.`,
          recommendation:
            ctx.streamState === 'paused' || ctx.streamState === 'reconnecting'
              ? 'Backup-Playlist prüfen oder Broadcast nach Grace-Time sauber abschließen.'
              : 'Aktuellen Zustand beibehalten.',
          suggestedAction: ctx.streamState === 'paused' ? 'fallback_playlist' : 'keep',
          source: 'rule',
        };

    if (!ai.enabled || !isAiProviderConfigured(ai)) {
      return fallback;
    }

    const userPrompt = [
      'Analysiere die aktuelle Broadcast-Situation und gib eine knappe Regie-Empfehlung als JSON.',
      `Situation: ${ctx.situation}`,
      `StreamState: ${ctx.streamState}, Uptime: ${ctx.uptimeSeconds}s, Reconnects: ${ctx.reconnects}, Sink-Fehler: ${ctx.sinkErrors}`,
      `Aktiver Streamer: ${ctx.streamerName ?? 'keiner'}`,
      `Aktiver YouTube-Broadcast: ${ctx.activeBroadcastTitle ?? 'keiner'}`,
      `Verfügbare Streamer: ${ctx.availableStreamers.map((s) => `${s.id} (${s.name}, online=${String(s.online)}, prio=${s.priority})`).join('; ') || 'keine'}`,
      'Antworte ausschließlich als JSON: {"summary":"...","recommendation":"...","suggestedAction":"keep|switch_streamer|fallback_playlist|rotate_broadcast|complete","suggestedStreamerId":"optional"}',
    ].join('\n');

    try {
      const res = await completeWithLlm(ai, {
        systemPrompt: ai.system_prompt,
        userPrompt,
        maxTokens: 300,
        jsonMode: true,
      });
      const parsed = parseLlmJson<{
        summary?: unknown;
        recommendation?: unknown;
        suggestedAction?: unknown;
        suggestedStreamerId?: unknown;
      }>(res.text);
      if (!parsed || typeof parsed.summary !== 'string' || typeof parsed.recommendation !== 'string') {
        throw new Error('Ungültige KI-Empfehlung');
      }
      const allowedActions = new Set([
        'keep',
        'switch_streamer',
        'fallback_playlist',
        'rotate_broadcast',
        'complete',
      ]);
      const action =
        typeof parsed.suggestedAction === 'string' && allowedActions.has(parsed.suggestedAction)
          ? (parsed.suggestedAction as AiAdviceResult['suggestedAction'])
          : fallback.suggestedAction;
      return {
        summary: parsed.summary.trim(),
        recommendation: parsed.recommendation.trim(),
        suggestedAction: action,
        suggestedStreamerId:
          typeof parsed.suggestedStreamerId === 'string' && parsed.suggestedStreamerId.trim()
            ? parsed.suggestedStreamerId.trim()
            : undefined,
        source: 'ai',
      };
    } catch (error) {
      this.logger.warn(
        { err: toErrorMessage(error) },
        'KI-Analyse fehlgeschlagen – nutze deterministischen Fallback',
      );
      return fallback;
    }
  }

  async testConnection(): Promise<AiConnectionTestResult> {
    const ai = this.getAiSettings();
    const configured = isAiProviderConfigured(ai);
    if (!ai.enabled) {
      return {
        ok: false,
        configured,
        provider: ai.provider,
        model: ai.model,
        error: 'KI-Agent ist deaktiviert. Bitte zuerst aktivieren.',
      };
    }
    if (!configured) {
      return {
        ok: false,
        configured: false,
        provider: ai.provider,
        model: ai.model,
        error: 'API-Key, Modell oder Base-URL für den gewählten KI-Provider fehlt.',
      };
    }
    try {
      const res = await completeWithLlm(ai, {
        systemPrompt: ai.system_prompt,
        userPrompt:
          'Antworte ausschließlich mit {"title":"RELAY KI-Check Live"} als gültiges JSON.',
        maxTokens: 80,
        jsonMode: true,
      });
      const parsed = parseLlmJson<{ title?: unknown }>(res.text);
      return {
        ok: true,
        configured: true,
        provider: res.provider,
        model: res.model,
        latency_ms: res.latencyMs,
        sample_title:
          typeof parsed?.title === 'string' && parsed.title.trim()
            ? parsed.title.trim()
            : res.text.slice(0, 80),
      };
    } catch (error) {
      return {
        ok: false,
        configured: true,
        provider: ai.provider,
        model: ai.model,
        error: toErrorMessage(error),
      };
    }
  }
}
