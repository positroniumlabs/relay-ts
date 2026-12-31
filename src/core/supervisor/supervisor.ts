import type { LongBet } from '../../shared/longbets.js';
import { join } from 'node:path';
import type { Logger } from 'pino';
import type { WorkerCompositor } from '../relay/worker-compositor.js';
import type { LoadedConfig } from '../config/loader.js';
import {
  OverlayLayerSchema,
  buildAutoLiveSettingsPatch,
  resolveAutoLiveMode,
  resolvePreferredAutoMode,
  resolveStreamKey,
  type OverlayLayer,
  type PlaylistConfig,
  type Settings,
  type StreamerConfig,
} from '../config/schema.js';
import { AsyncLock, runCommand } from '../../utils/process.js';
import {
  AppError,
  NotFoundError,
  ValidationError,
  toErrorMessage,
} from '../../utils/errors.js';
import { VERSION } from '../../version.js';
import type { PauseSituation } from '../overlays/pause-screen.js';
import type {
  EventBus,
  PlaybackState,
  QueueEntryKind,
  StatusSnapshot,
  StreamState,
} from '../events.js';
import type { SettingsService } from '../store/settings-service.js';
import type { StreamerStore, StreamerView } from '../store/streamer-store.js';
import { StreamerRuntimeStore } from '../store/streamer-runtime-store.js';
import { DelayBuffer } from '../relay/delay-buffer.js';
import { MpegTsRelay } from '../relay/relay-server.js';
import type { ResolvedStream } from '../source/tiktok.js';
import { OutputFanout } from './output-fanout.js';
import type { ClipOptions, ClipResult } from '../recording/recording-controller.js';
import type { MarkerSource, RecordingMarker } from '../recording/recording-markers.js';
import { MediaPlaybackController } from './media-playback-controller.js';
import { AutoLiveEngine } from '../autolive/engine.js';
import type { PreferredReturnTarget } from '../autolive/types.js';
import { OverlayLayerController } from './overlay-layer-controller.js';
import {
  ScreenPlaybackController,
  resolveScreenTarget,
  screenFallbackStreamer,
} from './screen-controller.js';
import { SourceRecoveryController } from './source-recovery.js';
import { StreamerLauncher, type StartStreamerOptions } from './streamer-launcher.js';
import { SinkWatchdogCoordinator } from './sink-watchdog-coordinator.js';
import { QueuePlaybackCoordinator } from './queue-playback-coordinator.js';
import { PlaybackService } from './playback-service.js';
import type { RtmpIngestServer } from '../ingest/rtmp-server.js';
import {
  formatStreamTitle,
  buildStreamersView,
  buildPlaylistsView,
  type PlaylistView,
} from './supervisor-views.js';
export type { PlaylistView };
import { applySupervisorSettings, type SettingsApplyHost } from './settings-applier.js';
import { createSupervisorSubsystems, type SupervisorWiringHost } from './supervisor-wiring.js';
import { OverlayManager } from '../overlays/overlay-manager.js';
import type { ChatMessage } from '../overlays/chat-service.js';
import { ChatReplayController } from './chat-replay-controller.js';
import type { OrionOnlineEvent } from '../orion/online-webhook.js';
import { OnlineMonitor } from '../online/monitor.js';
import type { TikTokAccountStore } from '../account/tiktok-account-store.js';
import { EarningsMonitor } from '../earnings/monitor.js';
import type { GiftAlertEvent } from '../earnings/gift-feed.js';
import type { EarningsPeriod } from '../earnings/history.js';
import type { PreviewAspect } from '../overlays/studio-preview.js';
import { Watchdog } from './watchdog.js';
import { AutoRefresh } from './auto-refresh.js';
import { SupervisorStateMachine } from './state-machine.js';
import { buildStatusSnapshot } from './status-builder.js';
import { OverlayRuntime } from './overlay-runtime.js';
import { SinkController } from './sink-controller.js';
import { PauseController } from './pause-controller.js';
import { SourceSession } from './source-session.js';
import {
  PlaylistController,
  type PlaylistRunState,
  type PlaylistStartOptions,
} from './playlist-controller.js';
import { probeMediaFile } from '../media/media-files.js';
import type { SinkOverlayInput } from '../source/ffmpeg.js';
import { SoundboardStore } from '../soundboard/store.js';
import { SoundboardEngine } from '../soundboard/engine.js';
import { MediaAlertStore } from '../overlays/alert-store.js';
import { OverlayMediaStore } from '../overlays/media-store.js';
import type { SoundboardState } from '../soundboard/types.js';
import { QueueController, QUEUE_PLAYLIST_ID, type QueuePlayback } from './queue-controller.js';
import type { QueueSnapshot } from '../events.js';
import { SceneStore, type OverlayScene } from '../overlays/scene-store.js';
import { MultiViewController } from '../multiview/controller.js';
import { MultiSourceCoordinator } from './multi-source-coordinator.js';
import { MultiViewChatAggregator } from './multiview-chat.js';
import { TikTokSource } from '../source/tiktok-source.js';
import type { WebhookDispatcher } from '../notifications/webhooks.js';
import {
  ShutdownCountdownService,
  type ShutdownCountdownSnapshot,
  type ShutdownCountdownStartInput,
} from './shutdown-countdown.js';

export interface SupervisorDeps {
  regieChat?: import('../regie-chat.js').RegieChat;
  onBotMatch?: (snapshot: import('../earnings/match.js').MatchSnapshot) => void;
  onBotGift?: (event: GiftAlertEvent) => void;
  config: LoadedConfig;
  settingsService: SettingsService;
  store: StreamerStore;
  logger: Logger;
  bus: EventBus;
  redact: (text: string) => string;
  registerSecret: (secret: string | undefined) => void;
  /** Injectable for tests; defaults to the real TikTok resolver. */
  resolver?: { resolve(streamer: StreamerConfig): Promise<ResolvedStream> };
  /** Optional YouTube broadcast automation; failures must never affect the stream. */
  youtube?: {
    streamStarted?: (
      streamKey: string,
      context?: { streamer?: StreamerConfig | null; tiktokTitle?: string },
    ) => void | Promise<void>;
    streamContextChanged?: (
      streamKey: string,
      context?: { streamer?: StreamerConfig | null; tiktokTitle?: string },
    ) => void | Promise<void>;
    streamStopped?: (
      streamKey: string,
      options?: { immediateComplete?: boolean; reason?: string },
    ) => void | Promise<void>;
  };
  scenes?: SceneStore;
  webhooks?: WebhookDispatcher;
  /** Optional TikTok account store; used by the online monitor. */
  tiktokAccounts?: TikTokAccountStore;
}

export class Supervisor {
  private readonly deps: SupervisorDeps;
  private readonly lock = new AsyncLock();
  private settings: Settings;

  private compositor!: WorkerCompositor;
  private buffer!: DelayBuffer;
  private relay!: MpegTsRelay;
  private sourceSession!: SourceSession;
  private sinkController!: SinkController;
  private outputFanout!: OutputFanout;
  private overlays!: OverlayManager;
  private pauseController!: PauseController;
  private watchdog!: Watchdog;
  private autoRefresh!: AutoRefresh;
  private online!: OnlineMonitor;
  private earnings!: EarningsMonitor;
  private overlayRuntime!: OverlayRuntime;
  private screenController!: ScreenPlaybackController;
  private sourceRecovery!: SourceRecoveryController;
  private streamerLauncher!: StreamerLauncher;
  private sinkWatchdog!: SinkWatchdogCoordinator;
  private rtmpIngest!: RtmpIngestServer;

  private readonly stateMachine: SupervisorStateMachine;
  private activeStreamer: StreamerConfig | null = null;
  startingStreamerId: string | null = null;
  private readonly media = new MediaPlaybackController();
  private readonly autoSwitch: AutoLiveEngine;
  private statusTicks = 0;
  private readonly playlistController: PlaylistController;
  private readonly queue: QueueController;
  private readonly runtimeStore: StreamerRuntimeStore;
  private runtimeTrackedStreamerId: string | null = null;
  private runtimeTrackedSinceMs: number | null = null;
  private readonly queueCoordinator: QueuePlaybackCoordinator;
  private readonly playbackService: PlaybackService;
  private lastPlaybackSignature = '';
  private lastStreamersSignature = '';
  private startedAt: Date | null = null;
  private lastError: string | null = null;
  private activeTitle = '';
  private statusTimer?: NodeJS.Timeout;
  private autoStartTimer?: NodeJS.Timeout;
  private shuttingDown = false;
  private forceReencodeNext = false;
  private readonly scenes: SceneStore;
  private applyingScene = false;
  private lastDiskWarning: string | null = null;
  private readonly soundboardStore: SoundboardStore;
  private readonly soundboardEngine: SoundboardEngine;
  readonly overlayMediaStore: OverlayMediaStore;
  readonly mediaAlertStore: MediaAlertStore;
  private readonly chatReplay: ChatReplayController;
  private readonly shutdownCountdown: ShutdownCountdownService;
  private readonly overlayLayers: OverlayLayerController;
  readonly multiviewController: MultiViewController;
  multiview!: MultiSourceCoordinator;
  private multiviewChat!: MultiViewChatAggregator;

  constructor(deps: SupervisorDeps) {
    this.deps = deps;
    this.settings = deps.settingsService.get();
    this.scenes = deps.scenes ?? new SceneStore(join(deps.config.paths.dataDir, 'scenes.json'));
    const [outW, outH] = this.settings.video.resolution.split('x').map(Number) as [number, number];
    this.multiviewController = new MultiViewController({
      maxSlots: this.settings.multiview?.max_slots ?? 4,
      width: outW,
      height: outH,
    });
    this.overlayMediaStore = new OverlayMediaStore(
      join(deps.config.paths.dataDir, 'overlay-media'),
      deps.logger,
    );
    this.mediaAlertStore = new MediaAlertStore(
      join(deps.config.paths.dataDir, 'overlay-media', 'alerts.json'),
      deps.logger,
    );
    this.upgradeLegacyOverlayMedia();
    this.chatReplay = new ChatReplayController(
      deps.config.paths.dataDir,
      deps.logger,
      this.media,
      () => this.settings,
      () => this.overlayRuntime,
      () => this.emitStatus(true),
    );
    this.shutdownCountdown = new ShutdownCountdownService({
      path: join(deps.config.paths.dataDir, 'countdown.json'),
      logger: deps.logger,
      onChanged: (snap) => {
        this.deps.bus.emit({ type: 'countdown', data: snap });
        this.overlayRuntime?.setShutdownCountdown?.(snap);
        this.emitStatus();
      },
      onExecute: async (snap) => {
        await this.executeCountdownStop(snap);
      },
    });
    this.soundboardStore = new SoundboardStore({
      dataDir: deps.config.paths.dataDir,
      ffmpegBin: deps.config.media.ffmpegBin,
      ffprobeBin: deps.config.media.ffmpegBin.replace(/ffmpeg([^/]*)$/, 'ffprobe$1'),
      logger: deps.logger,
      cacheMb: this.settings.soundboard.cache_mb,
    });
    this.soundboardEngine = new SoundboardEngine({
      store: this.soundboardStore,
      settings: this.settings.soundboard,
      logger: deps.logger,
      onStateChange: (state) => {
        this.deps.bus.emit({ type: 'soundboard', data: state });
        this.overlayRuntime?.setMusic(
          state.music ? { name: state.music.name, paused: state.music.paused } : null,
        );
        const sfxEntry = state.playing.find((entry) => entry.kind === 'sfx');
        this.overlayRuntime?.setSoundboardSfx(sfxEntry?.name ?? null);
      },
      onPadPlay: (padId) => {
        for (const alert of this.mediaAlertStore.list()) {
          if (alert.soundboard_pad_id === padId) {
            void this.triggerOverlayAlert(alert.id).catch((error) => {
              this.deps.logger.warn({ error, id: alert.id }, 'Verknüpfter Media-Alert fehlgeschlagen');
            });
          }
        }
      },
    });
    this.stateMachine = new SupervisorStateMachine('idle', deps.logger);
    this.runtimeStore = new StreamerRuntimeStore(
      join(deps.config.paths.dataDir, 'streamer-stats.json'),
      deps.logger,
    );
    this.queue = new QueueController({
      path: join(deps.config.paths.dataDir, 'queue.json'),
      dataDir: deps.config.paths.dataDir,
      store: deps.store,
      logger: deps.logger,
    });
    this.playlistController = new PlaylistController({
      store: deps.store,
      logger: deps.logger,
      lock: this.lock,
      isShuttingDown: () => this.shuttingDown,
      resolvePlaylist: (id) => this.resolvePlaylist(id),
      startStreamer: (streamer, options) => this.startStreamerLocked(streamer, options),
      startFile: (file, options) => this.startFileLocked(file, options),
      startScreen: (type) => this.showScreenLocked(type),
      resolveQueueKey: () => this.resolveQueueKey(),
      repeatCurrent: () =>
        this.playlistController.current?.playlist.id === QUEUE_PLAYLIST_ID &&
        this.queue.loopModeValue() === 'one',
      onEntryStart: (playlistId, channel) => {
        if (playlistId === QUEUE_PLAYLIST_ID) this.queue.recordHistory(channel);
      },
      buildStatus: () => this.buildStatus(),
      stopAll: () => this.stopInternalLocked(),
      transition: (state, reason) => this.transitionTo(state, reason),
      emitStatus: () => this.emitStatus(),
      emitAll: () => this.emitAll(),
      setLastError: (message) => {
        this.lastError = message;
      },
    });
    this.queueCoordinator = new QueuePlaybackCoordinator({
      queue: this.queue,
      playlistController: this.playlistController,
      media: this.media,
      getSinkKey: () => this.sinkController?.key ?? null,
      lock: this.lock,
      logger: deps.logger,
      emitQueue: () => this.emitQueue(),
      stopInternalLocked: () => this.stopInternalLocked(),
      stop: () => this.stop(),
      startFileLocked: (f, o) => this.startFileLocked(f, o),
    });

    this.playbackService = new PlaybackService({
      queue: this.queue,
      status: () => this.buildStatus(),
      activePlaylist: () => this.playlistController.current,
      resolveChannelLabel: (channel) => this.channelInfo(channel),
      held: () => this.playlistController.isHeld(),
      resolvePlaylistChannel: (playlistId, index) => {
        const playlist =
          playlistId === QUEUE_PLAYLIST_ID
            ? null
            : (this.deps.store.playlists().find((entry) => entry.id === playlistId) ?? null);
        const channel = playlist?.channels[index];
        return channel ? this.channelInfo(channel) : null;
      },
    });
    this.overlayLayers = new OverlayLayerController({
      lock: this.lock,
      settingsService: deps.settingsService,
      scenes: this.scenes,
      overlayMediaStore: this.overlayMediaStore,
      mediaAlertStore: this.mediaAlertStore,
      soundboardEngine: this.soundboardEngine,
      bus: deps.bus,
      logger: deps.logger,
      getSettings: () => this.settings,
      getActiveStreamer: () => this.activeStreamer,
      getOverlayRuntime: () => this.overlayRuntime,
      setApplyingScene: (applying) => {
        this.applyingScene = applying;
      },
      applySettingsLocked: (next, previous) => this.applySettingsLocked(next, previous),
      buildStatus: () => this.buildStatus(),
    });
    this.autoSwitch = new AutoLiveEngine({
      lock: this.lock,
      store: deps.store,
      logger: deps.logger,
      media: this.media,
      playlistController: this.playlistController,
      isShuttingDown: () => this.shuttingDown,
      getState: () => this.state,
      getSettings: () => this.settings,
      getActiveStreamer: () => this.activeStreamer,
      getActiveTitle: () => this.activeTitle,
      getOnline: () => this.online,
      getPauseController: () => this.pauseController,
      getSinkController: () => this.sinkController,
      setLastError: (message) => {
        this.lastError = message;
      },
      clearSourceReconnectTimer: () => this.sourceSession.clearReconnectTimer(),
      resolvePlaylist: (id) => this.resolvePlaylist(id),
      emitStreamers: () => this.emitStreamers(),
      emitStatus: () => this.emitStatus(),
      start: (id) => this.start(id),
      startStreamerLocked: (streamer, options) => this.startStreamerLocked(streamer, options),
      startFileLocked: (file, options) => this.startFileLocked(file, options),
      stopInternalLocked: (options) => this.stopInternalLocked(options),
      syncActiveYouTubeMetadata: (streamKey, context) => {
        const hook = this.deps.youtube?.streamContextChanged;
        if (!hook) return;
        void Promise.resolve()
          .then(() => hook(streamKey, context))
          .catch((error: unknown) => {
            this.deps.logger.warn(
              { err: toErrorMessage(error) },
              'YouTube-Metadaten-Update fehlgeschlagen',
            );
          });
      },
    });
  }

  /** Normalises a channel string into a playback entry (#94). */
  private channelInfo(channel: string): { label: string; kind: QueueEntryKind; channel: string } {
    if (channel.startsWith('file:')) {
      return { label: channel.slice('file:'.length), kind: 'file', channel };
    }
    if (channel === 'screen:pause') return { label: 'Pausenscreen', kind: 'screen', channel };
    if (channel === 'screen:startup') return { label: 'Startbildschirm', kind: 'screen', channel };
    const streamer = this.deps.store.findForChannel(channel);
    return { label: streamer?.name ?? channel, kind: 'streamer', channel };
  }

  private get state(): StreamState {
    return this.stateMachine.state;
  }

  private syncOverlayContext(): void {
    this.overlayRuntime?.setStreamContext({
      streamState: this.state,
      pauseSituation: this.pauseController?.pauseSituation ?? null,
      mediaPlaying: this.media?.isPlaying ?? false,
      sessionStartedAtMs: this.startedAt ? this.startedAt.getTime() : null,
      title: this.activeTitle,
    });
  }

  private syncRuntimeTracking(): void {
    const now = Date.now();
    const shouldTrack = this.state === 'live' && Boolean(this.activeStreamer?.id);
    const currentId = shouldTrack ? this.activeStreamer!.id : null;
    if (this.runtimeTrackedStreamerId && this.runtimeTrackedSinceMs !== null) {
      const elapsedSec = (now - this.runtimeTrackedSinceMs) / 1000;
      if (elapsedSec >= 1) {
        this.runtimeStore.recordSeconds(this.runtimeTrackedStreamerId, elapsedSec, new Date(now));
        this.runtimeTrackedSinceMs = currentId === this.runtimeTrackedStreamerId ? now : null;
      } else if (currentId !== this.runtimeTrackedStreamerId) {
        this.runtimeTrackedSinceMs = null;
      }
    }
    if (currentId !== this.runtimeTrackedStreamerId) {
      this.runtimeTrackedStreamerId = currentId;
      this.runtimeTrackedSinceMs = currentId ? now : null;
    }
  }

  private transitionTo(next: StreamState, reason = ''): void {
    this.stateMachine.transition(next, reason);
    this.syncRuntimeTracking();
    this.syncOverlayContext();
  }

  get currentSettings(): Settings {
    return structuredClone(this.settings);
  }

  private static wiringHost(host: Supervisor): SupervisorWiringHost {
    return {
      deps: host.deps,
      lock: host.lock,
      playlistController: host.playlistController,
      autoSwitch: host.autoSwitch,
      media: host.media,
      queue: host.queue,
      overlayMediaStore: host.overlayMediaStore,
      mediaAlertStore: host.mediaAlertStore,
      get settings() { return host.settings; },
      get state() { return host.state; },
      get activeStreamer() { return host.activeStreamer; },
      set activeStreamer(value) {
        host.activeStreamer = value;
        host.syncRuntimeTracking();
      },
      get startingStreamerId() { return host.startingStreamerId; },
      set startingStreamerId(value) { host.startingStreamerId = value; },
      get activeTitle() { return host.activeTitle; },
      set activeTitle(value) { host.activeTitle = value; },
      get startedAt() { return host.startedAt; },
      set startedAt(value) { host.startedAt = value; },
      get lastError() { return host.lastError; },
      set lastError(value) { host.lastError = value; },
      get forceReencodeNext() { return host.forceReencodeNext; },
      set forceReencodeNext(value) { host.forceReencodeNext = value; },
      get shuttingDown() { return host.shuttingDown; },
      bufferMaxBytes: host.bufferMaxBytes.bind(host),
      handleSourceExit: host.handleSourceExit.bind(host),
      handleCodecProblem: host.handleCodecProblem.bind(host),
      refreshSource: host.refreshSource.bind(host),
      handleOnlineStatuses: host.handleOnlineStatuses.bind(host),
      startPauseLocked: host.startPauseLocked.bind(host),
      canStartOfflinePauseLocked: host.canStartOfflinePauseLocked.bind(host),
      markSinkGrace: host.markSinkGrace.bind(host),
      applyConfiguredDelay: host.applyConfiguredDelay.bind(host),
      startSinkOrPrefillLocked: host.startSinkOrPrefillLocked.bind(host),
      stopSourceAndChatLocked: host.stopSourceAndChatLocked.bind(host),
      stopSinkLocked: host.stopSinkLocked.bind(host),
      returnToPreferredOriginLocked: host.returnToPreferredOriginLocked.bind(host),
      handleAutoLiveSessionEndedLocked: host.handleAutoLiveSessionEndedLocked.bind(host),
      scheduleReconnect: host.scheduleReconnect.bind(host),
      reencodeSource: host.reencodeSource.bind(host),
      buildStatus: host.buildStatus.bind(host),
      buildQueueSnapshot: host.buildQueueSnapshot.bind(host),
      getRuntimeSeconds: (streamerId) => host.runtimeStore.getSeconds(streamerId, 7),
      activeSceneName: host.activeSceneName.bind(host),
      isAssistModeActive: host.isAssistModeActive.bind(host),
      getAutoLiveRuntimeContext: host.getAutoLiveRuntimeContext.bind(host),
      triggerGiftAlert: host.triggerGiftAlert.bind(host),
      transitionTo: host.transitionTo.bind(host),
      emitStatus: host.emitStatus.bind(host),
      emitAll: host.emitAll.bind(host),
      attachSoundboard: host.attachSoundboard.bind(host),
      detachSoundboard: host.detachSoundboard.bind(host),
      stopInternalLocked: async () => { await host.stopInternalLocked(); },
    };
  }

  async init(): Promise<void> {
    const { config, logger } = this.deps;
    const subsystems = await createSupervisorSubsystems(Supervisor.wiringHost(this));
    this.compositor = subsystems.compositor;
    this.buffer = subsystems.buffer;
    this.relay = subsystems.relay;
    this.sourceSession = subsystems.sourceSession;
    this.sinkController = subsystems.sinkController;
    this.outputFanout = subsystems.outputFanout;
    this.overlays = subsystems.overlays;
    this.pauseController = subsystems.pauseController;
    this.watchdog = subsystems.watchdog;
    this.autoRefresh = subsystems.autoRefresh;
    this.online = subsystems.online;
    this.earnings = subsystems.earnings;
    this.overlayRuntime = subsystems.overlayRuntime;
    this.overlayRuntime.setShutdownCountdown(this.shutdownCountdown.snapshot());
    this.screenController = subsystems.screenController;
    this.sourceRecovery = subsystems.sourceRecovery;
    this.streamerLauncher = subsystems.streamerLauncher;
    this.sinkWatchdog = subsystems.sinkWatchdog;
    this.rtmpIngest = subsystems.rtmpIngest;
    this.multiview = new MultiSourceCoordinator({
      controller: this.multiviewController,
      compositor: this.compositor,
      resolver: {
        resolve: (streamer) => this.sourceSession.resolve(streamer),
      },
      settings: () => this.settings,
      logger: this.deps.logger,
      createSecondarySource: ({ endpoint, targetSize, settings, loop, onExit, onSourceDimensions }) =>
        new TikTokSource({
          media: this.deps.config.media,
          settings,
          relay: { host: this.deps.config.media.relayHost, port: this.deps.config.media.relayPort },
          compositor: { host: endpoint.host, videoPort: endpoint.videoPort, audioPort: endpoint.audioPort },
          compositorTargetSize: targetSize,
          compositorOnly: true,
          loop,
          logger: this.deps.logger,
          onExit,
          onSourceDimensions,
        }),
      resolveMediaFile: async (file) => {
        const path = this.media.validateMediaFile(this.deps.config.paths.dataDir, file);
        const probe = await probeMediaFile(this.deps.config.media.ffmpegBin, path);
        const { synthetic, resolved } = this.media.buildSyntheticStreamerAndResolved(
          file,
          path,
          probe.isH264,
          probe.height,
        );
        return { streamer: synthetic, stream: resolved };
      },
      startPrimaryStreamer: async (streamer) => {
        await this.lock.run(async () => {
          await this.startStreamerLocked(streamer, {});
        });
      },
      startPrimaryFile: async (file, options) => {
        await this.lock.run(async () => {
          const key = this.resolveQueueKey();
          if (!key) return;
          const currentPlaylist = this.playlistController.current ?? {
            playlist: {
              id: '__multiview__',
              name: 'MultiView',
              channels: [`file:${file}`],
              auto_advance: false,
              wrap: options.loop,
              advance_delay_seconds: 0,
              enabled: true,
            },
            index: 0,
          };
          await this.startFileLocked(file, { key, playlist: currentPlaylist });
        });
      },
      stopPrimaryStreamer: async () => {
        await this.lock.run(async () => {
          await this.stopSourceAndChatLocked();
          this.activeStreamer = null;
        });
      },
      getPrimaryStreamerId: () => this.activeStreamer?.id ?? null,
      ensureSinkStarted: async (streamer) => {
        await this.lock.run(async () => {
          if (this.sinkController.running) return;
          const resolved = streamer ? resolveStreamKey(streamer) : { key: process.env.YOUTUBE_STREAM_KEY ?? '', source: 'env' as const };
          if (!resolved.key) return;
          this.syncOverlayContext();
          this.startSinkOrPrefillLocked(resolved.key, [], 'multiview-base', undefined);
          this.transitionTo('live', 'multiview_slot_started');
        });
      },
      onChange: (mvState) => {
        this.overlayRuntime?.setMultiView(mvState);
        this.multiviewChat?.sync(mvState, this.activeStreamer?.id ?? null);
        this.emitStatus();
      },
    });
    this.multiviewChat = new MultiViewChatAggregator({
      logger: this.deps.logger,
      resolveStreamer: (id) => this.deps.store.get(id),
      resolveCookiesFile: (streamer) => this.overlayRuntime?.resolveCookiesFile(streamer),
      onMessage: (slotLabel, username, text, id) => {
        this.overlayRuntime?.injectAggregatedMessage(slotLabel, username, text, id);
      },
    });

    if (this.settings.rtmp_ingest.enabled) {
      this.rtmpIngest.start();
    }

    this.rtmpIngest.on('publish_started', () => {
      this.deps.logger.info('RTMP-Ingest: Gaming-Streamer hat Übertragung gestartet!');
      this.emitStatus();
      if (this.settings.rtmp_ingest.auto_takeover && this.state !== 'live') {
        // Auto-Takeover: Start sink if idle or in pause
        const resolved = resolveStreamKey({});
        const key = resolved.key;
        if (key) {
          const filters: string[] = [];
          const candidateEngine = this.overlayRuntime.createEngine();
          this.overlayRuntime.replaceEngine(candidateEngine);
          this.overlayRuntime.setMediaCountdown(null);
          const signature = this.overlayRuntime.signature(filters, candidateEngine);
          this.sinkController.key = key;
          this.sinkController.filters = filters;
          this.sinkController.signature = signature;
          this.startSinkOrPrefillLocked(key, filters, signature, candidateEngine.panel);
          this.transitionTo('live', 'rtmp_ingest_takeover');
        }
      }
    });

    this.rtmpIngest.on('publish_stopped', () => {
      this.deps.logger.info('RTMP-Ingest: Gaming-Streamer hat Übertragung beendet.');
      this.emitStatus();
      if (this.settings.rtmp_ingest.auto_takeover && this.state === 'live' && !this.activeStreamer && !this.media.file) {
        // Switch to pause screen gracefully
        void this.startPauseLocked();
      }
    });

    this.online.start();
    this.earnings.start();
    this.watchdog.start();
    this.statusTimer = setInterval(() => {
      this.emitStatus();
      this.statusTicks += 1;
      if (this.statusTicks % 5 === 0) this.persistMediaProgress();
      const warning = this.outputFanout.diskWarning();
      if (warning && warning !== this.lastDiskWarning) {
        this.deps.webhooks?.notify('disk_warning', 'Speicher-Warnung (Aufzeichnung)', warning);
      }
      this.lastDiskWarning = warning;
    }, 2000);
    this.emitAll();
    void this.checkBinaries();
    if (config.autoStart) {
      this.autoStartTimer = setTimeout(() => void this.autoStart(), 1500);
    }
    const resume = this.queue.getPlayback();
    if (
      resume &&
      resume.channel.startsWith('file:') &&
      resume.position_seconds > 1 &&
      (resume.duration_seconds <= 0 || resume.position_seconds < resume.duration_seconds - 2)
    ) {
      this.media.scheduleResume(resume, async (p) => {
        await this.resumeQueuePlayback(p);
      });
    }
    logger.info({ version: VERSION, relayPort: config.media.relayPort }, 'Supervisor bereit');
  }

  private markSinkGrace(): void {
    this.sinkController.markGrace();
  }

  /**
   * Delay buffer capacity: the configured floor, but at least enough for the
   * requested delay plus headroom (source bitrate can exceed the target bitrate
   * for pass-through streams).
   */
  private bufferMaxBytes(settings: Settings): number {
    const byDelay = Math.ceil(
      ((settings.video.video_bitrate * 1000) / 8) * (settings.delay_buffer.size + 15) * 2,
    );
    return Math.min(
      512 * 1024 * 1024,
      Math.max(settings.delay_buffer.max_bytes * 1024 * 1024, byDelay),
    );
  }

  private applyConfiguredDelay(): void {
    const [w, h] = this.settings.video.resolution.split('x').map(Number) as [number, number];
    this.compositor.updateFormat(w, h, this.settings.video.fps);
    this.compositor.setDelay(this.settings.delay_buffer.size, this.settings.delay_buffer.enabled);
    this.buffer.setDelay(this.settings.delay_buffer.size, this.settings.delay_buffer.enabled);
    this.buffer.setCatchupRate(this.settings.delay_buffer.catchup_rate);
  }

  private async checkBinaries(): Promise<void> {
    const { media } = this.deps.config;
    for (const [name, command, args] of [
      ['ffmpeg', media.ffmpegBin, ['-version']],
      ['yt-dlp', media.ytdlpBin, ['--version']],
    ] as const) {
      try {
        const result = await runCommand(command, [...args], { timeoutMs: 8000 });
        if (result.code === 0) {
          this.deps.logger.info({ binary: name }, 'Externe Abhängigkeit gefunden');
        } else {
          this.deps.logger.warn(
            { binary: name, code: result.code },
            'Externe Abhängigkeit antwortet unerwartet',
          );
        }
      } catch (error) {
        this.deps.logger.warn(
          { binary: name, err: toErrorMessage(error) },
          `${name} ist nicht verfügbar – Streaming wird fehlschlagen (Docker-Image verwenden oder Binary installieren)`,
        );
      }
    }
  }

  /**
   * Preferred-streamer takeover. A preferred streamer that comes online may
   * interrupt a running streamer or playlist. The previous target is captured
   * so it can be restored once the preferred stream ends.
   */
  private async maybeAutoSwitchPreferred(): Promise<void> {
    await this.autoSwitch.evaluate();
  }

  private handleOnlineStatuses(): void {
    this.autoSwitch.handleOnlineStatuses();
  }

  private capturePreferredReturnTarget(): PreferredReturnTarget | null {
    return this.autoSwitch.capturePreferredReturnTarget();
  }

  private async returnToPreferredOriginLocked(reason: string): Promise<boolean> {
    return this.autoSwitch.returnToPreferredOriginLocked(reason);
  }

  private async handleAutoLiveSessionEndedLocked(reason: string): Promise<boolean> {
    return this.autoSwitch.handleSessionEndedLocked(reason);
  }

  private async autoStart(): Promise<void> {
    await this.autoSwitch.autoStart();
  }

  isAssistModeActive(): boolean {
    return this.autoSwitch.isAssistModeActive();
  }

  getAutoLiveRuntimeContext() {
    return this.autoSwitch.getRuntimeContext();
  }

  triggerAutoLiveRecheck(): void {
    this.autoSwitch.triggerRecheck();
    this.emitStatus();
  }

  clearAutoLiveCooldowns(streamerId?: string): void {
    this.autoSwitch.clearCooldowns(streamerId);
    this.emitStreamers(true);
    this.emitStatus(true);
  }

  activeYouTubeSyncContext(): {
    streamKey: string;
    streamer: StreamerConfig | null;
    tiktokTitle: string;
  } {
    const fallbackKey = resolveStreamKey(this.activeStreamer ?? {}).key;
    const streamKey = this.sinkController?.key || fallbackKey;
    return {
      streamKey,
      streamer: this.activeStreamer,
      tiktokTitle: this.activeTitle,
    };
  }

  async start(id: string): Promise<StatusSnapshot> {
    return this.lock.run(async () => {
      const streamer = this.deps.store.require(id);
      if (!streamer.enabled) {
        throw new ValidationError(`Streamer "${id}" ist deaktiviert`);
      }
      this.autoSwitch.clearEnded(streamer.id);
      const active = this.playlistController.current;
      const isQueue = active?.playlist.id === QUEUE_PLAYLIST_ID;
      let queuePlaylist: PlaylistRunState | undefined;
      if (isQueue || this.queue.get().length > 0) {
        let idx = this.queue.indexOfChannel(streamer.id);
        if (idx < 0) {
          idx = isQueue && active ? active.index + 1 : 0;
          this.queue.insertAt(streamer.id, idx);
        }
        queuePlaylist = { playlist: this.queue.playlist(), index: idx };
        this.queue.recordHistory(streamer.id);
        this.emitQueue();
      }
      return this.startStreamerLocked(streamer, {
        allowOfflineWait: true,
        playlist: queuePlaylist,
      });
    });
  }

  async switchTo(id: string): Promise<StatusSnapshot> {
    return this.start(id);
  }

  private rebuildChatEngineLocked(): void {
    const rebuilt = this.overlayRuntime.rebuildEngine(
      this.sinkController.filters,
      Boolean(this.activeStreamer),
    );
    this.sinkController.overlayInput = rebuilt.panel;
    this.sinkController.signature = rebuilt.signature;
  }

  private async startFileLocked(
    file: string,
    options: PlaylistStartOptions,
  ): Promise<StatusSnapshot> {
    if (this.shuttingDown) throw new AppError('shutting_down', 'Der Dienst wird beendet', 503);
    this.autoSwitch.clearReturnTarget();
    this.autoSwitch.markAutoActivePreferred(null);
    this.autoSwitch.setSessionOrigin('manual');
    this.autoSwitch.setSessionOrigin(null);
    const path = this.media.validateMediaFile(this.deps.config.paths.dataDir, file);
    const seekSeconds = Math.max(0, options.seekSeconds ?? 0);
    this.sinkController.clearStartTimer();
    if (this.multiview && !this.multiview.keepPipOnSwitch) {
      await this.multiview.clearSecondarySlots();
    }
    const probe = await probeMediaFile(this.deps.config.media.ffmpegBin, path);
    const { synthetic, resolved } = this.media.buildSyntheticStreamerAndResolved(
      file,
      path,
      probe.isH264,
      probe.height,
    );
    this.overlayRuntime.setStreamer(synthetic);

    const previousKey = this.sinkController.key;
    const candidateEngine = this.overlayRuntime.createEngine();
    const filters: string[] = [];
    this.media.start(file, seekSeconds, probe.duration);
    this.overlayRuntime.setMediaCountdown(probe.duration ?? null, seekSeconds);
    const overlayInput = candidateEngine?.panel;
    const signature = this.overlayRuntime.signature(filters, candidateEngine);
    const reusable =
      this.sinkController.running &&
      previousKey === options.key &&
      this.sinkController.signature === signature;

    await this.stopSourceAndChatLocked();
    const offset = reusable ? this.sourceSession.nextOffset() : 0;
    this.media.start(file, seekSeconds, probe.duration);

    if (!reusable) {
      this.buffer.reset();
      this.sourceSession.resetTimeline();
      if (previousKey && previousKey !== options.key) this.sinkController.notifyStopped(previousKey);
      if (this.sinkController.running) await this.stopSinkLocked();
      this.overlayRuntime.replaceEngine(candidateEngine);
    } else if (!this.overlayRuntime.engine && candidateEngine) {
      this.overlayRuntime.adoptEngine(
        candidateEngine,
        this.sinkController.overlayStream(),
      );
    }
    this.applyConfiguredDelay();

    this.activeStreamer = null;
    this.sinkController.key = options.key;
    this.sinkController.filters = filters;
    this.sinkController.overlayInput = overlayInput;
    this.sinkController.signature = signature;
    this.startedAt = new Date();
    this.activeTitle = file;
    this.pauseController.pauseReason = null;
    this.pauseController.manualScreen = null;
    this.pauseController.clearPauseLimit();
    this.sourceSession.resetReconnectAttempts();
    this.forceReencodeNext = false;

    this.sourceSession.start(synthetic, resolved, this.reencodeSource(reusable), offset, seekSeconds);
    if (!reusable) {
      this.startSinkOrPrefillLocked(options.key, filters, signature, overlayInput);
    }
    this.sourceSession.markProducerStarted(offset);
    this.markSinkGrace();
    this.earnings.setActive();
    this.autoRefresh.stop();
    this.watchdog.reset();
    this.watchdog.clearError();
    this.playlistController.activate(options.playlist);
    this.transitionTo('live');
    this.media.persistProgress(this.queue, options.playlist.playlist.id);
    this.chatReplay.start(file);
    this.emitAll();
    this.deps.logger.info(
      { file, playlist: options.playlist.playlist.id, reusedSink: reusable },
      'Lokales Video gestartet',
    );
    return this.buildStatus();
  }

  private async startStreamerLocked(
    streamer: StreamerConfig,
    options: StartStreamerOptions,
  ): Promise<StatusSnapshot> {
    return this.streamerLauncher.startStreamerLocked(streamer, options);
  }

  /**
   * On a cold start the delay line would hold the first packets for the whole
   * configured delay, leaving YouTube without media. Start the producer first
   * and connect the sink once the buffer has been primed.
   */
  private startSinkOrPrefillLocked(
    key: string,
    filters: string[],
    signature: string,
    overlayInput?: SinkOverlayInput,
  ): void {
    const delaySeconds = this.settings.delay_buffer.enabled
      ? Math.max(0, this.settings.delay_buffer.size)
      : 0;
    const bufferedSeconds = this.buffer?.stats().bufferSeconds ?? 0;
    this.sinkController.startOrPrefill({
      key,
      filters,
      signature,
      overlayInput,
      soundboardInput: this.settings.soundboard.enabled
        ? { fd: 5, ducking: this.settings.soundboard.ducking, duckDb: this.settings.soundboard.duck_db }
        : undefined,
      delaySeconds,
      bufferedSeconds,
    });
    this.outputFanout.start(this.activeStreamer?.id ?? this.media.file ?? 'stream');
  }

  private async stopSinkLocked(): Promise<void> {
    await this.sinkController.stop();
  }

  private async stopSourceAndChatLocked(options?: { keepChat?: boolean }): Promise<void> {
    this.media.stop();
    if (!options?.keepChat) {
      this.overlayRuntime.stopChat();
    }
    await this.sourceSession.stop();
    await this.pauseController.stopScreens();
  }

  async stop(): Promise<StatusSnapshot> {
    return this.lock.run(async () => {
      // A user-initiated stop should not resume the last video after a restart,
      // and should keep a manually stopped preferred streamer suppressed until they go offline.
      if (this.activeStreamer?.preferred) {
        this.autoSwitch.markManuallyStopped(this.activeStreamer.id);
      }
      this.queue.clearPlayback();
      return this.stopInternalLocked();
    });
  }

  private async stopInternalLocked(options?: {
    immediateCompleteYouTube?: boolean;
    stopReason?: string;
  }): Promise<StatusSnapshot> {
    this.sinkController.clearTimers();
    const stoppingKey = this.sinkController.key;
    this.transitionTo('stopping');
    this.pauseController.clearState();
    this.clearAllTimers();
    this.autoRefresh.stop();
    this.watchdog.reset();
    await this.multiview?.stopAll();
    this.multiviewChat?.stopAll();
    await this.stopSourceAndChatLocked();
    await this.outputFanout.stop();
    await this.stopSinkLocked();
    // A container restart is not a user stop. Keep the broadcast for the next
    // start instead of completing it on every deploy.
    if (!this.shuttingDown) {
      this.sinkController.notifyStopped(
        stoppingKey,
        options?.immediateCompleteYouTube
          ? { immediateComplete: true, reason: options.stopReason ?? 'countdown_ended' }
          : undefined,
      );
    }
    this.overlayRuntime.stopEngine();
    this.buffer.reset();
    this.compositor.reset();
    this.overlayRuntime.resetMessages();
    this.activeStreamer = null;
    this.media.clearPausedState();
    this.media.stop();
    this.playlistController.detach();
    this.autoSwitch.clearReturnTarget();
    this.autoSwitch.markAutoActivePreferred(null);
    this.autoSwitch.setSessionOrigin('manual');
    this.autoSwitch.setSessionOrigin(null);
    this.sinkController.key = '';
    this.sinkController.filters = [];
    this.sinkController.overlayInput = undefined;
    this.sinkController.soundboardInput = undefined;
    this.sinkController.signature = '';
    this.soundboardEngine.detach();
    this.startedAt = null;
    this.activeTitle = '';
    this.lastError = null;
    this.forceReencodeNext = false;
    this.sinkWatchdog?.resetQuickExits();
    this.sourceSession.resetReconnectAttempts();
    this.sourceSession.resetTimeline();
    this.earnings.resetLiveStats();
    this.earnings.setActive();
    this.transitionTo('idle');
    this.emitAll();
    this.deps.logger.info('Stream gestoppt');
    return this.buildStatus();
  }

  async pause(): Promise<StatusSnapshot> {
    return this.showScreen('pause');
  }

  /**
   * Streamer config used to prepare overlays when a screen runs without an
   * active source. Overlays are global, so any streamer works as a carrier.
   */
  private screenFallbackStreamer(): StreamerConfig {
    return screenFallbackStreamer(this.deps.store.list(), this.activeStreamer);
  }

  /**
   * RTMP target for a manual screen. An active stream keeps its running key;
   * otherwise the preferred/enabled streamer key is used and the global
   * YOUTUBE_STREAM_KEY acts as the last fallback.
   */
  private resolveScreenTarget(): { streamer: StreamerConfig | null; key: string } {
    return resolveScreenTarget(
      this.deps.store.list(),
      this.activeStreamer,
      this.sinkController.key,
    );
  }

  private resolvePlaylist(id: string): PlaylistConfig | null {
    if (id === QUEUE_PLAYLIST_ID) return this.queue.playlist();
    return this.deps.store.playlist(id) ?? null;
  }

  private resolveQueueKey(): string {
    if (this.sinkController.key) return this.sinkController.key;
    return this.resolveScreenTarget().key;
  }

  async showScreen(type: 'startup' | 'pause'): Promise<StatusSnapshot> {
    return this.lock.run(() => this.showScreenLocked(type));
  }

  private async showScreenLocked(type: 'startup' | 'pause'): Promise<StatusSnapshot> {
    if (this.multiview && !this.multiview.keepPipOnSwitch) {
      await this.multiview.clearSecondarySlots();
    }
    await this.screenController.showScreenLocked(type, this.activeStreamer);
    return this.buildStatus();
  }

  /** Hold: keep the entry, show the pause screen, stop auto-advance (#94). */
  async holdPlayback(): Promise<StatusSnapshot> {
    this.playlistController.hold();
    const status = await this.showScreen('pause');
    this.emitPlayback();
    return status;
  }

  /** Release a hold and continue with the kept entry (#94). */
  async resumePlayback(): Promise<StatusSnapshot> {
    this.playlistController.release();
    const status = await this.hideScreen();
    this.emitPlayback();
    return status;
  }

  async hideScreen(): Promise<StatusSnapshot> {
    return this.lock.run(async () => {
      const pausedMedia = this.media.consumePausedState();
      if (pausedMedia && this.state === 'paused') {
        this.pauseController.manualScreen = null;
        this.pauseController.pauseReason = null;
        this.pauseController.clearPauseLimit();
        this.pauseController.clearStartupTimer();
        const channel = `file:${pausedMedia.file}`;
        const existingIndex = this.queue.indexOfChannel(channel);
        const current =
          this.playlistController.current ??
          ({
            playlist: this.queue.playlist(),
            index: Math.max(0, existingIndex),
          } satisfies PlaylistRunState);
        const key = this.sinkController.key || this.resolveQueueKey();
        if (key) {
          return this.startFileLocked(pausedMedia.file, {
            key,
            playlist: current,
            seekSeconds: pausedMedia.positionSeconds,
          });
        }
      }
      const streamer = this.activeStreamer;
      if (!streamer) {
        if (this.playlistController.current && this.state === 'paused') {
          const current = this.playlistController.current;
          const activeChannel = current.playlist.channels[current.index];
          this.pauseController.manualScreen = null;
          this.pauseController.pauseReason = null;
          this.pauseController.clearPauseLimit();
          this.pauseController.clearStartupTimer();
          if (activeChannel && !activeChannel.startsWith('screen:')) {
            return this.playlistController.play(current.playlist.id, current.index);
          }
        }
        if (!this.pauseController.manualScreen) return this.buildStatus();
        this.deps.logger.info({ screen: this.pauseController.manualScreen }, 'Manueller Screen beendet');
        return this.stopInternalLocked();
      }
      if (this.state !== 'paused') return this.buildStatus();
      this.pauseController.manualScreen = null;
      this.pauseController.pauseReason = null;
      this.pauseController.clearPauseLimit();
      this.pauseController.clearStartupTimer();
      return this.startStreamerLocked(streamer, {
        key: this.sinkController.key,
        playlist: this.playlistController.current ?? undefined,
        allowOfflineWait: true,
        intro: false,
        preservePreferredReturn: Boolean(this.autoSwitch.returnTarget),
      });
    });
  }

  async playMediaFile(file: string): Promise<StatusSnapshot> {
    return this.lock.run(async () => {
      const normalized = file.startsWith('file:') ? file.slice('file:'.length) : file;
      const resolved = resolveScreenTarget(
        this.deps.store.list(),
        this.activeStreamer,
        this.sinkController.key,
      );
      if (!resolved.key) {
        throw new ValidationError('Kein YouTube-Stream-Key für die Video-Wiedergabe konfiguriert');
      }
      return this.startFileLocked(normalized, {
        key: resolved.key,
        playlist: {
          playlist: {
            id: '__program__',
            name: 'TV-Programm',
            channels: [`file:${normalized}`],
            auto_advance: false,
            wrap: false,
            advance_delay_seconds: 0,
            enabled: true,
          },
          index: 0,
        },
      });
    });
  }

  async playPlaylist(id: string): Promise<StatusSnapshot> {
    return this.playlistController.play(id);
  }

  async playlistNext(): Promise<StatusSnapshot> {
    return this.playlistController.next();
  }

  async playlistPrevious(): Promise<StatusSnapshot> {
    return this.playlistController.previous();
  }

  async playlistTune(streamerId: string): Promise<StatusSnapshot> {
    return this.playlistController.tune(streamerId);
  }

  async stopPlaylist(): Promise<StatusSnapshot> {
    return this.stop();
  }

  // --- Regie-Queue -----------------------------------------------------------

  buildQueueSnapshot(): QueueSnapshot {
    return this.queueCoordinator.buildSnapshot();
  }

  /** Unified playback view for the cockpit transport (#94). */
  buildPlaybackState(): PlaybackState {
    return this.playbackService.build();
  }

  /** Last played queue entries, newest first (#94). */
  queueHistory() {
    return this.queue.history();
  }

  async queueAdd(channel: string): Promise<QueueSnapshot> {
    return this.queueCoordinator.add(channel);
  }

  async queueRemove(id: string): Promise<QueueSnapshot> {
    return this.queueCoordinator.remove(id);
  }

  async queueMove(id: string, to: number): Promise<QueueSnapshot> {
    return this.queueCoordinator.move(id, to);
  }

  async queueDuplicate(id: string): Promise<QueueSnapshot> {
    return this.queueCoordinator.duplicate(id);
  }

  async queueUpdateEntry(
    id: string,
    patch: { duration_seconds?: number | null },
  ): Promise<QueueSnapshot> {
    return this.queueCoordinator.updateEntry(id, patch);
  }

  async queueSetLoop(loop: boolean): Promise<QueueSnapshot> {
    return this.queueCoordinator.setLoop(loop);
  }

  async queueSetLoopMode(mode: 'off' | 'all' | 'one'): Promise<QueueSnapshot> {
    return this.queueCoordinator.setLoopMode(mode);
  }

  /** Unified enqueue for streamers, files and screens (#94). */
  async queueEnqueue(channel: string, mode: 'now' | 'next' | 'end'): Promise<QueueSnapshot> {
    return this.queueCoordinator.enqueue(channel, mode);
  }

  /** Copies a playlist into the regie queue (#94). */
  async queueFromPlaylist(
    playlistId: string,
    mode: 'replace' | 'append',
  ): Promise<QueueSnapshot> {
    const playlist = this.deps.store.playlists().find((entry) => entry.id === playlistId);
    if (!playlist) throw new NotFoundError(`Playlist "${playlistId}" wurde nicht gefunden`);
    if (playlistId === QUEUE_PLAYLIST_ID) {
      throw new ValidationError('Die Regie-Queue kann nicht in sich selbst geladen werden');
    }
    return this.queueCoordinator.loadFromPlaylist(playlist.channels, mode, {
      wrap: playlist.wrap,
      youtubeKey: playlist.youtube_key,
    });
  }

  async queueClear(): Promise<QueueSnapshot> {
    return this.queueCoordinator.clear();
  }

  async queuePlay(index = 0, options?: { strict?: boolean }): Promise<StatusSnapshot> {
    return this.queueCoordinator.play(index, options);
  }

  async queueNext(): Promise<StatusSnapshot> {
    return this.queueCoordinator.next();
  }

  async queuePrevious(): Promise<StatusSnapshot> {
    return this.queueCoordinator.previous();
  }

  async queueStop(): Promise<StatusSnapshot> {
    return this.queueCoordinator.stop();
  }

  async queuePlayNow(channel: string): Promise<StatusSnapshot> {
    return this.queueCoordinator.playNow(channel);
  }

  async seekActiveVideo(seconds: number): Promise<StatusSnapshot> {
    return this.queueCoordinator.seekActiveVideo(seconds);
  }

  private currentMediaPosition(): number {
    return this.media.currentPosition();
  }

  /** Persists the active queue video position (throttled by the status timer). */
  private persistMediaProgress(): void {
    this.syncRuntimeTracking();
    this.media.persistProgress(this.queue, this.playlistController.current?.playlist.id);
  }

  private async resumeQueuePlayback(playback: QueuePlayback): Promise<void> {
    if (this.shuttingDown || this.state !== 'idle') return;
    const index = this.queue.get().findIndex((entry) => entry.channel === playback.channel);
    if (index < 0) return;
    try {
      this.deps.logger.info(
        { channel: playback.channel, position: playback.position_seconds },
        'Regie-Video wird nach Neustart fortgesetzt',
      );
      await this.playlistController.play(QUEUE_PLAYLIST_ID, index, playback.position_seconds);
    } catch (error) {
      this.deps.logger.warn(
        { err: toErrorMessage(error) },
        'Regie-Video konnte nach Neustart nicht fortgesetzt werden',
      );
    }
  }

  private clearAllTimers(): void {
    this.sourceSession.clearReconnectTimer();
    this.sinkController.clearTimers();
    this.playlistController.clearTimers();
    if (this.autoStartTimer) clearTimeout(this.autoStartTimer);
    this.autoStartTimer = undefined;
    this.media.clearResumeTimer();
    this.pauseController.clearTimers();
  }

  private handleSourceExit(
    code: number | null = null,
    signal: NodeJS.Signals | null = null,
  ): void {
    this.sourceRecovery.handleSourceExit(code, signal);
  }

  private scheduleReconnect(delayMs?: number): void {
    this.sourceRecovery.scheduleReconnect(delayMs);
  }

  private reencodeSource(reconnect: boolean): boolean {
    return this.sourceRecovery.reencodeSource(reconnect);
  }

  private async reconnect(): Promise<void> {
    return this.sourceRecovery.reconnect();
  }

  private async startPauseLocked(situation?: PauseSituation): Promise<void> {
    if (this.multiview && !this.multiview.shouldAllowGlobalPause()) {
      this.deps.logger.info('MultiView: Globaler Pausenscreen unterdrückt (andere Slots sind live)');
      return;
    }
    return this.sourceRecovery.startPauseLocked(situation);
  }

  private canStartOfflinePauseLocked(): boolean {
    return this.sourceRecovery.canStartOfflinePauseLocked();
  }

  private async refreshSource(reason: string): Promise<void> {
    return this.sourceRecovery.refreshSource(reason);
  }

  private handleCodecProblem(line: string): void {
    this.sourceRecovery.handleCodecProblem(line);
  }

  private async restartSinkLocked(): Promise<void> {
    await this.sinkWatchdog.restartSinkLocked();
  }

  async applySettings(next: Settings, previous: Settings): Promise<StatusSnapshot> {
    return this.lock.run(async () => this.applySettingsLocked(next, previous));
  }

  async activateScene(id: string): Promise<{ scene: OverlayScene; status: StatusSnapshot }> {
    return this.overlayLayers.activateScene(id);
  }

  private static settingsHost(host: Supervisor): SettingsApplyHost {
    return {
      deps: host.deps,
      buffer: host.buffer,
      compositor: host.compositor,
      multiview: host.multiview,
      sourceSession: host.sourceSession,
      sinkController: host.sinkController,
      outputFanout: host.outputFanout,
      overlays: host.overlays,
      overlayMediaStore: host.overlayMediaStore,
      overlayRuntime: host.overlayRuntime,
      pauseController: host.pauseController,
      watchdog: host.watchdog,
      autoRefresh: host.autoRefresh,
      online: host.online,
      earnings: host.earnings,
      scenes: host.scenes,
      media: host.media,
      rtmpIngest: host.rtmpIngest,
      soundboardEngine: host.soundboardEngine,
      get settings() { return host.settings; },
      set settings(value) { host.settings = value; },
      get state() { return host.state; },
      get activeStreamer() { return host.activeStreamer; },
      get shuttingDown() { return host.shuttingDown; },
      get applyingScene() { return host.applyingScene; },
      bufferMaxBytes: host.bufferMaxBytes.bind(host),
      applyConfiguredDelay: host.applyConfiguredDelay.bind(host),
      markSinkGrace: host.markSinkGrace.bind(host),
      rebuildChatEngineLocked: host.rebuildChatEngineLocked.bind(host),
      restartSinkLocked: host.restartSinkLocked.bind(host),
      screenFallbackStreamer: host.screenFallbackStreamer.bind(host),
      emitAll: host.emitAll.bind(host),
      buildStatus: host.buildStatus.bind(host),
      onPreferredModeActivated: host.onPreferredModeActivated.bind(host),
      onPreferredModeDeactivated: host.onPreferredModeDeactivated.bind(host),
      notifyActiveStreamAutoLive: host.notifyActiveStreamAutoLive.bind(host),
    };
  }

  private async applySettingsLocked(next: Settings, previous: Settings): Promise<StatusSnapshot> {
    return applySupervisorSettings(Supervisor.settingsHost(this), next, previous);
  }

  private onPreferredModeActivated(options?: { clearCooldowns?: boolean }): void {
    if (options?.clearCooldowns) {
      this.autoSwitch.clearAllEnded();
    }
    void this.autoSwitch.evaluate();
  }

  private onPreferredModeDeactivated(): void {
    this.autoSwitch.deactivateAutoLive();
    this.emitStatus();
  }

  private notifyActiveStreamAutoLive(): void {
    if (!this.sinkController.running || !this.sinkController.key || !this.activeStreamer) return;
    const key = this.sinkController.key;
    const context = {
      streamer: this.activeStreamer,
      tiktokTitle: this.activeTitle,
    };
    const mode = resolveAutoLiveMode(this.settings);
    this.autoSwitch.markMetadataSynced(this.activeStreamer.id);
    const hook =
      mode === 'assist' ? this.deps.youtube?.streamContextChanged : this.deps.youtube?.streamStarted;
    void Promise.resolve()
      .then(() => hook?.(key, context))
      .catch((error: unknown) => {
        this.deps.logger.warn(
          { err: toErrorMessage(error) },
          'YouTube-AutoLive für laufenden Stream fehlgeschlagen',
        );
      });
  }

  async restartSink(): Promise<StatusSnapshot> {
    return this.lock.run(async () => {
      await this.restartSinkLocked();
      return this.buildStatus();
    });
  }

  async refreshNow(): Promise<StatusSnapshot> {
    await this.refreshSource('manual');
    return this.buildStatus();
  }

  applyOrionOnlineEvent(event: OrionOnlineEvent): void {
    if (!this.shuttingDown) this.online.applyOrionEvent(event);
  }

  async checkOnlineNow(): Promise<void> {
    // OnlineMonitor coalesces polls. Never queue transport commands behind network I/O.
    await this.online.checkNow();
    if (!this.shuttingDown) this.emitStreamers();
  }

  async shutdown(): Promise<void> {
    this.shuttingDown = true;
    this.shutdownCountdown.dispose();
    this.persistMediaProgress();
    this.runtimeStore.dispose();
    this.autoSwitch.dispose();
    this.online.stop();
    this.earnings?.stop();
    this.watchdog.stop();
    this.autoRefresh.stop();
    if (this.statusTimer) clearInterval(this.statusTimer);
    this.statusTimer = undefined;
    this.clearAllTimers();
    await this.lock.run(async () => {
      await this.stopInternalLocked();
    });
    await this.compositor.stop();
    await this.buffer.stop();
    await this.relay.stop();
    await this.sinkController.stopPreviewServer();
  }

  programPreviewReady(): boolean {
    return this.sinkController.running && this.sinkController.hasPreviewTap;
  }

  subscribePreview(
    listener: (chunk: Buffer) => void,
    source: 'relay' | 'program' = 'relay',
  ): () => void {
    if (source === 'program') {
      return this.sinkController.subscribePreview(listener);
    }
    return this.relay.subscribe(listener);
  }

  overlayPreviewPng(sample = false): Buffer {
    return this.overlayRuntime.previewPng(sample);
  }

  chatbotTestPreviewPng(): Buffer {
    return this.overlayRuntime.chatbotTestPreviewPng();
  }

  studioPreviewPng(
    overlays: Settings['overlays'],
    sample = true,
    maxDimension = 720,
    chatMessages?: ChatMessage[],
    earningsDraft?: Partial<Settings['earnings']>,
    videoAspect?: PreviewAspect,
  ): Buffer {
    return this.overlayRuntime.studioPreviewPng(
      overlays,
      sample,
      maxDimension,
      chatMessages,
      earningsDraft,
      videoAspect,
    );
  }

  /** Latest real chat messages, used by the overlay studio when samples are off. */
  recentChatMessages(): ChatMessage[] {
    return this.overlayRuntime.recentMessages();
  }

  chatAnalytics() {
    return this.overlayRuntime.chatAnalytics();
  }

  earningsOverlayText(): string {
    return this.earnings ? this.overlayRuntime.earningsOverlayText() : '';
  }

  earningsStatus(): ReturnType<EarningsMonitor['get']> | null {
    return this.earnings?.get() ?? null;
  }

  earningsHistory(period?: EarningsPeriod, limit = 240) {
    return this.earnings?.history(period, limit) ?? [];
  }

  async refreshEarnings(): Promise<ReturnType<EarningsMonitor['get']> | null> {
    if (!this.earnings) return null;
    return this.earnings.refresh();
  }

  addTestChatMessage(username: string, text: string): ChatMessage[] {
    return this.overlayRuntime.addTestMessage(username, text);
  }

  chatStatus(): StatusSnapshot['chat'] {
    return this.overlayRuntime.chatStatus();
  }

  getMatchSnapshot() {
    return this.overlayRuntime.getMatchSnapshot();
  }

  listMediaChatlogs(...args: Parameters<ChatReplayController['listMediaChatlogs']>) {
    return this.chatReplay.listMediaChatlogs(...args);
  }

  getMediaChatlog(...args: Parameters<ChatReplayController['getMediaChatlog']>) {
    return this.chatReplay.getMediaChatlog(...args);
  }

  importMediaChatlog(...args: Parameters<ChatReplayController['importMediaChatlog']>) {
    return this.chatReplay.importMediaChatlog(...args);
  }

  updateMediaChatlog(...args: Parameters<ChatReplayController['updateMediaChatlog']>) {
    return this.chatReplay.updateMediaChatlog(...args);
  }

  deleteMediaChatlog(...args: Parameters<ChatReplayController['deleteMediaChatlog']>) {
    return this.chatReplay.deleteMediaChatlog(...args);
  }

  countdownSnapshot(): ShutdownCountdownSnapshot {
    return this.shutdownCountdown.snapshot();
  }

  startCountdown(input: ShutdownCountdownStartInput): ShutdownCountdownSnapshot {
    return this.shutdownCountdown.start(input);
  }

  adjustCountdown(deltaSeconds: number): ShutdownCountdownSnapshot {
    return this.shutdownCountdown.adjust(deltaSeconds);
  }

  cancelCountdown(): ShutdownCountdownSnapshot {
    return this.shutdownCountdown.cancel();
  }

  async triggerCountdownNow(): Promise<ShutdownCountdownSnapshot> {
    return this.shutdownCountdown.triggerNow();
  }

  private async executeCountdownStop(snap: ShutdownCountdownSnapshot): Promise<void> {
    this.deps.logger.info(
      {
        label: snap.label,
        mode: snap.mode,
        completeYouTube: snap.complete_youtube_broadcast,
        disableAutoLive: snap.disable_autolive,
      },
      'Shutdown-Countdown abgelaufen – Stream wird beendet',
    );
    await this.lock.run(async () => {
      if (snap.disable_autolive) {
        const patch = buildAutoLiveSettingsPatch(this.settings, 'off');
        const { previous, next } = this.deps.settingsService.update({
          online: patch.online,
          youtube: patch.youtube,
        });
        await this.applySettingsLocked(next, previous);
      }
      if (this.activeStreamer?.preferred) {
        this.autoSwitch.markEnded(this.activeStreamer.id);
      }
      this.queue.clearPlayback();
      await this.stopInternalLocked({
        immediateCompleteYouTube: snap.complete_youtube_broadcast,
        stopReason: 'countdown_ended',
      });
    });
    this.deps.webhooks?.notify(
      'countdown_ended',
      'Countdown beendet',
      `Stream wurde durch Countdown „${snap.label}“ beendet.`,
      {
        label: snap.label,
        mode: snap.mode,
        complete_youtube: snap.complete_youtube_broadcast,
        disable_autolive: snap.disable_autolive,
      },
    );
  }

  getOverlayLayers(): OverlayLayer[] {
    return this.overlayLayers.getLayers();
  }

  getOverlayLayerStats() {
    return this.overlayLayers.getLayerStats();
  }

  async createOverlayLayerEntry(
    input: Record<string, unknown>,
  ): Promise<{ layer: OverlayLayer; layers: OverlayLayer[] }> {
    return this.overlayLayers.createEntry(input);
  }

  async patchOverlayLayer(
    id: string,
    patch: Record<string, unknown>,
  ): Promise<{ layer: OverlayLayer; layers: OverlayLayer[] }> {
    return this.overlayLayers.patchEntry(id, patch);
  }

  async removeOverlayLayer(id: string): Promise<OverlayLayer[]> {
    return this.overlayLayers.removeEntry(id);
  }

  async reorderOverlayLayersById(ids: string[]): Promise<OverlayLayer[]> {
    return this.overlayLayers.reorderById(ids);
  }

  async importOverlayLayerPack(
    incoming: unknown[],
    mode: 'replace' | 'merge',
  ): Promise<OverlayLayer[]> {
    return this.overlayLayers.importPack(incoming, mode);
  }

  getOverlayMediaState() {
    return this.overlayLayers.getMediaState();
  }

  getOverlayAlertsState() {
    return this.overlayLayers.getAlertsState();
  }

  createOverlayAlert(input: unknown) {
    const assetId =
      input && typeof input === 'object' ? String((input as Record<string, unknown>).asset_id ?? '') : '';
    const asset = this.overlayMediaStore.get(assetId);
    if (!asset) throw new NotFoundError('Zugehöriges Overlay-Medium nicht gefunden');
    const created = this.mediaAlertStore.create(input, {
      name: asset.name,
      duration_ms: asset.duration_ms,
    });
    this.deps.bus.emit({ type: 'overlay_alerts', data: this.getOverlayAlertsState() });
    return created;
  }

  updateOverlayAlert(id: string, patch: unknown) {
    const updated = this.mediaAlertStore.update(id, patch);
    this.deps.bus.emit({ type: 'overlay_alerts', data: this.getOverlayAlertsState() });
    return updated;
  }

  deleteOverlayAlert(id: string): boolean {
    const removed = this.mediaAlertStore.delete(id);
    if (removed) {
      this.deps.bus.emit({ type: 'overlay_alerts', data: this.getOverlayAlertsState() });
    }
    return removed;
  }

  deleteOverlayMediaAsset(id: string): boolean {
    const removed = this.overlayMediaStore.delete(id);
    if (!removed) return false;
    this.mediaAlertStore.deleteByAsset(id);
    // Clean dangling media_id references in active layers & scenes.
    const layers = this.settings.overlays.layers ?? [];
    const nextLayers = layers.filter((layer) => !(layer.kind === 'media' && layer.media_id === id));
    if (nextLayers.length !== layers.length) {
      const { previous, next } = this.deps.settingsService.update({
        overlays: { ...this.settings.overlays, layers: nextLayers },
      });
      void this.applySettings(next, previous);
    }
    this.invalidateOverlayMedia(id);
    this.deps.bus.emit({ type: 'overlay_alerts', data: this.getOverlayAlertsState() });
    return true;
  }

  async triggerOverlayAlert(id: string) {
    return this.overlayLayers.triggerAlert(id);
  }

  async triggerOverlayMedia(id: string) {
    // Support triggering either by alert ID or by legacy asset ID (first matching alert).
    const direct = this.mediaAlertStore.get(id);
    if (direct) return this.overlayLayers.triggerAlert(direct.id);
    const byAsset = this.mediaAlertStore.list().find((item) => item.asset_id === id);
    if (byAsset) return this.overlayLayers.triggerAlert(byAsset.id);
    return null;
  }

  stopOverlayMediaTriggers(): void {
    this.overlayLayers.stopMediaTriggers();
  }

  invalidateOverlayMedia(id?: string): void {
    this.overlayLayers.invalidateMedia(id);
    this.deps.bus.emit({ type: 'overlay_media', data: this.getOverlayMediaState() });
  }

  private upgradeLegacyOverlayMedia(): void {
    const upgrades = this.overlayMediaStore.consumeLegacyUpgrades();
    if (upgrades.length === 0) return;
    const existingAssetsWithAlert = new Set(this.mediaAlertStore.list().map((a) => a.asset_id));
    const [resW] = this.settings.video.resolution.split('x').map(Number) as [number, number];
    const widthPx = resW || 1920;
    const newLayers = [...(this.settings.overlays.layers ?? [])];
    let layersChanged = false;

    for (const item of upgrades) {
      if (item.mode === 'alert') {
        if (!existingAssetsWithAlert.has(item.id)) {
          this.mediaAlertStore.create({
            name: item.name,
            asset_id: item.id,
            position_x: item.position_x,
            position_y: item.position_y,
            width_pct: Math.max(4, Math.min(100, Math.round((item.render_width / widthPx) * 100))),
            opacity: item.opacity,
            duration_ms: Math.max(250, item.duration_ms || 4000),
            loop_count: item.loop_count,
            fade_ms: item.fade_ms,
            soundboard_pad_id: item.soundboard_pad_id,
          });
        }
      } else if (item.visible) {
        const asset = this.overlayMediaStore.get(item.id);
        const alreadyInLayer = newLayers.some((l) => l.kind === 'media' && l.media_id === item.id);
        if (asset && !alreadyInLayer && newLayers.length < 40) {
          const widthPct = Math.max(4, Math.min(100, Math.round((item.render_width / widthPx) * 100)));
          const heightPct = Math.max(4, Math.min(100, Math.round(widthPct * (asset.height / Math.max(1, asset.width)))));
          const x = Math.max(0, Math.min(100 - widthPct, Math.round((item.position_x - widthPct / 2) * 10) / 10));
          const y = Math.max(0, Math.min(100 - heightPct, Math.round((item.position_y - heightPct / 2) * 10) / 10));
          newLayers.push(
            OverlayLayerSchema.parse({
              id: `media-${item.id}`,
              name: item.name,
              kind: 'media',
              enabled: true,
              locked: false,
              visible_when: 'always',
              z_index: 30,
              x,
              y,
              width: widthPct,
              height: heightPct,
              opacity: item.opacity,
              media_id: item.id,
              media_fit: 'contain',
              style: {
                bg_color: 'rgba(0,0,0,0)',
                bg_gradient_end: '',
                border_width: 0,
                padding: 0,
              },
            }),
          );
          layersChanged = true;
        }
      }
    }
    if (layersChanged) {
      const { next } = this.deps.settingsService.update({
        overlays: { ...this.settings.overlays, layers: newLayers },
      });
      this.settings = next;
    }
  }

  triggerGiftAlert(event: GiftAlertEvent): void {
    this.overlayLayers.triggerGiftAlert(event);
  }

  triggerChatbotToast(toast: import('../chatbot/types.js').ChatbotToastInput): void {
    this.overlayLayers.triggerChatbotToast(toast);
  }

  triggerSilvesterBurst(burst: import('../overlays/silvester-renderer.js').SilvesterBurstEvent): void {
    this.overlayLayers.triggerSilvesterBurst(burst);
  }

  setSilvesterBarometer(
    barometer: import('../overlays/layer-templates.js').LayerSilvesterBarometer | null,
  ): void {
    this.overlayLayers.setSilvesterBarometer(barometer);
  }

  setLongBets(entries: readonly LongBet[]): void {
    this.overlayLayers.setLongBets(entries);
  }
  setChatbotLeaderboard(entries: readonly import('../chatbot/types.js').ChatbotLeaderboardEntry[]): void {
    this.overlayLayers.setChatbotLeaderboard(entries);
  }

  triggerTestGiftAlert(input?: {
    streamer?: string;
    user?: string;
    gift?: string;
    count?: number;
    coins?: number;
  }): GiftAlertEvent {
    return this.overlayLayers.triggerTestGiftAlert(input);
  }

  notifyStreamersChanged(): void {
    this.emitStreamers();
    void this.autoSwitch.evaluate();
  }

  titleFor(id: string): { streamer_id: string; template: string; title: string } {
    const streamer = this.deps.store.get(id);
    if (!streamer) throw new NotFoundError(`Streamer "${id}" wurde nicht gefunden`);
    const template = this.settings.streaming.title_template;
    const resolved = this.activeStreamer?.id === id ? this.activeTitle : '';
    return {
      streamer_id: id,
      template,
      title: formatStreamTitle(template, streamer, resolved),
    };
  }

  isStreamerOnline(id: string): boolean {
    const streamer = this.deps.store.get(id);
    if (!streamer) return false;
    return this.online?.isOnline(streamer) === true;
  }

  streamersView(): StreamerView[] {
    return buildStreamersView(
      this.deps.store.list(),
      this.activeStreamer?.id ?? null,
      this.state === 'live' || this.state === 'starting' || this.state === 'reconnecting',
      this.online,
      this.deps.store,
      this.startingStreamerId,
      this.deps.tiktokAccounts,
      this.runtimeStore.getAllTotals(7),
    );
  }

  playlistsView(): PlaylistView[] {
    return buildPlaylistsView(
      this.deps.store.playlists(),
      this.playlistController.current,
      (channel) => this.playlistController.resolveChannel(channel),
    );
  }

  emitAll(force = false): void {
    this.emitStatus(force);
    this.emitStreamers(force);
    this.emitQueue(force);
  }

  emitStatus(force = false): void {
    if (!force && !this.deps.bus.hasObservers()) return;
    const status = this.buildStatus();
    this.deps.bus.emit({ type: 'status', data: status });
    this.emitPlayback(force, status);
  }

  /** Emits the playback view only when it actually changed. */
  emitPlayback(force = false, status?: StatusSnapshot): void {
    if (!force && !this.deps.bus.hasObservers()) return;
    try {
      const state = this.playbackService.build(status);
      const signature = JSON.stringify({ ...state, updated_at: '' });
      if (signature === this.lastPlaybackSignature) return;
      this.lastPlaybackSignature = signature;
      this.deps.bus.emit({ type: 'playback', data: state });
    } catch (error) {
      this.deps.logger.warn(
        { err: toErrorMessage(error) },
        'Playback-Ansicht konnte nicht erzeugt werden',
      );
    }
  }

  emitQueue(force = false): void {
    // `{queue}` in the earnings overlay follows queue edits immediately (#95).
    this.earnings?.refreshQueueOverlay?.();
    // The chat overlay queue strip follows edits without restarting the sink (#97).
    this.overlayRuntime?.updateQueue?.();
    if (!force && !this.deps.bus.hasObservers()) return;
    try {
      this.deps.bus.emit({ type: 'queue', data: this.buildQueueSnapshot() });
      this.emitPlayback(force);
    } catch (error) {
      this.deps.logger.warn(
        { err: toErrorMessage(error) },
        'Queue-Ansicht konnte nicht erzeugt werden',
      );
    }
  }

  emitStreamers(force = false): void {
    if (!force && !this.deps.bus.hasObservers()) return;
    try {
      const view = this.streamersView();
      const signature = JSON.stringify(view);
      if (!force && signature === this.lastStreamersSignature) return;
      this.lastStreamersSignature = signature;
      this.deps.bus.emit({ type: 'streamers', data: view });
    } catch (error) {
      this.deps.logger.warn(
        { err: toErrorMessage(error) },
        'Streamer-Ansicht konnte nicht erzeugt werden',
      );
    }
  }

  recordingFilename(): string | null {
    return this.outputFanout?.recordingFilename() ?? null;
  }

  addRecordingMarker(input: { label?: string; source?: MarkerSource }): RecordingMarker | null {
    return this.outputFanout?.addRecordingMarker(input) ?? null;
  }

  async createRecordingClip(options: ClipOptions): Promise<ClipResult> {
    return this.outputFanout.createRecordingClip(options);
  }

  activeSceneName(): string | null {
    const activeSceneId = this.scenes?.activeId() ?? null;
    return activeSceneId ? (this.scenes.get(activeSceneId)?.name ?? null) : null;
  }

  buildStatus(): StatusSnapshot {
    this.syncOverlayContext();
    const activeSceneId = this.scenes?.activeId() ?? null;
    const activeScene = activeSceneId ? (this.scenes.get(activeSceneId) ?? null) : null;
    const fanout = this.outputFanout?.status() ?? {};
    return buildStatusSnapshot({
      state: this.state,
      settings: this.settings,
      activeStreamer: this.activeStreamer,
      activePlaylist: this.playlistController.current,
      activeScene: activeScene ? { id: activeScene.id, name: activeScene.name } : null,
      manualScreen: this.pauseController.manualScreen,
      startedAt: this.startedAt,
      resolving: this.sourceSession.resolving,
      reconnects: this.sourceSession.reconnects,
      lastError: this.lastError,
      reconnecting: this.state === 'reconnecting' || this.sourceSession.reconnecting,
      monitorOnline: this.activeStreamer
        ? (this.online?.isOnline(this.activeStreamer) ?? null)
        : null,
      source: this.sourceSession?.stats(),
      relay: this.relay?.stats(),
      delay: this.buffer?.stats(),
      sink: this.sinkController?.stats(),
      watchdog: this.watchdog?.stats(),
      autoRefresh: this.autoRefresh?.stats(),
      chat: this.chatStatus(),
      media: this.media.status(),
      replayChat: this.chatReplay.status(),
      multiview: (() => {
        if (!this.multiview) return undefined;
        const primaryStatus: 'empty' | 'connecting' | 'live' | 'reconnecting' = !this.activeStreamer
          ? 'empty'
          : this.state === 'reconnecting' || this.sourceSession.reconnecting
            ? 'reconnecting'
            : this.state === 'live'
              ? 'live'
              : 'connecting';
        this.multiview.setPrimarySlotState(
          this.activeStreamer?.id ?? null,
          this.activeStreamer?.name ?? '',
          primaryStatus,
          this.sourceSession.bitrateKbps,
          false,
        );
        return this.multiview.getState();
      })(),
      secondarySink: fanout.secondarySink,
      recording: fanout.recording,
      disconnectProtection: this.pauseController.disconnectProtection,
      countdown: this.shutdownCountdown.snapshot(),
      autolive: (() => {
        const configuredMode = resolvePreferredAutoMode(this.settings.online);
        const effectiveMode = resolveAutoLiveMode(this.settings);
        const active = effectiveMode !== 'off';
        const partial = !active && Boolean(this.settings.online.enabled && configuredMode !== 'off');
        const lastDecision = this.autoSwitch.lastDecision;
        return {
          configured_mode: configuredMode,
          effective_mode: effectiveMode,
          active,
          partial,
          session_origin: this.autoSwitch.sessionOrigin,
          disconnect_grace_remaining_seconds:
            this.pauseController.autoLiveDisconnectRemainingSeconds ?? null,
          monitor_usable: this.online?.isUsable ?? false,
          monitor_provider: this.settings.online.provider,
          monitor_last_poll_at: this.online?.lastPoll ? this.online.lastPoll.toISOString() : null,
          last_decision: lastDecision ? `${lastDecision.action}:${lastDecision.reason}` : null,
          last_decision_at: this.autoSwitch.lastDecisionAt,
        };
      })(),
      rtmpIngest: this.rtmpIngest?.stats()
        ? {
            enabled: this.settings.rtmp_ingest.enabled,
            running: this.rtmpIngest.isRunning,
            port: this.settings.rtmp_ingest.port,
            active_client: this.rtmpIngest.hasActiveStream,
            client_ip: null,
            connected_at: null,
            ingest_url: `rtmp://<host>:${this.settings.rtmp_ingest.port}/live`,
            stream_key_set: Boolean(this.settings.rtmp_ingest.stream_key.trim()),
          }
        : undefined,
    });
  }

  attachSoundboard(stream: NodeJS.WritableStream | null): void {
    if (stream && this.settings.soundboard.enabled) {
      this.soundboardEngine.attach(stream);
    } else {
      this.soundboardEngine.detach();
    }
  }

  detachSoundboard(): void {
    this.soundboardEngine.detach();
  }

  get soundboard(): { store: SoundboardStore; engine: SoundboardEngine } {
    return { store: this.soundboardStore, engine: this.soundboardEngine };
  }

  getSoundboardState(): SoundboardState {
    return this.soundboardEngine.getState();
  }
}
