import type { Logger } from 'pino';
import {
  resolvePreferredAutoMode,
  resolveStreamKey,
  type PlaylistConfig,
  type Settings,
  type StreamerConfig,
} from '../config/schema.js';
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
  resolvePlaylist: (id: string) => PlaylistConfig | null;
  emitStreamers: () => void;
  start: (id: string) => Promise<StatusSnapshot>;
  startStreamerLocked: (
    streamer: StreamerConfig,
    options: StartStreamerOptions,
  ) => Promise<StatusSnapshot>;
  startFileLocked: (file: string, options: PlaylistStartOptions) => Promise<StatusSnapshot>;
  startPauseLocked: () => Promise<void>;
  stopInternalLocked: () => Promise<StatusSnapshot>;
}

/**
 * Coordinates automatic preferred-streamer takeovers, restoration of the prior
 * playback target when a preferred streamer ends, and startup auto-start.
 */
export class PreferredSwitchCoordinator {
  constructor(private readonly host: PreferredSwitchHost) {}

  async maybeAutoSwitchPreferred(): Promise<void> {
    const settings = this.host.getSettings();
    const mode = resolvePreferredAutoMode(settings.online);
    const pauseController = this.host.getPauseController();
    if (
      this.host.isShuttingDown() ||
      !settings.online.enabled ||
      mode === 'off' ||
      this.host.playlistController.isAdvancePending ||
      this.host.getState() === 'stopping'
    ) {
      return;
    }
    if (mode === 'idle_only') {
      const active = this.host.getActiveStreamer();
      const canPreemptAutoPreferred =
        settings.online.preempt_higher_priority !== false &&
        active !== null &&
        active.preferred &&
        active.id === this.host.autoSwitch.autoActivePreferredId &&
        !(this.host.getState() === 'paused' && pauseController.pauseReason === 'user');
      // Start only from pure idle unless an auto-started preferred streamer can be preempted.
      if (
        !canPreemptAutoPreferred &&
        (this.host.getState() !== 'idle' ||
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
    const candidate = this.host.autoSwitch.findPreferredCandidate(
      this.host.getActiveStreamer(),
      this.host.store.list(),
      (streamer) => online?.isOnline(streamer) ?? false,
      (streamer) => resolveStreamKey(streamer).key,
      {
        idleOnly: mode === 'idle_only',
        preemptHigherPriority: settings.online.preempt_higher_priority !== false,
      },
    );
    if (!candidate) return;

    await this.host.lock.run(async () => {
      const currentSettings = this.host.getSettings();
      const currentMode = resolvePreferredAutoMode(currentSettings.online);
      const currentActive = this.host.getActiveStreamer();
      const preemptEnabled = currentSettings.online.preempt_higher_priority !== false;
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
        if (
          !canPreempt &&
          (this.host.getState() !== 'idle' ||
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
      if (currentMode === 'takeover' && !previousTarget) {
        this.host.autoSwitch.setReturnTarget(this.capturePreferredReturnTarget());
      }
      this.host.logger.info(
        {
          streamer: candidate.id,
          priority: candidate.priority,
          mode: currentMode,
          preempted: currentActive?.id ?? null,
        },
        currentActive?.preferred
          ? 'Bevorzugter Streamer mit höherer Priorität ist online – Wechsel'
          : 'Bevorzugter Streamer ist online – automatischer Start',
      );
      try {
        await this.host.startStreamerLocked(candidate, {
          key,
          allowOfflineWait: true,
          preservePreferredReturn: currentMode === 'takeover',
          autoPreferredSwitch: true,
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
   * Restore the streamer/playlist that was active before the automatic
   * takeover. Returns false when there is nothing to restore.
   */
  async returnToPreferredOriginLocked(reason: string): Promise<boolean> {
    const target = this.host.autoSwitch.returnTarget;
    if (!target) return false;
    this.host.autoSwitch.clearReturnTarget();
    this.host.autoSwitch.markAutoActivePreferred(null);
    const pauseController = this.host.getPauseController();
    pauseController.clearOfflinePauseTimer();
    const ended = this.host.getActiveStreamer();
    const endedId = ended?.preferred ? ended.id : undefined;
    if (endedId) this.host.autoSwitch.markEnded(endedId);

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
          allowOfflineWait: true,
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
        'Rückkehr zum vorherigen Streamer ist fehlgeschlagen',
      );
      const settings = this.host.getSettings();
      if (settings.pause.enabled && this.host.getSinkController().running) {
        if (!pauseController.pauseRunning) await this.host.startPauseLocked();
      } else {
        await this.host.stopInternalLocked();
      }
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
