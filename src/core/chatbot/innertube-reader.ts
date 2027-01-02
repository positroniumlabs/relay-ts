import type { Logger } from 'pino';
import type { InnerTubeReaderState, YouTubeInnerTubeMessage } from './types.js';

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const REQUEST_TIMEOUT_MS = 15_000;
const MIN_POLL_INTERVAL_MS = 2_000;
const MAX_POLL_INTERVAL_MS = 30_000;
const BOT_ACTIVE_POLL_MS = 1_000;
const BOT_IDLE_POLL_MS = 2_500;
const BOT_ACTIVE_WINDOW_MS = 15_000;
const INITIAL_BACKOFF_MS = 3_000;
const MAX_BACKOFF_MS = 60_000;
const MAX_SEEN_IDS = 2_000;
const MAX_CONSECUTIVE_PARSE_FAILURES = 3;

export interface InnerTubeBootstrap {
  apiKey: string;
  clientVersion: string;
  continuation: string;
}

export interface InnerTubePollResult {
  messages: YouTubeInnerTubeMessage[];
  continuation: string | null;
  timeoutMs: number;
}

export interface InnerTubeReaderOptions {
  videoId: string;
  logger: Logger;
  onMessage: (message: YouTubeInnerTubeMessage) => void;
  onStateChange?: (state: InnerTubeReaderState, detail?: string) => void;
  /** Optional clock override for deterministic tests. */
  now?: () => number;
  /** Optional fetch override for deterministic tests. */
  fetchImpl?: typeof fetch;
  /** Discard chat messages older than this epoch timestamp (defaults to reader start time). */
  ignoreBeforeMs?: number;
  /** Minimum delay between polls in ms. */
  minPollIntervalMs?: number;
}

interface TextRun {
  text?: string;
  emoji?: {
    shortcuts?: string[];
    isCustomEmoji?: boolean;
  };
}

interface AuthorBadge {
  liveChatAuthorBadgeRenderer?: {
    tooltip?: string;
    icon?: { iconType?: string };
  };
}

interface ChatMessageRenderer {
  id?: string;
  timestampUsec?: string;
  authorExternalChannelId?: string;
  authorName?: { simpleText?: string; runs?: TextRun[] };
  authorBadges?: AuthorBadge[];
  message?: { runs?: TextRun[] };
  purchaseAmountText?: { simpleText?: string };
  headerSubtext?: { simpleText?: string; runs?: TextRun[] };
}

interface ContinuationContainer {
  invalidationContinuationData?: { continuation?: string; timeoutMs?: number };
  timedContinuationData?: { continuation?: string; timeoutMs?: number };
  liveChatReplayContinuationData?: { continuation?: string; timeUntilLastMessageMsec?: number };
  reloadContinuationData?: { continuation?: string };
}

function extractBalancedJson(source: string, startIndex: number): string | null {
  const openChar = source[startIndex];
  if (openChar !== '{' && openChar !== '[') return null;
  const closeChar = openChar === '{' ? '}' : ']';

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = startIndex; i < source.length; i++) {
    const ch = source[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
    } else if (ch === openChar) {
      depth++;
    } else if (ch === closeChar) {
      depth--;
      if (depth === 0) {
        return source.slice(startIndex, i + 1);
      }
    }
  }
  return null;
}

function extractAssignedJson(html: string, marker: RegExp): unknown {
  const match = marker.exec(html);
  if (!match) return null;
  const start = html.indexOf('{', match.index + match[0].length - 1);
  if (start === -1) return null;
  const raw = extractBalancedJson(html, start);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

function extractContinuationFromList(continuations: unknown): {
  continuation: string | null;
  timeoutMs: number;
} {
  if (!Array.isArray(continuations)) {
    return { continuation: null, timeoutMs: MIN_POLL_INTERVAL_MS };
  }

  for (const entry of continuations as ContinuationContainer[]) {
    if (entry.invalidationContinuationData?.continuation) {
      return {
        continuation: entry.invalidationContinuationData.continuation,
        timeoutMs: clampPollTimeout(entry.invalidationContinuationData.timeoutMs),
      };
    }
    if (entry.timedContinuationData?.continuation) {
      return {
        continuation: entry.timedContinuationData.continuation,
        timeoutMs: clampPollTimeout(entry.timedContinuationData.timeoutMs),
      };
    }
    if (entry.reloadContinuationData?.continuation) {
      return {
        continuation: entry.reloadContinuationData.continuation,
        timeoutMs: MIN_POLL_INTERVAL_MS,
      };
    }
    if (entry.liveChatReplayContinuationData?.continuation) {
      return {
        continuation: entry.liveChatReplayContinuationData.continuation,
        timeoutMs: clampPollTimeout(entry.liveChatReplayContinuationData.timeUntilLastMessageMsec),
      };
    }
  }

  return { continuation: null, timeoutMs: MIN_POLL_INTERVAL_MS };
}

function findInitialContinuation(data: unknown): string | null {
  if (!data || typeof data !== 'object') return null;
  const obj = data as Record<string, unknown>;

  // Live chat popout HTML stores continuation directly under liveChatRenderer.
  const contents = obj.contents as Record<string, unknown> | undefined;
  const liveChatRenderer = contents?.liveChatRenderer as Record<string, unknown> | undefined;
  if (liveChatRenderer) {
    const { continuation } = extractContinuationFromList(liveChatRenderer.continuations);
    if (continuation) return continuation;
  }

  // Fallback: watch page stores continuation under conversationBar.liveChatRenderer.
  const twoColumn = contents?.twoColumnWatchNextResults as Record<string, unknown> | undefined;
  const conversationBar = twoColumn?.conversationBar as Record<string, unknown> | undefined;
  const watchChat = conversationBar?.liveChatRenderer as Record<string, unknown> | undefined;
  if (watchChat) {
    const { continuation } = extractContinuationFromList(watchChat.continuations);
    if (continuation) return continuation;
  }

  return null;
}

function clampPollTimeout(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return MIN_POLL_INTERVAL_MS;
  return Math.min(MAX_POLL_INTERVAL_MS, Math.max(MIN_POLL_INTERVAL_MS, Math.round(raw)));
}

/**
 * Extracts InnerTube bootstrap parameters (`apiKey`, `clientVersion`, `continuation`)
 * from YouTube's `/live_chat` or `/watch` HTML response.
 */
export function parseInnerTubeBootstrap(html: string): InnerTubeBootstrap | null {
  const apiKey =
    /"INNERTUBE_API_KEY"\s*:\s*"([^"]+)"/.exec(html)?.[1] ??
    /INNERTUBE_API_KEY\\?"\s*:\s*\\?"([^"\\]+)/.exec(html)?.[1] ??
    null;
  const clientVersion =
    /"INNERTUBE_CLIENT_VERSION"\s*:\s*"([^"]+)"/.exec(html)?.[1] ??
    /"clientVersion"\s*:\s*"([^"]+)"/.exec(html)?.[1] ??
    '2.20260101.00.00';

  if (!apiKey) return null;

  const initialData =
    extractAssignedJson(html, /window\["ytInitialData"\]\s*=\s*\{/) ??
    extractAssignedJson(html, /var\s+ytInitialData\s*=\s*\{/) ??
    extractAssignedJson(html, /ytInitialData\s*=\s*\{/);

  let continuation = findInitialContinuation(initialData);
  if (!continuation) {
    // Secondary fallback when HTML embeds continuation inline outside parsed root.
    continuation =
      /"invalidationContinuationData"\s*:\s*\{[^}]*"continuation"\s*:\s*"([^"]+)"/.exec(html)?.[1] ??
      /"timedContinuationData"\s*:\s*\{[^}]*"continuation"\s*:\s*"([^"]+)"/.exec(html)?.[1] ??
      /"reloadContinuationData"\s*:\s*\{[^}]*"continuation"\s*:\s*"([^"]+)"/.exec(html)?.[1] ??
      null;
  }

  if (!continuation) return null;
  return { apiKey, clientVersion, continuation };
}

function renderRuns(input?: { simpleText?: string; runs?: TextRun[] }): string {
  if (!input) return '';
  if (typeof input.simpleText === 'string' && input.simpleText) return input.simpleText;
  if (!Array.isArray(input.runs)) return '';
  let out = '';
  for (const run of input.runs) {
    if (typeof run.text === 'string') {
      out += run.text;
    } else if (run.emoji?.shortcuts?.[0]) {
      out += run.emoji.shortcuts[0];
    }
  }
  return out.trim();
}

function parseBadges(badges?: AuthorBadge[]): {
  isOwner: boolean;
  isModerator: boolean;
  isSponsor: boolean;
} {
  let isOwner = false;
  let isModerator = false;
  let isSponsor = false;
  if (!Array.isArray(badges)) return { isOwner, isModerator, isSponsor };

  for (const badge of badges) {
    const iconType = badge.liveChatAuthorBadgeRenderer?.icon?.iconType ?? '';
    const tooltip = (badge.liveChatAuthorBadgeRenderer?.tooltip ?? '').toLowerCase();
    if (iconType === 'OWNER' || tooltip.includes('owner') || tooltip.includes('inhaber')) {
      isOwner = true;
    } else if (
      iconType === 'MODERATOR' ||
      tooltip.includes('moderator') ||
      tooltip.includes('mod')
    ) {
      isModerator = true;
    } else if (
      iconType === 'MEMBER' ||
      tooltip.includes('member') ||
      tooltip.includes('mitglied') ||
      tooltip.includes('sponsor')
    ) {
      isSponsor = true;
    }
  }
  return { isOwner, isModerator, isSponsor };
}

function parseTimestampMs(timestampUsec: unknown, fallbackNowMs: number): number {
  if (typeof timestampUsec === 'string' && /^\d+$/.test(timestampUsec)) {
    const parsed = Number(BigInt(timestampUsec) / 1000n);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return fallbackNowMs;
}

function parseRendererItem(
  item: Record<string, unknown>,
  fallbackNowMs: number,
): YouTubeInnerTubeMessage | null {
  let kind: YouTubeInnerTubeMessage['kind'] | null = null;
  let renderer: ChatMessageRenderer | undefined;

  if (item.liveChatTextMessageRenderer) {
    kind = 'text';
    renderer = item.liveChatTextMessageRenderer as ChatMessageRenderer;
  } else if (item.liveChatPaidMessageRenderer) {
    kind = 'super_chat';
    renderer = item.liveChatPaidMessageRenderer as ChatMessageRenderer;
  } else if (item.liveChatMembershipItemRenderer) {
    kind = 'membership';
    renderer = item.liveChatMembershipItemRenderer as ChatMessageRenderer;
  }

  if (!kind || !renderer) return null;
  const id = typeof renderer.id === 'string' ? renderer.id : '';
  const channelId =
    typeof renderer.authorExternalChannelId === 'string' ? renderer.authorExternalChannelId : '';
  if (!id || !channelId) return null;

  const displayName = renderRuns(renderer.authorName) || 'YouTube';
  const text =
    kind === 'membership'
      ? renderRuns(renderer.message) || renderRuns(renderer.headerSubtext)
      : renderRuns(renderer.message);
  if (kind === 'text' && !text) return null;

  const { isOwner, isModerator, isSponsor } = parseBadges(renderer.authorBadges);
  const superChatAmount =
    kind === 'super_chat' ? renderer.purchaseAmountText?.simpleText : undefined;

  return {
    id,
    kind,
    channelId,
    displayName,
    text,
    isOwner,
    isModerator,
    isSponsor,
    publishedAtMs: parseTimestampMs(renderer.timestampUsec, fallbackNowMs),
    ...(superChatAmount ? { superChatAmount } : {}),
  };
}

/**
 * Parses a single InnerTube `get_live_chat` JSON payload into normalized messages
 * plus the next continuation token and suggested poll interval.
 */
export function parseInnerTubeLiveChatResponse(
  payload: unknown,
  fallbackNowMs = Date.now(),
): InnerTubePollResult | null {
  if (!payload || typeof payload !== 'object') return null;
  const root = payload as Record<string, unknown>;
  const contents = root.continuationContents as Record<string, unknown> | undefined;
  const liveChat = contents?.liveChatContinuation as Record<string, unknown> | undefined;
  if (!liveChat) return null;

  const { continuation, timeoutMs } = extractContinuationFromList(liveChat.continuations);
  const messages: YouTubeInnerTubeMessage[] = [];
  const actions = liveChat.actions;
  if (Array.isArray(actions)) {
    for (const action of actions as Record<string, unknown>[]) {
      const addAction = action.addChatItemAction as Record<string, unknown> | undefined;
      const item = addAction?.item as Record<string, unknown> | undefined;
      if (!item) continue;
      const parsed = parseRendererItem(item, fallbackNowMs);
      if (parsed) messages.push(parsed);
    }
  }

  return { messages, continuation, timeoutMs };
}

/**
 * Reads YouTube Live Chat messages via InnerTube without consuming Data API quota.
 * Handles bootstrap, continuation polling, deduplication, startup-backlog filtering,
 * and exponential backoff on transient failures.
 */
export class InnerTubeChatReader {
  private readonly now: () => number;
  private readonly fetchImpl: typeof fetch;
  private botActive = false;
  private fastUntil = 0;
  private pollWait: AbortController | null = null;
  private readonly seenIds = new Set<string>();
  private readonly seenOrder: string[] = [];

  private state: InnerTubeReaderState = 'stopped';
  private abortController: AbortController | null = null;
  private loopPromise: Promise<void> | null = null;
  private ignoreBeforeMs: number;

  constructor(private readonly options: InnerTubeReaderOptions) {
    this.now = options.now ?? (() => Date.now());
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.ignoreBeforeMs = options.ignoreBeforeMs ?? this.now();
  }

  getState(): InnerTubeReaderState {
    return this.state;
  }

  /** A bot joining the dashboard reader can shorten a pending wait, never a retry. */
  setBotActive(active: boolean): void {
    if (this.botActive === active) return;
    this.botActive = active;
    if (active) {
      this.fastUntil = this.now() + BOT_ACTIVE_WINDOW_MS;
      this.pollWait?.abort();
    }
  }

  private async waitForPoll(timeoutMs: number, signal: AbortSignal): Promise<void> {
    const started = this.now();
    const minimum = this.options.minPollIntervalMs ?? BOT_ACTIVE_POLL_MS;
    if (!this.botActive) {
      const wake = new AbortController();
      this.pollWait = wake;
      await sleep(Math.max(minimum, timeoutMs), AbortSignal.any([signal, wake.signal]));
      this.pollWait = null;
      if (!wake.signal.aborted || signal.aborted) return;
    }
    const now = this.now();
    const limit = now < this.fastUntil ? BOT_ACTIVE_POLL_MS : BOT_IDLE_POLL_MS;
    await sleep(Math.max(minimum, Math.min(timeoutMs, limit)) - (now - started), signal);
  }

  start(): void {
    if (this.loopPromise) return;
    if (this.options.ignoreBeforeMs === undefined) {
      this.ignoreBeforeMs = this.now();
    }
    this.abortController = new AbortController();
    this.loopPromise = this.runLoop(this.abortController.signal).finally(() => {
      this.loopPromise = null;
      this.abortController = null;
    });
  }

  async stop(): Promise<void> {
    const controller = this.abortController;
    const loop = this.loopPromise;
    if (controller) controller.abort();
    if (loop) await loop;
    this.setState('stopped');
  }

  private setState(next: InnerTubeReaderState, detail?: string): void {
    if (this.state === next) return;
    this.state = next;
    this.options.onStateChange?.(next, detail);
  }

  private rememberId(id: string): boolean {
    if (this.seenIds.has(id)) return false;
    this.seenIds.add(id);
    this.seenOrder.push(id);
    if (this.seenOrder.length > MAX_SEEN_IDS) {
      const oldest = this.seenOrder.shift();
      if (oldest) this.seenIds.delete(oldest);
    }
    return true;
  }

  private async fetchBootstrap(signal: AbortSignal): Promise<InnerTubeBootstrap> {
    const videoId = encodeURIComponent(this.options.videoId);
    const urls = [
      `https://www.youtube.com/live_chat?is_popout=1&v=${videoId}`,
      `https://www.youtube.com/watch?v=${videoId}`,
    ];

    for (const url of urls) {
      const response = await this.fetchImpl(url, {
        method: 'GET',
        headers: {
          'user-agent': USER_AGENT,
          'accept-language': 'de-DE,de;q=0.9,en;q=0.8',
          cookie: 'CONSENT=YES+1',
        },
        signal: this.combinedSignal(signal),
      });
      if (!response.ok) {
        this.options.logger.warn(
          { status: response.status, url, videoId: this.options.videoId },
          'InnerTube bootstrap request failed',
        );
        continue;
      }
      const html = await response.text();
      const parsed = parseInnerTubeBootstrap(html);
      if (parsed) return parsed;
    }

    throw new Error('Could not extract InnerTube live chat bootstrap parameters');
  }

  private async pollOnce(
    bootstrap: InnerTubeBootstrap,
    continuation: string,
    signal: AbortSignal,
  ): Promise<InnerTubePollResult> {
    const endpoint = `https://www.youtube.com/youtubei/v1/live_chat/get_live_chat?key=${encodeURIComponent(bootstrap.apiKey)}`;
    const response = await this.fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        'user-agent': USER_AGENT,
        'content-type': 'application/json',
        'accept-language': 'de-DE,de;q=0.9,en;q=0.8',
        origin: 'https://www.youtube.com',
      },
      body: JSON.stringify({
        context: {
          client: {
            clientName: 'WEB',
            clientVersion: bootstrap.clientVersion,
            hl: 'de',
          },
        },
        continuation,
      }),
      signal: this.combinedSignal(signal),
    });

    if (!response.ok) {
      throw new Error(`InnerTube get_live_chat returned HTTP ${response.status}`);
    }

    const payload = (await response.json()) as unknown;
    const parsed = parseInnerTubeLiveChatResponse(payload, this.now());
    if (!parsed) {
      throw new Error('Unexpected InnerTube live chat payload structure');
    }
    return parsed;
  }

  private combinedSignal(parent: AbortSignal): AbortSignal {
    const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    return typeof AbortSignal.any === 'function' ? AbortSignal.any([parent, timeout]) : parent;
  }

  private async runLoop(signal: AbortSignal): Promise<void> {
    let backoffMs = INITIAL_BACKOFF_MS;
    let consecutiveFailures = 0;

    let bootstrap: InnerTubeBootstrap | undefined;
    let continuation: string | undefined;
    while (!signal.aborted) {
      let result: InnerTubePollResult;
      try {
        if (!bootstrap) {
          this.setState(consecutiveFailures >= MAX_CONSECUTIVE_PARSE_FAILURES ? 'degraded' : 'connecting');
          bootstrap = await this.fetchBootstrap(signal);
          if (signal.aborted) return;
        }
        result = await this.pollOnce(bootstrap, continuation ?? bootstrap.continuation, signal);
      } catch (error) {
        if (signal.aborted) return;
        consecutiveFailures++;
        const msg = error instanceof Error ? error.message : String(error);
        this.options.logger.warn(
          { err: msg, videoId: this.options.videoId, backoffMs, consecutiveFailures },
          bootstrap ? 'InnerTube poll failed; reconnecting' : 'InnerTube bootstrap failed; backing off',
        );
        if (consecutiveFailures >= MAX_CONSECUTIVE_PARSE_FAILURES) this.setState('degraded', msg);
        bootstrap = undefined;
        continuation = undefined;
        await sleep(backoffMs, signal);
        backoffMs = Math.min(MAX_BACKOFF_MS, backoffMs * 2);
        continue;
      }

      if (signal.aborted) return;
      consecutiveFailures = 0;
      backoffMs = INITIAL_BACKOFF_MS;
      this.setState('connected');
      for (const message of result.messages) {
        if (!this.rememberId(message.id)) continue;
        if (!continuation && message.publishedAtMs < this.ignoreBeforeMs) continue;
        this.fastUntil = this.now() + BOT_ACTIVE_WINDOW_MS;
        try {
          this.options.onMessage(message);
        } catch (err) {
          this.options.logger.error({ err, messageId: message.id }, 'Chat message handler failed');
        }
      }
      if (!result.continuation) {
        this.setState('ended', 'no_continuation');
        return;
      }
      continuation = result.continuation;
      await this.waitForPoll(result.timeoutMs, signal);
    }
  }
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted || ms <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}
