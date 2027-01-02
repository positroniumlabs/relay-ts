import { join } from 'node:path';
import { AppError, toErrorMessage } from '../../utils/errors.js';
import { incMetric } from '../metrics.js';
import {
  isAutoLiveEnabled,
  resolveAutoLiveMode,
  type Settings,
  type StreamerConfig,
} from '../config/schema.js';
import type { QueueSnapshot, StatusSnapshot, StreamState } from '../events.js';
import type { SinkOverlayInput } from '../source/ffmpeg.js';
import { WorkerCompositor } from '../relay/worker-compositor.js';
import { DelayBuffer } from '../relay/delay-buffer.js';
import { MpegTsRelay } from '../relay/relay-server.js';
import { TikTokRoomCache } from '../source/live-cache.js';
import { TikTokResolver } from '../source/resolver.js';
import { TikTokSource } from '../source/tiktok-source.js';
import { SourceSession } from './source-session.js';
import { YouTubeSink } from '../sink/youtube-sink.js';
import { SinkController } from './sink-controller.js';
import { OutputFanout } from './output-fanout.js';
import { OverlayManager } from '../overlays/overlay-manager.js';
import { PauseScreen, type PauseSituation } from '../overlays/pause-screen.js';
import { PauseController } from './pause-controller.js';
import { Watchdog } from './watchdog.js';
import { AutoRefresh } from './auto-refresh.js';
import { OnlineMonitor } from '../online/monitor.js';
import { fetchFollowingLiveRooms } from '../source/discovery/following-provider.js';
import { resolveStreamerSession } from '../account/tiktok-session.js';
import { EarningsHistoryStore } from '../earnings/history.js';
import { EarningsMonitor } from '../earnings/monitor.js';
import { resolveEffectiveGiftAlertConfig } from '../overlays/gift-alert-renderer.js';
import type { GiftAlertEvent } from '../earnings/gift-feed.js';
import { OverlayRuntime } from './overlay-runtime.js';
import { ScreenPlaybackController } from './screen-controller.js';
import { SourceRecoveryController } from './source-recovery.js';
import { StreamerLauncher } from './streamer-launcher.js';
import { SinkWatchdogCoordinator } from './sink-watchdog-coordinator.js';
import { RtmpIngestServer } from '../ingest/rtmp-server.js';
import type { SupervisorDeps } from './supervisor.js';
import type { AsyncLock } from '../../utils/process.js';
import type { PlaylistController, PlaylistStartOptions } from './playlist-controller.js';
import type { AutoLiveEngine } from '../autolive/engine.js';
import type { MediaPlaybackController } from './media-playback-controller.js';
import type { QueueController } from './queue-controller.js';
import type { MediaAlertStore } from '../overlays/alert-store.js';
import type { OverlayMediaStore } from '../overlays/media-store.js';
import { extractCompositorVideoSpecs } from '../overlays/video-layer.js';

export interface SupervisorWiringHost {
  deps: SupervisorDeps;
  settings: Settings;
  lock: AsyncLock;
  state: StreamState;
  activeStreamer: StreamerConfig | null;
  startingStreamerId: string | null;
  activeTitle: string;
  startedAt: Date | null;
  lastError: string | null;
  forceReencodeNext: boolean;
  shuttingDown: boolean;
  playlistController: PlaylistController;
  autoSwitch: AutoLiveEngine;
  media: MediaPlaybackController;
  queue: QueueController;
  overlayMediaStore: OverlayMediaStore;
  mediaAlertStore: MediaAlertStore;
  getRuntimeSeconds?(streamerId: string): number;

  bufferMaxBytes(settings: Settings): number;
  handleSourceExit(code: number | null, signal: NodeJS.Signals | null): void;
  handleCodecProblem(line: string): void;
  refreshSource(reason: string): Promise<void>;
  handleOnlineStatuses(): void;
  startPauseLocked(situation?: PauseSituation): Promise<void>;
  canStartOfflinePauseLocked(): boolean;
  stopInternalLocked(): Promise<void>;
  markSinkGrace(): void;
  applyConfiguredDelay(): void;
  startSinkOrPrefillLocked(
    key: string,
    filters: string[],
    signature: string,
    input?: SinkOverlayInput,
    logo?: SinkOverlayInput,
  ): void;
  stopSourceAndChatLocked(options?: { keepChat?: boolean }): Promise<void>;
  stopSinkLocked(): Promise<void>;
  returnToPreferredOriginLocked(reason: string): Promise<boolean>;
  handleAutoLiveSessionEndedLocked(reason: string): Promise<boolean>;
  scheduleReconnect(delayMs?: number): void;
  reencodeSource(reconnect: boolean): boolean;
  buildStatus(): StatusSnapshot;
  buildQueueSnapshot(): QueueSnapshot;
  activeSceneName?(): string | null;
  isAssistModeActive?(): boolean;
  getAutoLiveRuntimeContext?(): {
    assistFallbackActive?: boolean;
    pendingStartDelays?: Array<{ remaining_seconds: number }>;
  };
  triggerGiftAlert(event: GiftAlertEvent): void;
  transitionTo(next: StreamState, reason?: string): void;
  emitStatus(): void;
  emitAll(): void;
  attachSoundboard?(stream: NodeJS.WritableStream | null): void;
  detachSoundboard?(): void;
  startFileLocked?(file: string, options: PlaylistStartOptions): Promise<unknown>;
}

export interface SupervisorSubsystems {
  compositor: WorkerCompositor;
  buffer: DelayBuffer;
  relay: MpegTsRelay;
  sourceSession: SourceSession;
  sinkController: SinkController;
  outputFanout: OutputFanout;
  overlays: OverlayManager;
  pauseController: PauseController;
  watchdog: Watchdog;
  autoRefresh: AutoRefresh;
  online: OnlineMonitor;
  earnings: EarningsMonitor;
  overlayRuntime: OverlayRuntime;
  screenController: ScreenPlaybackController;
  sourceRecovery: SourceRecoveryController;
  streamerLauncher: StreamerLauncher;
  sinkWatchdog: SinkWatchdogCoordinator;
  rtmpIngest: RtmpIngestServer;
}

export async function createSupervisorSubsystems(
  host: SupervisorWiringHost,
): Promise<SupervisorSubsystems> {
  const { config, logger } = host.deps;
  const relayEndpoint = { host: config.media.relayHost, port: config.media.relayPort };

  // Streamers may pin their own TikTok account (#95); warnings are logged once.
  const sessionWarnings = new Set<string>();
  const sessionFor = (streamer: StreamerConfig) =>
    resolveStreamerSession(streamer, {
      accounts: host.deps.tiktokAccounts,
      fallbackCookieFile: config.paths.cookiesFile,
      logger,
      warned: sessionWarnings,
    });

  const buffer = new DelayBuffer({
    host: relayEndpoint.host,
    port: relayEndpoint.port + 1,
    delaySeconds: host.settings.delay_buffer.size,
    enabled: host.settings.delay_buffer.enabled,
    maxBytes: host.bufferMaxBytes(host.settings),
    fallbackBitrateKbps: Math.round(host.settings.video.video_bitrate * 1.25),
    catchupRate: host.settings.delay_buffer.catchup_rate,
    logger,
  });
  try {
    await buffer.start();
  } catch (error) {
    throw new AppError(
      'relay_bind_failed',
      `Delay-Puffer konnte nicht auf Port ${relayEndpoint.port + 1} starten: ${toErrorMessage(error)}`,
      500,
    );
  }

  const relay = new MpegTsRelay({
    host: relayEndpoint.host,
    port: relayEndpoint.port,
    logger,
    buffer,
  });
  try {
    await relay.start();
  } catch (error) {
    await buffer.stop();
    throw new AppError(
      'relay_bind_failed',
      `MPEG-TS-Relay konnte nicht auf Port ${relayEndpoint.port} starten: ${toErrorMessage(error)}`,
      500,
    );
  }

  const [compW, compH] = host.settings.video.resolution.split('x').map(Number) as [number, number];
  const compositor = new WorkerCompositor({
    host: relayEndpoint.host,
    videoPort: 0,
    audioPort: 0,
    width: compW,
    height: compH,
    fps: host.settings.video.fps,
    delaySeconds: host.settings.delay_buffer.size,
    enabled: host.settings.delay_buffer.enabled,
    videoLayers: extractCompositorVideoSpecs(host.settings.overlays.layers),
    audioGainDb: host.settings.audio.gain_db,
    onSourceOutput: (id) => {
      const key = sinkController.key;
      if (!key || !sinkController.running) return;
      try {
        const streamer = id ? host.deps.store.get(id) : undefined;
        host.deps.youtube?.sourceOutput?.(key, streamer ?? null);
      } catch (error) {
        logger.warn({ err: toErrorMessage(error) }, 'YouTube-Zeitstempel konnte nicht erfasst werden');
      }
    },
    logger,
  });
  try {
    await compositor.start();
  } catch (error) {
    await relay.stop();
    await buffer.stop();
    throw new AppError(
      'relay_bind_failed',
      `OBS-Compositor konnte nicht starten: ${toErrorMessage(error)}`,
      500,
    );
  }
  const compositorEndpoint = {
    host: relayEndpoint.host,
    videoPort: compositor.videoPort,
    audioPort: compositor.audioPort,
  };

  const roomCache = new TikTokRoomCache();
  const resolver =
    host.deps.resolver ??
    new TikTokResolver({
      media: config.media,
      logger,
      cookiesFile: config.paths.cookiesFile,
      settings: host.settings,
      roomCache,
      sessionFor,
      redact: host.deps.redact,
    });
  const source = new TikTokSource({
    media: config.media,
    settings: host.settings,
    relay: relayEndpoint,
    compositor: compositorEndpoint,
    logger,
    redact: host.deps.redact,
    onExit: (code, signal) => host.handleSourceExit(code, signal),
    onCodecProblem: (line) => host.handleCodecProblem(line),
    onProducerStart: (id) => compositor.setNextSource(id),
    onSourceDimensions: (w, h) => compositor.setSourceDimensions(w, h),
  });
  let sinkRef: YouTubeSink | null = null;
  const sourceSession = new SourceSession({
    source,
    resolver,
    settings: host.settings,
    sinkOutTimeSeconds: () => (sinkRef?.running ? sinkRef.outputTimeSeconds : null),
    bufferSeconds: () => buffer.stats().bufferSeconds,
  });

  let overlayRuntimeRef: OverlayRuntime | null = null;
  let sinkWatchdogRef: SinkWatchdogCoordinator | null = null;

  const sink = new YouTubeSink({
    media: config.media,
    settings: host.settings,
    relay: relayEndpoint,
    compositor,
    logger,
    redact: host.deps.redact,
    onExit: () => sinkWatchdogRef?.handleSinkExit(),
    onUnhealthy: (reason) => void sinkWatchdogRef?.handleSinkUnhealthy(reason),
    onSilenceChange: (active, since) => {
      host.emitAll();
      if (active) {
        host.deps.webhooks?.notify(
          'audio_silence',
          'Audio-Stille erkannt',
          'Am YouTube-Sink wurde anhaltende Audio-Stille erkannt.',
          { since: since?.toISOString() ?? null },
        );
      }
    },
  });
  sinkRef = sink;
  try {
    await sink.startPreviewServer();
  } catch (error) {
    logger.warn({ err: toErrorMessage(error) }, 'YouTube-Programmvorschau konnte nicht gestartet werden');
  }

  let pauseControllerRef: PauseController | null = null;

  const sinkController = new SinkController({
    sink,
    settings: host.settings,
    logger,
    lock: host.lock,
    isShuttingDown: () => host.shuttingDown,
    canStartDelayed: () =>
      sourceSession.running ||
      (pauseControllerRef?.pauseRunning ?? false) ||
      (pauseControllerRef?.startupRunning ?? false),
    onStarted: () => {
      overlayRuntimeRef?.attachToSink(sinkController.overlayStream());
      host.attachSoundboard?.(sinkController.soundboardStream());
    },
    onStopping: () => {
      overlayRuntimeRef?.detachEngine();
      host.detachSoundboard?.();
    },
    onPrefillDone: () => host.emitAll(),
    youtube: () => host.deps.youtube,
    streamContext: () => ({ streamer: host.activeStreamer, tiktokTitle: host.activeTitle }),
  });

  const outputFanout = new OutputFanout({
    config,
    settings: host.settings,
    relay,
    logger,
    redact: host.deps.redact,
    registerSecret: host.deps.registerSecret,
  });
  if (host.settings.webhooks.url) {
    host.deps.registerSecret?.(host.settings.webhooks.url);
  }
  if (host.settings.webhooks.secret) {
    host.deps.registerSecret?.(host.settings.webhooks.secret);
  }

  const overlays = new OverlayManager(
    { media: config.media, overlaysDir: config.paths.overlaysDir, logger },
    host.settings,
  );

  const pauseScreen = new PauseScreen({
    onProducerStart: () => compositor.setNextSource(null),
    media: config.media,
    settings: host.settings,
    relay: relayEndpoint,
    compositor: compositorEndpoint,
    logger,
    overlaysDir: config.paths.overlaysDir,
    fontFile: overlays.font,
    redact: host.deps.redact,
    onExit: () => {
      if (!host.shuttingDown && host.state === 'paused') {
        host.deps.logger.warn('Pausenscreen unerwartet beendet – Neustart wird geplant');
        pauseControllerRef?.handlePauseScreenExit();
      }
    },
  });

  const startupScreen = new PauseScreen({
    onProducerStart: () => compositor.setNextSource(null),
    media: config.media,
    settings: host.settings,
    relay: relayEndpoint,
    compositor: compositorEndpoint,
    logger,
    overlaysDir: config.paths.overlaysDir,
    fontFile: overlays.font,
    screen: 'startup',
    redact: host.deps.redact,
  });

  const pauseController = new PauseController({
    pauseScreen,
    startupScreen,
    settings: host.settings,
    logger,
    lock: host.lock,
    hooks: {
      isShuttingDown: () => host.shuttingDown,
      isPaused: () => host.state === 'paused',
      nextOffset: () => sourceSession.nextOffset(),
      markProducerStarted: (offset) => sourceSession.markProducerStarted(offset),
      emitStatus: () => host.emitStatus(),
      emitAll: () => host.emitAll(),
      canScheduleOfflinePause: () => sinkController.running,
      canStartOfflinePause: () => host.canStartOfflinePauseLocked(),
      startOfflinePause: () => host.startPauseLocked(),
      onPauseLimit: async () => {
        incMetric('pause_limit_hits_total');
        if (host.activeStreamer?.preferred) {
          host.autoSwitch.markEnded(host.activeStreamer.id, 120_000);
        }
        host.deps.webhooks?.notify(
          'pause_limit',
          'Pausen-Limit erreicht',
          `Stream wurde nach ${host.settings.pause.max_minutes} Minuten Pause gestoppt.`,
          { streamer: host.activeStreamer?.id ?? null },
        );
        await host.stopInternalLocked();
      },
      onAutoLiveDisconnectGraceExpired: async () => {
        await host.handleAutoLiveSessionEndedLocked('autolive disconnect grace expired');
      },
    },
  });
  pauseControllerRef = pauseController;

  const watchdog = new Watchdog({
    settings: host.settings,
    logger,
    snapshot: () => {
      const rawRelayLastDataAt = compositor.lastDataAt ?? relay.lastData;
      const sourceStartedAt = sourceSession.startedAt;
      const relayLastDataAt =
        sourceStartedAt && (!rawRelayLastDataAt || rawRelayLastDataAt < sourceStartedAt)
          ? sourceStartedAt
          : rawRelayLastDataAt;
      return {
        state: host.state,
        relayLastDataAt,
        sinkRunning: sinkController.running,
        sinkStarting: sinkController.starting,
        sinkStopping: sinkController.stopping,
        sinkLastProgressAt: sinkController.lastProgressAt,
        sourceRunning: sourceSession.running,
        sourceStartedAt,
        sinkStartedAt: sinkController.startedAt,
        sourceBitrateKbps: sourceSession.bitrateKbps ?? buffer?.stats().pacingKbps ?? null,
        sourceOutputSeconds: sourceSession.outputTimeSeconds,
        suppressStall: host.playlistController.isAdvancePending,
        sinkGraceUntil: sinkController.graceUntil,
      };
    },
    onRelayStall: (age) => void sinkWatchdogRef?.handleRelayStall(age),
    onSinkDown: () => sinkWatchdogRef?.scheduleSinkRestart(1000),
    onSinkStall: (age) => void sinkWatchdogRef?.handleSinkStall(age),
    onLowBitrate: (kbps) => void sinkWatchdogRef?.handleLowBitrate(kbps),
    onLowSourceRate: (percent) => void sinkWatchdogRef?.handleLowSourceRate(percent),
    onSourceStable: () => sourceSession.resetReconnectAttempts(),
  });

  const autoRefresh = new AutoRefresh({
    settings: host.settings,
    logger,
    onRefresh: () => host.refreshSource('auto_refresh'),
  });

  const online = new OnlineMonitor({
    orionWebhooks: Boolean(process.env.RELAY_ORION_WEBHOOK_SECRET?.trim()),
    settings: host.settings,
    logger,
    onStatuses: () => {
      host.handleOnlineStatuses();
    },
    listStreamers: () => host.deps.store.list(),
    cookiesFile: config.paths.cookiesFile,
    streamerCookie: (streamer) => sessionFor(streamer).cookieHeader,
    accountCookie: (accountId) => {
      const account = host.deps.tiktokAccounts?.getById(accountId);
      if (!account) return null;
      return `sessionid=${account.sessionId}${
        account.targetIdc ? `; tt-target-idc=${account.targetIdc}` : ''
      }`;
    },
    userAgent: config.media.sourceUserAgent,
    roomCache,
    fetchFollowingLive: (cookie) =>
      fetchFollowingLiveRooms({
        cookie,
        userAgent: config.media.sourceUserAgent,
      }),
    shouldThrottle: () =>
      host.state === 'idle' &&
      !isAutoLiveEnabled(host.settings) &&
      !host.deps.bus.hasObservers(),
    getRuntimeSeconds: (streamerId) => host.getRuntimeSeconds?.(streamerId) ?? 0,
  });

  const earningsHistory = new EarningsHistoryStore(
    join(config.paths.dataDir, 'earnings-history.json'),
    logger,
  );
  const earnings = new EarningsMonitor({
    settings: host.settings,
    logger,
    history: earningsHistory,
    getActive: () => host.activeStreamer,
    queue: () => host.buildQueueSnapshot(),
    isMatchEnabled: () => overlayRuntimeRef?.isMatchEnabled() ?? false,
    beginMatchRequest: () =>
      overlayRuntimeRef?.beginMatchRequest() ?? { streamerId: null, epoch: 0 },
    onMatchPayload: (payload, streamer, token) => {
      overlayRuntimeRef?.applyExternalMatchPayload(payload, streamer, token);
    },
    onUpdate: (snapshot, overlayText) => {
      overlays.updateEarnings(overlayText);
      overlayRuntimeRef?.updateEarnings(snapshot);
      host.deps.bus.emit({ type: 'earnings', data: snapshot });
    },
    giftMatchAll: () =>
      Boolean(resolveEffectiveGiftAlertConfig(host.settings.overlays)?.match_all_streamers),
    onGiftAlert: (event) => {
      host.deps.onBotGift?.(event);
      host.triggerGiftAlert(event);
    },
  });

  const overlayRuntime = new OverlayRuntime({
    regieChat: host.deps.regieChat,
    onBotMatch: host.deps.onBotMatch,
    settings: host.settings,
    overlays,
    earnings,
    logger,
    logoPath: join(config.paths.webDir, 'logo.png'),
    cookiesFile: config.paths.cookiesFile,
    roomCache,
    sessionFor: (streamer) => ({ cookieFile: sessionFor(streamer).cookieFile }),
    queue: () => host.buildQueueSnapshot(),
    mediaStore: host.overlayMediaStore,
    alertStore: host.mediaAlertStore,
    ffmpegBin: config.media.ffmpegBin,
    ffprobeBin: config.media.ffmpegBin.replace(/ffmpeg([^/]*)$/, 'ffprobe$1'),
    onUnderlayFrame: (rgba) => compositor.setUnderlayFrame(rgba),
    getVideoRect: () => compositor.getActiveVideoRect(),
    getMediaInfo: () => {
      const m = host.media.status();
      if (m) {
        return {
          file: m.file,
          durationSeconds: m.duration_seconds,
          remainingSeconds: Math.max(0, m.duration_seconds - m.position_seconds),
        };
      }
      if (host.media.file) {
        return {
          file: host.media.file,
          durationSeconds: host.media.duration,
          remainingSeconds: null,
        };
      }
      return null;
    },
    getTelemetry: () => {
      const pl = host.playlistController.current;
      const sinkStats = sinkController?.stats();
      const srcStats = sourceSession?.stats();
      const delayStats = buffer?.stats();
      const fanoutStatus = outputFanout?.status();
      const runtimeCtx = host.getAutoLiveRuntimeContext?.();
      const firstDelay = runtimeCtx?.pendingStartDelays?.[0]?.remaining_seconds ?? null;
      return {
        sceneName: host.activeSceneName?.() ?? null,
        playlistName: pl?.playlist.name ?? null,
        playlistIndex: pl ? pl.index : null,
        playlistTotal: pl ? pl.playlist.channels.length : 0,
        reconnects: sourceSession?.reconnects ?? 0,
        sinkFps: sinkStats?.fps ?? null,
        sinkBitrateKbps: sinkStats?.bitrateKbps ?? null,
        sourceBitrateKbps: srcStats?.bitrateKbps ?? delayStats?.pacingKbps ?? null,
        delaySeconds: delayStats?.delaySeconds ?? host.settings.delay_buffer.size,
        recordingActive: Boolean(fanoutStatus?.recording?.active),
        autoLiveEnabled: isAutoLiveEnabled(host.settings),
        autoLiveMode: resolveAutoLiveMode(host.settings),
        assistActive: host.isAssistModeActive?.() ?? resolveAutoLiveMode(host.settings) === 'assist',
        assistFallbackActive: Boolean(runtimeCtx?.assistFallbackActive),
        autoLiveTimerSeconds: firstDelay,
      };
    },
    onMediaStateChange: () => {
      if (overlayRuntimeRef) {
        host.deps.bus.emit({ type: 'overlay_media', data: overlayRuntimeRef.getMediaLiveState() });
        host.deps.bus.emit({ type: 'overlay_alerts', data: overlayRuntimeRef.getAlertsLiveState() });
      }
    },
  });
  overlayRuntimeRef = overlayRuntime;
  await overlayRuntime.loadLogo();

  const sinkWatchdog = new SinkWatchdogCoordinator({
    sinkController,
    sourceSession,
    pauseController,
    playlistController: host.playlistController,
    overlayRuntime,
    relay,
    getRelayLastDataAt: () => compositor.lastDataAt ?? relay.lastData,
    lock: host.lock,
    logger,
    webhooks: host.deps.webhooks,
    getSettings: () => host.settings,
    getState: () => host.state,
    getActiveStreamer: () => host.activeStreamer,
    isShuttingDown: () => host.shuttingDown,
    setLastError: (err) => {
      host.lastError = err;
    },
    scheduleReconnect: (delayMs) => host.scheduleReconnect(delayMs),
    canStartOfflinePause: () => host.canStartOfflinePauseLocked(),
    startOfflinePauseNow: () => host.startPauseLocked(),
    isAutoLiveSession: () => host.autoSwitch.isFullAutoLiveActive,
    onAutoLiveSessionEnded: (reason) => host.handleAutoLiveSessionEndedLocked(reason),
    emitAll: () => host.emitAll(),
  });
  sinkWatchdogRef = sinkWatchdog;

  const screenController = new ScreenPlaybackController({
    pauseController,
    sinkController,
    sourceSession,
    buffer,
    overlays,
    overlayRuntime,
    queue: host.queue,
    media: host.media,
    getActivePlaylistId: () => host.playlistController.current?.playlist.id,
    store: host.deps.store,
    logger,
    registerSecret: (s) => host.deps.registerSecret(s),
    transitionTo: (state, reason) => host.transitionTo(state, reason),
    markSinkGrace: () => host.markSinkGrace(),
    applyConfiguredDelay: () => host.applyConfiguredDelay(),
    startSinkOrPrefill: (key, filters, sig, input) =>
      host.startSinkOrPrefillLocked(key, filters, sig, input),
    stopSourceAndChat: (options) => host.stopSourceAndChatLocked(options),
    stopSink: () => host.stopSinkLocked(),
    autoRefresh,
    emitAll: () => host.emitAll(),
    isShuttingDown: () => host.shuttingDown,
    getSettings: () => host.settings,
  });

  const sourceRecovery = new SourceRecoveryController({
    sourceSession,
    pauseController,
    sinkController,
    overlayRuntime,
    autoRefresh,
    playlistController: host.playlistController,
    autoSwitch: host.autoSwitch,
    media: host.media,
    watchdog,
    lock: host.lock,
    logger,
    webhooks: host.deps.webhooks,
    getSettings: () => host.settings,
    getActiveStreamer: () => host.activeStreamer,
    getState: () => host.state,
    isShuttingDown: () => host.shuttingDown,
    transitionTo: (state, reason) => host.transitionTo(state, reason),
    emitStatus: () => host.emitStatus(),
    emitAll: () => host.emitAll(),
    applyConfiguredDelay: () => host.applyConfiguredDelay(),
    markSinkGrace: () => host.markSinkGrace(),
    startSinkOrPrefill: (key, filters, sig, input) =>
      host.startSinkOrPrefillLocked(key, filters, sig, input),
    returnToPreferredOrigin: (reason) => host.returnToPreferredOriginLocked(reason),
    isFullAutoLive: () => host.autoSwitch.isFullAutoLiveActive,
    handleAutoLiveSessionEnded: (reason) => host.handleAutoLiveSessionEndedLocked(reason),
    setLastError: (err) => {
      host.lastError = err;
    },
    setActiveTitle: (title) => {
      host.activeTitle = title;
    },
    isForceReencodeNext: () => host.forceReencodeNext,
    setForceReencodeNext: (val) => {
      host.forceReencodeNext = val;
    },
    resumeMediaFile: host.startFileLocked
      ? async (file, options) => {
          await host.lock.run(async () => {
            await host.startFileLocked!(file, options);
          });
        }
      : undefined,
  });

  const streamerLauncher = new StreamerLauncher({
    sourceSession,
    sinkController,
    overlayRuntime,
    overlays,
    pauseController,
    buffer,
    autoRefresh,
    watchdog,
    earnings,
    playlistController: host.playlistController,
    autoSwitch: host.autoSwitch,
    media: host.media,
    queue: host.queue,
    lock: host.lock,
    logger,
    registerSecret: (s) => host.deps.registerSecret(s),
    getSettings: () => host.settings,
    getState: () => host.state,
    isShuttingDown: () => host.shuttingDown,
    transitionTo: (state, reason) => host.transitionTo(state, reason),
    emitStatus: () => host.emitStatus(),
    emitAll: () => host.emitAll(),
    applyConfiguredDelay: () => host.applyConfiguredDelay(),
    markSinkGrace: () => host.markSinkGrace(),
    startSinkOrPrefill: (key, filters, sig, input) =>
      host.startSinkOrPrefillLocked(key, filters, sig, input),
    stopSourceAndChat: (options) => host.stopSourceAndChatLocked(options),
    stopSink: () => host.stopSinkLocked(),
    startPauseLocked: (situation) => host.startPauseLocked(situation),
    scheduleReconnect: (delayMs) => host.scheduleReconnect(delayMs),
    reencodeSource: (reconnect) => host.reencodeSource(reconnect),
    buildStatus: () => host.buildStatus(),
    getActiveStreamer: () => host.activeStreamer,
    setActiveStreamer: (streamer) => {
      host.activeStreamer = streamer;
    },
    setActiveTitle: (title) => {
      host.activeTitle = title;
    },
    setStartedAt: (date) => {
      host.startedAt = date;
    },
    setLastError: (err) => {
      host.lastError = err;
    },
    setForceReencodeNext: (val) => {
      host.forceReencodeNext = val;
    },
    setStartingStreamerId: (id) => {
      host.startingStreamerId = id;
    },
    onStreamContextChanged: (key, context) => {
      const hook = host.deps.youtube?.streamContextChanged;
      if (!hook) return;
      void Promise.resolve()
        .then(() => hook(key, context))
        .catch((error: unknown) => {
          logger.warn({ err: toErrorMessage(error) }, 'YouTube-Metadaten-Update fehlgeschlagen');
        });
    },
  });

  const rtmpIngest = new RtmpIngestServer({
    settings: host.settings.rtmp_ingest,
    relay: relayEndpoint,
    logger,
    ffmpegLogLevel: config.media.ffmpegLogLevel,
  });

  return {
    compositor,
    buffer,
    relay,
    sourceSession,
    sinkController,
    outputFanout,
    overlays,
    pauseController,
    watchdog,
    autoRefresh,
    online,
    earnings,
    overlayRuntime,
    screenController,
    sourceRecovery,
    streamerLauncher,
    sinkWatchdog,
    rtmpIngest,
  };
}
