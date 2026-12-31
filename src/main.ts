import { pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { loadConfig } from './core/config/loader.js';
import { resolveStreamKey } from './core/config/schema.js';
import { EventBus } from './core/events.js';
import { StreamerStore } from './core/store/streamer-store.js';
import { SettingsService } from './core/store/settings-service.js';
import { Supervisor } from './core/supervisor/supervisor.js';
import { buildServer } from './api/server.js';
import { AuthSessionStore } from './api/session-store.js';
import { TotpStore } from './api/totp-store.js';
import { AuditLogStore } from './core/audit-log.js';
import { SceneStore } from './core/overlays/scene-store.js';
import { inspectPauseAsset, safePauseAssetName } from './core/overlays/pause-assets.js';
import { ProgramPlanStore } from './core/program/store.js';
import { ProgramEngine } from './core/program/engine.js';
import { ProgramController } from './core/program/controller.js';
import { AutomationEngine } from './core/automations/automation-engine.js';
import { WebhookDispatcher } from './core/notifications/webhooks.js';
import { TikTokAccountStore } from './core/account/tiktok-account-store.js';
import { DiscoveryService } from './core/source/discovery/discovery-service.js';
import { ApiKeyStore } from './api/api-key-store.js';
import { TelegramAuthStore } from './core/telegram/auth-store.js';
import { TelegramBot } from './core/telegram/bot.js';
import { TelegramNotifyStore } from './core/telegram/notify-store.js';
import { existsSync, unlinkSync, writeFileSync } from 'node:fs';
import {
  listMediaFiles,
  mediaDirectory,
  mediaFilePath,
  safeMediaNameFromOriginal,
} from './core/media/media-files.js';
import { listRecordingsAsync, remuxRecordingClip } from './core/recording/recording-controller.js';
import { collectDiagnostics } from './core/diagnostics.js';
import { createBackupArchive } from './core/system/backup-service.js';
import { ensureDir } from './utils/fs.js';
import { ValidationError } from './utils/errors.js';
import { YouTubeAuthStore } from './core/youtube/auth-store.js';
import { YouTubeAuthService } from './core/youtube/service.js';
import { RegieChat } from './core/regie-chat.js';
import { ChatBotService } from './core/chatbot/service.js';
import { resolveRelayIngestKey } from './core/youtube/ingest.js';
import { YouTubeBroadcastStore } from './core/youtube/broadcast-store.js';
import { createLogger, type LogEntry, secretRedactor } from './utils/logger.js';
import { toErrorMessage } from './utils/errors.js';
import {
  configureVideoEncoder,
  probeVideoEncoders,
  setAvailableVideoEncoders,
} from './core/media/encoders.js';
import { VERSION } from './version.js';

async function main(): Promise<void> {
  let config;
  try {
    config = loadConfig();
  } catch (error) {
    console.error(`Konfiguration ungültig: ${toErrorMessage(error)}`);
    process.exitCode = 1;
    return;
  }

  const bus = new EventBus();
  const { logger, ring, flush } = createLogger({
    level: config.server.logLevel,
    logFile: config.paths.logFile,
    maxFileMb: config.settings.logging.log_file_mb,
    maxFiles: config.settings.logging.log_files,
    onEntry: (entry: LogEntry) => bus.emit({ type: 'log', data: entry }),
  });

  // Probe once at startup: listing is cheap, but the short test encode with the
  // real argument set catches missing drivers/options before the first stream.
  setAvailableVideoEncoders(
    await probeVideoEncoders({
      ffmpegBin: config.media.ffmpegBin,
      preferred: config.settings.video.encoder,
      logger,
    }),
  );
  configureVideoEncoder(config.settings.video.encoder, logger);

  const redactor = secretRedactor();
  redactor.add(config.server.password);
  redactor.add(config.server.apiToken);
  redactor.add(config.telegram.botToken);
  redactor.add(config.youtube.clientSecret);
  redactor.add(config.media.tiktokSessionId);
  redactor.add(config.settings.online.api_key);
  redactor.add(config.settings.chat.api_key);
  redactor.add(config.settings.streaming.global_youtube_key);
  redactor.add(config.settings.webhooks.url);
  redactor.add(config.settings.webhooks.secret);

  const store = new StreamerStore(
    config.paths.streamersFile,
    { streamers: config.streamers, playlists: config.playlists },
    logger,
  );
  for (const streamer of store.list()) {
    redactor.add(resolveStreamKey(streamer).key);
  }
  for (const playlist of store.playlists()) {
    redactor.add(resolveStreamKey(playlist).key);
  }

  const settingsService = new SettingsService(config.paths.settingsFile, config.settings, logger);
  const scenes = new SceneStore(join(config.paths.dataDir, 'scenes.json'));
  const webhooks = new WebhookDispatcher({
    getSettings: () => settingsService.get().webhooks,
    logger,
    version: VERSION,
  });
  const authSessions = new AuthSessionStore(join(config.paths.dataDir, 'sessions.json'));
  const totp = new TotpStore(join(config.paths.dataDir, 'totp.json'), {
    onSecret: (secret) => redactor.add(secret),
  });
  const audit = new AuditLogStore(join(config.paths.dataDir, 'audit.jsonl'), {
    redact: redactor.apply,
  });
  const telegramAuth = new TelegramAuthStore();
  const supervisorRef: { current?: Supervisor } = {};
  let chatbotRef: ChatBotService | undefined;
  const youtubeAuth = new YouTubeAuthService({
    config: config.youtube,
    store: new YouTubeAuthStore(join(config.paths.dataDir, 'youtube-auth.json'), logger),
    broadcasts: new YouTubeBroadcastStore(
      join(config.paths.dataDir, 'youtube-broadcasts.json'),
      logger,
    ),
    logger,
    automation: () => settingsService.get().youtube,
    isAssistMode: () => supervisorRef.current?.isAssistModeActive() ?? false,
    autoLiveContext: () =>
      supervisorRef.current?.getAutoLiveRuntimeContext() ?? {
        autoLiveMode: 'off',
        assistActive: false,
        assistStreamerId: null,
        assistFallbackActive: false,
        pendingStartDelays: [],
      },
    onActiveBroadcastChanged: () => {
      void chatbotRef?.applySettings().catch((err) => {
        logger.warn({ err: toErrorMessage(err) }, 'Chatbot konnte den YouTube-Broadcast nicht übernehmen');
      });
    },
    onAutomationEvent: (event, state) => {
      bus.emit({ type: 'youtube_automation', data: { event, state } });
    },
    onReconnectRequired: () => {
      webhooks.notify(
        'youtube_auth_required',
        'YouTube-Verbindung abgelaufen',
        'Das Google-Refresh-Token wurde widerrufen oder ist abgelaufen. Bitte im Dashboard neu verbinden.',
      );
    },
  });
  if (config.youtube.clientId) {
    logger.info(
      { connected: youtubeAuth.status().connected },
      'YouTube-Verwaltung konfiguriert',
    );
  }
  const tiktokAccounts = new TikTokAccountStore({
    filePath: join(config.paths.dataDir, 'tiktok-accounts.json'),
    cookiesFile: config.paths.cookiesFile,
    cookiesDir: join(config.paths.dataDir, 'cookies'),
    logger: logger.child({ module: 'tiktok-accounts' }),
    initialSessionId: config.media.tiktokSessionId,
    initialTargetIdc: config.media.tiktokTargetIdc,
  });

  const regieChat = new RegieChat(bus);
  const supervisor = new Supervisor({
    regieChat,
    onBotMatch: (snapshot) => chatbotRef?.restream.match(snapshot),
    onBotGift: (gift) => {
      chatbotRef?.restream.gift(gift);
      chatbotRef?.silvester.onGift(gift);
    },
    config,
    settingsService,
    store,
    logger,
    bus,
    redact: redactor.apply,
    registerSecret: (secret) => redactor.add(secret),
    scenes,
    webhooks,
    tiktokAccounts,
    youtube: {
      streamStarted: (key, context) => youtubeAuth.onStreamStarted(key, context),
      streamContextChanged: (key, context) => youtubeAuth.onStreamerChanged(key, context),
      streamStopped: (key, options) => youtubeAuth.onStreamStopped(key, options),
    },
  });
  supervisorRef.current = supervisor;
  const auditTelegram = async <T>(
    action: string,
    target: string | null,
    fn: () => Promise<T> | T,
  ): Promise<T> => {
    try {
      const value = await fn();
      audit.record({ actor: 'telegram:bot', source: 'telegram', action, target, result: 'ok' });
      return value;
    } catch (error) {
      audit.record({
        actor: 'telegram:bot',
        source: 'telegram',
        action,
        target,
        result: 'error',
        detail: toErrorMessage(error),
      });
      throw error;
    }
  };

  let discoveryRef: DiscoveryService | null = null;
  let automationsRef: AutomationEngine | null = null;

  const telegramBot = config.server.telegramAuth
    ? new TelegramBot({
        token: config.telegram.botToken,
        allowedUserIds: config.telegram.allowedUserIds,
        dashboardUrl: config.server.publicUrl || undefined,
        auth: telegramAuth,
        logger,
        bus,
        stateFile: join(config.paths.dataDir, 'telegram-state.json'),
        ...(config.telegram.webhookUrl && config.telegram.webhookSecret
          ? {
              webhook: {
                url: config.telegram.webhookUrl,
                secretToken: config.telegram.webhookSecret,
              },
            }
          : {}),
        control: {
          status: () => supervisor.buildStatus(),
          streamers: () => supervisor.streamersView(),
          playlists: () => supervisor.playlistsView(),
          start: (streamerId) => auditTelegram('stream.start', streamerId, () => supervisor.start(streamerId)),
          stop: () => auditTelegram('stream.stop', null, () => supervisor.stop()),
          playlistNext: () => auditTelegram('playlist.next', null, () => supervisor.playlistNext()),
          playlistPrevious: () => auditTelegram('playlist.previous', null, () => supervisor.playlistPrevious()),
          pause: () => auditTelegram('screen.start', 'pause', () => supervisor.pause()),
          resume: () => auditTelegram('screen.stop', null, () => supervisor.hideScreen()),
          logs: (limit) => ring.list({ limit }),
          queryLogs: (filter) => ring.list(filter),
          streamerCreate: (input) => {
            const streamer = store.create(input);
            supervisor.notifyStreamersChanged();
            return streamer;
          },
          streamerUpdate: (id, patch) => {
            const streamer = store.update(id, patch);
            supervisor.notifyStreamersChanged();
            return streamer;
          },
          streamerDelete: async (id) => {
            if (supervisor.buildStatus().active_streamer_id === id) {
              await supervisor.stop();
            }
            store.remove(id);
            supervisor.notifyStreamersChanged();
          },
          playlistCreate: (input) => {
            const playlist = store.createPlaylist(input);
            supervisor.notifyStreamersChanged();
            return playlist;
          },
          playlistUpdate: (id, patch) => {
            const playlist = store.updatePlaylist(id, patch);
            supervisor.notifyStreamersChanged();
            return playlist;
          },
          playlistDelete: async (id) => {
            if (supervisor.buildStatus().active_playlist?.id === id) {
              await supervisor.stop();
            }
            store.removePlaylist(id);
            supervisor.notifyStreamersChanged();
          },
          playlistPlay: (id) => auditTelegram('playlist.play', id, () => supervisor.playPlaylist(id)),
          settingsUpdate: async (patch) =>
            auditTelegram('settings.update', 'settings', async () => {
              const { previous, next } = settingsService.update(patch);
              await supervisor.applySettings(next, previous);
              return next;
            }),
          mediaDelete: async (filename) => {
            const path = mediaFilePath(config.paths.dataDir, filename);
            if (!path) throw new ValidationError('Ungültiger Dateiname');
            if (existsSync(path)) unlinkSync(path);
          },
          youtubeCreate: async (input) => {
            const key = input.streamer_id
              ? resolveStreamKey(store.require(input.streamer_id)).key
              : resolveRelayIngestKey(store, supervisor.buildStatus().active_streamer_id);
            if (input.streamer_id && !key) {
              throw new ValidationError('Für diesen Streamer ist kein YouTube-Key hinterlegt');
            }
            return youtubeAuth.createBroadcast(
              {
                title: input.title,
                scheduled_start: input.scheduled_start,
                privacy: input.privacy,
              },
              key,
            );
          },
          youtubeAssign: async (id, streamerId) => {
            const key = resolveStreamKey(store.require(streamerId)).key;
            if (!key) {
              throw new ValidationError('Für diesen Streamer ist kein YouTube-Key hinterlegt');
            }
            return youtubeAuth.assignBroadcast(id, key);
          },
          settings: () => {
            const current = settingsService.get();
            return {
              delay_seconds: current.delay_buffer.enabled ? current.delay_buffer.size : 0,
              pause_enabled: current.pause.enabled,
              pause_max_minutes: current.pause.max_minutes,
              pause_grace_seconds: current.pause.grace_seconds,
              startup_enabled: current.startup.enabled,
              startup_seconds: current.startup.duration_seconds,
              auto_reconnect: current.watchdog.auto_reconnect,
              auto_refresh_minutes: current.auto_refresh.interval,
              earnings_period: current.earnings.period,
              earnings_view: current.earnings.view,
              youtube_auto_transition: current.youtube.auto_transition,
              overlay_chat: Boolean(
                current.overlays.layers?.some((l) => l.kind === 'chat' && l.enabled) ||
                  current.overlays.chat.enabled,
              ),
              overlay_clock: Boolean(
                current.overlays.layers?.some(
                  (l) => l.enabled && l.kind === 'text' && l.text.includes('{{time'),
                ),
              ),
              overlay_text: Boolean(
                current.overlays.layers?.some(
                  (l) => l.enabled && (l.kind === 'text' || l.kind === 'card' || l.kind === 'ticker') && !l.text.includes('{{time'),
                ),
              ),
            };
          },
          sessions: () =>
            authSessions.list().map((session) => ({
              id: session.id,
              user: session.user,
              provider: session.provider === 'telegram' ? 'Telegram' : 'Passwort',
              last_seen_at: new Date(session.lastSeenAt).toISOString(),
            })),
          revokeSession: (id) => authSessions.revoke(id),
          revokeAllSessions: () => authSessions.revokeAll(),
          media: () =>
            listMediaFiles(config.paths.dataDir).map((file) => ({
              filename: file.filename,
              size: file.size,
            })),
          earnings: () => {
            const snapshot = supervisor.earningsStatus();
            if (!snapshot) return null;
            return {
              period_label: snapshot.period_label,
              currency: snapshot.currency,
              net: snapshot.net,
              coins: snapshot.coins,
              viewers: snapshot.viewers,
              gifts: snapshot.gifts,
              updated_at: snapshot.last_seen_at,
            };
          },
          youtubeStatus: () => {
            const status = youtubeAuth.status();
            return {
              connected: status.connected,
              channel_title: status.account.channel_title,
            };
          },
          youtubeBroadcasts: async () =>
            (await youtubeAuth.broadcasts()).items.map((item) => ({
              id: item.id,
              title: item.title,
              status: item.status,
              privacy: item.privacy,
              scheduled_start: item.scheduled_start,
            })),
          youtubeTransition: (id, status) =>
            youtubeAuth.transitionBroadcastById(id, status),
          youtubePublish: (id) => youtubeAuth.publishBroadcast(id),
          youtubeUpdateTitle: (id, title) =>
            auditTelegram('youtube.title', id, () => youtubeAuth.updateBroadcastById(id, { title })),
          titleTemplate: () => settingsService.get().streaming.title_template,
          showScreen: (type) => auditTelegram('screen.start', type, () => supervisor.showScreen(type)),
          hideScreen: () => auditTelegram('screen.stop', null, () => supervisor.hideScreen()),
          toggleOverlay: async (key) => {
            const current = settingsService.get();
            const overlays = structuredClone(current.overlays);
            overlays.layers ??= [];
            const existing =
              key === 'chat'
                ? overlays.layers.find((l) => l.kind === 'chat')
                : key === 'clock'
                  ? overlays.layers.find((l) => l.kind === 'text' && l.text.includes('{{time'))
                  : overlays.layers.find((l) => (l.kind === 'text' || l.kind === 'card') && !l.text.includes('{{time'));
            if (existing) {
              existing.enabled = !existing.enabled;
            } else if (key === 'chat') {
              overlays.chat.enabled = !overlays.chat.enabled;
            }
            const { previous, next } = settingsService.update({ overlays });
            await supervisor.applySettings(next, previous);
          },
          setEarningsPeriod: async (period) => {
            const { previous, next } = settingsService.update({ earnings: { period } });
            await supervisor.applySettings(next, previous);
          },
          scenes: () => {
            const activeId = scenes.activeId();
            return scenes.list().map((scene) => ({
              id: scene.id,
              name: scene.name,
              active: scene.id === activeId,
            }));
          },
          activateScene: (id) => auditTelegram('scene.activate', id, () => supervisor.activateScene(id)),
          soundboardPlay: (query, target) =>
            auditTelegram('soundboard.play', query, async () => {
              const entry = supervisor.soundboard.store.findByNameOrId(query);
              if (!entry) throw new Error(`Sound „${query}“ nicht gefunden`);
              return supervisor.soundboard.engine.play(entry.id, { target });
            }),
          soundboardStop: (scope = 'all') =>
            auditTelegram('soundboard.stop', scope, async () => {
              supervisor.soundboard.engine.stop(scope);
              return { ok: true };
            }),
          addMarker: (label) => supervisor.addRecordingMarker({ label, source: 'telegram' }),
          previewFrame: async () => supervisor.overlayPreviewPng(false),
          queue: () => supervisor.buildQueueSnapshot(),
          queuePlay: (index?: number) => auditTelegram('queue.play', String(index ?? 0), () => supervisor.queuePlay(index ?? 0)),
          queueNext: () => auditTelegram('queue.next', null, () => supervisor.queueNext()),
          queueStop: () => auditTelegram('queue.stop', null, () => supervisor.queueStop()),
          queueRemove: (id: string) => auditTelegram('queue.remove', id, () => supervisor.queueRemove(id)),
          queueSeek: (seconds: number) => auditTelegram('queue.seek', String(seconds), () => supervisor.seekActiveVideo(seconds)),
          queuePlayNow: (channel: string) => auditTelegram('queue.now', channel, () => supervisor.queuePlayNow(channel)),
          queuePrevious: () => auditTelegram('queue.previous', null, () => supervisor.queuePrevious()),
          playbackHold: () =>
            auditTelegram('playback.hold', null, () =>
              supervisor.buildPlaybackState().held
                ? supervisor.resumePlayback()
                : supervisor.holdPlayback(),
            ),
          studioPreviewFrame: () =>
            supervisor.studioPreviewPng(settingsService.get().overlays, true),
          restartSink: () =>
            auditTelegram('sink.restart', null, () => supervisor.restartSink()),
          queueAdd: (channel: string) =>
            auditTelegram('queue.add', channel, () => supervisor.queueAdd(channel)),
          queueClear: () =>
            auditTelegram('queue.clear', null, () => supervisor.queueClear()),
          soundboardState: () => {
            const sb = supervisor.getSoundboardState();
            return {
              enabled: sb.enabled,
              sounds: sb.sounds.map((s) => ({ id: s.id, name: s.name, kind: s.kind })),
              playingMusicId: sb.music?.id ?? null,
              musicPaused: sb.music?.paused ?? false,
              gains: {
                masterDb: sb.master_gain_db,
                sfxDb: sb.sfx_gain_db,
                musicDb: sb.music_gain_db,
              },
            };
          },
          soundboardNextMusic: () =>
            auditTelegram('soundboard.next', null, () => supervisor.soundboard.engine.nextMusic()),
          soundboardTogglePause: async () =>
            auditTelegram('soundboard.pause', null, () => supervisor.soundboard.engine.toggleMusicPause()),
          discoveryTrending: async () => {
            if (!discoveryRef) return [];
            const res = await discoveryRef.trending({ limit: 8 });
            return res.hits.map((item) => ({
              handle: item.handle,
              title: item.title || undefined,
              viewers: item.viewers,
              online: item.live,
            }));
          },
          discoverySearch: async (query: string) => {
            if (!discoveryRef) return [];
            const res = await discoveryRef.search(query, { limit: 8 });
            return res.hits.map((item) => ({
              handle: item.handle,
              title: item.title || undefined,
              viewers: item.viewers,
              online: item.live,
            }));
          },
          discoverySwitch: (handle: string) =>
            auditTelegram('discovery.switch', handle, async () => {
              if (!discoveryRef) throw new Error('Discovery nicht verfügbar');
              return discoveryRef.switchToStreamer(handle);
            }),
          discoveryQueue: (handle: string) =>
            auditTelegram('discovery.queue', handle, async () => {
              if (!discoveryRef) throw new Error('Discovery nicht verfügbar');
              return discoveryRef.queueNow(handle, 'end');
            }),
          recordings: async () => {
            const active = supervisor.recordingFilename?.() ?? null;
            return listRecordingsAsync(config.paths.dataDir, active);
          },
          createClip: (filename: string, startSeconds: number, endSeconds: number, toMedia = true) =>
            auditTelegram('recording.clip', filename, () =>
              remuxRecordingClip({
                ffmpegBin: config.media.ffmpegBin,
                dataDir: config.paths.dataDir,
                sourceFilename: filename,
                startSeconds,
                endSeconds,
                toMedia,
                logger,
              }),
            ),
          saveUploadedMedia: async (filename: string, buffer: Buffer) =>
            auditTelegram('media.upload', filename, async () => {
              const safe = safeMediaNameFromOriginal(filename) ?? `telegram-${Date.now()}.mp4`;
              const dir = mediaDirectory(config.paths.dataDir);
              ensureDir(dir);
              const targetPath = join(dir, safe);
              writeFileSync(targetPath, buffer, { mode: 0o600 });
              return { filename: safe, size: buffer.byteLength };
            }),
          saveUploadedPauseAsset: async (filename: string, buffer: Buffer) =>
            auditTelegram('pause.asset.upload', filename, async () => {
              const info = inspectPauseAsset(buffer, filename);
              const safe = safePauseAssetName(info.extension);
              const dir = join(config.paths.dataDir, 'pause');
              ensureDir(dir);
              writeFileSync(join(dir, safe), buffer, { mode: 0o600 });
              return { filename: safe, kind: info.kind };
            }),
          schedules: () => [],
          toggleSchedule: () => {
            throw new Error('Zeitpläne wurden in den TV-Programm-Planer integriert');
          },
          runSchedule: () => {
            throw new Error('Zeitpläne wurden in den TV-Programm-Planer integriert');
          },
          automations: () =>
            automationsRef
              ? automationsRef.listWorkflows().map((w) => ({
                  id: w.id,
                  name: w.name,
                  enabled: w.enabled,
                }))
              : [],
          toggleAutomation: (id: string) =>
            auditTelegram('automation.toggle', id, async () => {
              if (!automationsRef) throw new Error('Automationen nicht verfügbar');
              const wf = automationsRef.getWorkflow(id);
              return automationsRef.updateWorkflow(id, { ...wf, enabled: !wf.enabled });
            }),
          runAutomation: (id: string) =>
            auditTelegram('automation.run', id, async () => {
              if (!automationsRef) throw new Error('Automationen nicht verfügbar');
              return automationsRef.executeWorkflow(id);
            }),
          diagnostics: async () =>
            collectDiagnostics({
              config,
              version: VERSION,
              ring,
              forceProbe: false,
            }) as unknown as Promise<Record<string, unknown>>,
          createBackup: () =>
            auditTelegram('system.backup', null, () =>
              createBackupArchive({
                rootDir: config.paths.root,
                dataDir: config.paths.dataDir,
                configDir: dirname(config.paths.settingsFile),
                logger,
              }),
            ),
          exportLogsText: (filter) => {
            const page = ring.query(
              {
                limit: filter?.limit ?? 500,
                level: filter?.level,
                q: filter?.q,
              },
              config.paths.logFile,
            );
            const filename = `relay-logs-${new Date().toISOString().slice(0, 10)}.log`;
            const content = page.lines
              .map((entry) => `${entry.time} [${entry.level.toUpperCase()}] ${entry.msg}`)
              .join('\n');
            return { filename, content };
          },
        },
        notify: {
          chatId: config.telegram.notifyChatId,
          threadId: config.telegram.notifyThreadId,
          store: new TelegramNotifyStore(
            join(config.paths.dataDir, 'telegram-notify.json'),
            {
              enabled: config.telegram.notifications,
              live: true,
              reconnect: true,
              error: true,
            },
            logger,
          ),
        },
      })
    : null;

  try {
    await supervisor.init();
  } catch (error) {
    logger.fatal({ err: toErrorMessage(error) }, 'Supervisor konnte nicht starten');
    await flush();
    process.exitCode = 1;
    return;
  }

  const discovery = new DiscoveryService({
    store,
    settingsService,
    supervisor,
    bus,
    logger: logger.child({ module: 'discovery' }),
    userAgent: config.media.sourceUserAgent,
    cookiesFile: config.paths.cookiesFile,
    accountStore: tiktokAccounts,
  });
  discoveryRef = discovery;

  const apiKeys = new ApiKeyStore(join(config.paths.dataDir, 'api-keys.json'), logger);

  const programStore = new ProgramPlanStore(join(config.paths.dataDir, 'program-plan.json'));
  const programEngine = new ProgramEngine({
    store: programStore,
    isStreamerOnline: (id) => supervisor.isStreamerOnline(id),
  });
  const programController = new ProgramController({
    store: programStore,
    engine: programEngine,
    logger: logger.child({ module: 'program' }),
    control: {
      getStatus: () => supervisor.buildStatus(),
      isHold: () => supervisor.buildPlaybackState().held,
      startStreamer: (id) => supervisor.start(id),
      playPlaylist: (id) => supervisor.playPlaylist(id),
      playQueue: () => supervisor.queuePlay(0),
      playFile: (file) => supervisor.playMediaFile(file),
      showScreen: (type) => supervisor.showScreen(type),
      activateScene: (sceneId) => supervisor.activateScene(sceneId),
    },
  });

  const automations = new AutomationEngine({
    filePath: join(config.paths.dataDir, 'automations.json'),
    logger,
    supervisor,
    bus,
    audit,
    scenes,
    webhooks,
    telegramBot,
    youtube: youtubeAuth,
    streamers: store,
    program: { engine: programEngine, controller: programController },
  });
  automationsRef = automations;

  const chatbot = new ChatBotService({
    regieChat,
    soundboard: () => supervisor.getSoundboardState(),
    playback: () => supervisor.buildPlaybackState(),
    relayStatus: () => supervisor.buildStatus(),
    queue: () => supervisor.buildQueueSnapshot(),
    currentMatch: () => supervisor.getMatchSnapshot(),
    pointsPath: join(config.paths.dataDir, 'chatbot-points.json'),
    nightbotAuthPath: join(config.paths.dataDir, 'nightbot-auth.json'),
    publicShopUrl: config.server.publicUrl
      ? `${config.server.publicUrl.replace(/\/+$/, '')}/shop`
      : undefined,
    nightbotRedirectUri: config.server.publicUrl
      ? `${config.server.publicUrl.replace(/\/+$/, '')}/api/chatbot/nightbot/oauth/callback`
      : `http://localhost:${config.server.port}/api/chatbot/nightbot/oauth/callback`,
    logger: logger.child({ module: 'chatbot' }),
    quotaTracker: youtubeAuth.quotaTracker(),
    getSettings: () => settingsService.get().chatbot,
    resolveActiveBroadcastId: () => youtubeAuth.activeBroadcastId(supervisor.activeYouTubeSyncContext().streamKey),
    resolveLiveChatTarget: (videoId) => youtubeAuth.resolveLiveChatTarget(videoId),
    emitOverlayToast: (toast) => supervisor.triggerChatbotToast(toast),
    emitSilvesterBurst: (burst) => supervisor.triggerSilvesterBurst(burst),
    emitSilvesterBarometer: (barometer) => supervisor.setSilvesterBarometer(barometer),
    emitLongBets: (entries) => supervisor.setLongBets(entries),
    emitLeaderboard: (entries) => supervisor.setChatbotLeaderboard(entries),
    runCommunityReward: async (reward, signal) => {
      if (!supervisor.buildStatus().sink.running) throw new Error('Kein RELAY-Stream aktiv.');
      switch (reward.kind) {
        case 'sound':
          await supervisor.soundboard.engine.enqueueSfx(reward.target_id, signal);
          break;
        case 'alert':
          if (!(await supervisor.triggerOverlayAlert(reward.target_id))) {
            throw new Error('Overlay-Alert nicht verfügbar.');
          }
          break;
        case 'scene':
          await supervisor.activateScene(reward.target_id);
          break;
      }
    },
  });

  chatbot.publishLongBets();
  chatbot.publishLeaderboard(true);
  chatbot.silvester.publishBarometer();
  chatbotRef = chatbot;

  const app = await buildServer({
    config,
    logger,
    store,
    settingsService,
    supervisor,
    bus,
    ring,
    version: VERSION,
    authSessions,
    totp,
    audit,
    telegramAuth,
    telegramBot,
    youtubeAuth,
    chatbot,
    scenes,
    program: { store: programStore, engine: programEngine, controller: programController },
    webhooks,
    discovery,
    tiktokAccounts,
    automations,
    apiKeys,
  });

  programController.start();
  await automations.start();
  void chatbot.applySettings().catch((err) => {
    logger.warn({ err: toErrorMessage(err) }, 'Chatbot konnte beim Start nicht initialisiert werden');
  });
  telegramBot?.start();

  try {
    await app.listen({ host: config.server.host, port: config.server.port });
  } catch (error) {
    logger.fatal({ err: toErrorMessage(error) }, 'HTTP-Server konnte nicht starten');
    await telegramBot?.stop();
    await supervisor.shutdown();
    await flush();
    process.exitCode = 1;
    return;
  }

  logger.info(
    {
      version: VERSION,
      url: `http://${config.server.host === '0.0.0.0' ? '127.0.0.1' : config.server.host}:${config.server.port}`,
      relay: `${config.media.relayHost}:${config.media.relayPort}`,
      auth: Boolean(config.server.password || config.server.apiToken || config.server.telegramAuth),
      telegram: config.server.telegramAuth,
      config: config.paths.streamersFile,
    },
    'Restreamer TS läuft',
  );

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'Dienst wird beendet');
    const hardExit = setTimeout(() => {
      logger.warn('Shutdown-Timeout – erzwinge Beenden');
      process.exit(1);
    }, 20_000);
    try {
      await app.close();
      programController.stop();
      automations.stop();
      chatbotRef = undefined;
      await chatbot.shutdown();
      await telegramBot?.stop();
      youtubeAuth.dispose();
      await supervisor.shutdown();
      await apiKeys.flush();
      await flush();
      clearTimeout(hardExit);
      process.exit(0);
    } catch (error) {
      logger.error({ err: toErrorMessage(error) }, 'Fehler beim Beenden');
      clearTimeout(hardExit);
      process.exit(1);
    }
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('unhandledRejection', (error) => {
    logger.error({ err: toErrorMessage(error) }, 'Unbehandelte Promise-Ablehnung');
  });
  process.on('uncaughtException', (error) => {
    logger.fatal({ err: error.stack ?? error.message }, 'Unbehandelte Ausnahme');
    void shutdown('uncaughtException');
  });
}

const entry = process.argv[1] ? pathToFileURL(process.argv[1]).href : '';
if (import.meta.url === entry) {
  void main();
}
