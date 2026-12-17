import type { Logger } from 'pino';
import {
  isAutoLiveEnabled,
  resolveAutoLiveMode,
  resolvePreferredAutoMode,
  resolveStreamKey,
  resolveYouTubeAutoStartMode,
  type PlaylistConfig,
  type Settings,
  type StreamerConfig,
} from '../config/schema.js';
import {
  computeAutoStartWindowBounds,
} from '../youtube/automation.js';
import type {
  AutoLiveRuntimeContext,
  YouTubePendingStartDelayView,
  YouTubeSuppressedStreamerView,
} from '../youtube/service.js';
import { toErrorMessage } from '../../utils/errors.js';
import type { AsyncLock } from '../../utils/process.js';
import type { StatusSnapshot, StreamState } from '../events.js';
import type { OnlineMonitor } from '../online/monitor.js';
import type { StreamerStore } from '../store/streamer-store.js';
import type { AutoSwitchController, PreferredReturnTarget } from './auto-switch-controller.js';
import type { MediaPlaybackController } from './media-playback-controller.js';
import type { PauseController } from './pause-controller.js';
import type { PlaylistController, PlaylistStartOptions } from './playlist-controller.js';
import type { SinkController } from './sink-controller.js';
import type { StartStreamerOptions } from './streamer-launcher.js';
import { sortStreamersByPriority } from '../streamer-order.js';

export interface PreferredSwitchHost {
  autoSwitch: AutoSwitchController;
  lock: AsyncLock;
  store: StreamerStore;
  logger: Logger;
  media: MediaPlaybackController;
  playlistController: PlaylistController;
  isShuttingDown: () => boolean;
  getState: () => StreamState;
  getSettings: () => Settings;
  getActiveStreamer: () => StreamerConfig | null;
  getOnline: () => OnlineMonitor | undefined;
  getPauseController: () => PauseController;
  getSinkController: () => SinkController;
  setLastError: (message: string | null) => void;
  clearSourceReconnectTimer?: () => void;
  resolvePlaylist: (id: string) => PlaylistConfig | null;
  emitStreamers: () => void;
  start: (id: string) => Promise<StatusSnapshot>;
  startStreamerLocked: (
    streamer: StreamerConfig,
    options: StartStreamerOptions,
  ) => Promise<StatusSnapshot>;
  startFileLocked: (file: string, options: PlaylistStartOptions) => Promise<StatusSnapshot>;
  startPauseLocked: () => Promise<void>;
  stopInternalLocked: (options?: {
    immediateCompleteYouTube?: boolean;
    stopReason?: string;
  }) => Promise<StatusSnapshot>;
  playFallbackTarget?: (target: string) => Promise<void>;
}

/**
 * Coordinates automatic preferred-streamer takeovers, restoration of the prior
 * playback target when a preferred streamer ends, Assist mode fallback, and
 * startup auto-start.
 */
export class PreferredSwitchCoordinator {
  private readonly onlineFirstSeenAt = new Map<string, number>();
  private readonly seenPreferredOnline = new Set<string>();
  private readonly preferredOfflineSince = new Map<string, number>();
  private assistStartedAt: number | null = null;
  private delayRecheckTimer?: NodeJS.Timeout;
  private windowBoundaryTimer?: NodeJS.Timeout;
  private assistFallbackActiveState = false;
  private lastFallbackAttemptAt = 0;

  constructor(private readonly host: PreferredSwitchHost) {}

  clearCooldowns(streamerId?: string): void {
    if (streamerId) {
      this.host.autoSwitch.clearEnded(streamerId);
    } else {
      this.host.autoSwitch.clearAllEnded();
    }
    this.scheduleRecheck(20);
  }

  triggerRecheck(): void {
    void this.maybeAutoSwitchPreferred();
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
    this.assistStartedAt = null;
    this.assistFallbackActiveState = false;
    this.host.autoSwitch.clearReturnTarget();
    this.host.autoSwitch.markAutoActivePreferred(null);
    if (this.host.autoSwitch.isAutoLiveSession) {
      this.host.autoSwitch.setSessionOrigin(this.host.getActiveStreamer() ? 'manual' : null);
    }
    const pauseController = this.host.getPauseController();
    pauseController.clearAutoLiveGrace?.();
    pauseController.rearmPauseLimitIfPaused?.();
  }

  private scheduleWindowBoundaryCheck(delayMs: number): void {
    if (this.host.isShuttingDown()) return;
    if (this.windowBoundaryTimer) {
      clearTimeout(this.windowBoundaryTimer);
    }
    const clamped = Math.max(100, Math.min(delayMs, 3_600_000));
    this.windowBoundaryTimer = setTimeout(() => {
      this.windowBoundaryTimer = undefined;
      void this.maybeAutoSwitchPreferred();
    }, clamped);
    this.windowBoundaryTimer.unref?.();
  }

  private scheduleRecheck(delayMs: number): void {
    if (this.host.isShuttingDown()) return;
    if (this.delayRecheckTimer) {
      clearTimeout(this.delayRecheckTimer);
    }
    const clamped = Math.max(50, Math.min(delayMs, 3_600_000));
    this.delayRecheckTimer = setTimeout(() => {
      this.delayRecheckTimer = undefined;
      void this.maybeAutoSwitchPreferred();
    }, clamped);
    this.delayRecheckTimer.unref?.();
  }

  private syncPresence(settings: Settings, now: number): void {
    const online = this.host.getOnline();
    const mode = resolvePreferredAutoMode(settings.online);
    if (mode === 'assist') {
      this.assistStartedAt ??= now;
    } else {
      this.assistStartedAt = null;
      this.assistFallbackActiveState = false;
    }

    const preferred = this.host.store.list().filter((s) => s.enabled && s.preferred);
    const preferredIds = new Set(preferred.map((s) => s.id));
    for (const id of this.onlineFirstSeenAt.keys()) {
      if (!preferredIds.has(id)) this.onlineFirstSeenAt.delete(id);
    }
    for (const id of this.preferredOfflineSince.keys()) {
      if (!preferredIds.has(id)) this.preferredOfflineSince.delete(id);
    }

    for (const streamer of preferred) {
      const status = online?.isOnline(streamer);
      if (status === true) {
        if (!this.onlineFirstSeenAt.has(streamer.id)) {
          this.onlineFirstSeenAt.set(streamer.id, now);
        }
        this.seenPreferredOnline.add(streamer.id);
        this.preferredOfflineSince.delete(streamer.id);
      } else if (status === false) {
        this.onlineFirstSeenAt.delete(streamer.id);
        if (!this.preferredOfflineSince.has(streamer.id)) {
          this.preferredOfflineSince.set(streamer.id, now);
        }
      }
    }
  }

  private evaluateMode(
    settings: Settings,
    now: number,
  ): {
    switchMode: 'off' | 'idle_only' | 'takeover';
    assistActive: boolean;
    assistStreamerId: string | null;
    assistFallbackActive: boolean;
    nextRecheckMs: number | null;
  } {
    const mode = resolvePreferredAutoMode(settings.online);
    if (!settings.online.enabled || mode === 'off') {
      this.assistFallbackActiveState = false;
      return {
        switchMode: 'off',
        assistActive: false,
        assistStreamerId: null,
        assistFallbackActive: false,
        nextRecheckMs: null,
      };
    }

    const ytStartMode = resolveYouTubeAutoStartMode(settings.youtube.auto_start);
    const windowObj = settings.youtube.auto_start_time_window;
    const windowEnforced =
      mode !== 'assist' &&
      isAutoLiveEnabled(settings) &&
      (settings.youtube.auto_create_broadcast || settings.youtube.auto_stop_on_window_end) &&
      (ytStartMode === 'window_only' ||
        (ytStartMode === 'always' && Boolean(windowObj?.enabled)));
    const bounds = windowObj?.enabled
      ? computeAutoStartWindowBounds(windowObj, now)
      : { active: true, nextOpenAtMs: null, nextCloseAtMs: null };
    const withinWindow = windowEnforced ? bounds.active : true;
    const nextWindowBoundaryMs = !windowEnforced
      ? null
      : withinWindow
        ? bounds.nextCloseAtMs !== null && settings.youtube.auto_stop_on_window_end
          ? Math.max(100, bounds.nextCloseAtMs - now + 150)
          : null
        : bounds.nextOpenAtMs !== null
          ? Math.max(100, bounds.nextOpenAtMs - now + 150)
          : null;

    if (windowEnforced && !withinWindow) {
      this.assistFallbackActiveState = false;
      return {
        switchMode: 'off',
        assistActive: false,
        assistStreamerId: null,
        assistFallbackActive: false,
        nextRecheckMs: nextWindowBoundaryMs,
      };
    }

    if (mode !== 'assist') {
      this.assistFallbackActiveState = false;
      return {
        switchMode: mode,
        assistActive: false,
        assistStreamerId: null,
        assistFallbackActive: false,
        nextRecheckMs: nextWindowBoundaryMs,
      };
    }

    const online = this.host.getOnline();
    const active = this.host.getActiveStreamer();
    const preferred = sortStreamersByPriority(
      this.host.store.list().filter((s) => s.enabled && s.preferred),
    );
    const primary = preferred[0] ?? null;
    const onlinePreferred = preferred.find((s) => online?.isOnline(s) === true) ?? null;
    const assistTargetId =
      active?.preferred && online?.isOnline(active) !== false
        ? active.id
        : onlinePreferred?.id ?? active?.id ?? primary?.id ?? null;

    const fallbackMode = settings.online.assist_fallback_mode ?? 'off';
    if (fallbackMode !== 'off') {
      if (!primary) {
        this.assistFallbackActiveState = true;
        return {
          switchMode: fallbackMode,
          assistActive: false,
          assistStreamerId: null,
          assistFallbackActive: true,
          nextRecheckMs: null,
        };
      }
      if (online?.isOnline(primary) !== true) {
        const offlineDelayMs =
          Math.max(0, settings.online.assist_fallback_offline_minutes ?? 0) * 60_000;
        const offlineSince =
          this.preferredOfflineSince.get(primary.id) ?? this.assistStartedAt ?? now;
        const elapsedOffline = now - offlineSince;
        if (offlineDelayMs > 0 && elapsedOffline < offlineDelayMs) {
          this.assistFallbackActiveState = false;
          return {
            switchMode: 'takeover',
            assistActive: true,
            assistStreamerId: assistTargetId,
            assistFallbackActive: false,
            nextRecheckMs: offlineDelayMs - elapsedOffline + 50,
          };
        }
        this.assistFallbackActiveState = true;
        return {
          switchMode: fallbackMode,
          assistActive: false,
          assistStreamerId: null,
          assistFallbackActive: true,
          nextRecheckMs: null,
        };
      }
    }

    // Assist manages YouTube manually (metadata + hint only) while still
    // automatically switching TikTok to preferred streamers ordered by priority.
    this.assistFallbackActiveState = false;
    return {
      switchMode: 'takeover',
      assistActive: true,
      assistStreamerId: assistTargetId,
      assistFallbackActive: false,
      nextRecheckMs: null,
    };
  }

  isAssistModeActive(): boolean {
    const settings = this.host.getSettings();
    const autoMode = resolveAutoLiveMode(settings);
    if (autoMode !== 'assist') return false;
    return !this.assistFallbackActiveState;
  }

  getRuntimeContext(): AutoLiveRuntimeContext {
    const now = Date.now();
    const settings = this.host.getSettings();
    this.syncPresence(settings, now);
    const evalResult = this.evaluateMode(settings, now);
    const autoLiveMode = resolveAutoLiveMode(settings);
    const startDelayMs = Math.max(0, settings.youtube.auto_start_delay_seconds ?? 0) * 1000;
    const pendingStartDelays: YouTubePendingStartDelayView[] = [];
    if (startDelayMs > 0 && evalResult.switchMode !== 'off') {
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
    const suppressedStreamers: YouTubeSuppressedStreamerView[] = this.host.autoSwitch
      .suppressedEntries(now)
      .map((entry) => ({
        streamer_id: entry.id,
        streamer_name: this.host.store.get(entry.id)?.name ?? entry.id,
        until: new Date(entry.untilMs).toISOString(),
        remaining_seconds: entry.remainingSeconds,
      }));
    const windowObj = settings.youtube.auto_start_time_window;
    const windowBounds = windowObj?.enabled
      ? computeAutoStartWindowBounds(windowObj, now)
      : { active: true, nextOpenAtMs: null, nextCloseAtMs: null };
    return {
      autoLiveMode,
      assistActive: evalResult.assistActive,
      assistStreamerId: evalResult.assistStreamerId,
      assistFallbackActive: evalResult.assistFallbackActive,
      assistFallbackMode: settings.online.assist_fallback_mode ?? 'off',
      pendingStartDelays,
      suppressedStreamers,
      windowActive: windowObj?.enabled ? windowBounds.active : true,
      windowOpensAt:
        windowObj?.enabled && !windowBounds.active && windowBounds.nextOpenAtMs !== null
          ? new Date(windowBounds.nextOpenAtMs).toISOString()
          : null,
      windowClosesAt:
        windowObj?.enabled && windowBounds.active && windowBounds.nextCloseAtMs !== null
          ? new Date(windowBounds.nextCloseAtMs).toISOString()
          : null,
    };
  }

  async maybeAutoSwitchPreferred(): Promise<void> {
    const settings = this.host.getSettings();
    const pauseController = this.host.getPauseController();
    if (
      this.host.isShuttingDown() ||
      this.host.playlistController.isAdvancePending ||
      this.host.getState() === 'stopping'
    ) {
      return;
    }

    const now = Date.now();
    const prefMode = resolvePreferredAutoMode(settings.online);
    const autoLiveMode = resolveAutoLiveMode(settings);
    const windowObj = settings.youtube.auto_start_time_window;
    const ytStartMode = resolveYouTubeAutoStartMode(settings.youtube.auto_start);
    const windowEnforced =
      prefMode !== 'assist' &&
      settings.youtube.auto_transition !== false &&
      (autoLiveMode !== 'off' ||
        (settings.youtube.auto_stop_on_window_end && this.host.autoSwitch.isAutoLiveSession)) &&
      (settings.youtube.auto_create_broadcast || settings.youtube.auto_stop_on_window_end) &&
      (ytStartMode === 'window_only' ||
        (ytStartMode === 'always' && Boolean(windowObj?.enabled)));

    if (windowEnforced && windowObj?.enabled) {
      const bounds = computeAutoStartWindowBounds(windowObj, now);
      if (!bounds.active) {
        if (bounds.nextOpenAtMs !== null) {
          this.scheduleWindowBoundaryCheck(bounds.nextOpenAtMs - now + 150);
        }
        if (
          settings.youtube.auto_stop_on_window_end &&
          this.host.autoSwitch.isAutoLiveSession &&
          this.host.getState() !== 'idle'
        ) {
          await this.host.lock.run(async () => {
            if (this.host.isShuttingDown() || this.host.getState() === 'idle') return;
            if (!this.host.autoSwitch.isAutoLiveSession) return;
            const active = this.host.getActiveStreamer();
            if (active?.preferred) {
              this.host.autoSwitch.markEnded(active.id, 120_000);
            }
            this.host.logger.info(
              'Auto-Start-Zeitfenster beendet – AutoLive-Stream wird sauber gestoppt',
            );
            await this.host.stopInternalLocked({
              immediateCompleteYouTube: true,
              stopReason: 'window_ended',
            });
          });
          return;
        }
      } else if (bounds.nextCloseAtMs !== null && settings.youtube.auto_stop_on_window_end) {
        this.scheduleWindowBoundaryCheck(bounds.nextCloseAtMs - now + 150);
      }
    }

    if (!settings.online.enabled) {
      return;
    }

    this.syncPresence(settings, now);
    const evaluation = this.evaluateMode(settings, now);
    if (evaluation.nextRecheckMs !== null) {
      if (evaluation.switchMode === 'off' && windowEnforced) {
        this.scheduleWindowBoundaryCheck(evaluation.nextRecheckMs);
      } else {
        this.scheduleRecheck(evaluation.nextRecheckMs);
      }
    }
    const mode = evaluation.switchMode;
    if (mode === 'off') return;

    const allowScreenOverride = Boolean(settings.online.idle_allow_while_screen);
    if (mode === 'idle_only') {
      const active = this.host.getActiveStreamer();
      const canPreemptAutoPreferred =
        settings.online.preempt_higher_priority !== false &&
        active !== null &&
        active.preferred &&
        active.id === this.host.autoSwitch.autoActivePreferredId &&
        !(this.host.getState() === 'paused' && pauseController.pauseReason === 'user');
      const onlyManualScreen =
        active === null &&
        !this.host.media.file &&
        pauseController.manualScreen !== null &&
        allowScreenOverride;
      // Start only from idle/error without an active target (or screen when idle_allow_while_screen is enabled) unless preempting.
      if (
        !canPreemptAutoPreferred &&
        !onlyManualScreen &&
        ((this.host.getState() !== 'idle' && this.host.getState() !== 'error') ||
          active !== null ||
          Boolean(this.host.media.file) ||
          pauseController.manualScreen !== null)
      ) {
        return;
      }
    } else if (this.host.getState() === 'paused' && pauseController.pauseReason === 'user') {
      return;
    }

    const online = this.host.getOnline();
    const startDelayMs = Math.max(0, settings.youtube.auto_start_delay_seconds ?? 0) * 1000;
    let soonestDelayMs: number | null = null;
    const isOnlineReady = (streamer: StreamerConfig): boolean => {
      if (online?.isOnline(streamer) !== true) return false;
      if (startDelayMs <= 0) return true;
      const firstSeen = this.onlineFirstSeenAt.get(streamer.id) ?? now;
      const remaining = startDelayMs - (now - firstSeen);
      if (remaining > 0) {
        soonestDelayMs = soonestDelayMs === null ? remaining : Math.min(soonestDelayMs, remaining);
        return false;
      }
      return true;
    };

    const candidate = this.host.autoSwitch.findPreferredCandidate(
      this.host.getActiveStreamer(),
      this.host.store.list(),
      isOnlineReady,
      (streamer) => resolveStreamKey(streamer).key,
      {
        idleOnly: mode === 'idle_only',
        preemptHigherPriority: settings.online.preempt_higher_priority !== false,
        allowManualPreferredPreempt: prefMode === 'assist',
      },
    );
    if (!candidate) {
      if (soonestDelayMs !== null) {
        this.scheduleRecheck(soonestDelayMs + 50);
        return;
      }
      const fallbackTarget = (settings.online.offline_fallback_target ?? '').trim();
      if (
        fallbackTarget &&
        (mode === 'takeover' || evaluation.assistFallbackActive) &&
        this.host.getState() === 'idle' &&
        !this.host.getActiveStreamer() &&
        !this.host.media.file &&
        pauseController.manualScreen === null &&
        now - this.lastFallbackAttemptAt >= 60_000
      ) {
        this.lastFallbackAttemptAt = now;
        try {
          await this.host.playFallbackTarget?.(fallbackTarget);
        } catch (error) {
          this.host.logger.warn(
            { fallbackTarget, err: toErrorMessage(error) },
            'AutoLive-Offline-Fallback konnte nicht gestartet werden',
          );
        }
      }
      return;
    }

    await this.host.lock.run(async () => {
      const currentSettings = this.host.getSettings();
      const evalNow = Date.now();
      this.syncPresence(currentSettings, evalNow);
      const currentEval = this.evaluateMode(currentSettings, evalNow);
      const currentMode = currentEval.switchMode;
      const currentActive = this.host.getActiveStreamer();
      const preemptEnabled = currentSettings.online.preempt_higher_priority !== false;
      const currentAllowScreen = Boolean(currentSettings.online.idle_allow_while_screen);
      if (
        this.host.isShuttingDown() ||
        currentMode === 'off' ||
        this.host.playlistController.isAdvancePending ||
        currentActive?.id === candidate.id ||
        this.host.autoSwitch.isSuppressed(candidate.id)
      ) {
        return;
      }
      if (currentMode === 'idle_only') {
        const canPreempt =
          preemptEnabled &&
          currentActive !== null &&
          currentActive.preferred &&
          currentActive.id === this.host.autoSwitch.autoActivePreferredId &&
          !(this.host.getState() === 'paused' && pauseController.pauseReason === 'user');
        const onlyScreen =
          currentActive === null &&
          !this.host.media.file &&
          pauseController.manualScreen !== null &&
          currentAllowScreen;
        if (
          !canPreempt &&
          !onlyScreen &&
          ((this.host.getState() !== 'idle' && this.host.getState() !== 'error') ||
            currentActive !== null ||
            Boolean(this.host.media.file) ||
            pauseController.manualScreen !== null)
        ) {
          return;
        }
      }
      if (
        currentActive &&
        currentActive.preferred &&
        (!preemptEnabled || candidate.priority >= currentActive.priority)
      ) {
        return;
      }
      const key = resolveStreamKey(candidate).key;
      if (!key) return;

      const previousTarget = this.host.autoSwitch.returnTarget;
      const previousAutoId = this.host.autoSwitch.autoActivePreferredId;
      if (currentMode === 'takeover' && !previousTarget && !currentActive?.preferred) {
        this.host.autoSwitch.setReturnTarget(this.capturePreferredReturnTarget());
      }
      this.host.logger.info(
        {
          streamer: candidate.id,
          priority: candidate.priority,
          mode: currentMode,
          assistFallback: currentEval.assistFallbackActive,
          preempted: currentActive?.id ?? null,
        },
        currentActive?.preferred
          ? 'Bevorzugter Streamer mit höherer Priorität ist online – Wechsel'
          : 'Bevorzugter Streamer ist online – automatischer Start',
      );
      try {
        await this.host.startStreamerLocked(candidate, {
          key,
          allowOfflineWait: false,
          preservePreferredReturn: currentMode === 'takeover',
          autoPreferredSwitch: true,
          autoSwitchMode: currentMode === 'takeover' ? 'takeover' : 'idle_only',
        });
      } catch (error) {
        if (
          currentMode === 'takeover' &&
          !previousTarget &&
          this.host.getActiveStreamer()?.id !== candidate.id
        ) {
          this.host.autoSwitch.clearReturnTarget();
        }
        this.host.autoSwitch.markAutoActivePreferred(
          this.host.getActiveStreamer()?.id === previousAutoId ? previousAutoId : null,
        );
        if (/offline/i.test(toErrorMessage(error))) {
          this.host.autoSwitch.markEnded(candidate.id, 120_000);
          this.scheduleRecheck(100);
        }
        this.host.logger.warn(
          { streamer: candidate.id, err: toErrorMessage(error) },
          'Automatischer Start des bevorzugten Streamers fehlgeschlagen',
        );
      }
    });
  }

  handleOnlineStatuses(): void {
    const online = this.host.getOnline();
    this.host.autoSwitch.cleanEnded(
      Date.now(),
      (id) => {
        const streamer = this.host.store.get(id);
        return streamer && online ? online.isOnline(streamer) : null;
      },
      (id) => Boolean(this.host.store.get(id)),
    );
    this.host.emitStreamers();
    void this.maybeAutoSwitchPreferred();
  }

  /** Snapshot of what was playing before a preferred takeover. */
  capturePreferredReturnTarget(): PreferredReturnTarget | null {
    return this.host.autoSwitch.captureReturnTarget(
      this.host.getSinkController().key,
      this.host.getActiveStreamer(),
      this.host.media.file,
      this.host.media.currentPosition(),
      this.host.playlistController.current,
    );
  }

  /**
   * Ends an AutoLive-managed session after stream exit / disconnect grace expiry:
   * restores a takeover return target, switches to another live preferred
   * streamer or fallback target, or stops cleanly into `idle`.
   */
  async handleAutoLiveSessionEndedLocked(reason: string): Promise<void> {
    if (this.host.isShuttingDown()) return;
    const pauseController = this.host.getPauseController();
    pauseController.clearAutoLiveGrace?.();
    pauseController.clearOfflinePauseTimer();
    pauseController.clearPauseLimit();
    pauseController.markDisconnectProtection(false);
    this.host.clearSourceReconnectTimer?.();

    const ended = this.host.getActiveStreamer();
    const endedId = ended?.preferred ? ended.id : undefined;
    if (endedId) {
      this.host.autoSwitch.markEnded(endedId, 120_000);
    }
    this.host.autoSwitch.markAutoActivePreferred(null);

    if (this.host.autoSwitch.returnTarget) {
      await this.returnToPreferredOriginLocked(reason);
      return;
    }

    const settings = this.host.getSettings();
    const now = Date.now();
    this.syncPresence(settings, now);
    const evaluation = this.evaluateMode(settings, now);
    if (evaluation.nextRecheckMs !== null) {
      this.scheduleRecheck(evaluation.nextRecheckMs);
    }
    const mode = evaluation.switchMode;

    if (settings.online.enabled && mode !== 'off') {
      const online = this.host.getOnline();
      const startDelayMs = Math.max(0, settings.youtube.auto_start_delay_seconds ?? 0) * 1000;
      const excludeIds = endedId ? new Set([endedId]) : undefined;
      const nextCandidate = this.host.autoSwitch.findPreferredCandidate(
        null,
        this.host.store.list(),
        (streamer) => {
          if (online?.isOnline(streamer) !== true) return false;
          if (startDelayMs <= 0) return true;
          const firstSeen = this.onlineFirstSeenAt.get(streamer.id) ?? now;
          return now - firstSeen >= startDelayMs;
        },
        (streamer) => resolveStreamKey(streamer).key,
        {
          idleOnly: false,
          preemptHigherPriority: true,
          allowAnyPriority: true,
          excludeIds,
        },
      );
      if (nextCandidate) {
        const key = resolveStreamKey(nextCandidate).key;
        if (key) {
          this.host.logger.info(
            { from: endedId ?? null, to: nextCandidate.id, reason },
            'AutoLive wechselt nach Stream-Ende zum nächsten bevorzugten Streamer',
          );
          try {
            await this.host.startStreamerLocked(nextCandidate, {
              key,
              allowOfflineWait: false,
              preservePreferredReturn: false,
              autoPreferredSwitch: true,
              autoSwitchMode: mode === 'takeover' ? 'takeover' : 'idle_only',
            });
            return;
          } catch (error) {
            this.host.autoSwitch.markEnded(nextCandidate.id, 120_000);
            this.host.logger.warn(
              { streamer: nextCandidate.id, err: toErrorMessage(error) },
              'Wechsel zum nächsten bevorzugten Streamer fehlgeschlagen',
            );
          }
        }
      }

      const fallbackTarget = (settings.online.offline_fallback_target ?? '').trim();
      if (
        fallbackTarget &&
        (mode === 'takeover' || evaluation.assistFallbackActive) &&
        this.host.playFallbackTarget
      ) {
        this.host.logger.info(
          { from: endedId ?? null, fallbackTarget, reason },
          'AutoLive startet Offline-Fallback-Ziel',
        );
        await this.host.stopInternalLocked();
        this.lastFallbackAttemptAt = now;
        try {
          await this.host.playFallbackTarget(fallbackTarget);
        } catch (error) {
          this.host.logger.warn(
            { fallbackTarget, err: toErrorMessage(error) },
            'AutoLive-Offline-Fallback konnte nicht gestartet werden',
          );
        }
        return;
      }
    }

    this.host.logger.info(
      { streamer: endedId ?? null, reason },
      'AutoLive-Stream beendet – wechsle sauber in Idle',
    );
    await this.host.stopInternalLocked();
  }

  /**
   * Restore the streamer/playlist that was active before the automatic
   * takeover. Returns false when there is nothing to restore.
   */
  async returnToPreferredOriginLocked(reason: string): Promise<boolean> {
    const target = this.host.autoSwitch.returnTarget;
    if (!target) return false;
    this.host.autoSwitch.clearReturnTarget();
    this.host.autoSwitch.markAutoActivePreferred(null);
    const pauseController = this.host.getPauseController();
    pauseController.clearAutoLiveGrace?.();
    pauseController.clearOfflinePauseTimer();
    pauseController.markDisconnectProtection(false);
    const ended = this.host.getActiveStreamer();
    const endedId = ended?.preferred ? ended.id : undefined;
    if (endedId) this.host.autoSwitch.markEnded(endedId, 120_000);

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
            ? this.host.autoSwitch.refreshReturnPlaylist(target.playlist, (id) =>
                this.host.resolvePlaylist(id),
              )
            : undefined,
          allowOfflineWait: false,
          intro: false,
          preservePreferredReturn: true,
        });
      } else if (target.kind === 'file' && target.file && target.playlist) {
        await this.host.startFileLocked(target.file, {
          key: target.key,
          playlist: this.host.autoSwitch.refreshReturnPlaylist(target.playlist, (id) =>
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
    const candidates = this.host.autoSwitch.autoStartCandidates(this.host.store.list());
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
}
