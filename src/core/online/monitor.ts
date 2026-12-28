import type { OrionOnlineEvent } from '../orion/online-webhook.js';
import { isOrionUrl, isRetiredTrackerUrl, OrionClient } from '../orion/client.js';
import type { Logger } from 'pino';
import type { Settings, StreamerConfig } from '../config/schema.js';
import { normalizeHandle } from '../../utils/format.js';
import type { TikTokRoomCache } from '../source/live-cache.js';
import type { FollowingLiveBatchResult } from '../source/discovery/following-provider.js';
import { extractRoomIdAndLiveFromPayload, fetchTikTokRoomPayload, readCookieHeader } from '../source/resolver.js';

export interface OnlineMonitorOptions {
  settings: Settings;
  logger: Logger;
  orionWebhooks?: boolean;
  onStatuses: (statuses: Map<string, boolean>) => void;
  /** Enabled streamers to check for direct TikTok checks or the Orion fallback. */
  listStreamers?: () => StreamerConfig[];
  /** Netscape cookie file; TikTok's api-live needs a session for real data. */
  cookiesFile?: string;
  /**
   * Cookie header for the TikTok account explicitly assigned to a streamer
   * (#95). Returns null when the streamer uses the active account.
   */
  streamerCookie?: (streamer: StreamerConfig) => string | null;
  /** Builds a Cookie header for a configured TikTok account id. */
  accountCookie?: (accountId: string) => string | null;
  userAgent?: string;
  roomCache?: TikTokRoomCache;
  /** Optional inter-request delay per worker when polling large TikTok lists (ms). */
  requestDelayMs?: number;
  /**
   * Optional batch pre-fetch via the webcast following feed (`webcast.tiktok.com`).
   * Hits nginx instead of Akamai `www.tiktok.com` and warms `roomCache`.
   */
  fetchFollowingLive?: (cookie: string) => Promise<FollowingLiveBatchResult>;
  /**
   * Max uncached `www.tiktok.com` checks per poll cycle when the enabled list
   * exceeds `TIKTOK_UNCACHED_THROTTLE_THRESHOLD`. Defaults to 15.
   */
  maxUncachedPerPoll?: number;
  /**
   * Optional guard to skip automatic background polls while the instance is
   * fully idle (e.g. Auto-Live off and no connected dashboard). For TikTok
   * monitoring with explicitly `monitored`/`preferred` streamers, only unmarked
   * uncached scrapes are paused so watched streamers stay refreshed slowly.
   */
  shouldThrottle?: () => boolean;
  /** Returns cumulative live seconds in the last 7 days for prioritization. */
  getRuntimeSeconds?: (streamerId: string) => number;
}

const ORION_RECONCILE_MS = 5 * 60_000;

interface OrionPresence {
  at: number;
  live: boolean;
  roomId?: string | null;
}

const TIKTOK_POLL_CONCURRENCY = 2;
const TIKTOK_DEFAULT_REQUEST_DELAY_MS = 150;
const TIKTOK_LARGE_LIST_DELAY_MS = 400;
const TIKTOK_PACING_THRESHOLD = 4;
const TIKTOK_UNCACHED_THROTTLE_THRESHOLD = 20;
const TIKTOK_DEFAULT_MAX_UNCACHED_PER_POLL = 15;
const TIKTOK_WAF_COOLDOWN_STEPS_MS = [3 * 60_000, 10 * 60_000, 30 * 60_000] as const;
const TIKTOK_API_LIVE_SKIP_MS = 10 * 60_000;
const TIKTOK_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const TRUE_VALUES = new Set(['live', 'online', 'true', '1', 'yes', 'streaming']);
const FALSE_VALUES = new Set(['offline', 'false', '0', 'no', 'ended']);

const METADATA_KEYS = new Set([
  'enabled',
  'ok',
  'success',
  'error',
  'count',
  'total',
  'limit',
  'offset',
  'page',
  'period',
  'streamer_count',
  'live_count',
  'tracking_count',
  'totals',
  'banner',
  'rates',
  'recent_gifts',
  'last_seen_at',
  'updated_at',
  'checked_at',
]);

const CONTAINER_KEYS = [
  'streamers',
  'data',
  'items',
  'results',
  'result',
  'channels',
  'list',
] as const;

/**
 * Polls an external overview API and maps handles to a
 * live/offline boolean. The parser accepts common API shapes, so users are not
 * locked into a single provider.
 */
export class OnlineMonitor {
  private options: OnlineMonitorOptions;
  private timer?: NodeJS.Timeout;
  private generation = 0;
  private inflightPoll: Promise<void> | null = null;
  private statuses = new Map<string, boolean>();
  private orionPresence = new Map<string, OrionPresence>();
  private nextOrionCheck = 0;
  private lastErrorLog = 0;
  private lastPollAt: Date | null = null;
  private wafCooldownUntil = 0;
  private wafStrikeCount = 0;
  private uncachedCursor = 0;
  private unmarkedCursor = 0;
  private lastCheckedAt = new Map<string, number>();
  private apiLiveSkipUntil = 0;

  constructor(options: OnlineMonitorOptions) {
    this.options = options;
  }

  get isUsable(): boolean {
    const { enabled, provider, source_url } = this.options.settings.online;
    if (!enabled) return false;
    if (provider === 'tiktok') return Boolean(this.options.listStreamers);
    return provider === 'orion' || Boolean(source_url.trim());
  }

  start(): void {
    this.stop();
    const { provider, interval } = this.options.settings.online;
    if (!this.isUsable) {
      if (this.statuses.size > 0) {
        this.statuses.clear();
        this.options.onStatuses(new Map());
      }
      return;
    }
    void this.poll();
    this.timer = setInterval(() => void this.poll(), Math.max(10, interval) * 1000);
    this.options.logger.info({ interval, provider }, 'Online-Monitor gestartet');
  }

  stop(): void {
    // A previous provider may still respond after a settings change or shutdown.
    this.generation += 1;
    this.inflightPoll = null;
    this.orionPresence.clear();
    this.nextOrionCheck = 0;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  updateSettings(settings: Settings): void {
    const previous = this.options.settings;
    this.options.settings = settings;
    if (
      previous.online.enabled !== settings.online.enabled ||
      previous.online.account_id !== settings.online.account_id ||
      previous.online.provider !== settings.online.provider ||
      previous.online.source_url !== settings.online.source_url ||
      previous.online.api_key !== settings.online.api_key ||
      previous.online.interval !== settings.online.interval ||
      ((settings.online.provider === 'orion' ||
        isOrionUrl(settings.online.source_url) || isRetiredTrackerUrl(settings.online.source_url)) &&
        (previous.earnings.source_url !== settings.earnings.source_url ||
          previous.earnings.api_key !== settings.earnings.api_key))
    ) {
      this.start();
    }
  }

  isOnline(streamer: StreamerConfig): boolean | null {
    const handle = normalizeHandle(streamer.tiktok);
    if (this.statuses.has(handle)) return this.statuses.get(handle)!;
    if (this.statuses.has(streamer.id.toLowerCase())) return this.statuses.get(streamer.id.toLowerCase())!;
    return null;
  }

  /**
   * Immediately marks a streamer offline after an authoritative resolver check
   * (e.g. `StreamerOfflineError`), clearing any stale cached roomId so the
   * cockpit updates without waiting for the next poll cycle.
   */
  markOffline(streamer: StreamerConfig): void {
    const handle = normalizeHandle(streamer.tiktok);
    if (!handle) return;
    this.options.roomCache?.invalidateHandle(handle);
    if (this.orionPresence.has(handle)) {
      this.orionPresence.set(handle, { at: Date.now(), live: false });
    }
    const idKey = streamer.id.toLowerCase();
    const changed =
      this.statuses.get(handle) !== false ||
      (this.statuses.has(idKey) && this.statuses.get(idKey) !== false);
    this.statuses.set(handle, false);
    if (this.statuses.has(idKey)) this.statuses.set(idKey, false);
    if (changed) {
      this.options.onStatuses(new Map(this.statuses));
    }
  }

  applyOrionEvent(event: OrionOnlineEvent): void {
    if (!this.options.orionWebhooks || !this.timer || !this.usesOrion) return;
    const handle = normalizeHandle(event.data.handle);
    if (!this.options.listStreamers?.().some((streamer) =>
      streamer.enabled && normalizeHandle(streamer.tiktok) === handle)) return;

    const at = Date.parse(event.occurred_at);
    const now = Date.now();
    if (at < now - 3 * ORION_RECONCILE_MS || at > now + 60_000 ||
        at <= (this.orionPresence.get(handle)?.at ?? 0)) return;

    const live = event.event === 'streamer.live';
    this.orionPresence.set(handle, { at, live, roomId: event.data.room_id });
    this.updateOrionRoom(handle);
    if (this.statuses.get(handle) === live) return;
    this.setStatuses(new Map(this.statuses).set(handle, live));
  }

  private get usesOrion(): boolean {
    const { provider, source_url } = this.options.settings.online;
    return provider !== 'tiktok' &&
      (provider === 'orion' || isOrionUrl(source_url) || isRetiredTrackerUrl(source_url));
  }

  private updateOrionRoom(handle: string): void {
    const presence = this.orionPresence.get(handle);
    if (!presence) return;
    if (!presence.live) this.options.roomCache?.invalidateHandle(handle);
    else if (presence.roomId) this.options.roomCache?.rememberRoomId(handle, presence.roomId);
  }

  get lastPoll(): Date | null {
    return this.lastPollAt;
  }

  get isPolling(): boolean {
    return this.inflightPoll !== null;
  }

  whenIdle(): Promise<void> {
    return this.inflightPoll ?? Promise.resolve();
  }

  async checkNow(): Promise<void> {
    await this.poll(true);
  }

  private poll(force = false): Promise<void> {
    if (this.inflightPoll) return this.inflightPoll;
    const task = this.runPoll(this.generation, force).finally(() => {
      if (this.inflightPoll === task) this.inflightPoll = null;
    });
    this.inflightPoll = task;
    return task;
  }

  private async runPoll(generation: number, force = false): Promise<void> {
    const throttled = !force && Boolean(this.options.shouldThrottle?.());
    const { online, earnings } = this.options.settings;
    const useOrion = this.usesOrion;
    const push = useOrion && Boolean(this.options.orionWebhooks);
    const reconcile = useOrion && (!push || force || Date.now() >= this.nextOrionCheck);
    if (online.provider === 'tiktok' || useOrion) {
      if (!(push && reconcile) && throttled && !this.options.listStreamers?.().some(
        (streamer) => streamer.enabled && (streamer.monitored || streamer.preferred),
      )) return;

      let knownStatuses: Map<string, boolean> | undefined;
      if (reconcile) {
        const useEarningsSource = !online.source_url.trim() && isOrionUrl(earnings.source_url);
        const source = useEarningsSource ? earnings.source_url : online.source_url;
        const key = online.api_key || (useEarningsSource ? earnings.api_key : '');
        const startedAt = Date.now();
        const previousPresence = push ? new Map(this.orionPresence) : undefined;
        if (push) this.nextOrionCheck = startedAt + 60_000;
        try {
          const streamers = await new OrionClient(source, key).streamers(push);
          if (generation !== this.generation) return;
          knownStatuses = new Map(streamers.flatMap((item) =>
            item.active && item.live_status !== 'unknown'
              ? [[normalizeHandle(item.handle), item.live_status === 'live'] as const]
              : [],
          ));
          if (previousPresence) {
            const reconciled = new Map<string, OrionPresence>();
            for (const [handle, live] of knownStatuses) {
              const previous = previousPresence.get(handle);
              reconciled.set(handle, {
                at: startedAt,
                live,
                roomId: live && previous?.live ? previous.roomId : null,
              });
            }
            // Deliveries arriving during the REST request take precedence over its snapshot.
            for (const [handle, presence] of this.orionPresence) {
              if (previousPresence.get(handle) !== presence || presence.at > startedAt) {
                reconciled.set(handle, presence);
                knownStatuses.set(handle, presence.live);
              }
            }
            this.orionPresence = reconciled;
            this.nextOrionCheck = startedAt + ORION_RECONCILE_MS;
          }
        } catch (error) {
          if (generation !== this.generation) return;
          this.logError(error instanceof Error ? error.message : 'Orion-Anfrage fehlgeschlagen');
          if (push) {
            for (const [handle, presence] of this.orionPresence) {
              if (presence.at <= startedAt - ORION_RECONCILE_MS) this.orionPresence.delete(handle);
            }
          }
        }
      }

      if (this.options.listStreamers) {
        await this.pollTikTok(generation, { monitoredOnly: throttled, knownStatuses, useWebhookPresence: push });
      } else if (knownStatuses) {
        this.setStatuses(knownStatuses);
      }
      return;
    }
    const source = online.source_url.trim();
    if (throttled || !source) return;
    const statuses = await this.fetchOverview(source, online.api_key, parseOnlineStatuses, 'Externe Quelle', generation);
    if (generation === this.generation && statuses) this.setStatuses(statuses);
  }

  private async fetchOverview(
    url: string,
    apiKey: string,
    parse: (payload: unknown) => Map<string, boolean>,
    provider: string,
    generation: number,
  ): Promise<Map<string, boolean> | undefined> {
    try {
      const headers: Record<string, string> = { accept: 'application/json' };
      if (apiKey) headers['x-api-key'] = apiKey;
      const response = await fetch(url, {
        headers,
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return parse(await response.json());
    } catch (error) {
      if (generation === this.generation) {
        this.logError(`${provider}: ${error instanceof Error ? error.message : String(error)}`);
      }
      return undefined;
    }
  }

  private setStatuses(statuses: Map<string, boolean>): void {
    this.statuses = statuses;
    this.lastPollAt = new Date();
    this.options.onStatuses(statuses);
  }

  /**
   * Checks every enabled streamer via TikTok's api-live endpoint. Failures
   * keep the previous status for that handle instead of flipping to offline.
   */
  private async pollTikTok(
    generation: number,
    options: { monitoredOnly?: boolean; knownStatuses?: Map<string, boolean>; useWebhookPresence?: boolean } = {},
  ): Promise<void> {
    const listStreamers = this.options.listStreamers;
    if (!listStreamers) return;
    const streamers = listStreamers().filter(
      (streamer) => streamer.enabled && !/^rtmps?:\/\//i.test(streamer.tiktok),
    );
    if (streamers.length === 0) {
      this.setStatuses(new Map());
      return;
    }

    const webhookStatus = (handle: string): boolean | undefined =>
      options.useWebhookPresence ? this.orionPresence.get(handle)?.live : undefined;
    const checked = new Map<string, boolean>();
    const pending = streamers.filter((streamer) => {
      const handle = normalizeHandle(streamer.tiktok);
      if (!handle) return false;
      const value = webhookStatus(handle) ?? options.knownStatuses?.get(handle);
      if (value === undefined) return true;
      checked.set(handle, value);
      if (!value) this.options.roomCache?.invalidateHandle(handle);
      return false;
    });
    const mergedStatuses = (): Map<string, boolean> => {
      const next = new Map<string, boolean>();
      for (const streamer of streamers) {
        const handle = normalizeHandle(streamer.tiktok);
        if (!handle) continue;
        const value = webhookStatus(handle) ?? checked.get(handle) ?? this.statuses.get(handle) ??
          this.statuses.get(streamer.id.toLowerCase());
        if (value !== undefined) next.set(handle, value);
      }
      return next;
    };
    if (!pending.length) {
      this.setStatuses(mergedStatuses());
      return;
    }

    const accountId = this.options.settings.online.account_id?.trim() ?? '';
    const accountCookie = accountId ? (this.options.accountCookie?.(accountId) ?? null) : null;
    const defaultCookie =
      accountCookie ??
      (this.options.cookiesFile ? readCookieHeader(this.options.cookiesFile) : null);
    const nowMs = Date.now();
    let requestDelayMs =
      streamers.length > TIKTOK_UNCACHED_THROTTLE_THRESHOLD
        ? (this.options.requestDelayMs ?? TIKTOK_LARGE_LIST_DELAY_MS)
        : streamers.length > TIKTOK_PACING_THRESHOLD
          ? (this.options.requestDelayMs ?? TIKTOK_DEFAULT_REQUEST_DELAY_MS)
          : 0;
    let consecutiveApiLiveEmpty = 0;
    let apiLiveEmptyTotal = 0;
    let consecutiveWafBlocks = 0;
    let wafAborted = false;
    let wafCooldownMs = TIKTOK_WAF_COOLDOWN_STEPS_MS[0];
    let failures = 0;
    let requestCount = 0;

    // Option 1: batch-fetch live followed accounts via webcast.tiktok.com (nginx)
    // before touching Akamai-protected www.tiktok.com for individual handles.
    if (defaultCookie && this.options.fetchFollowingLive) {
      try {
        const following = await this.options.fetchFollowingLive(defaultCookie);
        if (generation !== this.generation) return;
        if (following.ok && following.rooms.size > 0) {
          for (const streamer of pending) {
            const handle = normalizeHandle(streamer.tiktok);
            if (!handle || webhookStatus(handle) !== undefined || !following.rooms.has(handle)) continue;
            checked.set(handle, true);
            this.lastCheckedAt.set(handle, nowMs);
            const roomId = following.rooms.get(handle);
            if (roomId) {
              this.options.roomCache?.rememberRoomId(handle, roomId);
            }
          }
        }
      } catch {
        // Following feed is best-effort; continue with cached/round-robin checks.
      }
    }

    // Partition remaining handles: cached roomIds always poll via webcast.tiktok.com,
    // while uncached www.tiktok.com checks are paced carefully across the cycle.
    const cachedQueue: Array<{ streamer: StreamerConfig; handle: string; cachedRoomId: string }> = [];
    const uncachedPool: Array<{ streamer: StreamerConfig; handle: string }> = [];
    for (const streamer of pending) {
      const handle = normalizeHandle(streamer.tiktok);
      if (!handle || checked.has(handle)) continue;
      const cachedRoomId = this.options.roomCache?.getRoomId(handle) ?? null;
      if (cachedRoomId) {
        cachedQueue.push({ streamer, handle, cachedRoomId });
      } else {
        uncachedPool.push({ streamer, handle });
      }
    }

    const runtimeOf = (s: StreamerConfig): number => this.options.getRuntimeSeconds?.(s.id) ?? 0;
    const comparePriority = (
      a: { streamer: StreamerConfig },
      b: { streamer: StreamerConfig },
    ): number => {
      if (Boolean(a.streamer.preferred) !== Boolean(b.streamer.preferred)) {
        return a.streamer.preferred ? -1 : 1;
      }
      const rtDiff = runtimeOf(b.streamer) - runtimeOf(a.streamer);
      if (rtDiff !== 0) return rtDiff;
      const prioDiff = (a.streamer.priority ?? 0) - (b.streamer.priority ?? 0);
      if (prioDiff !== 0) return prioDiff;
      return a.streamer.id.localeCompare(b.streamer.id);
    };

    const monitoredLimit = Math.max(1, this.options.settings.online.monitored_limit ?? 50);
    const cycleMinutes = Math.max(1, this.options.settings.online.monitored_cycle_minutes ?? 10);
    const intervalSec = Math.max(10, this.options.settings.online.interval ?? 60);
    const hasExplicitMonitored = streamers.some((s) => Boolean(s.monitored));

    let selectedUncached = uncachedPool;
    if (hasExplicitMonitored || options.monitoredOnly) {
      const watchedPool = uncachedPool
        .filter((entry) => entry.streamer.preferred || entry.streamer.monitored)
        .sort(comparePriority)
        .slice(0, monitoredLimit);
      const unmarkedPool = uncachedPool.filter(
        (entry) => !entry.streamer.preferred && !entry.streamer.monitored,
      );

      // Spread watched uncached checks evenly over `monitored_cycle_minutes`.
      const perCycle =
        watchedPool.length > 0
          ? Math.max(1, Math.ceil((watchedPool.length * intervalSec) / (cycleMinutes * 60)))
          : 0;
      const orderedWatched = [...watchedPool].sort(
        (a, b) =>
          (this.lastCheckedAt.get(a.handle) ?? 0) - (this.lastCheckedAt.get(b.handle) ?? 0) ||
          comparePriority(a, b),
      );
      const chosen = orderedWatched.slice(0, perCycle);

      if (chosen.length > 1 && this.options.requestDelayMs === undefined) {
        requestDelayMs = Math.min(12_000, Math.floor((intervalSec * 1000) / chosen.length));
      }

      // Allow at most 1 gentle round-robin check for unmarked streamers when not idle-throttled.
      if (!options.monitoredOnly && unmarkedPool.length > 0) {
        const start = this.unmarkedCursor % unmarkedPool.length;
        chosen.push(unmarkedPool[start]!);
        this.unmarkedCursor = (start + 1) % unmarkedPool.length;
      }
      selectedUncached = chosen;
    } else {
      const maxUncached = this.options.maxUncachedPerPoll ?? TIKTOK_DEFAULT_MAX_UNCACHED_PER_POLL;
      if (
        streamers.length > TIKTOK_UNCACHED_THROTTLE_THRESHOLD &&
        uncachedPool.length > maxUncached &&
        maxUncached > 0
      ) {
        const preferred = uncachedPool
          .filter((entry) => entry.streamer.preferred)
          .sort(comparePriority);
        const nonPreferred = uncachedPool.filter((entry) => !entry.streamer.preferred);
        const chosen = preferred.slice(0, maxUncached);
        const remaining = maxUncached - chosen.length;
        if (remaining > 0 && nonPreferred.length > 0) {
          const start = this.uncachedCursor % nonPreferred.length;
          for (let i = 0; i < Math.min(remaining, nonPreferred.length); i += 1) {
            chosen.push(nonPreferred[(start + i) % nonPreferred.length]!);
          }
          this.uncachedCursor = (start + Math.min(remaining, nonPreferred.length)) % nonPreferred.length;
        }
        selectedUncached = chosen;
      }
    }

    const workQueue: Array<{
      streamer: StreamerConfig;
      handle: string;
      cachedRoomId: string | null;
    }> = [
      ...cachedQueue,
      ...selectedUncached.map((entry) => ({ ...entry, cachedRoomId: null })),
    ];
    let nextIndex = 0;

    const wafActive = (): boolean =>
      Date.now() <
      Math.max(
        this.wafCooldownUntil,
        this.options.roomCache?.isWafBlocked() ? Date.now() + 1 : 0,
      );

    const worker = async (): Promise<void> => {
      while (true) {
        if (wafAborted || generation !== this.generation) return;
        const index = nextIndex++;
        const item = workQueue[index];
        if (!item) return;
        const { streamer, handle, cachedRoomId } = item;

        // During an Akamai WAF cooldown on www.tiktok.com, still refresh handles
        // with a known roomId via webcast.tiktok.com, and skip uncached scrapes.
        if (wafActive() && !cachedRoomId) {
          failures += 1;
          continue;
        }

        if (requestDelayMs > 0 && requestCount > 0 && !cachedRoomId) {
          await new Promise<void>((resolve) => setTimeout(resolve, requestDelayMs));
        }
        if (generation !== this.generation) return;
        if (webhookStatus(handle) !== undefined) continue;
        requestCount += 1;

        // Per-streamer sessions win over the global online account (#95).
        const cookie = streamer.tiktok_account
          ? (this.options.streamerCookie?.(streamer) ?? defaultCookie)
          : defaultCookie;
        const skipApiLive = Date.now() < this.apiLiveSkipUntil || consecutiveApiLiveEmpty >= 10;
        const result = await fetchTikTokRoomPayload({
          handle,
          cookie,
          userAgent: this.options.userAgent || TIKTOK_USER_AGENT,
          timeoutMs: 8_000,
          statusOnly: true,
          skipApiLive,
          roomCache: this.options.roomCache,
          cachedRoomId,
        });
        if (generation !== this.generation) return;
        if (webhookStatus(handle) !== undefined) {
          this.updateOrionRoom(handle);
          continue;
        }
        if (result.apiLiveEmpty) {
          consecutiveApiLiveEmpty += 1;
          apiLiveEmptyTotal += 1;
        } else if (result.ok) {
          consecutiveApiLiveEmpty = 0;
        }
        if (result.rateLimited || result.wafBlocked || result.status === 403 || result.status === 429) {
          consecutiveWafBlocks += 1;
          failures += 1;
          if (result.rateLimited || consecutiveWafBlocks >= 3) {
            wafAborted = true;
            const stepIndex = Math.min(
              this.wafStrikeCount,
              TIKTOK_WAF_COOLDOWN_STEPS_MS.length - 1,
            );
            wafCooldownMs = TIKTOK_WAF_COOLDOWN_STEPS_MS[stepIndex]!;
            this.wafStrikeCount += 1;
            this.wafCooldownUntil = Date.now() + wafCooldownMs;
            this.options.roomCache?.markWafBlocked(wafCooldownMs);
            return;
          }
          continue;
        }
        if (!result.ok || !result.payload) {
          failures += 1;
          continue;
        }
        consecutiveWafBlocks = 0;
        if (!cachedRoomId) {
          this.wafStrikeCount = 0;
        }
        const { live } = extractRoomIdAndLiveFromPayload(result.payload);
        this.lastCheckedAt.set(handle, Date.now());
        if (live !== null) {
          checked.set(handle, live);
          if (!live) {
            this.options.roomCache?.invalidateHandle(handle);
          }
        } else {
          failures += 1;
        }
      }
    };

    if (workQueue.length > 0) {
      await Promise.all(
        Array.from({ length: Math.min(TIKTOK_POLL_CONCURRENCY, workQueue.length) }, () => worker()),
      );
    }

    if (generation !== this.generation) return;
    if (apiLiveEmptyTotal >= 15) {
      this.apiLiveSkipUntil = Date.now() + TIKTOK_API_LIVE_SKIP_MS;
    }

    this.setStatuses(mergedStatuses());
    if (wafAborted) {
      const unchecked = Math.max(0, streamers.length - checked.size);
      const cooldownMinutes = Math.round(wafCooldownMs / 60_000);
      this.logError(
        `TikTok WAF HTTP 403/429 – Online-Monitor pausiert uncached Checks für ${cooldownMinutes} Min. (${unchecked}/${streamers.length} übersprungen)`,
      );
    } else if (failures > 0) {
      this.logError(`${failures}/${pending.length} TikTok-Checks fehlgeschlagen`);
    }
  }

  private logError(message: string): void {
    const now = Date.now();
    if (now - this.lastErrorLog < 300_000) return;
    this.lastErrorLog = now;
    this.options.logger.warn({ err: message }, 'Online-Monitor: Abruf fehlgeschlagen');
  }
}

export function parseOnlineStatuses(payload: unknown): Map<string, boolean> {
  const result = new Map<string, boolean>();

  const setStatus = (handle: unknown, live: unknown): void => {
    if (typeof handle !== 'string') return;
    const normalized = normalizeHandle(handle);
    if (!normalized || METADATA_KEYS.has(normalized)) return;
    const parsed = parseLiveValue(live);
    if (parsed !== null) result.set(normalized, parsed);
  };

  const liveOf = (record: Record<string, unknown>): unknown =>
    record.live ?? record.is_live ?? record.isLive ?? record.online ?? record.status;

  const handleRecord = (record: Record<string, unknown>): void => {
    if (parseLiveValue(record.is_tracking_active) === false) return;
    const liveValue = liveOf(record);
    const handleValue =
      record.tiktok ??
      record.handle ??
      record.uniqueId ??
      record.unique_id ??
      record.username ??
      record.name ??
      record.id;
    if (handleValue !== undefined && liveValue !== undefined) {
      setStatus(handleValue, liveValue);
    }
  };

  const visit = (value: unknown, depth = 0): void => {
    if (depth > 5 || value === null || value === undefined) return;
    if (Array.isArray(value)) {
      for (const item of value) {
        if (!item || typeof item !== 'object') continue;
        const record = item as Record<string, unknown>;
        const before = result.size;
        handleRecord(record);
        if (result.size === before) {
          visit(record.data ?? record.streamer ?? record.user, depth + 1);
        }
      }
      return;
    }
    if (typeof value !== 'object') return;

    const record = value as Record<string, unknown>;
    // A single streamer object (not a map): use its own handle directly.
    if (
      (record.username || record.uniqueId || record.unique_id || record.tiktok || record.handle) &&
      (record.live !== undefined ||
        record.is_live !== undefined ||
        record.isLive !== undefined ||
        record.online !== undefined ||
        record.status !== undefined)
    ) {
      handleRecord(record);
      return;
    }

    for (const key of CONTAINER_KEYS) {
      if (key in record) visit(record[key], depth + 1);
    }

    for (const [key, item] of Object.entries(record)) {
      if (CONTAINER_KEYS.includes(key as (typeof CONTAINER_KEYS)[number])) continue;
      if (METADATA_KEYS.has(key.toLowerCase())) continue;
      if (typeof item === 'boolean') {
        setStatus(key, item);
      } else if (typeof item === 'string' || typeof item === 'number') {
        setStatus(key, item);
      } else if (item && typeof item === 'object' && !Array.isArray(item)) {
        const nested = item as Record<string, unknown>;
        const liveValue = liveOf(nested);
        if (liveValue !== undefined) setStatus(key, liveValue);
        else handleRecord(nested);
      }
    }
  };

  visit(payload);
  return result;
}

function parseLiveValue(value: unknown): boolean | null {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value === 1 ? true : value === 0 ? false : null;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (TRUE_VALUES.has(normalized)) return true;
    if (FALSE_VALUES.has(normalized)) return false;
  }
  return null;
}
