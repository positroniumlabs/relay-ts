import type { AiAgentSettings } from '../config/schema.js';
import { toErrorMessage } from '../../utils/errors.js';

export interface LlmCompletionRequest {
  systemPrompt: string;
  userPrompt: string;
  maxTokens?: number;
  jsonMode?: boolean;
}

export interface LlmCompletionResult {
  text: string;
  provider: AiAgentSettings['provider'];
  model: string;
  latencyMs: number;
}

const DEFAULT_BASE_URLS: Record<AiAgentSettings['provider'], string> = {
  openai: 'https://api.openai.com/v1',
  gemini: 'https://generativelanguage.googleapis.com/v1beta',
  anthropic: 'https://api.anthropic.com/v1',
  ollama: 'http://127.0.0.1:11434',
  custom: 'http://127.0.0.1:8080/v1',
};

export function isAiProviderConfigured(settings: AiAgentSettings): boolean {
  if (!settings.enabled) return false;
  if (settings.provider === 'ollama') return Boolean(settings.model.trim());
  if (settings.provider === 'custom') {
    return Boolean(settings.base_url.trim() && settings.model.trim());
  }
  return Boolean(settings.api_key.trim() && settings.model.trim());
}

function normalizeBaseUrl(settings: AiAgentSettings): string {
  const raw = settings.base_url.trim() || DEFAULT_BASE_URLS[settings.provider];
  const parsed = new URL(raw);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('KI-Provider Base-URL muss http:// oder https:// verwenden');
  }
  return raw.replace(/\/+$/, '');
}

/**
 * Minimal, dependency-free LLM client supporting OpenAI-compatible endpoints,
 * Gemini, Anthropic and local Ollama instances with strict timeouts.
 */
export async function completeWithLlm(
  settings: AiAgentSettings,
  req: LlmCompletionRequest,
): Promise<LlmCompletionResult> {
  if (!isAiProviderConfigured(settings)) {
    throw new Error('KI-Agent ist nicht aktiviert oder unvollständig konfiguriert');
  }

  const baseUrl = normalizeBaseUrl(settings);
  const model = settings.model.trim();
  const timeoutMs = Math.max(1000, Math.min(60_000, settings.timeout_ms || 12_000));
  const maxTokens = req.maxTokens ?? 400;
  const startedAt = Date.now();

  const signal = AbortSignal.timeout(timeoutMs);

  try {
    if (settings.provider === 'gemini') {
      const url = `${baseUrl}/models/${encodeURIComponent(model)}:generateContent`;
      const res = await fetch(url, {
        method: 'POST',
        signal,
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': settings.api_key.trim(),
        },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: req.systemPrompt }] },
          contents: [{ role: 'user', parts: [{ text: req.userPrompt }] }],
          generationConfig: {
            temperature: settings.temperature,
            maxOutputTokens: maxTokens,
            ...(req.jsonMode ? { responseMimeType: 'application/json' } : {}),
          },
        }),
      });
      const payload = (await res.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
        error?: { message?: string };
      };
      if (!res.ok) {
        throw new Error(payload.error?.message || `Gemini HTTP ${res.status}`);
      }
      const text = payload.candidates?.[0]?.content?.parts?.[0]?.text?.trim() ?? '';
      if (!text) throw new Error('Leere Antwort vom Gemini-Modell');
      return { text, provider: settings.provider, model, latencyMs: Date.now() - startedAt };
    }

    if (settings.provider === 'anthropic') {
      const url = `${baseUrl}/messages`;
      const res = await fetch(url, {
        method: 'POST',
        signal,
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': settings.api_key.trim(),
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model,
          max_tokens: maxTokens,
          temperature: settings.temperature,
          system: req.systemPrompt,
          messages: [{ role: 'user', content: req.userPrompt }],
        }),
      });
      const payload = (await res.json()) as {
        content?: Array<{ type?: string; text?: string }>;
        error?: { message?: string };
      };
      if (!res.ok) {
        throw new Error(payload.error?.message || `Anthropic HTTP ${res.status}`);
      }
      const text =
        payload.content
          ?.filter((block) => block.type === 'text' && typeof block.text === 'string')
          .map((block) => block.text)
          .join('\n')
          .trim() ?? '';
      if (!text) throw new Error('Leere Antwort vom Anthropic-Modell');
      return { text, provider: settings.provider, model, latencyMs: Date.now() - startedAt };
    }

    if (settings.provider === 'ollama') {
      const url = `${baseUrl}/api/chat`;
      const res = await fetch(url, {
        method: 'POST',
        signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model,
          stream: false,
          ...(req.jsonMode ? { format: 'json' } : {}),
          options: { temperature: settings.temperature },
          messages: [
            { role: 'system', content: req.systemPrompt },
            { role: 'user', content: req.userPrompt },
          ],
        }),
      });
      const payload = (await res.json()) as {
        message?: { content?: string };
        error?: string;
      };
      if (!res.ok) {
        throw new Error(payload.error || `Ollama HTTP ${res.status}`);
      }
      const text = payload.message?.content?.trim() ?? '';
      if (!text) throw new Error('Leere Antwort von Ollama');
      return { text, provider: settings.provider, model, latencyMs: Date.now() - startedAt };
    }

    // OpenAI & OpenAI-compatible custom providers
    const url = `${baseUrl}/chat/completions`;
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (settings.api_key.trim()) {
      headers.Authorization = `Bearer ${settings.api_key.trim()}`;
    }
    const res = await fetch(url, {
      method: 'POST',
      signal,
      headers,
      body: JSON.stringify({
        model,
        temperature: settings.temperature,
        max_tokens: maxTokens,
        ...(req.jsonMode ? { response_format: { type: 'json_object' } } : {}),
        messages: [
          { role: 'system', content: req.systemPrompt },
          { role: 'user', content: req.userPrompt },
        ],
      }),
    });
    const payload = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
      error?: { message?: string };
    };
    if (!res.ok) {
      throw new Error(payload.error?.message || `OpenAI HTTP ${res.status}`);
    }
    const text = payload.choices?.[0]?.message?.content?.trim() ?? '';
    if (!text) throw new Error('Leere Antwort vom LLM');
    return { text, provider: settings.provider, model, latencyMs: Date.now() - startedAt };
  } catch (error) {
    throw new Error(toErrorMessage(error), { cause: error });
  }
}

/** Extracts a JSON object even when wrapped in markdown fences. */
export function parseLlmJson<T>(raw: string): T | null {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced?.[1]?.trim() ?? trimmed;
  try {
    return JSON.parse(candidate) as T;
  } catch {
    const start = candidate.indexOf('{');
    const end = candidate.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(candidate.slice(start, end + 1)) as T;
      } catch {
        return null;
      }
    }
    return null;
  }
}
