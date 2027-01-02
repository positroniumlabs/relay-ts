import type { Logger } from 'pino';
import { AppError, NotFoundError, ValidationError, toErrorMessage } from '../../utils/errors.js';
import type { YouTubeBroadcastStore } from './broadcast-store.js';
import type { AutomationSettings } from './automation.js';
import {
  YouTubeApiError,
  bindBroadcast,
  deleteBroadcast,
  fetchActiveLiveChatId,
  getBroadcast,
  insertBroadcast,
  insertLiveStream,
  listBroadcasts,
  listLiveChatMessages,
  listLiveStreams,
  setBroadcastThumbnail,
  transitionBroadcast,
  updateBroadcast,
  type BroadcastUpdateBody,
  type LiveStreamResource,
} from './client.js';
import type { YouTubeQuotaTracker } from './quota-tracker.js';
import {
  BROADCAST_CACHE_MS,
  MIN_CHAT_POLLING_MS,
  RECENT_BROADCAST_HOLD_MS,
  compareBroadcasts,
  mapBroadcast,
  normalizeScheduled,
  type BroadcastList,
  type BroadcastSummary,
  type BroadcastTransition,
  type CreateBroadcastInput,
  type UpdateBroadcastInput,
  type YouTubeAssistHint,
  type YouTubeAutomationEventKind,
  type YouTubeLiveChatMessage,
  type YouTubeLiveChatPage,
} from './service-types.js';

export interface YouTubeBroadcastManagerDeps {
  logger: Logger;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  accessToken: () => Promise<string>;
  quota: YouTubeQuotaTracker;
  automation?: () => AutomationSettings;
  broadcasts?: YouTubeBroadcastStore;
  defaults: { privacy: 'public' | 'unlisted' | 'private'; dvr: boolean };
  getAssistHint: () => YouTubeAssistHint | null;
  clearAssistHint: () => void;
  recordAutomationEvent: (input: {
    kind: YouTubeAutomationEventKind;
    broadcast_id: string | null;
    broadcast_title?: string | null;
    streamer_id?: string | null;
    reason: string;
    message: string;
    delay_seconds?: number;
    attempts?: number;
    status?: 'ok' | 'pending' | 'warning' | 'error';
  }) => unknown;
}

/**
 * Manages YouTube liveBroadcast CRUD, caching, recent-state smoothing,
 * thumbnails, lifecycle transitions (with retry/backoff), and live chat polling.
 */
export class YouTubeBroadcastManager {
  broadcastsCache: { at: number; data: BroadcastList } | null = null;
  readonly recentBroadcasts = new Map<string, { summary: BroadcastSummary; at: number }>();
  readonly recentTransitions = new Map<string, { status: BroadcastTransition; at: number }>();
  readonly liveChatIdCache = new Map<string, string>();

  constructor(private readonly deps: YouTubeBroadcastManagerDeps) {}

  private get defaults(): { privacy: 'public' | 'unlisted' | 'private'; dvr: boolean } {
    return this.deps.defaults;
  }

  clear(): void {
    this.broadcastsCache = null;
    this.recentBroadcasts.clear();
    this.recentTransitions.clear();
    this.liveChatIdCache.clear();
  }

  async broadcasts(): Promise<BroadcastList> {
    if (this.broadcastsCache && this.deps.now() - this.broadcastsCache.at < BROADCAST_CACHE_MS) {
      return this.broadcastsCache.data;
    }
    const token = await this.deps.accessToken();
    const [broadcasts, streams] = await Promise.all([
      listBroadcasts(token),
      listLiveStreams(token).catch((error) => {
        this.deps.logger.warn(
          { err: toErrorMessage(error) },
          'YouTube-Streams konnten nicht geladen werden',
        );
        return [] as LiveStreamResource[];
      }),
    ]);
    const now = this.deps.now();
    this.pruneRecentBroadcasts(now);
    const managed = this.deps.broadcasts?.ids();
    const byId = new Map<string, BroadcastSummary>();

    for (const broadcast of broadcasts) {
      const recentTransition = this.recentTransitions.get(broadcast.id);
      const mapped = mapBroadcast(broadcast, streams);
      const summary: BroadcastSummary = {
        ...mapped,
        status:
          recentTransition && now - recentTransition.at < RECENT_BROADCAST_HOLD_MS
            ? recentTransition.status
            : mapped.status,
        relay_managed: managed?.has(broadcast.id) ?? false,
      };
      byId.set(summary.id, summary);
      this.recentBroadcasts.set(summary.id, { summary, at: now });
    }

    // YouTube's mine=true broadcast list has eventual consistency right after a
    // state transition (created/ready -> testing -> live) or creation and can
    // briefly omit the broadcast. Preserve recently known broadcasts so they do
    // not disappear from the dashboard while transitioning.
    for (const [id, entry] of this.recentBroadcasts) {
      if (byId.has(id) || now - entry.at >= RECENT_BROADCAST_HOLD_MS) continue;
      const recentTransition = this.recentTransitions.get(id);
      byId.set(id, {
        ...entry.summary,
        status:
          recentTransition && now - recentTransition.at < RECENT_BROADCAST_HOLD_MS
            ? recentTransition.status
            : entry.summary.status,
        relay_managed: managed?.has(id) ?? entry.summary.relay_managed,
      });
    }

    const data: BroadcastList = {
      items: Array.from(byId.values()).sort(compareBroadcasts),
      fetched_at: new Date(now).toISOString(),
    };
    this.broadcastsCache = { at: now, data };
    return data;
  }

  rememberCachedBroadcasts(now = this.deps.now()): void {
    if (!this.broadcastsCache) return;
    for (const item of this.broadcastsCache.data.items) {
      this.recentBroadcasts.set(item.id, { summary: item, at: now });
    }
  }

  private pruneRecentBroadcasts(now = this.deps.now()): void {
    for (const [id, entry] of this.recentBroadcasts) {
      if (now - entry.at >= RECENT_BROADCAST_HOLD_MS) {
        this.recentBroadcasts.delete(id);
      }
    }
    for (const [id, entry] of this.recentTransitions) {
      if (now - entry.at >= RECENT_BROADCAST_HOLD_MS) {
        this.recentTransitions.delete(id);
      }
    }
  }

  async createBroadcast(
    input: CreateBroadcastInput,
    streamerKey?: string,
  ): Promise<BroadcastSummary> {
    const token = await this.deps.accessToken();
    const scheduledStartTime = normalizeScheduled(input.scheduled_start);
    const stream = streamerKey
      ? await this.findStreamForKey(token, streamerKey)
      : await insertLiveStream(token, `${input.title} (RELAY)`);
    if (!stream) {
      throw new ValidationError(
        'Für den Stream-Key existiert kein YouTube-Ingest. Bitte zuerst in YouTube Studio einen Stream anlegen.',
      );
    }

    const created = await insertBroadcast(token, {
      snippet: {
        title: input.title,
        description: input.description ?? '',
        scheduledStartTime,
      },
      status: {
        privacyStatus: input.privacy ?? this.defaults.privacy,
      },
      contentDetails: {
        enableDvr: input.enable_dvr ?? this.defaults.dvr,
        enableAutoStart: input.enable_auto_start ?? false,
        enableAutoStop: input.enable_auto_stop ?? false,
        recordFromStart: true,
      },
    });

    try {
      await bindBroadcast(token, created.id, stream.id);
    } catch (error) {
      await deleteBroadcast(token, created.id).catch(() => undefined);
      throw error;
    }
    this.deps.quota.recordQuota(100); // insertBroadcast (50) + bindBroadcast (50)

    this.rememberCachedBroadcasts();
    this.broadcastsCache = null;
    this.deps.broadcasts?.upsert({
      id: created.id,
      stream_id: stream.id,
      title: created.snippet?.title ?? input.title,
      scheduled_start: scheduledStartTime,
      created_at: new Date(this.deps.now()).toISOString(),
      status: created.status?.lifeCycleStatus ?? 'created',
    });
    this.deps.logger.info(
      {
        broadcast: created.id,
        stream: stream.id,
        privacy: input.privacy ?? this.defaults.privacy,
      },
      'YouTube-Broadcast angelegt',
    );
    const summary: BroadcastSummary = {
      ...mapBroadcast({ ...created, contentDetails: { boundStreamId: stream.id } }, [stream]),
      relay_managed: true,
    };
    this.recentBroadcasts.set(summary.id, { summary, at: this.deps.now() });
    return summary;
  }

  async updateBroadcastById(
    id: string,
    patch: UpdateBroadcastInput,
  ): Promise<BroadcastSummary> {
    const token = await this.deps.accessToken();
    const current = await getBroadcast(token, id);
    if (!current) throw new NotFoundError('Broadcast wurde nicht gefunden');

    const body: BroadcastUpdateBody = {};
    const snippet: NonNullable<BroadcastUpdateBody['snippet']> = {};
    if (patch.title !== undefined) snippet.title = patch.title;
    if (patch.description !== undefined) snippet.description = patch.description;
    if (patch.scheduled_start !== undefined) {
      snippet.scheduledStartTime = normalizeScheduled(patch.scheduled_start);
    }
    if (Object.keys(snippet).length > 0) {
      if (snippet.title === undefined && current.snippet?.title !== undefined) {
        snippet.title = current.snippet.title;
      }
      if (snippet.description === undefined && current.snippet?.description !== undefined) {
        snippet.description = current.snippet.description;
      }
      if (snippet.scheduledStartTime === undefined && current.snippet?.scheduledStartTime) {
        snippet.scheduledStartTime = current.snippet.scheduledStartTime;
      }
      body.snippet = snippet;
    }
    if (patch.privacy !== undefined) body.status = { privacyStatus: patch.privacy };

    if (!body.snippet && !body.status) {
      return {
        ...mapBroadcast(current, []),
        relay_managed: this.deps.broadcasts?.ids().has(id) ?? false,
      };
    }

    const updated = await updateBroadcast(token, id, body).catch((error) => {
      this.deps.quota.markQuotaIfExhausted(error);
      throw error;
    });
    this.deps.quota.recordQuota(50);
    this.rememberCachedBroadcasts();
    this.broadcastsCache = null;
    this.deps.logger.info({ broadcast: id }, 'YouTube-Broadcast aktualisiert');
    const summary: BroadcastSummary = {
      ...mapBroadcast(
        {
          ...updated,
          contentDetails: updated.contentDetails ?? current.contentDetails,
        },
        [],
      ),
      relay_managed: this.deps.broadcasts?.ids().has(id) ?? false,
    };
    this.recentBroadcasts.set(id, { summary, at: this.deps.now() });
    return summary;
  }

  /** Makes a previously unlisted broadcast public; one write costs ~50 quota units. */
  async publishBroadcast(id: string): Promise<BroadcastSummary> {
    return this.updateBroadcastById(id, { privacy: 'public' });
  }

  async setBroadcastThumbnail(
    id: string,
    imageBuffer: Buffer,
    mimeType: string,
  ): Promise<{ ok: boolean; thumbnail_url: string | null }> {
    const token = await this.deps.accessToken();
    const result = await setBroadcastThumbnail(token, id, imageBuffer, mimeType).catch((error) => {
      this.deps.quota.markQuotaIfExhausted(error);
      throw error;
    });
    this.deps.quota.recordQuota(50);
    this.broadcastsCache = null;
    const thumbItem = result.items?.[0];
    const thumbnailUrl =
      thumbItem?.default?.url ??
      thumbItem?.medium?.url ??
      thumbItem?.high?.url ??
      thumbItem?.standard?.url ??
      thumbItem?.maxres?.url ??
      null;

    const existing = this.recentBroadcasts.get(id);
    if (existing) {
      existing.summary.thumbnail_url = thumbnailUrl;
      this.recentBroadcasts.set(id, { ...existing, at: this.deps.now() });
    }
    this.deps.logger.info({ broadcast: id }, 'YouTube-Broadcast-Thumbnail aktualisiert');
    return { ok: true, thumbnail_url: thumbnailUrl };
  }

  async transitionBroadcastById(
    id: string,
    status: BroadcastTransition,
  ): Promise<{ ok: true; status: BroadcastTransition }> {
    const token = await this.deps.accessToken();
    try {
      // YouTube rejects created -> live in many channel states. Going through
      // testing first mirrors the automatic start hook and is harmless if the
      // broadcast is already past that state.
      if (status === 'live') {
        await transitionBroadcast(token, id, 'testing').catch(() => undefined);
      }
      await transitionBroadcast(token, id, status);
    } catch (error) {
      if (error instanceof AppError && /invalidTransition|not.*ready|state/i.test(error.message)) {
        throw new ValidationError(
          `Der Broadcast kann aktuell nicht auf "${status}" gesetzt werden. Prüfe Ingest und Status in YouTube Studio.`,
        );
      }
      throw error;
    }
    const now = this.deps.now();
    this.rememberCachedBroadcasts(now);
    const existing = this.recentBroadcasts.get(id);
    if (existing) {
      this.recentBroadcasts.set(id, {
        summary: {
          ...existing.summary,
          status,
          ...(status === 'live' && !existing.summary.actual_start
            ? { actual_start: new Date(now).toISOString() }
            : {}),
        },
        at: now,
      });
    } else {
      const fetched = await getBroadcast(token, id).catch(() => null);
      if (fetched) {
        this.recentBroadcasts.set(id, {
          summary: {
            ...mapBroadcast(fetched, []),
            status,
            relay_managed: this.deps.broadcasts?.ids().has(id) ?? false,
          },
          at: now,
        });
      }
    }
    this.recentTransitions.set(id, { status, at: now });
    this.broadcastsCache = null;
    this.deps.broadcasts?.updateStatus(id, status);
    if (this.deps.getAssistHint()?.broadcast_id === id && (status === 'live' || status === 'complete')) {
      this.deps.clearAssistHint();
      
    }
    const title = this.recentBroadcasts.get(id)?.summary.title ?? null;
    if (status === 'live' || status === 'complete') {
      this.deps.recordAutomationEvent({
        kind: status === 'live' ? 'transition_live' : 'transition_complete',
        broadcast_id: id,
        broadcast_title: title,
        reason: 'manual_transition',
        message:
          status === 'live'
            ? `Broadcast „${title ?? id}“ manuell live geschaltet.`
            : `Broadcast „${title ?? id}“ manuell beendet.`,
        attempts: 1,
        status: 'ok',
      });
    }
    this.deps.logger.info({ broadcast: id, status }, 'YouTube-Broadcast-Status gesetzt');
    return { ok: true, status };
  }

  async deleteBroadcastById(id: string): Promise<void> {
    const token = await this.deps.accessToken();
    await deleteBroadcast(token, id);
    this.deps.broadcasts?.remove(id);
    this.recentBroadcasts.delete(id);
    this.recentTransitions.delete(id);
    this.broadcastsCache = null;
    this.deps.logger.info({ broadcast: id }, 'YouTube-Broadcast gelöscht');
  }

  async assignBroadcast(
    id: string,
    streamerKey: string,
  ): Promise<{ ok: true; stream_status: string | null }> {
    const token = await this.deps.accessToken();
    const stream = await this.findStreamForKey(token, streamerKey);
    if (!stream) {
      throw new ValidationError(
        'Für den Stream-Key existiert kein YouTube-Ingest. Bitte zuerst in YouTube Studio einen Stream anlegen.',
      );
    }
    await bindBroadcast(token, id, stream.id);
    this.deps.broadcasts?.updateStream(id, stream.id);
    this.broadcastsCache = null;
    this.deps.logger.info({ broadcast: id, stream: stream.id }, 'YouTube-Broadcast zugeordnet');
    return { ok: true, stream_status: stream.status?.streamStatus ?? null };
  }

  /**
   * Fetches a page of YouTube Live Chat messages for a broadcast.
   * Caches `activeLiveChatId` per broadcast and enforces a minimum polling interval
   * to keep YouTube Data API quota usage predictable.
   */
  async liveChatMessages(broadcastId: string, pageToken?: string): Promise<YouTubeLiveChatPage> {
    const token = await this.deps.accessToken();
    let liveChatId: string | null = this.liveChatIdCache.get(broadcastId) ?? null;
    if (!liveChatId) {
      liveChatId = await fetchActiveLiveChatId(token, broadcastId);
      if (liveChatId) {
        this.liveChatIdCache.set(broadcastId, liveChatId);
      }
    }
    if (!liveChatId) {
      return {
        broadcast_id: broadcastId,
        live_chat_id: null,
        next_page_token: null,
        polling_interval_ms: 15_000,
        offline: true,
        messages: [],
      };
    }

    const page = await listLiveChatMessages(token, liveChatId, pageToken);
    const offline = Boolean(page.offlineAt);
    if (offline) {
      this.liveChatIdCache.delete(broadcastId);
    }

    const messages: YouTubeLiveChatMessage[] = [];
    for (const item of page.items ?? []) {
      const text =
        item.snippet?.displayMessage ?? item.snippet?.textMessageDetails?.messageText ?? '';
      if (!text) continue;
      messages.push({
        id: item.id,
        author: item.authorDetails?.displayName ?? 'YouTube',
        avatar_url: item.authorDetails?.profileImageUrl ?? null,
        is_moderator: Boolean(item.authorDetails?.isChatModerator),
        is_owner: Boolean(item.authorDetails?.isChatOwner),
        is_sponsor: Boolean(item.authorDetails?.isChatSponsor),
        text,
        published_at: item.snippet?.publishedAt ?? new Date(this.deps.now()).toISOString(),
      });
    }

    return {
      broadcast_id: broadcastId,
      live_chat_id: liveChatId,
      next_page_token: page.nextPageToken ?? null,
      polling_interval_ms: Math.max(MIN_CHAT_POLLING_MS, page.pollingIntervalMillis ?? MIN_CHAT_POLLING_MS),
      offline,
      messages,
    };
  }

  /** Best-effort: optionally creates and brings a RELAY-managed broadcast live. Never throws. */

  isRetryableTransitionError(error: unknown): boolean {
    if (error instanceof YouTubeApiError) {
      if (
        error.reason === 'quota_exceeded' ||
        error.statusCode === 401 ||
        error.statusCode === 403 ||
        error.statusCode === 404
      ) {
        return false;
      }
      if (error.statusCode >= 500 || error.statusCode === 429) return true;
      return /invalidTransition|not.*ready|state|inactive|timeout|temporar/i.test(error.message);
    }
    if (error instanceof AppError) {
      return /invalidTransition|not.*ready|state|inactive|timeout/i.test(error.message);
    }
    return true;
  }

  async transitionWithRetry(
    token: string,
    broadcastId: string,
    status: BroadcastTransition,
    initialStatus?: string,
  ): Promise<{ attempts: number; actualStart?: string }> {
    const settings = this.deps.automation?.();
    const maxRetries = Math.max(0, settings?.auto_transition_retries ?? 2);
    const backoffSeconds = Math.max(1, settings?.auto_transition_backoff_seconds ?? 3);

    const attemptTransition = async () => {
      if (status === 'live' && (initialStatus ?? 'created') === 'created') {
        await transitionBroadcast(token, broadcastId, 'testing').catch(() => undefined);
      }
      return transitionBroadcast(token, broadcastId, status);
    };

    for (let attempt = 1; attempt <= maxRetries + 1; attempt += 1) {
      try {
        const result = await attemptTransition();
        return { attempts: attempt, actualStart: result?.snippet?.actualStartTime };
      } catch (error) {
        if (attempt > maxRetries || !this.isRetryableTransitionError(error)) {
          if (error && typeof error === 'object') {
            (error as { attempts?: number }).attempts = attempt;
          }
          throw error;
        }
        const delayMs = backoffSeconds * 1000 * attempt;
        this.deps.logger.warn(
          { broadcast: broadcastId, status, attempt, maxRetries, delayMs, err: toErrorMessage(error) },
          'YouTube-Transition fehlgeschlagen – erneuter Versuch nach Backoff',
        );
        await this.deps.sleep(delayMs);
      }
    }
    return { attempts: maxRetries + 1 };
  }

  /** Best-effort: completes only the broadcasts RELAY is allowed to manage. */

  async findStreamForKey(
    accessToken: string,
    streamKey: string,
  ): Promise<LiveStreamResource | null> {
    const streams = await listLiveStreams(accessToken);
    this.deps.quota.recordQuota(1);
    return streams.find((item) => item.cdn?.ingestionInfo?.streamName === streamKey) ?? null;
  }

}
