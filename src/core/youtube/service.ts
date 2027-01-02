import { AsyncLock } from '../../utils/process.js';
import { randomUUID } from 'node:crypto';
import { AppError, ValidationError, toErrorMessage } from '../../utils/errors.js';
import {
  BroadcastTemplateSchema,
  StreamerSchema,
  resolveYouTubeAutoStartMode,
  resolveYouTubeAutoStopMode,
  type AssistFallbackMode,
  type PreferredAutoMode,
  type StreamerConfig,
} from '../config/schema.js';
import type { YouTubeStreamStartContext } from '../supervisor/sink-controller.js';
import { timestampEntry, timestampLines, type TimestampEntry } from './timestamps.js';
import { buildBroadcastMetadata, patchTimestamps } from './metadata-builder.js';
import { renderYouTubeThumbnailSlatePng } from './thumbnail-slate.js';
import {
  automationPolicy,
  isWithinAutoStartWindow,
  pickBroadcastToStart,
  pickBroadcastsToComplete,
  type AutomationPolicy,
  type AutomationSettings,
} from './automation.js';
import { YouTubeBroadcastManager } from './broadcast-manager.js';
import {
  getBroadcast,
  listBroadcasts,
  setBroadcastThumbnail,
  updateBroadcast,
  type LiveBroadcastResource,
  type LiveStreamResource,
} from './client.js';
import { YouTubeOAuthSession } from './oauth-session.js';
import { YouTubeQuotaTracker } from './quota-tracker.js';
import {
  mapBroadcast,
  maskStreamKey,
  type BroadcastList,
  type BroadcastSummary,
  type BroadcastTransition,
  type CallbackResult,
  type CreateBroadcastInput,
  type UpdateBroadcastInput,
  type YouTubeAssistHint,
  type YouTubeAuthServiceOptions,
  type YouTubeAutomationEventKind,
  type YouTubeAutomationHistoryEntry,
  type YouTubeAutomationRuntimeState,
  type YouTubeAutomationStatus,
  type YouTubeLiveChatPage,
  type YouTubePendingStopTimerView,
  type YouTubeQuotaStatus,
  type YouTubeStatus,
} from './service-types.js';

export type {
  AutoLiveRuntimeContext,
  BroadcastList,
  BroadcastSummary,
  BroadcastTransition,
  CallbackResult,
  CreateBroadcastInput,
  UpdateBroadcastInput,
  YouTubeAssistHint,
  YouTubeAuthConfig,
  YouTubeAuthServiceOptions,
  YouTubeAutomationEventKind,
  YouTubeAutomationHistoryEntry,
  YouTubeAutomationRuntimeState,
  YouTubeAutomationStatus,
  YouTubeLiveChatMessage,
  YouTubeLiveChatPage,
  YouTubePendingStartDelayView,
  YouTubePendingStopTimerView,
  YouTubeQuotaStatus,
  YouTubeStatus,
  YouTubeSuppressedStreamerView,
} from './service-types.js';

/**
 * Single-account YouTube OAuth, broadcast management, quota tracking,
 * and AutoLive automation facade. Composes focused modules:
 * - {@link YouTubeOAuthSession} (PKCE, refresh, disconnect)
 * - {@link YouTubeQuotaTracker} (daily API quota & auto-update credits)
 * - {@link YouTubeBroadcastManager} (broadcast CRUD, cache, transitions, live chat)
 */
export class YouTubeAuthService {
  private readonly quota: YouTubeQuotaTracker;
  private readonly oauth: YouTubeOAuthSession;
  private readonly broadcastMgr: YouTubeBroadcastManager;
  private readonly inFlightStarts = new Map<string, Promise<void>>();
  private readonly activeBroadcastByKey = new Map<
    string,
    {
      broadcastId: string;
      streamId: string;
      title: string;
      description: string;
      scheduledStart: string;
      actualStart: string;
      status: string;
      relayManaged: boolean;
      lastStreamerId: string | null;
      lastMetadataUpdateAt: number;
      lastThumbnailUpdateAt: number;
      timeline: TimestampEntry[];
      outputStopped: boolean;
    }
  >();
  private readonly metadataLock = new AsyncLock();
  private readonly beforeAttach = new Map<string, TimestampEntry[]>();
  private readonly onAir = new Map<string, TimestampEntry>();
  private readonly timestampTimers = new Map<string, NodeJS.Timeout>();
  private readonly pendingStopTimers = new Map<
    string,
    {
      timer: NodeJS.Timeout;
      executeAt: number;
      broadcastId: string | null;
      mode: 'delay' | 'idle_only';
    }
  >();
  private readonly automationHistory: YouTubeAutomationHistoryEntry[] = [];
  private assistHint: YouTubeAssistHint | null = null;
  private assistHintStreamKey: string | null = null;
  private lastWindowBlockedAt = 0;
  private readonly now: () => number;
  private readonly sleepFn: (ms: number) => Promise<void>;

  constructor(private readonly options: YouTubeAuthServiceOptions) {
    this.now = options.now ?? Date.now;
    this.sleepFn =
      options.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.quota = new YouTubeQuotaTracker({
      now: this.now,
      dailyCreditLimit: () => options.automation?.()?.metadata_daily_credit_limit ?? 2000,
    });
    this.oauth = new YouTubeOAuthSession({
      config: options.config,
      store: options.store,
      logger: options.logger,
      now: this.now,
      onReconnectRequired: options.onReconnectRequired,
      onDisconnect: () => {
        this.broadcastMgr.clear();
        this.clearTimestamps();
        this.activeBroadcastByKey.clear();
        for (const pending of this.pendingStopTimers.values()) clearTimeout(pending.timer);
        this.pendingStopTimers.clear();
        this.assistHint = null;
        this.assistHintStreamKey = null;
      },
    });
    this.broadcastMgr = new YouTubeBroadcastManager({
      logger: options.logger,
      now: this.now,
      sleep: this.sleepFn,
      accessToken: () => this.oauth.accessToken(),
      quota: this.quota,
      automation: options.automation,
      broadcasts: options.broadcasts,
      defaults: {
        privacy: options.automation?.()?.default_privacy ?? 'private',
        dvr: options.automation?.()?.default_dvr ?? true,
      },
      getAssistHint: () => this.assistHint,
      clearAssistHint: () => {
        this.assistHint = null;
        this.assistHintStreamKey = null;
      },
      recordAutomationEvent: (input) => this.recordAutomationEvent(input),
    });
  }

  get configured(): boolean {
    return this.oauth.configured;
  }

  private recordQuota(totalUnits: number, autoUpdateUnits = 0): void {
    this.quota.recordQuota(totalUnits, autoUpdateUnits);
  }

  private markQuotaIfExhausted(error: unknown): void {
    this.quota.markQuotaIfExhausted(error);
  }

  private canSpendAutoCredits(cost: number, dailyLimit: number): boolean {
    return this.quota.canSpendAutoCredits(cost, dailyLimit);
  }

  quotaStatus(): YouTubeQuotaStatus {
    return this.quota.status();
  }

  quotaTracker(): YouTubeQuotaTracker {
    return this.quota;
  }

  /** Returns the broadcast associated with the current sink key. */
  activeBroadcastId(streamKey: string): string | null {
    return this.activeBroadcastByKey.get(streamKey)?.broadcastId ?? null;
  }

  /**
   * Resolves an access token and cached/fetched `activeLiveChatId` for posting
   * messages to a YouTube Live Chat (1 quota unit on cache miss).
   */
  async resolveLiveChatTarget(
    broadcastId: string,
  ): Promise<{ accessToken: string; liveChatId: string } | null> {
    if (!broadcastId) return null;
    const accessToken = await this.oauth.accessToken();
    let liveChatId = this.broadcastMgr.liveChatIdCache.get(broadcastId) ?? null;
    if (!liveChatId) {
      const { fetchActiveLiveChatId } = await import('./client.js');
      liveChatId = await fetchActiveLiveChatId(accessToken, broadcastId);
      this.quota.recordQuota(1);
      if (liveChatId) {
        this.broadcastMgr.liveChatIdCache.set(broadcastId, liveChatId);
      }
    }
    if (!liveChatId) return null;
    return { accessToken, liveChatId };
  }

  begin(redirectUriOverride?: string): { url: string } {
    return this.oauth.begin(redirectUriOverride);
  }

  complete(params: { code?: string; state?: string; error?: string }): Promise<CallbackResult> {
    return this.oauth.complete(params);
  }

  disconnect(): Promise<void> {
    return this.oauth.disconnect();
  }

  accessToken(): Promise<string> {
    return this.oauth.accessToken();
  }

  broadcasts(): Promise<BroadcastList> {
    return this.broadcastMgr.broadcasts();
  }

  createBroadcast(input: CreateBroadcastInput, streamerKey?: string): Promise<BroadcastSummary> {
    return this.broadcastMgr.createBroadcast(input, streamerKey);
  }

  updateBroadcastById(id: string, patch: UpdateBroadcastInput): Promise<BroadcastSummary> {
    return this.metadataLock.run(() => this.broadcastMgr.updateBroadcastById(id, patch));
  }

  publishBroadcast(id: string): Promise<BroadcastSummary> {
    return this.broadcastMgr.publishBroadcast(id);
  }

  setBroadcastThumbnail(
    id: string,
    imageBuffer: Buffer,
    mimeType: string,
  ): Promise<{ ok: boolean; thumbnail_url: string | null }> {
    return this.broadcastMgr.setBroadcastThumbnail(id, imageBuffer, mimeType);
  }

  async transitionBroadcastById(
    id: string,
    status: BroadcastTransition,
  ): Promise<{ ok: true; status: BroadcastTransition }> {
    if (status === 'complete') {
      for (const [key, session] of this.activeBroadcastByKey) {
        if (session.broadcastId === id) await this.flushTimestamps(key, true);
      }
    }
    const result = await this.broadcastMgr.transitionBroadcastById(id, status);
    if (status === 'complete') {
      for (const [key, session] of this.activeBroadcastByKey) {
        if (session.broadcastId !== id) continue;
        this.cancelTimestampTimer(key);
        this.activeBroadcastByKey.delete(key);
      }
    }
    return result;
  }

  deleteBroadcastById(id: string): Promise<void> {
    return this.broadcastMgr.deleteBroadcastById(id);
  }

  assignBroadcast(id: string, streamerId: string): Promise<{ ok: true; stream_status: string | null }> {
    return this.broadcastMgr.assignBroadcast(id, streamerId);
  }

  liveChatMessages(broadcastId: string, pageToken?: string): Promise<YouTubeLiveChatPage> {
    return this.broadcastMgr.liveChatMessages(broadcastId, pageToken);
  }

  private transitionWithRetry(
    token: string,
    broadcastId: string,
    status: BroadcastTransition,
    initialStatus?: string,
  ): Promise<{ attempts: number; actualStart?: string }> {
    return this.broadcastMgr.transitionWithRetry(token, broadcastId, status, initialStatus);
  }

  private findStreamForKey(token: string, streamKey: string): Promise<LiveStreamResource | null> {
    return this.broadcastMgr.findStreamForKey(token, streamKey);
  }

  private rememberCachedBroadcasts(now = this.now()): void {
    this.broadcastMgr.rememberCachedBroadcasts(now);
  }

  private get autoUpdateCreditsUsedToday(): number {
    return this.quota.status().auto_update_used_today;
  }

  private get broadcastsCache(): { at: number; data: BroadcastList } | null {
    return this.broadcastMgr.broadcastsCache;
  }

  private set broadcastsCache(val: { at: number; data: BroadcastList } | null) {
    this.broadcastMgr.broadcastsCache = val;
  }

  private get recentBroadcasts() {
    return this.broadcastMgr.recentBroadcasts;
  }

  private get recentTransitions() {
    return this.broadcastMgr.recentTransitions;
  }

  dispose(): void {
    this.clearTimestamps();
    this.activeBroadcastByKey.clear();
    this.oauth.dispose();
    for (const pending of this.pendingStopTimers.values()) clearTimeout(pending.timer);
    this.pendingStopTimers.clear();
  }

  /** The compositor has received an acknowledgement from the video pipe. */
  onSourceOutput(key: string, streamer: Pick<StreamerConfig, 'id' | 'name' | 'tiktok'> | null): void {
    if (!this.configured || !streamer || !key) {
      this.onAir.delete(key);
      return;
    }
    const entry = timestampEntry(streamer, this.now());
    this.onAir.set(key, entry);
    if (!this.timestampTemplate(key)) return;
    const session = this.activeBroadcastByKey.get(key);
    if (session && !session.outputStopped) {
      this.appendTimestamp(key, entry);
    } else {
      // The sink starts producing frames before the YouTube startup hook runs.
      const waiting = this.beforeAttach.get(key) ?? [];
      if (waiting.at(-1)?.id !== entry.id) waiting.push(entry);
      this.beforeAttach.set(key, waiting);
    }
  }

  private timestampTemplate(key: string) {
    const settings = this.options.automation?.();
    const template = settings?.broadcast_template;
    if (!template?.description_modules.some((mod) => mod.enabled && mod.kind === 'timestamps') ||
        this.effectiveMetadataMode(settings) === 'off') return;
    const policy = this.policy();
    if (!policy.autoTransition) return;
    const session = this.activeBroadcastByKey.get(key);
    if (session && policy.mode === 'relay_only' && !this.options.isAssistMode?.() &&
        !this.options.broadcasts?.get(session.broadcastId)) return;
    return template;
  }

  refreshTimestampSettings(): void {
    for (const [key, session] of this.activeBroadcastByKey) {
      this.cancelTimestampTimer(key);
      if (session.outputStopped || !this.timestampTemplate(key)) continue;
      const current = this.onAir.get(key);
      if (current) this.appendTimestamp(key, current);
      if (session.timeline.length) this.scheduleTimestamps(key);
    }
  }

  private appendTimestamp(key: string, entry: TimestampEntry): void {
    const session = this.activeBroadcastByKey.get(key);
    if (!session || session.timeline.at(-1)?.id === entry.id) return;
    session.timeline.push(entry);
    this.options.broadcasts?.saveTimeline(session.broadcastId, session.timeline);
    this.scheduleTimestamps(key);
  }

  private clearTimestamps(): void {
    for (const timer of this.timestampTimers.values()) clearTimeout(timer);
    this.timestampTimers.clear();
    this.beforeAttach.clear();
    this.onAir.clear();
  }

  private cancelTimestampTimer(key: string): void {
    clearTimeout(this.timestampTimers.get(key));
    this.timestampTimers.delete(key);
  }

  private scheduleTimestamps(key: string, delayMs?: number): void {
    if (this.timestampTimers.has(key)) return;
    const session = this.activeBroadcastByKey.get(key);
    if (!session) return;
    const interval = (this.options.automation?.()?.metadata_update_cooldown_seconds ?? 120) * 1000;
    const remaining = session.lastMetadataUpdateAt + interval - this.now();
    const timer = setTimeout(() => {
      void this.flushTimestamps(key, false, timer);
    }, delayMs ?? (remaining > 0 ? remaining : interval));
    timer.unref();
    this.timestampTimers.set(key, timer);
  }

  private async flushTimestamps(key: string, final: boolean, timer?: NodeJS.Timeout): Promise<void> {
    const session = this.activeBroadcastByKey.get(key);
    if (!session?.timeline.length) return;
    const retry = (ms?: number) => {
      if (!final && session === this.activeBroadcastByKey.get(key) && this.timestampTemplate(key)) {
        this.scheduleTimestamps(key, ms);
      }
    };
    await this.metadataLock.run(async () => {
      // Consume the pending timer under the same lock as template writes and final sync.
      const pending = this.timestampTimers.get(key);
      if (!pending || (timer && pending !== timer) || session !== this.activeBroadcastByKey.get(key)) return;
      this.cancelTimestampTimer(key);
      if (!this.timestampTemplate(key)) return;
      const settings = this.options.automation?.();
      const remaining = session.lastMetadataUpdateAt +
        (settings?.metadata_update_cooldown_seconds ?? 120) * 1000 - this.now();
      if (!final && remaining > 0) return retry(remaining);
      if (!this.canSpendAutoCredits(50, settings?.metadata_daily_credit_limit ?? 2000)) return retry();

      try {
        const token = await this.accessToken();
        // Re-read Studio edits and the authoritative start time before patching only the list.
        const live = await getBroadcast(token, session.broadcastId);
        this.recordQuota(1);
        const template = this.timestampTemplate(key);
        if (!template || session !== this.activeBroadcastByKey.get(key)) return;
        if (!live || live.id !== session.broadcastId || live.status?.lifeCycleStatus === 'complete' ||
            live.contentDetails?.boundStreamId !== session.streamId) return;
        if (live.status?.lifeCycleStatus !== 'live' || !live.snippet?.actualStartTime) return retry();
        session.actualStart = live.snippet.actualStartTime;
        const description = live.snippet.description ?? '';
        const lines = timestampLines(session.timeline, Date.parse(session.actualStart));
        const updated = patchTimestamps(description, template, lines);
        session.description = description;
        if (description === updated) return;
        await updateBroadcast(token, session.broadcastId, {
          snippet: {
            scheduledStartTime: live.snippet.scheduledStartTime ?? session.scheduledStart,
            description: updated,
          },
        });
        this.recordQuota(50, 50);
        session.description = updated;
        session.lastMetadataUpdateAt = this.now();
        this.options.broadcasts?.updateMetadataTracking(session.broadcastId, {
          last_metadata_update_at: session.lastMetadataUpdateAt,
          actual_start: session.actualStart,
        });
        this.broadcastsCache = null;
      } catch (error) {
        this.markQuotaIfExhausted(error);
        this.options.logger.warn(
          { err: toErrorMessage(error), broadcast: session.broadcastId },
          'YouTube-Zeitstempel konnten nicht aktualisiert werden',
        );
        retry();
      }
    });
  }

  private effectiveMetadataMode(
    settings?: AutomationSettings,
  ): 'on_streamer_change' | 'always_on_start' | 'off' {
    if (settings?.auto_update_metadata === false) return 'off';
    return settings?.metadata_update_mode ?? 'on_streamer_change';
  }

  private policy(): AutomationPolicy {
    return automationPolicy(
      this.options.automation?.() ?? {
        auto_transition: true,
        auto_mode: 'relay_only',
        auto_start: true,
        auto_stop: true,
        default_privacy: 'unlisted',
        default_dvr: true,
      },
      this.now(),
    );
  }

  private get defaults(): { privacy: 'public' | 'unlisted' | 'private'; dvr: boolean } {
    const settings = this.options.automation?.();
    return {
      privacy: settings?.default_privacy ?? 'unlisted',
      dvr: settings?.default_dvr ?? true,
    };
  }

  status(): YouTubeStatus {
    const record = this.options.store.read();
    return {
      configured: this.configured,
      connected: Boolean(record),
      account: record?.account ?? { channel_id: '', channel_title: '' },
      scopes: record?.tokens.scope ? record.tokens.scope.split(/\s+/).filter(Boolean) : [],
      connected_at: record?.connected_at || null,
      expires_at: record ? new Date(record.tokens.expiry_date).toISOString() : null,
      automation: this.automationStatus(),
    };
  }

  automationStatus(): YouTubeAutomationStatus {
    const settings = this.options.automation?.() ?? {
      auto_transition: true,
      auto_mode: 'relay_only' as const,
      auto_start: true,
      auto_stop: true,
      auto_create_broadcast: false,
      default_privacy: 'unlisted' as const,
      default_dvr: true,
    };
    const metaMode = this.effectiveMetadataMode(settings);
    const autoStartMode = resolveYouTubeAutoStartMode(settings.auto_start);
    const autoStopMode = resolveYouTubeAutoStopMode(settings.auto_stop);
    return {
      mode: settings.auto_transition ? (settings.auto_mode ?? 'relay_only') : 'off',
      auto_transition: settings.auto_transition,
      auto_start: autoStartMode !== 'off',
      auto_stop: autoStopMode !== 'off',
      auto_start_mode: autoStartMode,
      auto_stop_mode: autoStopMode,
      auto_start_window_minutes: settings.auto_start_window_minutes ?? 30,
      auto_start_delay_seconds: settings.auto_start_delay_seconds ?? 0,
      auto_stop_delay_seconds: settings.auto_stop_delay_seconds ?? 0,
      auto_stop_idle_minutes: settings.auto_stop_idle_minutes ?? 15,
      auto_transition_retries: settings.auto_transition_retries ?? 2,
      auto_transition_backoff_seconds: settings.auto_transition_backoff_seconds ?? 3,
      auto_start_time_window: settings.auto_start_time_window ?? {
        enabled: false,
        days: [0, 1, 2, 3, 4, 5, 6],
        start_time: '18:00',
        end_time: '23:00',
        timezone: 'Europe/Berlin',
      },
      auto_stop_on_window_end: Boolean(settings.auto_stop_on_window_end),
      auto_create_broadcast: Boolean(settings.auto_create_broadcast),
      auto_update_metadata: metaMode !== 'off',
      metadata_update_mode: metaMode,
      metadata_time_mode: settings.metadata_time_mode ?? 'broadcast_start',
      metadata_preserve_live_on_reconnect: settings.metadata_preserve_live_on_reconnect ?? true,
      metadata_update_cooldown_seconds: settings.metadata_update_cooldown_seconds ?? 120,
      auto_thumbnail: settings.auto_thumbnail ?? true,
      auto_thumbnail_on_switch: settings.auto_thumbnail_on_switch ?? false,
      metadata_daily_credit_limit: settings.metadata_daily_credit_limit ?? 2000,
      default_privacy: settings.default_privacy ?? 'unlisted',
      default_dvr: settings.default_dvr ?? true,
      quota: this.quotaStatus(),
    };
  }

  automationState(): YouTubeAutomationRuntimeState {
    const now = this.now();
    const settings = this.options.automation?.();
    const ctx = this.options.autoLiveContext?.();
    const autoStartMode = resolveYouTubeAutoStartMode(settings?.auto_start);
    const enforceWindow =
      autoStartMode === 'window_only' ||
      (autoStartMode === 'always' && Boolean(settings?.auto_start_time_window?.enabled));
    const withinWindow = enforceWindow
      ? isWithinAutoStartWindow(settings?.auto_start_time_window, now)
      : true;
    const pendingStopTimers: YouTubePendingStopTimerView[] = [];
    for (const [key, entry] of this.pendingStopTimers) {
      pendingStopTimers.push({
        stream_key_masked: maskStreamKey(key),
        broadcast_id: entry.broadcastId,
        execute_at: new Date(entry.executeAt).toISOString(),
        remaining_seconds: Math.max(0, Math.ceil((entry.executeAt - now) / 1000)),
        mode: entry.mode,
      });
    }
    const lastTransition =
      this.automationHistory.find(
        (item) =>
          item.kind === 'transition_live' ||
          item.kind === 'transition_complete' ||
          item.kind === 'transition_failed' ||
          item.kind === 'broadcast_created',
      ) ?? null;
    const configuredMode: PreferredAutoMode =
      ctx?.autoLiveMode ?? (this.options.isAssistMode?.() ? 'assist' : 'off');
    const fallbackMode: AssistFallbackMode = ctx?.assistFallbackMode ?? 'off';
    const effectiveMode: PreferredAutoMode = configuredMode;
    return {
      auto_live_mode: configuredMode,
      effective_mode: effectiveMode,
      assist_active: ctx?.assistActive ?? Boolean(this.options.isAssistMode?.()),
      assist_streamer_id: ctx?.assistStreamerId ?? null,
      assist_fallback_active: ctx?.assistFallbackActive ?? false,
      assist_fallback_mode: fallbackMode,
      within_start_window: ctx?.windowActive ?? withinWindow,
      window_opens_at: ctx?.windowOpensAt ?? null,
      window_closes_at: ctx?.windowClosesAt ?? null,
      pending_start_delays: ctx?.pendingStartDelays ?? [],
      pending_stop_timers: pendingStopTimers,
      suppressed_streamers: ctx?.suppressedStreamers ?? [],
      quota: this.quotaStatus(),
      assist_hint: this.assistHint ? { ...this.assistHint } : null,
      last_transition: lastTransition,
      history: [...this.automationHistory],
    };
  }

  recordAutomationEvent(input: {
    kind: YouTubeAutomationEventKind;
    broadcast_id?: string | null;
    broadcast_title?: string | null;
    streamer_id?: string | null;
    reason: string;
    message: string;
    delay_seconds?: number;
    attempts?: number;
    status?: 'ok' | 'pending' | 'warning' | 'error';
  }): YouTubeAutomationHistoryEntry {
    const entry: YouTubeAutomationHistoryEntry = {
      id: randomUUID(),
      timestamp: new Date(this.now()).toISOString(),
      kind: input.kind,
      broadcast_id: input.broadcast_id ?? null,
      broadcast_title: input.broadcast_title ?? null,
      streamer_id: input.streamer_id ?? null,
      reason: input.reason,
      message: input.message,
      delay_seconds: input.delay_seconds ?? 0,
      attempts: input.attempts ?? 1,
      status: input.status ?? 'ok',
    };
    this.automationHistory.unshift(entry);
    if (this.automationHistory.length > 50) {
      this.automationHistory.length = 50;
    }
    this.options.onAutomationEvent?.(entry, this.automationState());
    return entry;
  }

  async onStreamStarted(
    streamKey: string,
    context?: YouTubeStreamStartContext,
  ): Promise<void> {
    if (!streamKey || !this.configured || !this.options.store.read()) return;
    this.cancelPendingStop(streamKey, 'stream_restarted');
    const existingFlight = this.inFlightStarts.get(streamKey);
    if (existingFlight) return existingFlight;

    const task = this.runOnStreamStarted(streamKey, context).finally(() => {
      if (this.inFlightStarts.get(streamKey) === task) this.inFlightStarts.delete(streamKey);
    });
    this.inFlightStarts.set(streamKey, task);
    return task;
  }

  private cancelPendingStop(streamKey: string, reason: string): void {
    const pending = this.pendingStopTimers.get(streamKey);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.pendingStopTimers.delete(streamKey);
    this.recordAutomationEvent({
      kind: 'auto_stop_cancelled',
      broadcast_id: pending.broadcastId,
      reason,
      message: 'Geplanter Auto-Stop abgebrochen – Stream wieder aktiv.',
      status: 'ok',
    });
  }

  private async runOnStreamStarted(
    streamKey: string,
    context?: YouTubeStreamStartContext,
  ): Promise<void> {
    const settings = this.options.automation?.();
    const policy = this.policy();
    const assistMode = Boolean(this.options.isAssistMode?.());
    const autoCreate = !assistMode && Boolean(settings?.auto_create_broadcast);
    if (!policy.autoTransition) return;

    if (!assistMode && policy.autoStartMode === 'window_only' && !policy.withinWindow) {
      const now = this.now();
      if (now - this.lastWindowBlockedAt >= 60_000) {
        this.lastWindowBlockedAt = now;
        this.recordAutomationEvent({
          kind: 'window_blocked',
          streamer_id: context?.streamer?.id ?? null,
          reason: 'outside_time_window',
          message: 'YouTube Auto-Start übersprungen (außerhalb des konfigurierten Zeitfensters).',
          status: 'warning',
        });
      }
      return;
    }

    if (!assistMode && !policy.autoStart && !autoCreate) return;

    const managedIds =
      !assistMode && policy.mode === 'relay_only'
        ? (this.options.broadcasts?.ids() ?? new Set<string>())
        : undefined;
    if (!assistMode && policy.mode === 'relay_only' && !autoCreate && (!managedIds || managedIds.size === 0)) {
      return;
    }

    try {
      const token = await this.accessToken();
      const stream = await this.findStreamForKey(token, streamKey);
      if (!stream) return;
      const broadcasts = await listBroadcasts(token);
      this.recordQuota(1);

      const active = broadcasts.find(
        (item) =>
          item.contentDetails?.boundStreamId === stream.id &&
          ['live', 'testing'].includes(item.status?.lifeCycleStatus ?? ''),
      );
      if (assistMode) {
        const target =
          active ??
          broadcasts.find(
            (item) =>
              item.contentDetails?.boundStreamId === stream.id &&
              ['ready', 'created'].includes(item.status?.lifeCycleStatus ?? ''),
          );
        if (!target) return;
        const targetStatus = target.status?.lifeCycleStatus ?? 'created';
        const session = this.rememberActiveSession(
          streamKey,
          stream.id,
          target,
          managedIds?.has(target.id) ?? true,
        );
        const metaMode = this.effectiveMetadataMode(settings);
        const preserveLive = settings?.metadata_preserve_live_on_reconnect ?? true;
        if (context?.streamer && metaMode !== 'off') {
          const trackedStreamerId = this.options.broadcasts?.get(target.id)?.streamer_id ?? null;
          const prevStreamerId = session.lastStreamerId ?? trackedStreamerId;
          const streamerChanged =
            prevStreamerId === null || prevStreamerId !== context.streamer.id;
          const isAlreadyLive = targetStatus === 'live';
          const allowMeta =
            metaMode === 'always_on_start'
              ? !isAlreadyLive || !preserveLive || streamerChanged
              : metaMode === 'on_streamer_change' && (streamerChanged || !isAlreadyLive);
          const allowThumb = Boolean(
            (settings?.auto_thumbnail ?? true) && settings?.auto_thumbnail_on_switch && allowMeta,
          );
          if (allowMeta || allowThumb) {
            await this.syncBroadcastMetadataAndThumbnail(token, streamKey, context, {
              updateMetadata: allowMeta,
              uploadThumbnail: allowThumb,
              bypassCooldown: false,
            });
          } else if (!session.lastStreamerId) {
            session.lastStreamerId = context.streamer.id;
          }
        }
        if (targetStatus === 'testing' || targetStatus === 'ready') {
          const title = target.snippet?.title ?? 'Broadcast';
          const message =
            targetStatus === 'testing'
              ? `Assist: Broadcast „${title}“ ist im Status „testing“ – bereit zum Live-Schalten.`
              : `Assist: Broadcast „${title}“ ist bereit („ready“) – bei Bedarf jetzt live gehen.`;
          this.assistHint = {
            broadcast_id: target.id,
            broadcast_title: title,
            status: targetStatus,
            message,
            suggested_action: 'go_live',
            detected_at: new Date(this.now()).toISOString(),
          };
          this.assistHintStreamKey = streamKey;
          this.recordAutomationEvent({
            kind: 'assist_hint',
            broadcast_id: target.id,
            broadcast_title: title,
            streamer_id: context?.streamer?.id ?? null,
            reason: `assist_${targetStatus}`,
            message,
            status: 'warning',
          });
        } else if (targetStatus === 'live' && this.assistHint?.broadcast_id === target.id) {
          this.assistHint = null;
          this.assistHintStreamKey = null;
        }
        return;
      }

      if (active) {
        const session = this.rememberActiveSession(
          streamKey,
          stream.id,
          active,
          managedIds?.has(active.id) ?? true,
        );
        const metaMode = this.effectiveMetadataMode(settings);
        const preserveLive = settings?.metadata_preserve_live_on_reconnect ?? true;
        if (context?.streamer) {
          const trackedStreamerId = this.options.broadcasts?.get(active.id)?.streamer_id ?? null;
          const prevStreamerId = session.lastStreamerId ?? trackedStreamerId;
          if (!prevStreamerId) {
            // Hydrate ownership of an already-live broadcast so future reconnects know its owner.
            session.lastStreamerId = context.streamer.id;
            this.options.broadcasts?.updateMetadataTracking(active.id, {
              streamer_id: context.streamer.id,
              actual_start: active.snippet?.actualStartTime ?? undefined,
            });
          }
          const streamerChanged = prevStreamerId !== null && prevStreamerId !== context.streamer.id;
          const allowMetaOnAttach =
            metaMode === 'always_on_start'
              ? !preserveLive || streamerChanged
              : metaMode === 'on_streamer_change' && streamerChanged;
          const allowThumbOnAttach = Boolean(
            (settings?.auto_thumbnail ?? true) &&
              settings?.auto_thumbnail_on_switch &&
              allowMetaOnAttach,
          );
          if (allowMetaOnAttach || allowThumbOnAttach) {
            await this.syncBroadcastMetadataAndThumbnail(token, streamKey, context, {
              updateMetadata: allowMetaOnAttach,
              uploadThumbnail: allowThumbOnAttach,
              bypassCooldown: false,
            });
          } else {
            this.options.logger.debug(
              {
                broadcast: active.id,
                streamer: context.streamer.id,
                prevStreamerId,
                metaMode,
                preserveLive,
              },
              'Laufender Broadcast unverändert belassen (Reconnect- & Zeitschutz)',
            );
          }
        }
        return;
      }

      let candidate = pickBroadcastToStart(broadcasts, stream.id, policy, undefined, {
        managedIds,
        now: this.now(),
        windowMs: policy.startWindowMs,
      });
      let autoCreated = false;
      let createdStreamer: Pick<
        StreamerConfig,
        'id' | 'name' | 'tiktok' | 'youtube_title_template' | 'youtube_description_note'
      > | null = null;

      if (!candidate && autoCreate) {
        const template =
          settings?.broadcast_template ?? BroadcastTemplateSchema.parse({});
        const streamer: Pick<
          StreamerConfig,
          'id' | 'name' | 'tiktok' | 'youtube_title_template' | 'youtube_description_note'
        > = context?.streamer ?? {
          id: 'relay',
          name: 'RELAY Live',
          tiktok: '',
        };
        const meta = buildBroadcastMetadata(template, {
          streamer,
          tiktokTitle: context?.tiktokTitle,
          now: new Date(this.now()),
          timestampLines: this.effectiveMetadataMode(settings) === 'off' ? [] : ['00:00 Streamstart'],
        });
        const created = await this.createBroadcast(
          {
            title: meta.title,
            description: meta.description,
            scheduled_start: new Date(this.now()).toISOString(),
            privacy: settings?.default_privacy ?? this.defaults.privacy,
            enable_dvr: settings?.default_dvr ?? this.defaults.dvr,
          },
          streamKey,
        );
        autoCreated = true;
        createdStreamer = streamer;
        candidate = {
          id: created.id,
          snippet: {
            title: created.title,
            description: created.description,
            scheduledStartTime: created.scheduled_start ?? undefined,
          },
          status: {
            lifeCycleStatus: created.status,
            privacyStatus: created.privacy,
          },
          contentDetails: {
            boundStreamId: stream.id,
          },
        };
        this.recordAutomationEvent({
          kind: 'broadcast_created',
          broadcast_id: created.id,
          broadcast_title: created.title,
          streamer_id: streamer.id,
          reason: 'auto_create_on_start',
          message: `AutoLive hat Broadcast „${created.title}“ erstellt.`,
          status: 'ok',
        });
        this.options.logger.info(
          { broadcast: created.id, title: created.title },
          'YouTube-Broadcast automatisch beim Streamstart erstellt',
        );
      }

      if (!candidate) return;

      const isManagedCandidate = managedIds ? managedIds.has(candidate.id) || autoCreated : true;
      const candidateSession = this.rememberActiveSession(
        streamKey,
        stream.id,
        candidate,
        isManagedCandidate,
      );
      const candidateMetaMode = this.effectiveMetadataMode(settings);
      if (autoCreated && createdStreamer) {
        const startedIso = new Date(this.now()).toISOString();
        candidateSession.lastStreamerId = createdStreamer.id;
        candidateSession.actualStart = startedIso;
        this.options.broadcasts?.updateMetadataTracking(candidate.id, {
          streamer_id: createdStreamer.id,
          actual_start: startedIso,
        });
      }

      if (autoCreated && createdStreamer && (settings?.auto_thumbnail ?? true)) {
        const creditLimit = settings?.metadata_daily_credit_limit ?? 2000;
        if (this.canSpendAutoCredits(50, creditLimit)) {
          try {
            const png = renderYouTubeThumbnailSlatePng({
              streamerName: createdStreamer.name,
              handle: createdStreamer.tiktok,
            });
            await setBroadcastThumbnail(token, candidate.id, png, 'image/png');
            this.recordQuota(50, 50);
            const session = this.activeBroadcastByKey.get(streamKey);
            if (session) session.lastThumbnailUpdateAt = this.now();
            this.options.logger.info(
              { broadcast: candidate.id, streamer: createdStreamer.id },
              'AUTOLIVE-Thumbnail automatisch hochgeladen',
            );
          } catch (thumbErr) {
            this.markQuotaIfExhausted(thumbErr);
            this.options.logger.warn(
              { broadcast: candidate.id, err: toErrorMessage(thumbErr) },
              'AUTOLIVE-Thumbnail-Upload fehlgeschlagen',
            );
          }
        } else {
          this.options.logger.info(
            { broadcast: candidate.id, quota: this.quotaStatus() },
            'AUTOLIVE-Thumbnail übersprungen (Credit-Budget erreicht)',
          );
        }
      } else if (!autoCreated && context?.streamer && candidateMetaMode !== 'off') {
        const sameStreamer = candidateSession.lastStreamerId === context.streamer.id;
        if (candidateMetaMode === 'always_on_start' || !sameStreamer) {
          await this.syncBroadcastMetadataAndThumbnail(token, streamKey, context, {
            updateMetadata: true,
            uploadThumbnail: false,
            bypassCooldown: candidateSession.lastMetadataUpdateAt === 0,
          });
        }
      }

      if (!policy.autoStart) return;

      const { attempts, actualStart } = await this.transitionWithRetry(
        token,
        candidate.id,
        'live',
        candidate.status?.lifeCycleStatus,
      );
      this.recordQuota(50);
      const now = this.now();
      const started = actualStart ?? candidate.snippet?.actualStartTime ?? new Date(now).toISOString();
      const session = this.activeBroadcastByKey.get(streamKey);
      if (session) {
        session.status = 'live';
        session.actualStart = started;
      }
      this.options.broadcasts?.updateMetadataTracking(candidate.id, {
        ...(context?.streamer ? { streamer_id: context.streamer.id } : {}),
        actual_start: started,
      });
      this.rememberCachedBroadcasts(now);
      const title = candidate.snippet?.title ?? candidate.id;
      this.recentBroadcasts.set(candidate.id, {
        summary: {
          ...mapBroadcast(candidate, [stream]),
          status: 'live',
          actual_start: started,
          relay_managed: isManagedCandidate,
        },
        at: now,
      });
      this.recentTransitions.set(candidate.id, { status: 'live', at: now });
      this.options.broadcasts?.updateStatus(candidate.id, 'live');
      this.broadcastsCache = null;
      this.recordAutomationEvent({
        kind: 'transition_live',
        broadcast_id: candidate.id,
        broadcast_title: title,
        streamer_id: context?.streamer?.id ?? null,
        reason: autoCreated ? 'auto_created_start' : 'scheduled_window_match',
        message: `AutoLive hat Broadcast „${title}“ live geschaltet.`,
        attempts,
        status: 'ok',
      });
      this.options.logger.info(
        { broadcast: candidate.id, mode: policy.mode, attempts },
        'YouTube-Broadcast automatisch live geschaltet',
      );
    } catch (error) {
      this.markQuotaIfExhausted(error);
      const errMsg = toErrorMessage(error);
      const attempts = (error as { attempts?: number })?.attempts ?? 1;
      this.recordAutomationEvent({
        kind: 'transition_failed',
        streamer_id: context?.streamer?.id ?? null,
        reason: 'auto_start_failed',
        message: `AutoLive Start fehlgeschlagen: ${errMsg}`,
        attempts,
        status: 'error',
      });
      this.options.logger.warn(
        { err: errMsg, attempts },
        'YouTube-Broadcast konnte nicht automatisch gestartet werden',
      );
    }
  }

  /**
   * Best-effort: updates title/description (and optionally thumbnail) when the active
   * streamer switches on a running sink, guarded by diff-check, cooldown, and daily credit limit.
   */
  async onStreamerChanged(
    streamKey: string,
    context?: YouTubeStreamStartContext,
  ): Promise<void> {
    if (!streamKey || !this.configured || !this.options.store.read() || !context?.streamer) {
      return;
    }
    const previousFlight = this.inFlightStarts.get(streamKey);
    const task = (async () => {
      if (previousFlight) {
        await previousFlight.catch(() => undefined);
      }
      await this.runOnStreamerChanged(streamKey, context);
    })();
    const tracked = task.finally(() => {
      if (this.inFlightStarts.get(streamKey) === tracked) {
        this.inFlightStarts.delete(streamKey);
      }
    });
    this.inFlightStarts.set(streamKey, tracked);
    return tracked;
  }

  private async runOnStreamerChanged(
    streamKey: string,
    context: YouTubeStreamStartContext,
  ): Promise<void> {
    const settings = this.options.automation?.();
    const policy = this.policy();
    const assistMode = Boolean(this.options.isAssistMode?.());
    const existingSession = this.activeBroadcastByKey.get(streamKey);
    const shouldBootstrapBroadcast =
      !existingSession || !['testing', 'live'].includes(existingSession.status);
    if (
      policy.autoTransition &&
      shouldBootstrapBroadcast &&
      (assistMode || policy.autoStart || Boolean(settings?.auto_create_broadcast))
    ) {
      await this.runOnStreamStarted(streamKey, context);
      return;
    }

    const metaMode = this.effectiveMetadataMode(settings);
    const wantMeta = metaMode !== 'off';
    const wantThumb = Boolean((settings?.auto_thumbnail ?? true) && settings?.auto_thumbnail_on_switch);
    if (!policy.autoTransition || (!wantMeta && !wantThumb)) return;

    const managedIds =
      !assistMode && policy.mode === 'relay_only'
        ? (this.options.broadcasts?.ids() ?? new Set<string>())
        : undefined;
    if (!assistMode && policy.mode === 'relay_only' && (!managedIds || managedIds.size === 0)) return;

    try {
      const token = await this.accessToken();
      let session = this.activeBroadcastByKey.get(streamKey);
      if (!session || !['created', 'ready', 'testing', 'live'].includes(session.status)) {
        const stream = await this.findStreamForKey(token, streamKey);
        if (!stream) return;
        const broadcasts = await listBroadcasts(token);
        this.recordQuota(1);
        const match =
          broadcasts.find(
            (item) =>
              item.contentDetails?.boundStreamId === stream.id &&
              ['live', 'testing'].includes(item.status?.lifeCycleStatus ?? '') &&
              (!managedIds || managedIds.has(item.id)),
          ) ??
          pickBroadcastToStart(broadcasts, stream.id, policy, undefined, {
            managedIds,
            now: this.now(),
            windowMs: policy.startWindowMs,
          });
        if (!match) return;
        session = this.rememberActiveSession(streamKey, stream.id, match, !managedIds || managedIds.has(match.id));
      }
      if (!session) return;
      if (!assistMode && policy.mode === 'relay_only' && !session.relayManaged) return;

      if (
        metaMode === 'on_streamer_change' &&
        context.streamer &&
        session.lastStreamerId === context.streamer.id
      ) {
        this.options.logger.debug(
          { broadcast: session.broadcastId, streamer: context.streamer.id },
          'Gleicher Streamer auf laufendem Broadcast – Titel-Update übersprungen (0 Credits)',
        );
        return;
      }

      await this.syncBroadcastMetadataAndThumbnail(token, streamKey, context, {
        updateMetadata: wantMeta,
        uploadThumbnail: wantThumb,
        bypassCooldown: false,
      });
    } catch (error) {
      this.markQuotaIfExhausted(error);
      this.options.logger.warn(
        { err: toErrorMessage(error), streamer: context.streamer?.id },
        'Automatische Broadcast-Aktualisierung nach Streamer-Wechsel fehlgeschlagen',
      );
    }
  }

  private rememberActiveSession(
    streamKey: string,
    streamId: string,
    broadcast: LiveBroadcastResource,
    relayManaged: boolean,
  ) {
    const prev = this.activeBroadcastByKey.get(streamKey);
    const sameBroadcast = prev?.broadcastId === broadcast.id;
    const stored = this.options.broadcasts?.get(broadcast.id);
    const session = {
      broadcastId: broadcast.id,
      streamId,
      title: broadcast.snippet?.title ?? '',
      description: broadcast.snippet?.description ?? '',
      scheduledStart:
        broadcast.snippet?.scheduledStartTime ??
        stored?.scheduled_start ??
        new Date(this.now()).toISOString(),
      actualStart:
        broadcast.snippet?.actualStartTime ?? stored?.actual_start ?? (sameBroadcast ? prev.actualStart : ''),
      status: broadcast.status?.lifeCycleStatus ?? 'created',
      relayManaged,
      lastStreamerId: (sameBroadcast ? prev.lastStreamerId : null) ?? stored?.streamer_id ?? null,
      lastMetadataUpdateAt: sameBroadcast
        ? prev.lastMetadataUpdateAt
        : (stored?.last_metadata_update_at ?? 0),
      lastThumbnailUpdateAt: sameBroadcast ? prev.lastThumbnailUpdateAt : 0,
      outputStopped: false,
      timeline: sameBroadcast ? prev.timeline : (this.options.broadcasts?.timeline(broadcast.id) ?? []),
    };
    if (!sameBroadcast) this.cancelTimestampTimer(streamKey);
    this.activeBroadcastByKey.set(streamKey, session);
    const waiting = this.beforeAttach.get(streamKey);
    this.beforeAttach.delete(streamKey);
    if (this.timestampTemplate(streamKey)) {
      if (waiting) {
        for (const entry of waiting) this.appendTimestamp(streamKey, entry);
      } else {
        const current = this.onAir.get(streamKey);
        if (current) this.appendTimestamp(streamKey, current);
      }
      if (session.timeline.length) this.scheduleTimestamps(streamKey);
    }
    if (!sameBroadcast) this.options.onActiveBroadcastChanged?.();
    return session;
  }

  private async syncBroadcastMetadataAndThumbnail(
    token: string,
    streamKey: string,
    context: YouTubeStreamStartContext,
    opts: { updateMetadata: boolean; uploadThumbnail: boolean; bypassCooldown: boolean },
  ): Promise<void> {
    return this.metadataLock.run(() =>
      this.syncMetadataLocked(token, streamKey, context, opts),
    );
  }

  private async syncMetadataLocked(
    token: string,
    streamKey: string,
    context: YouTubeStreamStartContext,
    opts: { updateMetadata: boolean; uploadThumbnail: boolean; bypassCooldown: boolean },
  ): Promise<void> {
    const session = this.activeBroadcastByKey.get(streamKey);
    if (!session || !context.streamer) return;

    const settings = this.options.automation?.();
    const template = settings?.broadcast_template ?? BroadcastTemplateSchema.parse({});
    const now = this.now();
    const timeMode = settings?.metadata_time_mode ?? 'broadcast_start';
    const anchorRaw = session.actualStart || session.scheduledStart;
    const anchorMs = anchorRaw ? Date.parse(anchorRaw) : Number.NaN;
    const metaDate =
      timeMode === 'broadcast_start' && Number.isFinite(anchorMs) ? new Date(anchorMs) : new Date(now);
    const entries = session.timeline.length;
    const meta = buildBroadcastMetadata(template, {
      streamer: context.streamer,
      tiktokTitle: context.tiktokTitle,
      now: metaDate,
      timestampLines: timestampLines(session.timeline, Date.parse(session.actualStart)),
    });
    const cooldownMs = (settings?.metadata_update_cooldown_seconds ?? 120) * 1000;
    const creditLimit = settings?.metadata_daily_credit_limit ?? 2000;

    if (opts.updateMetadata) {
      const changed = meta.title !== session.title || meta.description !== session.description;
      const cooldownOk =
        opts.bypassCooldown ||
        session.lastMetadataUpdateAt === 0 ||
        now - session.lastMetadataUpdateAt >= cooldownMs;
      if (!changed) {
        session.lastStreamerId = context.streamer.id;
        this.options.broadcasts?.updateMetadataTracking(session.broadcastId, {
          streamer_id: context.streamer.id,
        });
        this.options.logger.debug(
          { broadcast: session.broadcastId },
          'YouTube-Metadaten unverändert – Update gespart (0 Credits)',
        );
      } else if (!cooldownOk) {
        this.options.logger.info(
          { broadcast: session.broadcastId, cooldownSeconds: Math.round(cooldownMs / 1000) },
          'YouTube-Metadaten-Update im Cooldown übersprungen (Credit-Schutz)',
        );
      } else if (!this.canSpendAutoCredits(50, creditLimit)) {
        this.options.logger.warn(
          { broadcast: session.broadcastId, quota: this.quotaStatus() },
          'YouTube-Metadaten-Update übersprungen (Credit-Budget erreicht)',
        );
      } else {
        await updateBroadcast(token, session.broadcastId, {
          snippet: {
            title: meta.title,
            description: meta.description,
            scheduledStartTime: session.scheduledStart,
          },
        }).catch((error) => {
          this.markQuotaIfExhausted(error);
          throw error;
        });
        this.recordQuota(50, 50);
        session.title = meta.title;
        session.description = meta.description;
        if (session.status === 'live' && session.actualStart && session.timeline.length === entries &&
            session === this.activeBroadcastByKey.get(streamKey)) {
          this.cancelTimestampTimer(streamKey);
        }
        session.lastStreamerId = context.streamer.id;
        session.lastMetadataUpdateAt = now;
        this.options.broadcasts?.updateMetadataTracking(session.broadcastId, {
          streamer_id: context.streamer.id,
          last_metadata_update_at: now,
        });
        this.broadcastsCache = null;
        const assistMode = Boolean(this.options.isAssistMode?.());
        this.recordAutomationEvent({
          kind: 'metadata_updated',
          broadcast_id: session.broadcastId,
          broadcast_title: meta.title,
          streamer_id: context.streamer.id,
          reason: assistMode ? 'assist_metadata_sync' : 'streamer_metadata_sync',
          message: assistMode
            ? `Assist: Titel & Beschreibung aktualisiert („${meta.title}“).`
            : `Titel & Beschreibung aktualisiert („${meta.title}“).`,
          status: 'ok',
        });
        this.options.logger.info(
          {
            broadcast: session.broadcastId,
            streamer: context.streamer.id,
            title: meta.title,
            creditsUsedToday: this.autoUpdateCreditsUsedToday,
          },
          'YouTube-Titel & -Beschreibung nach Streamer-Wechsel aktualisiert (50 Credits)',
        );
      }
    }

    if (opts.uploadThumbnail) {
      const thumbCooldownOk =
        opts.bypassCooldown ||
        session.lastThumbnailUpdateAt === 0 ||
        now - session.lastThumbnailUpdateAt >= cooldownMs;
      if (!thumbCooldownOk) {
        this.options.logger.info(
          { broadcast: session.broadcastId },
          'AUTOLIVE-Thumbnail-Update im Cooldown übersprungen (Credit-Schutz)',
        );
      } else if (!this.canSpendAutoCredits(50, creditLimit)) {
        this.options.logger.warn(
          { broadcast: session.broadcastId, quota: this.quotaStatus() },
          'AUTOLIVE-Thumbnail-Update übersprungen (Credit-Budget erreicht)',
        );
      } else {
        const png = renderYouTubeThumbnailSlatePng({
          streamerName: context.streamer.name,
          handle: context.streamer.tiktok,
        });
        await setBroadcastThumbnail(token, session.broadcastId, png, 'image/png').catch((error) => {
          this.markQuotaIfExhausted(error);
          throw error;
        });
        this.recordQuota(50, 50);
        session.lastThumbnailUpdateAt = now;
        this.broadcastsCache = null;
        this.recordAutomationEvent({
          kind: 'thumbnail_updated',
          broadcast_id: session.broadcastId,
          broadcast_title: meta.title,
          streamer_id: context.streamer.id,
          reason: this.options.isAssistMode?.() ? 'assist_thumbnail_sync' : 'streamer_thumbnail_sync',
          message: `AUTOLIVE-Thumbnail aktualisiert (${context.streamer.name}).`,
          status: 'ok',
        });
        this.options.logger.info(
          { broadcast: session.broadcastId, streamer: context.streamer.id },
          'AUTOLIVE-Thumbnail nach Streamer-Wechsel aktualisiert (50 Credits)',
        );
      }
    }
  }

  /**
   * Immediately synchronizes broadcast title, description, and optional
   * AUTOLIVE slate thumbnail for the currently running stream key (bypassing
   * cooldown, intended for explicit operator actions in Assist/Cockpit).
   */
  async syncCurrentMetadataNow(
    streamKey: string,
    context: YouTubeStreamStartContext,
    opts: { uploadThumbnail?: boolean } = {},
  ): Promise<{ ok: true; broadcast_id: string | null; title: string | null }> {
    if (!this.configured || !this.options.store.read()) {
      throw new AppError('youtube_not_connected', 'YouTube ist nicht verbunden.', 409);
    }
    if (!streamKey) {
      throw new ValidationError('Kein aktiver YouTube-Stream-Key gefunden');
    }
    const token = await this.accessToken();
    let session = this.activeBroadcastByKey.get(streamKey);
    if (!session) {
      const stream = await this.findStreamForKey(token, streamKey);
      if (!stream) {
        throw new AppError('youtube_stream_not_found', 'Kein passender YouTube-Ingest-Stream gefunden.', 404);
      }
      const broadcasts = await listBroadcasts(token);
      const managedIds = this.options.broadcasts?.ids() ?? new Set<string>();
      const bound = broadcasts.filter((b) => b.contentDetails?.boundStreamId === stream.id);
      const picked =
        bound.find((b) => b.status?.lifeCycleStatus === 'live') ??
        bound.find((b) => b.status?.lifeCycleStatus === 'testing') ??
        bound.find((b) => b.status?.lifeCycleStatus === 'ready') ??
        bound.find((b) => b.status?.lifeCycleStatus === 'created') ??
        null;
      if (!picked) {
        throw new AppError('youtube_broadcast_not_found', 'Kein aktiver YouTube-Broadcast gefunden.', 404);
      }
      session = this.rememberActiveSession(
        streamKey,
        stream.id,
        picked,
        managedIds.has(picked.id),
      );
    }
    const fallbackStreamer =
      context.streamer ??
      StreamerSchema.parse({
        id: 'relay',
        name: 'RELAY Live',
        tiktok: '',
      });
    await this.syncBroadcastMetadataAndThumbnail(
      token,
      streamKey,
      { streamer: fallbackStreamer, tiktokTitle: context.tiktokTitle },
      {
        updateMetadata: true,
        uploadThumbnail: Boolean(opts.uploadThumbnail),
        bypassCooldown: true,
      },
    );
    const updated = this.activeBroadcastByKey.get(streamKey);
    return {
      ok: true,
      broadcast_id: updated?.broadcastId ?? session.broadcastId,
      title: updated?.title ?? session.title,
    };
  }

  async onStreamStopped(
    streamKey: string,
    options?: { immediateComplete?: boolean; reason?: string },
  ): Promise<void> {
    if (!streamKey || !this.configured || !this.options.store.read()) {
      this.beforeAttach.delete(streamKey);
      this.onAir.delete(streamKey);
      return;
    }
    if (this.assistHintStreamKey === streamKey) {
      this.assistHint = null;
      this.assistHintStreamKey = null;
    }
    const inFlight = this.inFlightStarts.get(streamKey);
    if (inFlight) {
      await inFlight.catch(() => undefined);
    }
    this.beforeAttach.delete(streamKey);
    this.onAir.delete(streamKey);
    const stopped = this.activeBroadcastByKey.get(streamKey);
    if (stopped) {
      stopped.outputStopped = true;
      await this.flushTimestamps(streamKey, true);
      if (stopped !== this.activeBroadcastByKey.get(streamKey) || this.inFlightStarts.has(streamKey)) return;
    }
    if (options?.immediateComplete) {
      this.cancelPendingStop(streamKey, options.reason ?? 'countdown_ended');
      await this.executeOnStreamStopped(streamKey, 0, options);
      return;
    }
    if (this.options.isAssistMode?.()) {
      this.options.logger.info('Assist-Modus aktiv – Broadcast wird beim Stopp nicht beendet');
      return;
    }
    const settings = this.options.automation?.();
    const policy = this.policy();
    if (!policy.autoTransition || !policy.autoStop) return;

    const delayMs = Math.max(0, settings?.auto_stop_delay_seconds ?? 0) * 1000;
    const idleMs =
      policy.autoStopMode === 'idle_only'
        ? Math.max(0, settings?.auto_stop_idle_minutes ?? 15) * 60_000
        : 0;
    const waitMs = Math.max(delayMs, idleMs);

    if (waitMs <= 0) {
      await this.executeOnStreamStopped(streamKey, 0);
      return;
    }

    this.cancelPendingStop(streamKey, 'rescheduled');
    const delaySeconds = Math.round(waitMs / 1000);
    const mode: 'delay' | 'idle_only' = policy.autoStopMode === 'idle_only' ? 'idle_only' : 'delay';
    const session = this.activeBroadcastByKey.get(streamKey);
    const executeAt = this.now() + waitMs;
    const timer = setTimeout(() => {
      this.pendingStopTimers.delete(streamKey);
      void this.executeOnStreamStopped(streamKey, delaySeconds);
    }, waitMs);
    timer.unref?.();
    this.pendingStopTimers.set(streamKey, {
      timer,
      executeAt,
      broadcastId: session?.broadcastId ?? null,
      mode,
    });
    this.recordAutomationEvent({
      kind: 'auto_stop_scheduled',
      broadcast_id: session?.broadcastId ?? null,
      broadcast_title: session?.title ?? null,
      reason: mode === 'idle_only' ? 'idle_cooldown' : 'stop_delay',
      message:
        mode === 'idle_only'
          ? `Auto-Stop in ${Math.round(delaySeconds / 60)} Min. geplant (Leerlauf-Schutz).`
          : `Auto-Stop in ${delaySeconds} s geplant (Cooldown).`,
      delay_seconds: delaySeconds,
      status: 'pending',
    });
    this.options.logger.info(
      { delaySeconds, mode, broadcast: session?.broadcastId ?? null },
      'YouTube Auto-Stop verzögert geplant',
    );
  }

  private async executeOnStreamStopped(
    streamKey: string,
    delaySeconds: number,
    options?: { immediateComplete?: boolean; reason?: string },
  ): Promise<void> {
    if (!streamKey || !this.configured || !this.options.store.read()) return;
    const immediate = Boolean(options?.immediateComplete);
    if (!immediate && this.options.isAssistMode?.()) return;
    const rawPolicy = this.policy();
    if (!immediate && (!rawPolicy.autoTransition || !rawPolicy.autoStop)) return;
    const policy = immediate
      ? { ...rawPolicy, autoTransition: true, autoStop: true, autoStopMode: 'always' as const }
      : rawPolicy;

    let managedIds =
      policy.mode === 'relay_only' ? new Set(this.options.broadcasts?.ids() ?? []) : undefined;
    if (immediate && managedIds) {
      const attached = this.activeBroadcastByKey.get(streamKey);
      if (attached?.broadcastId) managedIds.add(attached.broadcastId);
    }
    if (policy.mode === 'relay_only' && (!managedIds || managedIds.size === 0)) {
      if (!immediate) return;
      // Allow explicit operator shutdown countdowns to still complete an un-tracked bound stream if mode !== 'off',
      // or stay safe when mode === 'off' — wait: if mode === 'relay_only' and zero managed/attached IDs, skip safely.
      managedIds = managedIds ?? new Set<string>();
      if (managedIds.size === 0) return;
    }

    try {
      const token = await this.accessToken();
      const stream = await this.findStreamForKey(token, streamKey);
      if (!stream) return;
      const broadcasts = await listBroadcasts(token);
      const live = pickBroadcastsToComplete(broadcasts, stream.id, policy, undefined, {
        managedIds,
      });
      const now = this.now();
      if (live.length > 0) this.rememberCachedBroadcasts(now);
      let completedCount = 0;
      for (const item of live) {
        try {
          const { attempts } = await this.transitionWithRetry(
            token,
            item.id,
            'complete',
            item.status?.lifeCycleStatus,
          );
          completedCount += 1;
          this.recordQuota(50);
          this.options.broadcasts?.updateStatus(item.id, 'complete');
          this.recentTransitions.set(item.id, { status: 'complete', at: now });
          const existing = this.recentBroadcasts.get(item.id);
          if (existing) {
            this.recentBroadcasts.set(item.id, {
              summary: { ...existing.summary, status: 'complete' },
              at: now,
            });
          }
          const title = item.snippet?.title ?? item.id;
          this.recordAutomationEvent({
            kind: 'transition_complete',
            broadcast_id: item.id,
            broadcast_title: title,
            reason:
              options?.reason ??
              (rawPolicy.autoStopMode === 'idle_only' ? 'idle_timeout' : 'stream_stopped'),
            message: immediate
              ? `Countdown hat Broadcast „${title}“ beendet.`
              : `AutoLive hat Broadcast „${title}“ beendet.`,
            delay_seconds: delaySeconds,
            attempts,
            status: 'ok',
          });
        } catch (itemErr) {
          const attempts = (itemErr as { attempts?: number })?.attempts ?? 1;
          this.recordAutomationEvent({
            kind: 'transition_failed',
            broadcast_id: item.id,
            broadcast_title: item.snippet?.title ?? item.id,
            reason: 'auto_stop_failed',
            message: `Auto-Stop fehlgeschlagen: ${toErrorMessage(itemErr)}`,
            delay_seconds: delaySeconds,
            attempts,
            status: 'error',
          });
        }
      }
      if (completedCount > 0) {
        this.broadcastsCache = null;
        this.cancelTimestampTimer(streamKey);
        this.activeBroadcastByKey.delete(streamKey);
        this.options.logger.info(
          { broadcasts: live.map((item) => item.id), mode: policy.mode, delaySeconds },
          'YouTube-Broadcasts automatisch beendet',
        );
      }
    } catch (error) {
      this.options.logger.warn(
        { err: toErrorMessage(error) },
        'YouTube-Broadcast konnte nicht automatisch beendet werden',
      );
    }
  }

}
