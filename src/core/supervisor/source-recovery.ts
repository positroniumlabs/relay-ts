import type { Logger } from 'pino';
import type { Settings, StreamerConfig } from '../config/schema.js';
import type { StreamState } from '../events.js';
import { StreamerOfflineError, toErrorMessage } from '../../utils/errors.js';
import { incMetric } from '../metrics.js';
import type { AsyncLock } from '../../utils/process.js';
import type { WebhookDispatcher } from '../notifications/webhooks.js';
import type { SourceSession } from './source-session.js';
import type { PauseController } from './pause-controller.js';
import type { PauseSituation } from '../overlays/pause-screen.js';
import type { SinkController } from './sink-controller.js';
import type { OverlayRuntime } from './overlay-runtime.js';
import type { AutoRefresh } from './auto-refresh.js';
import type { PlaylistController, PlaylistStartOptions } from './playlist-controller.js';
import type { AutoLiveEngine } from '../autolive/engine.js';
import type { MediaPlaybackController } from './media-playback-controller.js';
import type { Watchdog } from './watchdog.js';
import type { SinkOverlayInput } from '../source/ffmpeg.js';

export interface SourceRecoveryDeps {
  sourceSession: SourceSession;
  pauseController: PauseController;
  sinkController: SinkController;
  overlayRuntime: OverlayRuntime;
  autoRefresh: AutoRefresh;
  playlistController: PlaylistController;
  autoSwitch: AutoLiveEngine;
  media: MediaPlaybackController;
  watchdog: Watchdog;
  lock: AsyncLock;
  logger: Logger;
  webhooks?: WebhookDispatcher;
  getSettings: () => Settings;
  getActiveStreamer: () => StreamerConfig | null;
  getState: () => StreamState;
  isShuttingDown: () => boolean;
  transitionTo: (state: StreamState, reason?: string) => void;
  emitStatus: () => void;
  emitAll: () => void;
  applyConfiguredDelay: () => void;
  markSinkGrace: () => void;
  startSinkOrPrefill: (
    key: string,
    filters: string[],
    signature: string,
    input?: SinkOverlayInput,
  ) => void;
  returnToPreferredOrigin: (reason: string) => Promise<boolean>;
  isFullAutoLive?: () => boolean;
  handleAutoLiveSessionEnded?: (reason: string) => Promise<boolean>;
  setLastError: (err: string | null) => void;
  setActiveTitle: (title: string) => void;
  isForceReencodeNext: () => boolean;
  setForceReencodeNext: (val: boolean) => void;
  resumeMediaFile?: (file: string, options: PlaylistStartOptions) => Promise<void>;
}

const MAX_MEDIA_RECOVERY_ATTEMPTS = 2;
const MIN_MEDIA_PLAYED_FOR_RECOVERY_SECONDS = 3;
const MIN_MEDIA_REMAINING_FOR_RECOVERY_SECONDS = 5;

export class SourceRecoveryController {
  private mediaRecoveryInFlight = false;

  constructor(private readonly deps: SourceRecoveryDeps) {}

  reencodeSource(reconnect: boolean): boolean {
    if (this.deps.isForceReencodeNext()) return true;
    const mode = this.deps.getSettings().source.reencode;
    if (mode === 'always') return true;
    if (mode === 'on_reconnect' && reconnect) return true;
    return false;
  }

  scheduleReconnect(delayMs?: number): void {
    const streamer = this.deps.getActiveStreamer();
    if (this.deps.isShuttingDown() || !streamer || this.deps.sourceSession.reconnecting) {
      return;
    }
    incMetric('source_reconnects_total');
    const scheduled = this.deps.sourceSession.scheduleReconnect(delayMs, () => void this.reconnect());
    if (!scheduled) return;
    if (this.deps.getState() !== 'paused') {
      this.deps.transitionTo('reconnecting', 'reconnect scheduled');
    }
  }

  async reconnect(): Promise<void> {
    await this.deps.lock.run(async () => {
      const streamer = this.deps.getActiveStreamer();
      if (this.deps.isShuttingDown() || !streamer) return;
      if (this.deps.getState() === 'paused' && this.deps.pauseController.pauseReason === 'user') {
        return;
      }
      if (this.deps.sourceSession.running) return;
      this.deps.transitionTo('reconnecting');
      this.deps.emitStatus();
      try {
        const stream = await this.deps.sourceSession.resolve(streamer, { bypassUriCache: true });
        this.deps.pauseController.clearAutoLiveGrace();
        this.deps.pauseController.markDisconnectProtection(false);
        await this.deps.pauseController.stopPause();
        this.deps.applyConfiguredDelay();
        const timestampOffset = this.deps.sourceSession.nextOffset();
        this.deps.sourceSession.start(
          streamer,
          stream,
          this.reencodeSource(true),
          timestampOffset,
          0,
          this.deps.isForceReencodeNext(),
        );
        if (!this.deps.sinkController.running && this.deps.sinkController.key) {
          this.deps.startSinkOrPrefill(
            this.deps.sinkController.key,
            this.deps.sinkController.filters,
            this.deps.sinkController.signature,
            this.deps.sinkController.overlayInput,
          );
        }
        this.deps.sourceSession.markProducerStarted(timestampOffset);
        this.deps.markSinkGrace();
        this.deps.applyConfiguredDelay();
        this.deps.pauseController.clearOfflinePauseTimer();
        this.deps.setActiveTitle(stream.title);
        this.deps.pauseController.clearPauseLimit();
        this.deps.pauseController.pauseReason = null;
        this.deps.pauseController.manualScreen = null;
        this.deps.setLastError(null);
        this.deps.watchdog.clearError();
        this.deps.overlayRuntime.ensureChat(streamer);
        this.deps.transitionTo('live');
        incMetric('reconnect_success_total');
        this.deps.emitAll();
        this.deps.logger.info({ streamer: streamer.id }, 'Stream wieder verbunden');
      } catch (error) {
        const message = toErrorMessage(error);
        this.deps.setLastError(message);
        incMetric('reconnect_failures_total');
        if (this.deps.sourceSession.reconnectAttempts >= 3) {
          this.deps.webhooks?.notify('reconnect_failed', 'Neuverbindung fehlgeschlagen', message, {
            streamer: streamer.id,
            attempts: this.deps.sourceSession.reconnectAttempts,
          });
        }
        this.deps.logger.warn({ streamer: streamer.id, err: message }, 'Neuverbindung fehlgeschlagen');
        if (error instanceof StreamerOfflineError && this.deps.autoSwitch.returnTarget) {
          this.deps.pauseController.clearAutoLiveGrace();
          this.deps.pauseController.markDisconnectProtection(false);
          await this.deps.returnToPreferredOrigin('preferred streamer offline');
          this.deps.emitAll();
          return;
        }
        if (error instanceof StreamerOfflineError && this.deps.isFullAutoLive?.()) {
          const confirmations = this.deps.pauseController.recordAutoLiveOfflineConfirmation();
          const graceSeconds =
            this.deps.getSettings().online.autolive_disconnect_grace_seconds ?? 45;
          if ((graceSeconds <= 0 || confirmations >= 2) && this.deps.handleAutoLiveSessionEnded) {
            await this.deps.handleAutoLiveSessionEnded('preferred streamer offline');
            this.deps.emitAll();
            return;
          }
          const expiredNow = this.deps.pauseController.startAutoLiveDisconnectGrace(graceSeconds);
          if (expiredNow && this.deps.handleAutoLiveSessionEnded) {
            await this.deps.handleAutoLiveSessionEnded('preferred streamer offline');
            this.deps.emitAll();
            return;
          }
          this.deps.emitStatus();
          this.scheduleReconnect(Math.min(4_000, Math.max(1_500, graceSeconds * 500)));
          return;
        }
        if (
          error instanceof StreamerOfflineError &&
          streamer.preferred &&
          this.deps.handleAutoLiveSessionEnded
        ) {
          const handled = await this.deps.handleAutoLiveSessionEnded('preferred streamer offline');
          if (handled) {
            this.deps.emitAll();
            return;
          }
        }
        if (this.deps.isFullAutoLive?.()) {
          const graceSeconds =
            this.deps.getSettings().online.autolive_disconnect_grace_seconds ?? 45;
          const expiredNow = this.deps.pauseController.startAutoLiveDisconnectGrace(graceSeconds);
          if (expiredNow && this.deps.handleAutoLiveSessionEnded) {
            await this.deps.handleAutoLiveSessionEnded('autolive reconnect failed');
            this.deps.emitAll();
            return;
          }
          this.deps.emitStatus();
          this.scheduleReconnect(Math.min(8_000, Math.max(2_000, graceSeconds * 250)));
          return;
        }
        const playlist = this.deps.playlistController.current;
        const settings = this.deps.getSettings();
        if (error instanceof StreamerOfflineError && playlist) {
          if (playlist.playlist.auto_advance) {
            this.deps.playlistController.scheduleAdvance();
            this.deps.emitStatus();
            return;
          }
          if (
            settings.pause.enabled &&
            this.deps.sinkController.running &&
            (!this.deps.pauseController.pauseRunning ||
              this.deps.pauseController.pauseSituation !== 'offline')
          ) {
            await this.startPauseLocked('offline');
          }
          this.deps.emitStatus();
          this.scheduleReconnect(Math.max(30, settings.watchdog.max_reconnect_delay) * 1000);
          return;
        }
        if (
          error instanceof StreamerOfflineError &&
          settings.pause.enabled &&
          this.deps.sinkController.running &&
          (!this.deps.pauseController.pauseRunning ||
            this.deps.pauseController.pauseSituation !== 'offline') &&
          this.deps.sourceSession.reconnectAttempts >= 2
        ) {
          await this.startPauseLocked('offline');
        }
        this.deps.emitStatus();
        this.scheduleReconnect(error instanceof StreamerOfflineError ? 30_000 : undefined);
      }
    });
  }

  handleSourceExit(code: number | null = null, signal: NodeJS.Signals | null = null): void {
    if (this.deps.isShuttingDown() || this.deps.sourceSession.stopping > 0) return;
    if (this.deps.media.isPlaying) {
      if (this.mediaRecoveryInFlight) return;
      const file = this.deps.media.file;
      const position = this.deps.media.currentPosition();
      const duration = this.deps.media.duration;
      const playedSeconds = this.deps.media.playedSeconds;
      const attempts = this.deps.media.recoveryAttempts;
      const unexpectedExit = (code !== null && code !== 0) || signal !== null;
      const remainingSeconds = duration !== null ? Math.max(0, duration - position) : null;
      const playlist = this.deps.playlistController.current;
      const key = this.deps.sinkController.key;
      const exitDetail = `Code ${code ?? '–'}${signal ? `, Signal ${signal}` : ''}`;

      const canRecover =
        unexpectedExit &&
        Boolean(file) &&
        Boolean(this.deps.resumeMediaFile) &&
        Boolean(playlist) &&
        Boolean(key) &&
        attempts < MAX_MEDIA_RECOVERY_ATTEMPTS &&
        playedSeconds >= MIN_MEDIA_PLAYED_FOR_RECOVERY_SECONDS &&
        (remainingSeconds === null || remainingSeconds > MIN_MEDIA_REMAINING_FOR_RECOVERY_SECONDS);

      if (canRecover && file && playlist && key && this.deps.resumeMediaFile) {
        const nextAttempt = attempts + 1;
        // Skip 1s (3s on second retry) past the failure point so a single corrupt
        // packet/GOP in a long HEVC/AV1 file does not immediately crash again.
        const skipSeconds = nextAttempt === 1 ? 1 : 3;
        const resumeSeconds =
          duration !== null
            ? this.deps.media.computeSeekTarget(position + skipSeconds)
            : Math.max(0, position + skipSeconds);
        incMetric('source_exits_total');
        incMetric('source_reconnects_total');
        this.deps.setLastError(
          `Lokales Video unerwartet beendet (${exitDetail}) – Fortsetzung bei ${Math.round(resumeSeconds)}s`,
        );
        this.deps.logger.warn(
          {
            file,
            code,
            signal,
            positionSeconds: Math.round(position * 10) / 10,
            resumeSeconds: Math.round(resumeSeconds * 10) / 10,
            durationSeconds: duration,
            attempt: nextAttempt,
            maxAttempts: MAX_MEDIA_RECOVERY_ATTEMPTS,
          },
          'Lokales Playlist-Video unerwartet beendet – versuche Fortsetzung',
        );
        this.deps.emitStatus();
        this.mediaRecoveryInFlight = true;
        void this.deps
          .resumeMediaFile(file, {
            key,
            playlist,
            seekSeconds: resumeSeconds,
            recoveryAttempt: nextAttempt,
          })
          .then(() => {
            this.deps.setLastError(null);
            incMetric('reconnect_success_total');
            this.deps.emitStatus();
          })
          .catch((error) => {
            incMetric('reconnect_failures_total');
            const message = toErrorMessage(error);
            this.deps.media.stop();
            this.deps.setLastError(`Lokales Video konnte nicht fortgesetzt werden: ${message}`);
            this.deps.logger.warn(
              { file, err: message, resumeSeconds: Math.round(resumeSeconds * 10) / 10 },
              'Fortsetzung des lokalen Playlist-Videos fehlgeschlagen',
            );
            void this.deps.playlistController.advanceAfterFile().catch((advanceError) => {
              this.deps.setLastError(toErrorMessage(advanceError));
              this.deps.logger.warn(
                { err: toErrorMessage(advanceError) },
                'Playlist konnte nach Video nicht fortsetzen',
              );
              this.deps.emitAll();
            });
          })
          .finally(() => {
            this.mediaRecoveryInFlight = false;
          });
        return;
      }

      this.deps.media.stop();
      if (unexpectedExit) {
        incMetric('source_exits_total');
        this.deps.setLastError(`Lokales Video unerwartet beendet (${exitDetail})`);
        this.deps.logger.warn(
          {
            file,
            code,
            signal,
            positionSeconds: Math.round(position * 10) / 10,
            durationSeconds: duration,
            attempts,
          },
          'Lokales Playlist-Video unerwartet beendet',
        );
      } else {
        this.deps.logger.info({ file, code, signal }, 'Lokales Playlist-Video beendet');
      }
      void this.deps.playlistController.advanceAfterFile().catch((error) => {
        this.deps.setLastError(toErrorMessage(error));
        this.deps.logger.warn(
          { err: toErrorMessage(error) },
          'Playlist konnte nach Video nicht fortsetzen',
        );
        this.deps.emitAll();
      });
      return;
    }
    const streamer = this.deps.getActiveStreamer();
    if (!streamer) return;
    const state = this.deps.getState();
    if (!['live', 'starting'].includes(state)) return;
    incMetric('source_exits_total');
    this.deps.sourceSession.invalidateCache?.(streamer, 'stream');
    this.deps.sourceSession.incrementReconnects();
    this.deps.setLastError('Stream-Quelle beendet');
    if (this.deps.isFullAutoLive?.()) {
      const graceSeconds =
        this.deps.getSettings().online.autolive_disconnect_grace_seconds ?? 45;
      if (
        (graceSeconds <= 0 || !this.deps.getSettings().watchdog.auto_reconnect) &&
        this.deps.handleAutoLiveSessionEnded
      ) {
        void this.deps.lock.run(async () => {
          if (!this.deps.isFullAutoLive?.()) return;
          await this.deps.handleAutoLiveSessionEnded?.('autolive source exit');
          this.deps.emitAll();
        });
        return;
      }
      this.deps.pauseController.startAutoLiveDisconnectGrace(graceSeconds);
    }
    if (this.deps.sinkController.running) {
      this.deps.pauseController.markDisconnectProtection(true);
    }
    this.deps.pauseController.scheduleOfflinePause();
    if (!this.deps.getSettings().watchdog.auto_reconnect) {
      if (this.deps.autoSwitch.returnTarget) {
        void this.deps.lock.run(async () => {
          await this.deps.returnToPreferredOrigin('preferred source ended without reconnect');
          this.deps.emitAll();
        });
        return;
      }
      this.deps.transitionTo('error');
      this.deps.emitAll();
      return;
    }
    this.deps.transitionTo('reconnecting');
    this.deps.emitStatus();
    this.deps.logger.warn({ streamer: streamer.id }, 'Quelle unerwartet beendet – Neuverbindung');
    if (this.deps.isFullAutoLive?.()) {
      const graceSeconds =
        this.deps.getSettings().online.autolive_disconnect_grace_seconds ?? 45;
      this.scheduleReconnect(Math.min(3_000, Math.max(1_000, graceSeconds * 250)));
    } else {
      this.scheduleReconnect();
    }
  }

  async startPauseLocked(situation?: PauseSituation): Promise<void> {
    this.deps.pauseController.clearStartupTimer();
    await this.deps.pauseController.stopStartup();
    const resolvedSituation: PauseSituation =
      situation ??
      (this.deps.pauseController.isDisconnectProtectionActive ? 'disconnect' : 'offline');
    if (resolvedSituation === 'offline') {
      this.deps.overlayRuntime.stopChat();
    }
    this.deps.applyConfiguredDelay();
    const timestampOffset = this.deps.sourceSession.nextOffset();
    await this.deps.pauseController.startPause(timestampOffset, undefined, resolvedSituation);
    if (!this.deps.sinkController.running && this.deps.sinkController.key) {
      this.deps.startSinkOrPrefill(
        this.deps.sinkController.key,
        this.deps.sinkController.filters,
        this.deps.sinkController.signature,
        this.deps.sinkController.overlayInput,
      );
    }
    this.deps.sourceSession.markProducerStarted(timestampOffset);
    this.deps.markSinkGrace();
    this.deps.pauseController.pauseReason = 'offline';
    this.deps.pauseController.manualScreen = null;
    this.deps.transitionTo('paused');
    incMetric('pause_starts_total');
    this.deps.pauseController.schedulePauseLimit();
    this.deps.logger.info('Quelle offline – Pausenscreen aktiv');
  }

  canStartOfflinePauseLocked(): boolean {
    if (
      this.deps.sourceSession.running ||
      this.deps.pauseController.pauseRunning ||
      !this.deps.sinkController.running
    ) {
      return false;
    }
    if (this.deps.playlistController.isAdvancePending) return false;
    const state = this.deps.getState();
    if (!['live', 'starting', 'reconnecting', 'paused', 'error'].includes(state)) return false;
    if (state === 'paused' && this.deps.pauseController.pauseReason === 'user') return false;
    return true;
  }

  async refreshSource(reason: string): Promise<void> {
    await this.deps.lock.run(async () => {
      const streamer = this.deps.getActiveStreamer();
      if (!streamer || this.deps.isShuttingDown()) return;
      const state = this.deps.getState();
      if (!['live', 'paused'].includes(state)) return;
      this.deps.logger.info({ reason }, 'Quell-URL wird aktualisiert');
      try {
        const stream = await this.deps.sourceSession.resolve(streamer, { bypassUriCache: true });
        this.deps.pauseController.clearAutoLiveGrace();
        this.deps.pauseController.markDisconnectProtection(false);
        await this.deps.pauseController.stopPause();
        await this.deps.sourceSession.stop();
        const timestampOffset = this.deps.sourceSession.nextOffset();
        this.deps.sourceSession.start(
          streamer,
          stream,
          this.reencodeSource(true),
          timestampOffset,
          0,
          this.deps.isForceReencodeNext(),
        );
        this.deps.sourceSession.markProducerStarted(timestampOffset);
        this.deps.markSinkGrace();
        this.deps.applyConfiguredDelay();
        this.deps.pauseController.clearOfflinePauseTimer();
        this.deps.setActiveTitle(stream.title);
        this.deps.pauseController.clearPauseLimit();
        this.deps.pauseController.pauseReason = null;
        this.deps.pauseController.manualScreen = null;
        this.deps.transitionTo('live');
        this.deps.setLastError(null);
        this.deps.autoRefresh.markRefreshed();
        this.deps.overlayRuntime.ensureChat(streamer);
        this.deps.emitAll();
      } catch (error) {
        const errMessage = toErrorMessage(error);
        this.deps.setLastError(errMessage);
        this.deps.emitStatus();
        if (error instanceof StreamerOfflineError && this.deps.autoSwitch.returnTarget) {
          await this.deps.returnToPreferredOrigin('preferred streamer offline');
          return;
        }
        if (!this.deps.sourceSession.running && this.deps.getState() === 'live') {
          this.scheduleReconnect(3000);
        }
        if (error instanceof StreamerOfflineError) {
          this.deps.logger.warn('Auto-Refresh: Streamer ist offline');
          if (this.deps.playlistController.current?.playlist.auto_advance) {
            this.deps.playlistController.scheduleAdvance();
          }
        } else {
          this.deps.logger.warn({ err: errMessage }, 'Auto-Refresh fehlgeschlagen');
        }
        throw error;
      }
    });
  }

  handleCodecProblem(line: string): void {
    if (
      this.deps.isShuttingDown() ||
      this.deps.sourceSession.stopping > 0 ||
      !this.deps.getActiveStreamer() ||
      this.deps.isForceReencodeNext()
    ) {
      return;
    }
    this.deps.logger.warn({ line }, 'Quell-Codec wird nicht unterstützt – Re-Encoding-Fallback');
    this.deps.setForceReencodeNext(true);
    void (async () => {
      await this.deps.sourceSession.stop();
      this.deps.pauseController.scheduleOfflinePause();
      this.scheduleReconnect(1000);
    })();
  }
}
