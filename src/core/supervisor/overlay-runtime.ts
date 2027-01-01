import type { LongBet } from '../../shared/longbets.js';
import { readFileSync } from 'node:fs';
import type { Logger } from 'pino';
import { Image as CanvasImage, loadImage, type Image } from '@napi-rs/canvas';
import {
  isAutoLiveEnabled,
  resolveAutoLiveMode,
  type Settings,
  type StreamerConfig,
} from '../config/schema.js';
import type { QueueSnapshot, StatusSnapshot, StreamState } from '../events.js';
import type { PauseSituation } from '../overlays/pause-screen.js';
import type { ShutdownCountdownSnapshot } from './shutdown-countdown.js';
import type { MultiViewState } from '../multiview/schema.js';
import {
  computeMatchOutcome,
  isMatchOverlayEnabled,
  MatchStateTracker,
  resolveMatchSourceMode,
  type MatchEpochToken,
  type MatchSnapshot,
} from '../earnings/match.js';
import { parseStreamerMatch } from '../earnings/monitor.js';
import { OrionStatsMonitor } from '../orion/stats-monitor.js';
import type { WebcastMatchEvent } from '../source/webcast/live-room-client.js';
import { isoOrNull } from '../../utils/format.js';
import { ChatService, type ChatMessage } from '../overlays/chat-service.js';
import { ChatReplayService } from '../chat-replay/replay-service.js';
import type { ReplayChatEntry } from '../chat-replay/parser.js';
import { ChatAnalytics, type ChatAnalyticsSnapshot } from '../overlays/chat-analytics.js';
import {
  ChatOverlayEngine,
  type ChatEarningsCard,
  type ChatQueueInput,
} from '../overlays/chat-engine.js';
import { UnifiedOverlayEngine } from '../overlays/unified-overlay-engine.js';
import {
  BUILTIN_LOGO_MEDIA_ID,
  type LayerChatMetrics,
  type LayerLastGiftInfo,
  type LayerMediaPlaybackInfo,
  type LayerStreamTelemetry,
  type VideoRect,
} from '../overlays/layer-renderer.js';
import type { MediaAlertStore } from '../overlays/alert-store.js';
import type { OverlayMediaStore } from '../overlays/media-store.js';
import type {
  MediaAlertLiveState,
  OverlayMediaLiveState,
  OverlayMediaTriggerState,
} from '../overlays/media-types.js';
import type { OverlayManager } from '../overlays/overlay-manager.js';
import { renderStudioPreview, type PreviewAspect } from '../overlays/studio-preview.js';
import {
  formatEarningsOverlay,
  type EarningsMonitor,
  type EarningsSnapshot,
} from '../earnings/monitor.js';
import type { GiftAlertEvent } from '../earnings/gift-feed.js';
import type { ChatbotLeaderboardEntry, ChatbotToastInput } from '../chatbot/types.js';
import type { TikTokRoomCache } from '../source/live-cache.js';

export interface OverlayRuntimeDeps {
  regieChat?: import('../regie-chat.js').RegieChat;
  onBotMatch?: (snapshot: MatchSnapshot) => void;
  settings: Settings;
  overlays: OverlayManager;
  earnings: EarningsMonitor;
  logger: Logger;
  logoPath: string;
  cookiesFile?: string;
  roomCache?: TikTokRoomCache;
  /** Per-streamer TikTok session for the chat Webcast client (#95). */
  sessionFor?: (streamer: StreamerConfig) => { cookieFile: string | null };
  /** Current regie queue for the `{queue}` earnings placeholder (#95). */
  queue?: () => QueueSnapshot;
  mediaStore?: OverlayMediaStore;
  alertStore?: MediaAlertStore;
  ffmpegBin?: string;
  ffprobeBin?: string;
  onMediaStateChange?: () => void;
  onUnderlayFrame?: (rgba: Buffer | null) => void;
  getVideoRect?: () => VideoRect | null;
  getTelemetry?: () => LayerStreamTelemetry;
  getMediaInfo?: () => LayerMediaPlaybackInfo | null;
}

export interface RebuiltOverlayEngine {
  engine?: UnifiedOverlayEngine;
  panel?: UnifiedOverlayEngine['panel'];
  signature: string;
}

/** Owns chat lifecycle, overlay-engine signatures and preview rendering. */
export class OverlayRuntime {
  private settings: Settings;
  private readonly overlays: OverlayManager;
  private readonly earnings: EarningsMonitor;
  private readonly logger: Logger;
  private readonly logoPath: string;
  private readonly cookiesFile?: string;
  private readonly roomCache?: TikTokRoomCache;
  private readonly sessionFor?: (streamer: StreamerConfig) => { cookieFile: string | null };
  private readonly queue?: () => QueueSnapshot;
  private readonly mediaStore?: OverlayMediaStore;
  private readonly alertStore?: MediaAlertStore;
  private readonly ffmpegBin?: string;
  private readonly ffprobeBin?: string;
  private readonly onMediaStateChange?: () => void;
  private readonly onUnderlayFrame?: (rgba: Buffer | null) => void;
  private readonly regieChat?: OverlayRuntimeDeps['regieChat'];
  private readonly onBotMatch?: (snapshot: MatchSnapshot) => void;
  private readonly getVideoRect?: () => VideoRect | null;
  private readonly getTelemetry?: () => LayerStreamTelemetry;
  private readonly getMediaInfo?: () => LayerMediaPlaybackInfo | null;

  private chat?: ChatService;
  private chatReplay?: ChatReplayService;
  private chatReplayMeta: {
    file: string;
    sessionId: string | number | null;
    streamerUsername: string | null;
    messageCount: number;
  } | null = null;
  private chatEngine?: UnifiedOverlayEngine;
  private chatbotTest?: ChatbotToastInput;
  private readonly chatbotLive = new Map<string, ChatbotToastInput>();
  private longBets: LongBet[] = [];
  private chatbotLeaderboard: ChatbotLeaderboardEntry[] = [];
  private logoImage?: Image;
  private previewEngine?: ChatOverlayEngine;
  private previewEngineDirty = true;
  private currentMessages: ChatMessage[] = [];
  private readonly seenChatMessageIds = new Set<string>();
  private lastMessageAt: Date | null = null;
  private lastValidEarningsCard: ChatEarningsCard | null = null;
  private lastValidCardStreamerId: string | null = null;
  private currentStreamer: StreamerConfig | null = null;
  private currentMusic: { name: string; paused: boolean } | null = null;
  private currentSoundboardSfx: string | null = null;
  private lastGift: LayerLastGiftInfo | null = null;
  private streamState: StreamState = 'idle';
  private pauseSituation: PauseSituation | null = null;
  private mediaPlaying = false;
  private sessionStartedAtMs: number | null = null;
  private activeTitle = '';
  private shutdownCountdown: ShutdownCountdownSnapshot | null = null;
  private match: MatchSnapshot | null = null;
  private multiview: MultiViewState | null = null;
  private readonly matchTracker: MatchStateTracker;
  private readonly orionStats: OrionStatsMonitor;
  private readonly analytics = new ChatAnalytics();
  private readonly studioMediaCache = new Map<string, { filename: string; image: Image }>();
  private readonly studioRemoteCache = new Map<string, Image>();
  private readonly studioRemoteInFlight = new Set<string>();

  constructor(deps: OverlayRuntimeDeps) {
    this.settings = deps.settings;
    this.overlays = deps.overlays;
    this.earnings = deps.earnings;
    this.regieChat = deps.regieChat;
    this.onBotMatch = deps.onBotMatch;
    this.matchTracker = new MatchStateTracker({
      sourceMode: resolveMatchSourceMode(deps.settings.overlays.layers, deps.settings.earnings.source_url),
      onChange: (snapshot) => {
        this.match = snapshot;
        deps.onBotMatch?.(snapshot);
        this.chatEngine?.setMatch(snapshot);
      },
    });
    this.logger = deps.logger;
    this.logoPath = deps.logoPath;
    this.cookiesFile = deps.cookiesFile;
    this.roomCache = deps.roomCache;
    this.sessionFor = deps.sessionFor;
    this.queue = deps.queue;
    this.mediaStore = deps.mediaStore;
    this.alertStore = deps.alertStore;
    this.ffmpegBin = deps.ffmpegBin;
    this.ffprobeBin = deps.ffprobeBin;
    this.onMediaStateChange = deps.onMediaStateChange;
    this.onUnderlayFrame = deps.onUnderlayFrame;
    this.getVideoRect = deps.getVideoRect;
    this.orionStats = new OrionStatsMonitor(deps.logger, () => this.chatEngine?.markDirty());
    this.getTelemetry = deps.getTelemetry;
    this.getMediaInfo = deps.getMediaInfo;
  }

  /** Loads the built-in RELAY logo once; failures simply disable the overlay. */
  async loadLogo(): Promise<void> {
    try {
      this.logoImage = await loadImage(this.logoPath);
      this.chatEngine?.setLogoImage(this.logoImage);
    } catch {
      this.logoImage = undefined;
    }
  }

  updateSettings(settings: Settings): void {
    const chatChanged =
      this.settings.overlays.chat !== settings.overlays.chat ||
      this.settings.video.resolution !== settings.video.resolution;
    this.settings = settings;
    this.syncOrionStats();
    if (chatChanged) {
      this.previewEngineDirty = true;
    }
    this.chatEngine?.updateConfig(settings, settings.overlays);
    this.chatEngine?.setEarningsCard(this.currentEarningsCard());
    this.chatEngine?.setEarningsText(this.earningsOverlayText());
  }

  updateEarnings(snapshot: EarningsSnapshot | null): void {
    this.chatEngine?.setEarningsCard(this.buildEarningsCard(snapshot));
    this.chatEngine?.setEarningsSnapshot(snapshot);
    this.chatEngine?.setEarningsText(
      snapshot
        ? formatEarningsOverlay(
            this.settings.earnings.overlay_template,
            snapshot,
            this.settings.earnings,
            this.queue?.(),
          )
        : '',
    );
  }

  get engine(): UnifiedOverlayEngine | undefined {
    return this.chatEngine;
  }

  get chatRunning(): boolean {
    return Boolean(this.chat || this.chatReplay);
  }

  setStreamer(streamer: StreamerConfig | null): void {
    this.currentStreamer = streamer;
    this.syncOrionStats();
    const nextId = streamer?.id ?? null;
    if (this.matchTracker.getSnapshot().streamer_id !== nextId) {
      this.matchTracker.reset(nextId);
    }
    const info = streamer ? { name: streamer.name, tiktok: streamer.tiktok, status: 'LIVE' } : null;
    this.chatEngine?.setStreamer(info);
    this.previewEngine?.setStreamer(info);
  }

  private layerTelemetry(): LayerStreamTelemetry {
    const telemetry = this.getTelemetry?.() ?? {
      autoLiveEnabled: isAutoLiveEnabled(this.settings),
      autoLiveMode: resolveAutoLiveMode(this.settings),
      assistActive: resolveAutoLiveMode(this.settings) === 'assist',
    };
    return this.orionStats.current ? { ...telemetry, orion: this.orionStats.current } : telemetry;
  }

  private syncOrionStats(): void {
    const live = this.streamState === 'live' && !this.mediaPlaying && this.currentStreamer?.id !== 'media-file';
    this.orionStats.update(this.settings, live ? this.currentStreamer?.tiktok : undefined);
  }

  setStreamContext(next: {
    streamState?: StreamState;
    pauseSituation?: PauseSituation | null;
    mediaPlaying?: boolean;
    sessionStartedAtMs?: number | null;
    title?: string;
  }): void {
    const wasLive = this.streamState === 'live' && !this.mediaPlaying;
    if (next.streamState !== undefined) this.streamState = next.streamState;
    if (next.pauseSituation !== undefined) this.pauseSituation = next.pauseSituation;
    if (next.mediaPlaying !== undefined) this.mediaPlaying = next.mediaPlaying;
    if (next.sessionStartedAtMs !== undefined) this.sessionStartedAtMs = next.sessionStartedAtMs;
    if (next.title !== undefined) this.activeTitle = next.title;
    if (wasLive !== (this.streamState === 'live' && !this.mediaPlaying)) this.syncOrionStats();
    this.chatEngine?.setStreamContext(next);
    this.chatEngine?.setMediaPlaybackInfo(this.getMediaInfo?.() ?? null);
  }

  setMediaCountdown(durationSeconds: number | null, offsetSeconds = 0): void {
    this.chatEngine?.setMediaCountdown(durationSeconds, offsetSeconds);
    this.chatEngine?.setMediaPlaybackInfo(this.getMediaInfo?.() ?? null);
  }

  setShutdownCountdown(snapshot: ShutdownCountdownSnapshot | null): void {
    this.shutdownCountdown = snapshot ? { ...snapshot } : null;
    this.chatEngine?.setShutdownCountdown(this.shutdownCountdown);
  }

  setMatch(snapshot: MatchSnapshot | null): void {
    this.match = snapshot ? { ...snapshot } : null;
    this.chatEngine?.setMatch(this.match);
  }

  resolveCookiesFile(streamer: StreamerConfig): string | undefined {
    return this.sessionFor?.(streamer).cookieFile ?? this.cookiesFile;
  }

  setMultiView(state: MultiViewState | null): void {
    this.multiview = state
      ? { ...state, slots: state.slots.map((s) => ({ ...s, audio: { ...s.audio } })) }
      : null;
    this.chatEngine?.setMultiView(this.multiview);
  }

  injectAggregatedMessage(slotLabel: string, username: string, text: string, id?: string): ChatMessage | null {
    const taggedUser = slotLabel ? `[${slotLabel}] ${username}` : username;
    const msgId = id ?? `mv-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    if (this.seenChatMessageIds.has(msgId)) return null;
    const msg: ChatMessage = {
      id: msgId,
      username: taggedUser,
      text,
      timestamp: new Date(),
      receivedAt: new Date(),
    };
    this.regieChat?.tiktok(slotLabel, { ...msg, username });
    const next = [...this.currentMessages.slice(-49), msg];
    this.currentMessages = next;
    this.recordSeenMessages([msg]);
    this.analytics.record([msg]);
    this.lastMessageAt = new Date();
    this.chatEngine?.setMessages(next);
    this.chatEngine?.setChatMetrics(this.buildChatMetrics());
    return msg;
  }

  getMatchSnapshot(): MatchSnapshot {
    return this.matchTracker.getSnapshot();
  }

  isMatchEnabled(): boolean {
    return (this.settings.chatbot?.enabled && this.settings.chatbot.restream.wette) || isMatchOverlayEnabled(this.settings.overlays.layers);
  }

  beginMatchRequest(): MatchEpochToken {
    this.matchTracker.setSourceMode(resolveMatchSourceMode(this.settings.overlays.layers, this.settings.earnings.source_url));
    return this.matchTracker.beginRequest();
  }

  applyExternalMatchPayload(
    payload: unknown,
    streamer: StreamerConfig,
    token: MatchEpochToken,
  ): void {
    if (!this.isMatchEnabled()) return;
    this.matchTracker.setSourceMode(resolveMatchSourceMode(this.settings.overlays.layers, this.settings.earnings.source_url));
    const before = this.matchTracker.getSnapshot();
    const activeBattleId =
      before.active && before.streamer_id === streamer.id ? before.battle_id : null;
    const parsed = parseStreamerMatch(payload, streamer, activeBattleId);
    if (!parsed) return;
    const changed = this.matchTracker.applyUpdate(parsed, token);
    if (!changed && parsed.active) {
      const after = this.matchTracker.getSnapshot();
      if (
        after.active &&
        after.battle_id &&
        after.battle_id === parsed.battle_id &&
        after.streamer_id === streamer.id &&
        token.streamerId === after.streamer_id
      ) {
        this.onBotMatch?.({
          ...after,
          updated_at_ms: parsed.updated_at_ms || Date.now(),
        });
      }
    }
  }

  applyWebcastMatchEvent(streamer: StreamerConfig, event: WebcastMatchEvent): void {
    if (!this.isMatchEnabled()) return;
    this.matchTracker.setSourceMode(resolveMatchSourceMode(this.settings.overlays.layers, this.settings.earnings.source_url));
    const self = event.self
      ? {
          username: event.self.username,
          display_name: event.self.displayName,
          score: event.self.score,
        }
      : {
          username: streamer.tiktok,
          display_name: streamer.name,
          score: 0,
        };
    const opponents = event.opponents.map((o) => ({
      username: o.username,
      display_name: o.displayName,
      score: o.score,
    }));
    const totalOppScore = opponents.reduce((sum, p) => sum + p.score, 0);
    const endsAtMs =
      event.startedAtMs !== null && event.durationSeconds !== null
        ? event.startedAtMs + event.durationSeconds * 1000
        : null;
    const cancelled = Boolean(event.cancelled);
    const incoming: MatchSnapshot = {
      active: !cancelled && (event.status === 'active' || event.status === 'punish'),
      source: 'webcast',
      streamer_id: streamer.id,
      battle_id: event.battleId,
      status: cancelled ? 'finished' : event.status,
      mode: event.mode ?? (opponents.length > 1 ? 'team' : opponents.length === 1 ? '1v1' : 'unknown'),
      cancelled,
      started_at: event.startedAtMs !== null ? new Date(event.startedAtMs).toISOString() : null,
      ends_at: endsAtMs !== null ? new Date(endsAtMs).toISOString() : null,
      duration_seconds: event.durationSeconds,
      updated_at: new Date(event.updatedAtMs).toISOString(),
      updated_at_ms: event.updatedAtMs,
      self,
      challenger: opponents[0] ?? null,
      opponents,
      outcome: cancelled ? null : computeMatchOutcome(event.status, self.score, totalOppScore),
    };
    const changed = this.matchTracker.applyUpdate(incoming);
    if (!changed && incoming.active) {
      const after = this.matchTracker.getSnapshot();
      if (after.active && after.battle_id && after.battle_id === incoming.battle_id) {
        this.onBotMatch?.({
          ...after,
          updated_at_ms: incoming.updated_at_ms || Date.now(),
        });
      }
    }
  }

  invalidateMedia(id?: string): void {
    if (id) this.studioMediaCache.delete(id);
    else this.studioMediaCache.clear();
    this.chatEngine?.invalidateMedia(id);
    this.onMediaStateChange?.();
  }

  async triggerAlert(id: string): Promise<OverlayMediaTriggerState | null> {
    const alert = this.alertStore?.get(id);
    if (!alert) return null;
    const asset = this.mediaStore?.get(alert.asset_id);
    if (!asset) return null;
    if (!this.chatEngine) {
      return {
        id: alert.id,
        name: alert.name,
        asset_id: asset.id,
        started_at: new Date().toISOString(),
        ends_at: new Date(Date.now() + alert.duration_ms).toISOString(),
      };
    }
    return this.chatEngine.triggerAlert(alert, asset);
  }

  stopMediaTriggers(): void {
    this.chatEngine?.stopTriggers();
  }

  triggerGiftAlert(event: GiftAlertEvent): boolean {
    this.lastGift = {
      user: event.user,
      displayName: event.display_name,
      gift: event.gift,
      count: Math.max(1, event.combo_count || event.count || 1),
      coins: event.coins,
    };
    this.chatEngine?.setLastGift(this.lastGift);
    return this.chatEngine?.triggerGiftAlert(event) ?? false;
  }

  triggerChatbotToast(toast: ChatbotToastInput): void {
    if (toast.command === 'test') this.chatbotTest = toast;
    if (toast.live) {
      if (toast.dismiss) this.chatbotLive.delete(toast.id);
      else this.chatbotLive.set(toast.id, toast);
    }
    this.chatEngine?.triggerChatbotToast(toast);
  }

  setLongBets(entries: readonly LongBet[]): void {
    this.longBets = entries.map((entry) => ({ ...entry }));
    this.chatEngine?.setLongBets(this.longBets);
  }
  setChatbotLeaderboard(entries: readonly ChatbotLeaderboardEntry[]): void {
    this.chatbotLeaderboard = entries.map((entry) => ({ ...entry }));
    this.chatEngine?.setChatbotLeaderboard(this.chatbotLeaderboard);
  }

  getMediaLiveState(): OverlayMediaLiveState {
    return {
      entries: this.mediaStore?.list() ?? [],
    };
  }

  getAlertsLiveState(): MediaAlertLiveState {
    const alerts = this.alertStore?.list() ?? [];
    const triggerState = this.chatEngine?.getActiveTriggerState() ?? {
      active: null,
      queuedCount: 0,
    };
    return {
      alerts,
      active_trigger: triggerState.active,
      queued_count: triggerState.queuedCount,
    };
  }

  createEngine(): UnifiedOverlayEngine {
    const engine = new UnifiedOverlayEngine({
      settings: this.settings,
      overlays: this.settings.overlays,
      logger: this.logger,
      mediaStore: this.mediaStore,
      ffmpegBin: this.ffmpegBin,
      ffprobeBin: this.ffprobeBin,
      logoImage: this.logoImage,
      logoPath: this.logoPath,
      onMediaStateChange: this.onMediaStateChange,
      onUnderlayFrame: this.onUnderlayFrame,
      getVideoRect: this.getVideoRect,
      getTelemetry: () => this.layerTelemetry(),
    });
    engine.setEarningsCard(this.currentEarningsCard());
    engine.setEarningsSnapshot(this.earnings.get());
    engine.setEarningsText(this.earningsOverlayText());
    engine.setQueue(this.queueInput());
    engine.setViewers(this.chat?.viewers ?? null);
    engine.setMusic(this.currentMusic);
    engine.setSoundboardSfx(this.currentSoundboardSfx);
    engine.setChatMetrics(this.buildChatMetrics());
    engine.setLastGift(this.lastGift);
    engine.setMediaPlaybackInfo(this.getMediaInfo?.() ?? null);
    engine.setShutdownCountdown(this.shutdownCountdown);
    engine.setMatch(this.match);
    engine.setMultiView(this.multiview);
    engine.setStreamContext({
      streamState: this.streamState,
      pauseSituation: this.pauseSituation,
      mediaPlaying: this.mediaPlaying,
      sessionStartedAtMs: this.sessionStartedAtMs,
      title: this.activeTitle,
    });
    if (this.currentStreamer) {
      engine.setStreamer({
        name: this.currentStreamer.name,
        tiktok: this.currentStreamer.tiktok,
        status: 'LIVE',
      });
    }
    for (const toast of this.chatbotLive.values()) engine.triggerChatbotToast(toast);
    if (this.longBets.length > 0) {
      engine.setLongBets(this.longBets);
    }
    if (this.chatbotLeaderboard.length > 0) {
      engine.setChatbotLeaderboard(this.chatbotLeaderboard);
    }
    return engine;
  }

  /** Current queue for the chat overlay strip (#97). */
  private queueInput(): ChatQueueInput | null {
    const snapshot = this.queue?.();
    if (!snapshot) return null;
    return {
      labels: snapshot.entries.map((entry) => entry.label),
      activeIndex: snapshot.index ?? null,
    };
  }

  /** Pushes queue edits into the running chat canvas without a sink restart. */
  updateQueue(): void {
    const queue = this.queueInput();
    this.chatEngine?.setQueue(queue);
    this.previewEngine?.setQueue(queue);
    this.previewEngineDirty = true;
  }

  /** Pushes currently playing soundboard music into the running overlay canvas. */
  setMusic(music: { name: string; paused: boolean } | null): void {
    const next = music ? { name: music.name, paused: music.paused } : null;
    if (
      next?.name === this.currentMusic?.name &&
      next?.paused === this.currentMusic?.paused
    ) {
      return;
    }
    this.currentMusic = next;
    this.chatEngine?.setMusic(next);
    this.previewEngine?.setMusic(next);
  }

  /** Pushes currently active SFX pad name into the running overlay canvas. */
  setSoundboardSfx(sfx: string | null): void {
    const clean = sfx?.trim() || null;
    if (clean === this.currentSoundboardSfx) return;
    this.currentSoundboardSfx = clean;
    this.chatEngine?.setSoundboardSfx(clean);
  }

  private recordSeenMessages(messages: ChatMessage[]): void {
    for (const msg of messages) {
      if (this.seenChatMessageIds.size > 20_000) break;
      this.seenChatMessageIds.add(msg.id);
    }
  }

  private buildChatMetrics(): LayerChatMetrics {
    const snap = this.analytics.snapshot();
    const top = snap.top_chatters[0];
    return {
      sessionMessages: Math.max(this.seenChatMessageIds.size, snap.total_messages),
      messagesPerMinute: snap.messages_per_minute,
      peakPerMinute: snap.peak_per_minute,
      uniqueChatters: snap.unique_chatters,
      topChatter: top ? { username: top.username, count: top.count } : null,
    };
  }

  signature(
    filters: string[],
    engine: UnifiedOverlayEngine | undefined,
  ): string {
    const engineSpec = engine ? JSON.stringify(engine.panel) : 'off';
    return `${filters.join('|')}|unified:${engineSpec}`;
  }

  replaceEngine(engine?: UnifiedOverlayEngine): void {
    this.chatEngine?.stop();
    this.chatEngine = engine;
  }

  adoptEngine(
    engine: UnifiedOverlayEngine | undefined,
    stream: NodeJS.WritableStream | null,
  ): void {
    // Never stop/detach an already-attached engine on a reused sink: detach()
    // calls stream.end() on fd 3, which would permanently close the running ffmpeg pipe.
    if (!this.chatEngine && engine) {
      this.chatEngine = engine;
      this.chatEngine.setMessages(this.currentMessages);
      this.chatEngine.attach(stream);
    }
  }

  rebuildEngine(filters: string[], hasCarrier: boolean): RebuiltOverlayEngine {
    this.chatEngine?.detach();
    this.chatEngine = hasCarrier ? this.createEngine() : undefined;
    if (this.chatEngine) {
      this.chatEngine.setMessages(this.currentMessages);
      this.chatEngine.setEarningsCard(this.currentEarningsCard());
    }
    return {
      engine: this.chatEngine,
      panel: this.chatEngine?.panel,
      signature: this.signature(filters, this.chatEngine),
    };
  }

  attachToSink(stream: NodeJS.WritableStream | null): void {
    this.chatEngine?.attach(stream);
    this.chatEngine?.setMessages(this.currentMessages);
  }

  detachEngine(): void {
    this.chatEngine?.detach();
  }

  stopEngine(): void {
    this.chatEngine?.stop();
    this.chatEngine = undefined;
  }

  resetMessages(resetLastMessageAt = true, _updateOverlayText = true): void {
    this.currentMessages = [];
    this.seenChatMessageIds.clear();
    this.analytics.reset();
    if (resetLastMessageAt) this.lastMessageAt = null;
    this.chatEngine?.setMessages([]);
    this.chatEngine?.setChatMetrics(this.buildChatMetrics());
  }

  startChat(streamer: StreamerConfig, options: { preserveMessages?: boolean } = {}): void {
    const preserve = options.preserveMessages ?? false;
    this.chatReplay?.stop(false);
    this.chatReplay = undefined;
    this.chatReplayMeta = null;
    this.currentStreamer = streamer;
    this.syncOrionStats();
    this.chatEngine?.setStreamer({
      name: streamer.name,
      tiktok: streamer.tiktok,
      status: 'LIVE',
    });
    this.chat?.stop(!preserve);
    if (!preserve) {
      this.currentMessages = [];
      this.seenChatMessageIds.clear();
      this.analytics.reset();
      this.lastMessageAt = null;
      this.chatEngine?.setMessages([]);
      this.chatEngine?.setChatMetrics(this.buildChatMetrics());
      this.matchTracker.reset(streamer.id);
    } else if (this.matchTracker.getSnapshot().streamer_id !== streamer.id) {
      this.matchTracker.reset(streamer.id);
    }
    this.chat = new ChatService({
      streamer,
      chat: this.settings.overlays.chat,
      settings: this.settings,
      logger: this.logger,
      cookiesFile: this.sessionFor?.(streamer).cookieFile ?? this.cookiesFile,
      roomCache: this.roomCache,
      onMatchEvent: (event) => {
        this.applyWebcastMatchEvent(streamer, event);
      },
      onIncoming: (msg) => this.regieChat?.tiktok(streamer.tiktok, msg),
      onMessages: (messages) => {
        this.currentMessages = messages;
        this.recordSeenMessages(messages);
        this.analytics.record(messages);
        if (messages.length > 0) this.lastMessageAt = new Date();
        this.chatEngine?.setMessages(messages);
        this.chatEngine?.setChatMetrics(this.buildChatMetrics());
      },
      onViewerUpdate: (viewers) => {
        this.earnings.updateLiveRoomStats({ viewers, isLive: true });
        this.chatEngine?.setViewers(viewers);
      },
      onRoomStats: (stats) => {
        this.earnings.updateLiveRoomStats(stats);
        if (stats.viewers !== null) this.chatEngine?.setViewers(stats.viewers);
      },
    });
    this.chat.start();
  }

  /**
   * Starts synchronized replay of an imported external chatlog alongside a
   * local video file. Replay messages update the overlay canvas without
   * polluting live ChatAnalytics or EarningsMonitor state.
   */
  startChatReplay(options: {
    file: string;
    sessionId: string | number | null;
    streamerUsername: string | null;
    entries: ReplayChatEntry[];
    getVideoPositionMs: () => number | null;
    getDelayMs: () => number;
    getShiftMs: () => number;
  }): void {
    this.chat?.stop(false);
    this.chat = undefined;
    this.chatReplay?.stop(false);
    this.chatReplay = undefined;
    this.currentMessages = [];
    this.seenChatMessageIds.clear();
    this.lastMessageAt = null;
    this.chatEngine?.setMessages([]);
    this.chatReplayMeta = {
      file: options.file,
      sessionId: options.sessionId,
      streamerUsername: options.streamerUsername,
      messageCount: options.entries.length,
    };
    this.chatReplay = new ChatReplayService({
      entries: options.entries,
      getVideoPositionMs: options.getVideoPositionMs,
      getDelayMs: options.getDelayMs,
      getShiftMs: options.getShiftMs,
      logger: this.logger,
      onMessages: (messages) => {
        this.currentMessages = messages;
        if (messages.length > 0) this.lastMessageAt = new Date();
        this.chatEngine?.setMessages(messages);
      },
    });
    this.chatReplay.start();
  }

  refreshChatReplay(): void {
    this.chatReplay?.refresh();
  }

  get replayChatActive(): {
    file: string;
    sessionId: string | number | null;
    streamerUsername: string | null;
    messageCount: number;
  } | null {
    return this.chatReplay ? this.chatReplayMeta : null;
  }

  stopChat(clear = true): void {
    this.chat?.stop(clear);
    this.chat = undefined;
    this.chatReplay?.stop(clear);
    this.chatReplay = undefined;
    if (clear) {
      this.chatReplayMeta = null;
      this.currentStreamer = null;
      this.orionStats.stop();
      this.chatEngine?.setStreamer(null);
      this.chatEngine?.setViewers(null);
      this.matchTracker.reset(null);
    }
  }

  ensureChat(streamer: StreamerConfig): void {
    if (!this.chat) this.startChat(streamer);
  }

  addTestMessage(username: string, text: string): ChatMessage[] {
    if (this.chat) {
      return this.chat.injectMessage(username, text);
    }
    const engine = this.chatEngine ?? this.getPreviewEngine();
    const messages = engine.addLocalMessage(username, text);
    this.currentMessages = messages;
    this.recordSeenMessages(messages);
    this.analytics.record(messages);
    this.lastMessageAt = new Date();
    this.chatEngine?.setChatMetrics(this.buildChatMetrics());
    return messages;
  }

  recentMessages(): ChatMessage[] {
    return this.currentMessages.map((message) => ({ ...message }));
  }

  chatAnalytics(): ChatAnalyticsSnapshot {
    return this.analytics.snapshot();
  }

  chatbotTestPreviewPng(): Buffer {
    const engine = new UnifiedOverlayEngine({
      settings: this.settings,
      overlays: this.settings.overlays,
      logger: this.logger,
    });
    engine.setStreamContext({ streamState: this.streamState, pauseSituation: this.pauseSituation });
    if (this.longBets.length > 0) {
      engine.setLongBets(this.longBets);
    }
    if (this.chatbotLeaderboard.length > 0) {
      engine.setChatbotLeaderboard(this.chatbotLeaderboard);
    }
    if (this.chatbotTest) engine.triggerChatbotToast(this.chatbotTest);
    return engine.previewPng();
  }

  previewPng(sample = false): Buffer {
    if (this.chatEngine) return this.chatEngine.previewPng(sample);
    return this.studioPreviewPng(this.settings.overlays, sample, 720, this.currentMessages);
  }

  private resolveStudioMediaImages(overlays: Settings['overlays']): Map<string, Image> {
    const map = new Map<string, Image>();
    const hasBuiltinLogoLayer = (overlays.layers ?? []).some(
      (layer) => layer.kind === 'media' && layer.media_id === BUILTIN_LOGO_MEDIA_ID,
    );
    if (hasBuiltinLogoLayer && this.logoImage) {
      map.set(BUILTIN_LOGO_MEDIA_ID, this.logoImage);
    }
    if (!this.mediaStore) return map;
    const candidateIds = new Set<string>();
    for (const layer of overlays.layers ?? []) {
      if (layer.kind === 'media' && layer.media_id) candidateIds.add(layer.media_id);
    }
    for (const id of candidateIds) {
      if (map.has(id)) continue;
      const entry = this.mediaStore.get(id);
      if (!entry) continue;
      const cached = this.studioMediaCache.get(entry.id);
      if (cached && cached.filename === entry.filename) {
        map.set(entry.id, cached.image);
        continue;
      }
      try {
        const img = new CanvasImage();
        img.src = readFileSync(this.mediaStore.assetPath(entry));
        this.studioMediaCache.set(entry.id, { filename: entry.filename, image: img });
        map.set(entry.id, img);
      } catch {
        // ignore unreadable asset in preview
      }
    }
    return map;
  }

  studioPreviewPng(
    overlays: Settings['overlays'],
    sample = true,
    maxDimension = 720,
    chatMessages?: ChatMessage[],
    earningsDraft?: Partial<Settings['earnings']>,
    videoAspect?: PreviewAspect,
  ): Buffer {
    const settings = {
      ...this.settings,
      earnings: earningsDraft
        ? { ...this.settings.earnings, ...earningsDraft }
        : this.settings.earnings,
    };
    return renderStudioPreview({
      settings,
      overlays,
      logger: this.logger,
      sample,
      chatMessages,
      queue: this.queueInput(),
      viewers: this.chat?.viewers ?? null,
      music: this.currentMusic,
      streamer: this.currentStreamer
        ? { name: this.currentStreamer.name, tiktok: this.currentStreamer.tiktok, status: 'LIVE' }
        : null,
      title: this.activeTitle,
      streamState: this.streamState,
      pauseSituation: this.pauseSituation,
      mediaPlaying: this.mediaPlaying,
      sessionStartedAtMs: this.sessionStartedAtMs,
      multiview: this.multiview,
      earningsText: this.studioEarningsText(settings, sample),
      earningsCard: this.currentEarningsCard(),
      earnings: sample ? null : this.earnings.get(),
      chat: sample ? null : this.buildChatMetrics(),
      lastGift: sample ? null : this.lastGift,
      soundboardSfx: sample ? null : this.currentSoundboardSfx,
      mediaInfo: sample ? null : (this.getMediaInfo?.() ?? null),
      shutdownCountdown: sample ? null : this.shutdownCountdown,
      match: sample ? null : this.match,
      longBets: sample ? undefined : this.longBets,
      chatbotLeaderboard: sample ? undefined : this.chatbotLeaderboard,
      telemetry: sample
        ? {
            autoLiveEnabled: isAutoLiveEnabled(settings),
            autoLiveMode: resolveAutoLiveMode(settings),
            assistActive: resolveAutoLiveMode(settings) === 'assist',
          }
        : this.layerTelemetry(),
      maxDimension,
      videoAspect,
      mediaImages: this.resolveStudioMediaImages(overlays),
      remoteImages: this.studioRemoteCache,
    });
  }

  earningsOverlayText(): string {
    const snapshot = this.earnings.get();
    this.chatEngine?.setEarningsCard(this.buildEarningsCard(snapshot));
    if (!snapshot) return '';
    return formatEarningsOverlay(
      this.settings.earnings.overlay_template,
      snapshot,
      this.settings.earnings,
      this.queue?.(),
    );
  }

  private currentEarningsCard(): ChatEarningsCard | null {
    return this.buildEarningsCard(this.earnings.get());
  }

  private buildEarningsCard(snapshot: EarningsSnapshot | null): ChatEarningsCard | null {
    if (
      !snapshot ||
      !snapshot.enabled ||
      !snapshot.configured ||
      snapshot.missing ||
      snapshot.status === 'missing' ||
      snapshot.status === 'inactive' ||
      snapshot.status === 'disabled' ||
      snapshot.status === 'unconfigured'
    ) {
      this.lastValidEarningsCard = null;
      this.lastValidCardStreamerId = null;
      return null;
    }
    if (snapshot.net === null && snapshot.gross === null && snapshot.coins === null) {
      if (snapshot.status === 'error' && snapshot.streamer_id === this.lastValidCardStreamerId) {
        return this.lastValidEarningsCard;
      }
      this.lastValidEarningsCard = null;
      this.lastValidCardStreamerId = null;
      return null;
    }
    const card: ChatEarningsCard = {
      periodLabel: snapshot.period_label || snapshot.period || 'Heute',
      currency: snapshot.currency,
      net: snapshot.net,
      gross: snapshot.gross,
      coins: snapshot.coins,
      goalAmount: this.settings.earnings.goal_amount,
      goalLabel: this.settings.earnings.goal_label,
    };
    this.lastValidEarningsCard = card;
    this.lastValidCardStreamerId = snapshot.streamer_id;
    return card;
  }

  chatStatus(): StatusSnapshot['chat'] {
    const chat = this.settings.overlays.chat;
    const hasProChat = (this.settings.overlays.layers ?? []).some(
      (layer) => layer.enabled && layer.kind === 'chat',
    );
    return {
      enabled: Boolean(chat?.enabled || hasProChat),
      engine: chat?.engine ?? null,
      messages: this.currentMessages.length,
      last_message_at: isoOrNull(this.lastMessageAt),
      api_configured: Boolean(chat?.api_url || this.settings.chat.api_url),
      canvas_active: Boolean(this.chatEngine),
      viewers: this.chat?.viewers ?? null,
    };
  }

  private getPreviewEngine(): ChatOverlayEngine {
    if (!this.previewEngine || this.previewEngineDirty) {
      this.previewEngine = new ChatOverlayEngine({
        settings: this.settings,
        overlays: this.settings.overlays,
        logger: this.logger,
      });
      this.previewEngine.setQueue(this.queueInput());
      this.previewEngine.setViewers(this.chat?.viewers ?? null);
      this.previewEngine.setMusic(this.currentMusic);
      this.previewEngineDirty = false;
    }
    return this.previewEngine;
  }

  private studioEarningsText(settings: Settings, sample: boolean): string {
    const current = this.earnings.get() ?? null;
    if (current && (current.net !== null || current.gross !== null || current.coins !== null)) {
      return formatEarningsOverlay(settings.earnings.overlay_template, current, settings.earnings, this.queue?.());
    }
    if (!sample) return '';
    const demo = {
      ...current,
      period: settings.earnings.period,
      period_label: 'Heute',
      net: 205.28,
      gross: 410.64,
      coins: 42505,
      viewers: 344,
      followers: 76800,
      gifts: 42,
      gifts_sent: 77,
      gifters: 12,
      currency: 'EUR',
      display_name: 'Beispiel',
      streamer_name: 'Beispiel',
      streamer_handle: 'beispiel',
      is_live: true,
      session: {
        id: null,
        started_at: null,
        ended_at: null,
        status: 'active',
        peak_viewers: 400,
        last_fan_tickets: 120,
        coins: 2000,
        gifts: 4,
        net: 12.4,
        gross: 24.8,
        currency: 'EUR',
      },
      top_gift: { name: 'Money Gun', coins: 6000, count: 2 },
      top_gifter: { username: 'viewer', display_name: null, coins: 1200 },
      last_seen_at: new Date().toISOString(),
    } as EarningsSnapshot;
    return formatEarningsOverlay(settings.earnings.overlay_template, demo, settings.earnings, this.queue?.());
  }
}
