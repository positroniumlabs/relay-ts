import type { Logger } from 'pino';
import {
  resolveAutoLiveMode,
  resolveStreamKey,
  resolveYouTubeAutoStartMode,
  type PlaylistConfig,
  type Settings,
  type StreamerConfig,
} from '../config/schema.js';
import type { StatusSnapshot, StreamState } from '../events.js';
import type { OnlineMonitor } from '../online/monitor.js';
import type { StreamerStore } from '../store/streamer-store.js';
import { sortStreamersByPriority } from '../streamer-order.js';
import { computeAutoStartWindowBounds } from '../youtube/automation.js';
import type {
  YouTubePendingStartDelayView,
  YouTubeSuppressedStreamerView,
} from '../youtube/service.js';
import type { AsyncLock } from '../../utils/process.js';
import { StreamerOfflineError, toErrorMessage } from '../../utils/errors.js';
import type { MediaPlaybackController } from '../supervisor/media-playback-controller.js';
import type { PauseController } from '../supervisor/pause-controller.js';
import type { PlaylistController, PlaylistStartOptions } from '../supervisor/playlist-controller.js';
import type { SinkController } from '../supervisor/sink-controller.js';
import type { StartStreamerOptions } from '../supervisor/streamer-launcher.js';
import { decideAutoLiveAction, decideAutoLiveOnSessionEnded } from './policy.js';
import {
  refreshReturnPlaylistState,
  type AutoLiveDecision,
  type AutoLiveEngineRuntimeContext,
  type AutoLiveMode,
  type AutoLiveSessionOrigin,
  type AutoLiveStreamerInput,
  type AutoLiveSuppressedEntry,
  type PreferredReturnTarget,
} from './types.js';

const DEFAULT_COOLDOWN_MS = 120_000;
const MANUAL_STOP_MARKER_MS = 300_000;

export interface AutoLiveHost {
  lock: AsyncLock;
  store: StreamerStore;
  logger: Logger;
  media: MediaPlaybackController;
  playlistController: PlaylistController;
  isShuttingDown: () => boolean;
  getState: () => StreamState;
  getSettings: () => Settings;
  getActiveStreamer: () => StreamerConfig | null;
  getActiveTitle: () => string;
  getOnline: () => OnlineMonitor | undefined;
  getPauseController: () => PauseController;
  getSinkController: () => SinkController;
  setLastError: (message: string | null) => void;
  clearSourceReconnectTimer?: () => void;
  resolvePlaylist: (id: string) => PlaylistConfig | null;
  emitStreamers: () => void;
  emitStatus: () => void;
  start: (id: string) => Promise<StatusSnapshot>;
  startStreamerLocked: (
    streamer: StreamerConfig,
    options: StartStreamerOptions,
  ) => Promise<StatusSnapshot>;
  startFileLocked: (file: string, options: PlaylistStartOptions) => Promise<StatusSnapshot>;
  stopInternalLocked: (options?: {
    immediateCompleteYouTube?: boolean;
    stopReason?: string;
  }) => Promise<StatusSnapshot>;
  syncActiveYouTubeMetadata?: (
    streamKey: string,
    context: { streamer: StreamerConfig; tiktokTitle: string },
  ) => void;
}

/**
 * Unified AUTOLIVE coordinator replacing the legacy split between
 * PreferredSwitchCoordinator and AutoSwitchController.
 *
 * All transitions run under `host.lock`, driven by pure policy decisions in
 * `decideAutoLiveAction` and `decideAutoLiveOnSessionEnded`.
 */
export class AutoLiveEngine {
  private preferredReturn: PreferredReturnTarget | null = null;
  private autoActiveId: string | null = null;
  private sessionOriginState: AutoLiveSessionOrigin | null = null;
  private lastSyncedStreamerIdState: string | null = null;
  private lastDecisionState: AutoLiveDecision | null = null;
  private lastDecisionAtState: string | null = null;

  /** Cooldown expiry epoch ms per streamer ID. */
  private readonly cooldownUntil = new Map<string, number>();
  /** Streamers manually stopped by the operator; suppressed until they go offline. */
  private readonly manualStoppedIds = new Set<string>();
  /** First timestamp (ms) when a preferred streamer was seen online. */
  private readonly onlineFirstSeenAt = new Map<string, number>();

  private delayRecheckTimer?: NodeJS.Timeout;
  private windowBoundaryTimer?: NodeJS.Timeout;

  constructor(private readonly host: AutoLiveHost) {}

  get returnTarget(): PreferredReturnTarget | null {
    return this.preferredReturn;
  }

  get autoActivePreferredId(): string | null {
    return this.autoActiveId;
  }

  get sessionOrigin(): AutoLiveSessionOrigin | null {
    return this.sessionOriginState;
  }

  get lastDecision(): AutoLiveDecision | null {
    return this.lastDecisionState;
  }

  get lastDecisionAt(): string | null {
    return this.lastDecisionAtState;
  }

  get currentMode(): AutoLiveMode {
    return resolveAutoLiveMode(this.host.getSettings());
  }

  /**
   * True when the current playback session is managed by `full` AutoLive
   * (either started/taken over in `full` mode, or an active preferred streamer
   * while `full` mode is active).
   */
  get isFullAutoLiveActive(): boolean {
    if (this.currentMode !== 'full') return false;
    return (
      this.sessionOriginState === 'autolive_full' ||
      Boolean(this.host.getActiveStreamer()?.preferred)
    );
  }

  /** True when any AutoLive session origin (`assist`, `semi`, `full`) is active. */
  get isAutoLiveSession(): boolean {
    return (
      this.sessionOriginState === 'autolive_assist' ||
      this.sessionOriginState === 'autolive_semi' ||
      this.sessionOriginState === 'autolive_full'
    );
  }

  isAssistModeActive(): boolean {
    return this.currentMode === 'assist';
  }

  setSessionOrigin(origin: AutoLiveSessionOrigin | null): void {
    this.sessionOriginState = origin;
    if (!origin || origin === 'manual') {
      this.lastSyncedStreamerIdState = null;
    }
  }

  markAutoActivePreferred(streamerId: string | null, mode?: AutoLiveMode): void {
    this.autoActiveId = streamerId;
    if (streamerId) {
      const effectiveMode = mode ?? this.currentMode;
      this.sessionOriginState =
        effectiveMode === 'full'
          ? 'autolive_full'
          : effectiveMode === 'assist'
            ? 'autolive_assist'
            : 'autolive_semi';
      this.lastSyncedStreamerIdState = streamerId;
    }
  }

  markMetadataSynced(streamerId: string | null): void {
    this.lastSyncedStreamerIdState = streamerId;
  }

  setReturnTarget(target: PreferredReturnTarget | null): void {
    this.preferredReturn = target;
  }

  clearReturnTarget(): void {
    this.preferredReturn = null;
  }

  markEnded(streamerId: string, cooldownMs = DEFAULT_COOLDOWN_MS): void {
    const untilMs = Date.now() + Math.max(1_000, cooldownMs);
    this.cooldownUntil.set(streamerId, untilMs);
  }

  markManuallyStopped(streamerId: string): void {
    this.manualStoppedIds.add(streamerId);
  }

  clearEnded(streamerId: string): void {
    this.cooldownUntil.delete(streamerId);
    this.manualStoppedIds.delete(streamerId);
  }

  clearAllEnded(): void {
    this.cooldownUntil.clear();
    this.manualStoppedIds.clear();
  }

  clearCooldowns(streamerId?: string): void {
    if (streamerId) {
      this.clearEnded(streamerId);
    } else {
      this.clearAllEnded();
    }
    this.scheduleRecheck(20);
  }

  isSuppressed(id: string, now = Date.now()): boolean {
    if (this.manualStoppedIds.has(id)) return true;
    const untilMs = this.cooldownUntil.get(id);
    if (!untilMs) return false;
    if (now >= untilMs) {
      this.cooldownUntil.delete(id);
      return false;
    }
    return true;
  }

  suppressedEntries(now = Date.now()): AutoLiveSuppressedEntry[] {
    const result: AutoLiveSuppressedEntry[] = [];
    for (const id of this.manualStoppedIds) {
      result.push({
        id,
        untilMs: now + MANUAL_STOP_MARKER_MS,
        remainingSeconds: 0,
        manual: true,
      });
    }
    for (const [id, untilMs] of this.cooldownUntil) {
      const remainingMs = untilMs - now;
      if (remainingMs <= 0) {
        this.cooldownUntil.delete(id);
        continue;
      }
      if (this.manualStoppedIds.has(id)) continue;
      result.push({
        id,
        untilMs,
        remainingSeconds: Math.ceil(remainingMs / 1000),
      });
    }
    return result;
  }

  cleanEnded(
    now: number,
    isStreamerOnline: (id: string) => boolean | null,
    hasStreamer: (id: string) => boolean,
  ): void {
    for (const id of this.manualStoppedIds) {
      if (!hasStreamer(id) || isStreamerOnline(id) === false) {
        this.manualStoppedIds.delete(id);
      }
    }
    for (const [id, untilMs] of this.cooldownUntil) {
      if (!hasStreamer(id) || isStreamerOnline(id) === false || now >= untilMs) {
        this.cooldownUntil.delete(id);
      }
    }
  }

  autoStartCandidates(streamers: StreamerConfig[]): StreamerConfig[] {
    return sortStreamersByPriority(streamers.filter((s) => s.enabled && s.auto_start));
  }

  triggerRecheck(): void {
    void this.evaluate();
  }

  dispose(): void {
    if (this.delayRecheckTimer) {
      clearTimeout(this.delayRecheckTimer);
      this.delayRecheckTimer = undefined;
    }
    if (this.windowBoundaryTimer) {
      clearTimeout(this.windowBoundaryTimer);
      this.windowBoundaryTimer = undefined;
    }
  }

  deactivateAutoLive(): void {
    if (this.delayRecheckTimer) {
      clearTimeout(this.delayRecheckTimer);
      this.delayRecheckTimer = undefined;
    }
    this.preferredReturn = null;
    this.autoActiveId = null;
    this.lastSyncedStreamerIdState = null;
    if (this.isAutoLiveSession) {
      this.sessionOriginState = this.host.getActiveStreamer() ? 'manual' : null;
    }
    const pauseController = this.host.getPauseController();
    pauseController.clearAutoLiveGrace?.();
    pauseController.rearmPauseLimitIfPaused?.();
  }

  handleOnlineStatuses(): void {
    const online = this.host.getOnline();
    this.cleanEnded(
      Date.now(),
      (id) => {
        const streamer = this.host.store.get(id);
        return streamer && online ? online.isOnline(streamer) : null;
      },
      (id) => Boolean(this.host.store.get(id)),
    );
    this.host.emitStreamers();
    void this.evaluate();
  }

  getRuntimeContext(): AutoLiveEngineRuntimeContext {
    const now = Date.now();
    const settings = this.host.getSettings();
    const mode = resolveAutoLiveMode(settings);
    this.syncPresence(now);

    const startDelayMs = Math.max(0, settings.youtube.auto_start_delay_seconds ?? 0) * 1000;
    const pendingStartDelays: YouTubePendingStartDelayView[] = [];
    if (startDelayMs > 0 && mode !== 'off') {
      const online = this.host.getOnline();
      const preferred = sortStreamersByPriority(
        this.host.store.list().filter((s) => s.enabled && s.preferred),
      );
      for (const s of preferred) {
        if (online?.isOnline(s) !== true) continue;
        const firstSeen = this.onlineFirstSeenAt.get(s.id);
        if (!firstSeen) continue;
        const remainingMs = startDelayMs - (now - firstSeen);
        if (remainingMs > 0) {
          pendingStartDelays.push({
            streamer_id: s.id,
            streamer_name: s.name,
            ready_at: new Date(firstSeen + startDelayMs).toISOString(),
            remaining_seconds: Math.ceil(remainingMs / 1000),
          });
        }
      }
    }

    const suppressedStreamers: YouTubeSuppressedStreamerView[] = this.suppressedEntries(now).map(
      (entry) => ({
        streamer_id: entry.id,
        streamer_name: this.host.store.get(entry.id)?.name ?? entry.id,
        until: new Date(entry.untilMs).toISOString(),
        remaining_seconds: entry.remainingSeconds,
      }),
    );

    const active = this.host.getActiveStreamer();
    const windowState = this.evaluateWindow(settings, mode, now);
    return {
      autoLiveMode: mode,
      assistActive: mode === 'assist',
      assistStreamerId: mode === 'assist' ? (active?.id ?? null) : null,
      assistFallbackActive: false,
      assistFallbackMode: 'off',
      pendingStartDelays,
      suppressedStreamers,
      windowActive: windowState.withinWindow,
      windowOpensAt:
        windowState.nextOpenAtMs !== null ? new Date(windowState.nextOpenAtMs).toISOString() : null,
      windowClosesAt:
        windowState.nextCloseAtMs !== null
          ? new Date(windowState.nextCloseAtMs).toISOString()
          : null,
    };
  }

  async evaluate(): Promise<void> {
    if (
      this.host.isShuttingDown() ||
      this.host.playlistController.isAdvancePending ||
      this.host.getState() === 'stopping'
    ) {
      return;
    }

    await this.host.lock.run(async () => {
      if (
        this.host.isShuttingDown() ||
        this.host.playlistController.isAdvancePending ||
        this.host.getState() === 'stopping'
      ) {
        return;
      }

      const now = Date.now();
      const settings = this.host.getSettings();
      const mode = resolveAutoLiveMode(settings);
      const windowState = this.evaluateWindow(settings, mode, now);
      if (windowState.nextBoundaryDelayMs !== null) {
        this.scheduleWindowBoundaryCheck(windowState.nextBoundaryDelayMs);
      }

      if (mode === 'off' || !settings.online.enabled) {
        return;
      }

      this.syncPresence(now);
      const decision = decideAutoLiveAction(this.buildPolicyInput(settings, mode, windowState.withinWindow, now));
      this.recordDecision(decision, now);

      if (decision.action === 'noop') {
        if (decision.soonestReadyMs !== null && decision.soonestReadyMs !== undefined) {
          this.scheduleRecheck(decision.soonestReadyMs + 50);
        }
        return;
      }

      await this.executeDecisionLocked(decision, mode);
    });
  }

  async handleSessionEndedLocked(reason: string): Promise<boolean> {
    if (this.host.isShuttingDown()) return false;
    const pauseController = this.host.getPauseController();
    const settings = this.host.getSettings();
    const mode = resolveAutoLiveMode(settings);

    const ended = this.host.getActiveStreamer();
    const endedId = ended?.preferred ? ended.id : null;
    if (endedId) {
      this.markEnded(endedId, DEFAULT_COOLDOWN_MS);
    }

    const now = Date.now();
    this.syncPresence(now);
    const windowState = this.evaluateWindow(settings, mode, now);
    if (windowState.nextBoundaryDelayMs !== null) {
      this.scheduleWindowBoundaryCheck(windowState.nextBoundaryDelayMs);
    }

    const decision = decideAutoLiveOnSessionEnded({
      mode,
      onlineEnabled: settings.online.enabled,
      withinWindow: windowState.withinWindow,
      autoStartDelayMs: Math.max(0, settings.youtube.auto_start_delay_seconds ?? 0) * 1000,
      now,
      endedStreamerId: endedId,
      hasReturnTarget: Boolean(this.preferredReturn),
      streamers: this.buildStreamerInputs(now),
    });
    this.recordDecision(decision, now);

    if (decision.action === 'noop') {
      // `assist` and `semi` leave the stream in offline pause/reconnect when no alternative is live.
      pauseController.clearAutoLiveGrace?.();
      pauseController.rearmPauseLimitIfPaused?.();
      return false;
    }

    pauseController.clearAutoLiveGrace?.();
    pauseController.clearOfflinePauseTimer();
    pauseController.clearPauseLimit();
    pauseController.markDisconnectProtection(false);
    this.host.clearSourceReconnectTimer?.();
    this.autoActiveId = null;

    await this.executeDecisionLocked(decision, mode, reason);
    return true;
  }

  capturePreferredReturnTarget(): PreferredReturnTarget | null {
    const sinkKey = this.host.getSinkController().key;
    if (!sinkKey) return null;
    const activeMediaFile = this.host.media.file;
    const currentPlaylist = this.host.playlistController.current;
    if (activeMediaFile) {
      if (!currentPlaylist) return null;
      return {
        kind: 'file',
        file: activeMediaFile,
        key: sinkKey,
        playlist: currentPlaylist,
        seekSeconds: this.host.media.currentPosition(),
      };
    }
    const activeStreamer = this.host.getActiveStreamer();
    if (activeStreamer) {
      return {
        kind: 'streamer',
        streamer: activeStreamer,
        key: sinkKey,
        playlist: currentPlaylist ?? undefined,
      };
    }
    return null;
  }

  async returnToPreferredOriginLocked(reason: string): Promise<boolean> {
    const target = this.preferredReturn;
    if (!target) return false;
    this.preferredReturn = null;
    this.autoActiveId = null;
    const pauseController = this.host.getPauseController();
    pauseController.clearAutoLiveGrace?.();
    pauseController.clearOfflinePauseTimer();
    pauseController.markDisconnectProtection(false);
    const ended = this.host.getActiveStreamer();
    const endedId = ended?.preferred ? ended.id : undefined;
    if (endedId) this.markEnded(endedId, DEFAULT_COOLDOWN_MS);

    this.host.logger.info(
      {
        from: endedId ?? null,
        to: target.kind === 'streamer' ? target.streamer?.id : target.file,
        reason,
      },
      'Bevorzugter Streamer beendet – Rückkehr zum vorherigen Ziel',
    );
    try {
      if (target.kind === 'streamer' && target.streamer) {
        const streamer = this.host.store.get(target.streamer.id) ?? target.streamer;
        await this.host.startStreamerLocked(streamer, {
          key: target.key,
          playlist: target.playlist
            ? refreshReturnPlaylistState(target.playlist, (id) => this.host.resolvePlaylist(id))
            : undefined,
          allowOfflineWait: false,
          intro: false,
          preservePreferredReturn: true,
        });
      } else if (target.kind === 'file' && target.file && target.playlist) {
        await this.host.startFileLocked(target.file, {
          key: target.key,
          playlist: refreshReturnPlaylistState(target.playlist, (id) =>
            this.host.resolvePlaylist(id),
          ),
          seekSeconds: target.seekSeconds,
        });
      }
      return true;
    } catch (error) {
      const msg = toErrorMessage(error);
      this.host.setLastError(msg);
      this.host.logger.warn(
        { err: msg },
        'Rückkehr zum vorherigen Streamer ist fehlgeschlagen – wechsle in Idle',
      );
      await this.host.stopInternalLocked();
      return true;
    }
  }

  async autoStart(): Promise<void> {
    const candidates = this.autoStartCandidates(this.host.store.list());
    for (const candidate of candidates) {
      try {
        this.host.logger.info(
          { streamer: candidate.id, priority: candidate.priority },
          'Auto-Start',
        );
        await this.host.start(candidate.id);
        return;
      } catch (error) {
        this.host.logger.warn(
          { streamer: candidate.id, err: toErrorMessage(error) },
          'Auto-Start fehlgeschlagen',
        );
      }
    }
  }

  private async executeDecisionLocked(
    decision: Exclude<AutoLiveDecision, { action: 'noop' }>,
    mode: AutoLiveMode,
    extraReason?: string,
  ): Promise<void> {
    if (decision.action === 'stop') {
      const active = this.host.getActiveStreamer();
      if (active?.preferred) {
        this.markEnded(active.id, DEFAULT_COOLDOWN_MS);
      }
      this.host.logger.info(
        { streamer: active?.id ?? null, reason: extraReason ?? decision.reason, mode },
        'AutoLive beendet Session sauber in Idle',
      );
      await this.host.stopInternalLocked({
        immediateCompleteYouTube: true,
        stopReason: decision.reason,
      });
      return;
    }

    if (decision.action === 'return_to_origin') {
      await this.returnToPreferredOriginLocked(extraReason ?? decision.reason);
      return;
    }

    if (decision.action === 'sync_metadata') {
      const active = this.host.getActiveStreamer();
      const sinkKey = this.host.getSinkController().key;
      if (!active || active.id !== decision.streamerId || !sinkKey) return;
      this.lastSyncedStreamerIdState = active.id;
      this.host.syncActiveYouTubeMetadata?.(sinkKey, {
        streamer: active,
        tiktokTitle: this.host.getActiveTitle(),
      });
      return;
    }

    // `start` or `switch`
    const candidate = this.host.store.get(decision.streamerId);
    if (!candidate || !candidate.enabled) return;
    const key = resolveStreamKey(candidate).key;
    if (!key) return;

    const currentActive = this.host.getActiveStreamer();
    const previousTarget = this.preferredReturn;
    const previousAutoId = this.autoActiveId;
    const preserveReturn = decision.action === 'switch' && decision.preserveReturn;
    if (preserveReturn && !previousTarget && !currentActive?.preferred) {
      this.preferredReturn = this.capturePreferredReturnTarget();
    }

    this.host.logger.info(
      {
        streamer: candidate.id,
        priority: candidate.priority,
        mode,
        action: decision.action,
        reason: decision.reason,
        preempted: currentActive?.id ?? null,
      },
      currentActive
        ? 'AutoLive wechselt zu bevorzugtem Streamer'
        : 'AutoLive startet bevorzugten Streamer',
    );

    try {
      await this.host.startStreamerLocked(candidate, {
        key,
        allowOfflineWait: false,
        preservePreferredReturn: preserveReturn,
        autoPreferredSwitch: true,
        autoSwitchMode: mode,
      });
    } catch (error) {
      if (preserveReturn && !previousTarget && this.host.getActiveStreamer()?.id !== candidate.id) {
        this.preferredReturn = null;
      }
      this.autoActiveId =
        this.host.getActiveStreamer()?.id === previousAutoId ? previousAutoId : null;
      if (error instanceof StreamerOfflineError || /offline|nicht live/i.test(toErrorMessage(error))) {
        const online = this.host.getOnline();
        if (online && typeof online.markOffline === 'function') {
          online.markOffline(candidate);
        }
        this.markEnded(candidate.id, DEFAULT_COOLDOWN_MS);
        this.scheduleRecheck(100);
      }
      this.host.logger.warn(
        { streamer: candidate.id, err: toErrorMessage(error) },
        'Automatischer Start/Wechsel des bevorzugten Streamers fehlgeschlagen',
      );
    }
  }

  private syncPresence(now: number): void {
    const online = this.host.getOnline();
    const preferred = this.host.store.list().filter((s) => s.enabled && s.preferred);
    const preferredIds = new Set(preferred.map((s) => s.id));
    for (const id of this.onlineFirstSeenAt.keys()) {
      if (!preferredIds.has(id)) this.onlineFirstSeenAt.delete(id);
    }
    for (const streamer of preferred) {
      const status = online?.isOnline(streamer);
      if (status === true) {
        if (!this.onlineFirstSeenAt.has(streamer.id)) {
          this.onlineFirstSeenAt.set(streamer.id, now);
        }
      } else if (status === false) {
        this.onlineFirstSeenAt.delete(streamer.id);
      }
    }
  }

  private buildStreamerInputs(now: number): AutoLiveStreamerInput[] {
    const online = this.host.getOnline();
    return this.host.store.list().map((s) => ({
      id: s.id,
      name: s.name,
      enabled: s.enabled,
      preferred: s.preferred,
      priority: s.priority,
      hasKey: Boolean(resolveStreamKey(s).key),
      online: online ? online.isOnline(s) : null,
      onlineSinceMs: this.onlineFirstSeenAt.get(s.id) ?? null,
      suppressed: this.isSuppressed(s.id, now),
    }));
  }

  private buildPolicyInput(
    settings: Settings,
    mode: AutoLiveMode,
    withinWindow: boolean,
    now: number,
  ) {
    const active = this.host.getActiveStreamer();
    const pauseController = this.host.getPauseController();
    return {
      mode,
      onlineEnabled: settings.online.enabled,
      withinWindow,
      autoStopOnWindowEnd: Boolean(settings.youtube.auto_stop_on_window_end),
      preemptHigherPriority: settings.online.preempt_higher_priority !== false,
      idleAllowWhileScreen: Boolean(settings.online.idle_allow_while_screen),
      autoStartDelayMs: Math.max(0, settings.youtube.auto_start_delay_seconds ?? 0) * 1000,
      now,
      relayState: this.host.getState(),
      activeStreamer: active
        ? { id: active.id, preferred: active.preferred, priority: active.priority }
        : null,
      activeMediaFile: this.host.media.file,
      manualScreen: pauseController.manualScreen,
      pauseReason: pauseController.pauseReason,
      sessionOrigin: this.sessionOriginState,
      hasReturnTarget: Boolean(this.preferredReturn),
      lastSyncedStreamerId: this.lastSyncedStreamerIdState,
      streamers: this.buildStreamerInputs(now),
    };
  }

  private evaluateWindow(
    settings: Settings,
    mode: AutoLiveMode,
    now: number,
  ): {
    withinWindow: boolean;
    nextOpenAtMs: number | null;
    nextCloseAtMs: number | null;
    nextBoundaryDelayMs: number | null;
  } {
    const windowObj = settings.youtube.auto_start_time_window;
    const ytStartMode = resolveYouTubeAutoStartMode(settings.youtube.auto_start);
    const windowEnforced =
      mode !== 'assist' &&
      mode !== 'off' &&
      settings.youtube.auto_transition !== false &&
      (ytStartMode === 'window_only' ||
        (ytStartMode === 'always' && Boolean(windowObj?.enabled)));

    const bounds = windowObj?.enabled
      ? computeAutoStartWindowBounds(windowObj, now)
      : { active: true, nextOpenAtMs: null, nextCloseAtMs: null };

    if (!windowEnforced) {
      return {
        withinWindow: true,
        nextOpenAtMs: bounds.nextOpenAtMs,
        nextCloseAtMs: bounds.nextCloseAtMs,
        nextBoundaryDelayMs: null,
      };
    }

    const nextBoundaryDelayMs = !bounds.active
      ? bounds.nextOpenAtMs !== null
        ? Math.max(100, bounds.nextOpenAtMs - now + 150)
        : null
      : bounds.nextCloseAtMs !== null && settings.youtube.auto_stop_on_window_end
        ? Math.max(100, bounds.nextCloseAtMs - now + 150)
        : null;

    return {
      withinWindow: bounds.active,
      nextOpenAtMs: bounds.nextOpenAtMs,
      nextCloseAtMs: bounds.nextCloseAtMs,
      nextBoundaryDelayMs,
    };
  }

  private recordDecision(decision: AutoLiveDecision, now: number): void {
    this.lastDecisionState = decision;
    this.lastDecisionAtState = new Date(now).toISOString();
  }

  private scheduleRecheck(delayMs: number): void {
    if (this.host.isShuttingDown()) return;
    if (this.delayRecheckTimer) {
      clearTimeout(this.delayRecheckTimer);
    }
    const clamped = Math.max(50, Math.min(delayMs, 3_600_000));
    this.delayRecheckTimer = setTimeout(() => {
      this.delayRecheckTimer = undefined;
      void this.evaluate();
    }, clamped);
    this.delayRecheckTimer.unref?.();
  }

  private scheduleWindowBoundaryCheck(delayMs: number): void {
    if (this.host.isShuttingDown()) return;
    if (this.windowBoundaryTimer) {
      clearTimeout(this.windowBoundaryTimer);
    }
    const clamped = Math.max(100, Math.min(delayMs, 3_600_000));
    this.windowBoundaryTimer = setTimeout(() => {
      this.windowBoundaryTimer = undefined;
      void this.evaluate();
    }, clamped);
    this.windowBoundaryTimer.unref?.();
  }
}
