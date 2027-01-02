import { formatChatbotPoints } from '../../shared/chatbot-points.js';
import type { LongBet, LongBetAction } from '../../shared/longbets.js';
import { getBuiltInCommandName, parseChatCommand, type ParsedChatCommand } from '../../shared/chatbot-commands.js';
import { formatChatbotMessage } from '../../shared/chatbot-templates.js';
import { BetError, active } from './longbets.js';
import { ViewerCommands } from './viewer-commands.js';
import type { SoundboardState } from '../soundboard/types.js';
import { ChatMinigames } from './minigames.js';
import { RestreamBridge } from './restream.js';
import type { PlaybackState, QueueSnapshot, StatusSnapshot } from '../events.js';
import type { MatchSnapshot } from '../earnings/match.js';
import { dirname, join } from 'node:path';
import type { Logger } from 'pino';
import type { ChatbotSettings } from '../config/schema.js';
import type { YouTubeQuotaTracker } from '../youtube/quota-tracker.js';
import type { YouTubeQuotaStatus } from '../youtube/service-types.js';
import { AsyncLock } from '../../utils/process.js';
import { ChatBotGameEngine, type HeistSnapshot, type OutboundReply } from './games.js';
import { ChatbotCommunity, type CommunityRewardRunner } from './community.js';
import { InnerTubeChatReader } from './innertube-reader.js';
import { NightbotAuthStore, NightbotClient, type NightbotStatus } from './nightbot.js';
import { ChatbotPointsStore, type ChatbotUserRecord } from './points-store.js';
import { ChatBotSender, truncateChatMessage, type ChatBotLogEntry, type ChatBotSenderStats } from './sender.js';
import {
  isAdminCommandAllowed,
  isChannelAllowed,
  isChannelBlacklisted,
  isExcludedFromLeaderboard,
  type ChatbotConfig,
  type ChatbotLeaderboardEntry,
  type ChatbotToastInput,
  type InnerTubeReaderState,
  type YouTubeInnerTubeMessage,
} from './types.js';

export interface ChatBotServiceLogEntry extends Omit<ChatBotLogEntry, 'direction'> {
  direction: 'out' | 'dropped' | 'dry_run' | 'overlay';
}

export interface ChatBotServiceStatus {
  enabled: boolean;
  output_mode: ChatbotConfig['outputMode'];
  chat_provider: ChatbotConfig['chatProvider'];
  dry_run: boolean;
  reader_state: InnerTubeReaderState;
  reader_detail: string | null;
  video_id: string | null;
  allowlist_enabled: boolean;
  allowlist_channels: string[];
  admin_allowlist_enabled: boolean;
  admin_allowlist_channels: string[];
  blacklist_channels: string[];
  currency_name: string;
  users_count: number;
  messages_read: number;
  commands_handled: number;
  overlay_toasts_sent: number;
  overflowed_to_overlay: number;
  longbets: LongBet[];
  wishes: ReturnType<ChatbotPointsStore['pendingWishes']>;
  heist: HeistSnapshot;
  community: ReturnType<ChatbotCommunity['status']>;
  sender: ChatBotSenderStats;
  youtube_quota: YouTubeQuotaStatus;
  nightbot: NightbotStatus;
}

export interface ChatBotServiceOptions {
  regieChat?: import('../regie-chat.js').RegieChat;
  soundboard?: () => SoundboardState;
  playback?: () => PlaybackState;
  queue?: () => QueueSnapshot;
  relayStatus?: () => StatusSnapshot;
  currentMatch?: () => MatchSnapshot | null;
  pointsPath: string;
  nightbotAuthPath?: string;
  nightbotRedirectUri?: string;
  publicShopUrl?: string;
  logger: Logger;
  quotaTracker: YouTubeQuotaTracker;
  getSettings: () => ChatbotSettings;
  resolveActiveBroadcastId?: () => string | null;
  resolveLiveChatTarget?: (
    videoId: string,
  ) => Promise<{ accessToken: string; liveChatId: string } | null>;
  emitOverlayToast?: (toast: ChatbotToastInput) => void;
  emitLongBets?: (entries: LongBet[]) => void;
  emitLeaderboard?: (entries: ChatbotLeaderboardEntry[]) => void;
  runCommunityReward?: CommunityRewardRunner;
  now?: () => number;
  fetchImpl?: typeof fetch;
}

const RECENT_ECHO_TEXT_TTL_MS = 15_000;
const MAX_SERVICE_LOGS = 100;

/** Converts persisted YAML/Zod snake_case settings to internal camelCase runtime config. */
export function toChatbotConfig(settings: ChatbotSettings): ChatbotConfig {
  return {
    enabled: settings.enabled,
    outputMode: settings.output_mode,
    chatProvider: settings.chat_provider,
    nightbot: {
      clientId: settings.nightbot.client_id,
      clientSecret: settings.nightbot.client_secret,
      redirectUri: settings.nightbot.redirect_uri,
      chatId: settings.nightbot.chat_id,
    },
    overlayDurationSeconds: settings.overlay_duration_seconds,
    dryRun: settings.dry_run,
    allowlistEnabled: settings.allowlist_enabled,
    allowlistChannels: settings.allowlist_channels,
    adminAllowlistEnabled: settings.admin_allowlist_enabled,
    adminAllowlistChannels: settings.admin_allowlist_channels,
    blacklistChannels: settings.blacklist_channels,
    leaderboardBlacklist: settings.leaderboard_blacklist,
    broadcastId: settings.broadcast_id,
    currencyName: settings.currency_name,
    commandPrefix: settings.command_prefix,
    commandAliases: settings.command_aliases,
    commandTemplates: settings.command_templates,
    dailyQuotaBudget: settings.daily_quota_budget,
    pointsPerInterval: settings.points_per_interval,
    intervalMinutes: settings.interval_minutes,
    pointsPerMessage: settings.points_per_message,
    messageAwardCooldownSeconds: settings.message_award_cooldown_seconds,
    subscriberMultiplier: settings.subscriber_multiplier,
    userCooldownSeconds: settings.user_cooldown_seconds,
    globalCooldownSeconds: settings.global_cooldown_seconds,
    chatQueueOverflowThreshold: settings.chat_queue_overflow_threshold,
    gamble: {
      enabled: settings.gamble.enabled,
      minBet: settings.gamble.min_bet,
      maxBet: settings.gamble.max_bet,
      winChancePercent: settings.gamble.win_chance_percent,
      jackpotChancePercent: settings.gamble.jackpot_chance_percent,
    },
    slots: {
      enabled: settings.slots.enabled,
      minBet: settings.slots.min_bet,
      maxBet: settings.slots.max_bet,
      symbols: settings.slots.symbols,
      twoOfKindMultiplier: settings.slots.two_of_kind_multiplier,
      threeOfKindMultiplier: settings.slots.three_of_kind_multiplier,
      jackpotSymbol: settings.slots.jackpot_symbol,
      jackpotMultiplier: settings.slots.jackpot_multiplier,
    },
    heist: {
      enabled: settings.heist.enabled,
      minBet: settings.heist.min_bet,
      maxBet: settings.heist.max_bet,
      joinSeconds: settings.heist.join_seconds,
      cooldownSeconds: settings.heist.cooldown_seconds,
      successChancePercent: settings.heist.success_chance_percent,
      payoutMultiplier: settings.heist.payout_multiplier,
    },
  };
}

/**
 * Orchestrates InnerTube reading (0 API units), points, games (Gamble/Slots/Heist),
 * overlay toast delivery (0 API units), and budget-guarded YouTube chat sending.
 */
export class ChatBotService {
  private readonly viewer: ViewerCommands;
  readonly minigames: ChatMinigames;
  readonly restream: RestreamBridge;
  readonly store: ChatbotPointsStore;
  readonly games: ChatBotGameEngine;
  readonly community: ChatbotCommunity;
  readonly nightbot: NightbotClient;
  readonly sender: ChatBotSender;

  private readonly lifecycle = new AsyncLock();
  private readonly now: () => number;
  private readonly serviceLogs: ChatBotServiceLogEntry[] = [];
  private readonly recentSentTexts = new Map<string, number>();

  private readerVideoId: string | null = null;
  private reader: InnerTubeChatReader | null = null;
  private activeVideoId: string | null = null;
  private readerState: InnerTubeReaderState = 'stopped';
  private readerDetail: string | null = null;
  private messagesRead = 0;
  private commandsHandled = 0;
  private overlayToastsSent = 0;
  private overflowedToOverlay = 0;
  private toastSeq = 0;
  private lastLeaderboardKey = '';
  private leaderboardQueued = false;

  constructor(private readonly options: ChatBotServiceOptions) {
    this.now = options.now ?? (() => Date.now());
    this.store = new ChatbotPointsStore(options.pointsPath, options.logger, {
      onLongBetsChange: () => this.publishLongBets(),
      onBalanceChange: () => this.balanceChanged(),
      getTemplates: () => this.options.getSettings().command_templates,
      getCurrency: () => this.options.getSettings().currency_name,
    });
    this.minigames = new ChatMinigames(options, this.store, reply => this.handleReply(reply), this.now);
    this.restream = new RestreamBridge(options, this.store,
      () => Boolean(this.activeVideoId && this.readerState !== 'ended' && options.getSettings().enabled),
      (reply) => this.handleReply(reply), this.now);
    const nightbotAuthPath =
      options.nightbotAuthPath ?? join(dirname(options.pointsPath), 'nightbot-auth.json');
    this.nightbot = new NightbotClient({
      store: new NightbotAuthStore(nightbotAuthPath, options.logger),
      logger: options.logger.child({ module: 'nightbot' }),
      getConfig: () => this.config().nightbot,
      defaultRedirectUri: options.nightbotRedirectUri,
      now: this.now,
      fetchImpl: options.fetchImpl,
    });
    this.sender = new ChatBotSender({
      logger: options.logger,
      quotaTracker: options.quotaTracker,
      getConfig: () => this.config(),
      getTarget: async () => {
        if (!this.activeVideoId || !this.options.resolveLiveChatTarget) return null;
        return this.options.resolveLiveChatTarget(this.activeVideoId);
      },
      sendNightbotMessage: (text, chatId) => this.nightbot.sendMessage(text, chatId),
      onBeforeSend: (text) => {
        this.recentSentTexts.set(text.trim(), this.now() + RECENT_ECHO_TEXT_TTL_MS);
      },
      now: this.now,
    });
    this.games = new ChatBotGameEngine({
      store: this.store,
      getConfig: () => this.config(),
      emitReply: (reply) => this.handleReply(reply),
      now: this.now,
    });
    this.community = new ChatbotCommunity({
      store: this.store,
      getConfig: () => this.config(),
      getSettings: () => this.options.getSettings().community,
      publicShopUrl: options.publicShopUrl,
      emitReply: (reply) => this.handleReply(reply),
      runReward: options.runCommunityReward,
      updateOverlay: options.emitOverlayToast,
      now: this.now,
    });
    this.viewer = new ViewerCommands(
      options, this.store, reply => this.handleReply(reply), () => this.community.status(), this.now,
    );
  }

  config(): ChatbotConfig {
    return toChatbotConfig(this.options.getSettings());
  }

  status(): ChatBotServiceStatus {
    const cfg = this.config();
    return {
      enabled: cfg.enabled,
      output_mode: cfg.outputMode,
      chat_provider: cfg.chatProvider,
      dry_run: cfg.dryRun,
      reader_state: this.activeVideoId ? this.readerState : 'stopped',
      reader_detail: this.activeVideoId ? this.readerDetail : null,
      video_id: this.activeVideoId,
      allowlist_enabled: cfg.allowlistEnabled,
      allowlist_channels: cfg.allowlistChannels,
      admin_allowlist_enabled: cfg.adminAllowlistEnabled,
      admin_allowlist_channels: cfg.adminAllowlistChannels,
      blacklist_channels: cfg.blacklistChannels,
      currency_name: cfg.currencyName,
      users_count: this.store.size(),
      messages_read: this.messagesRead,
      commands_handled: this.commandsHandled,
      overlay_toasts_sent: this.overlayToastsSent,
      overflowed_to_overlay: this.overflowedToOverlay,
      longbets: this.store.longbets.list(this.now()),
      wishes: this.store.pendingWishes(),
      heist: this.games.getHeistSnapshot(),
      community: this.community.status(),
      sender: this.sender.getStats(),
      youtube_quota: this.options.quotaTracker.status(),
      nightbot: this.nightbot.status(),
    };
  }

  logs(limit = 50): ChatBotServiceLogEntry[] {
    const merged: ChatBotServiceLogEntry[] = [
      ...this.serviceLogs,
      ...this.sender.getLogs(limit),
    ];
    merged.sort((a, b) => b.at_ms - a.at_ms);
    return merged.slice(0, Math.max(1, limit));
  }

  leaderboard(limit = 25, query = ''): ChatbotUserRecord[] {
    const cfg = this.config();
    return this.store.leaderboard(limit, query, (user) => isExcludedFromLeaderboard(cfg, user));
  }

  leaderboardTop(limit = 10): ChatbotLeaderboardEntry[] {
    const cfg = this.config();
    return this.store
      .leaderboard(limit, '', (user) =>
        isExcludedFromLeaderboard(cfg, user) ||
        isChannelBlacklisted(cfg, { channelId: user.channel_id, displayName: user.display_name }),
      )
      .map(({ channel_id, display_name, points }) => ({
        channel_id,
        display_name,
        points,
      }));
  }

  private balanceChanged(): void {
    if (!this.options.emitLeaderboard || this.leaderboardQueued) return;
    if (this.readerState !== 'connected') return this.publishLeaderboard();
    // A single poll can award activity points and execute many transactions.
    // Balances update immediately, but the overlay needs only the final ranking.
    this.leaderboardQueued = true;
    queueMicrotask(() => {
      this.leaderboardQueued = false;
      this.publishLeaderboard();
    });
  }

  publishLeaderboard(force = false): void {
    const top = this.leaderboardTop(10);
    const key = JSON.stringify(top);
    if (!force && key === this.lastLeaderboardKey) return;
    this.lastLeaderboardKey = key;
    try {
      this.options.emitLeaderboard?.(top);
    } catch (err) {
      this.options.logger.warn({ err }, 'Leaderboard update failed');
    }
  }

  adjustUserPoints(channelId: string, displayName: string, delta: number): ChatbotUserRecord {
    return this.store.adjustPoints(channelId, displayName, delta, this.now());
  }

  setUserPoints(channelId: string, displayName: string, points: number): ChatbotUserRecord {
    return this.store.setPoints(channelId, displayName, points, this.now());
  }

  /** Sends a test toast to the RELAY overlay (0 YouTube API units). */
  testToast(customText?: string): ChatbotToastInput {
    const cfg = this.config();
    const text =
      customText?.trim() ||
      `Chatbot Test: [💎|💎|💎] JACKPOT! +100 ${cfg.currencyName} (Overlay-Modus · 0 Units)`;
    const toast: ChatbotToastInput = {
      id: `chatbot-test-${++this.toastSeq}`,
      command: 'test',
      triggeredBy: 'Dashboard',
      text,
      durationMs: (cfg.overlayDurationSeconds || 6) * 1000,
      priority: 'info',
    };
    this.emitOverlayToast(toast);
    return toast;
  }

  /** Starts reading the live chat for `videoId` (or configured/active broadcast). */
  start(videoIdOverride?: string): Promise<ChatBotServiceStatus> {
    return this.lifecycle.run(() => this.startLocked(videoIdOverride));
  }

  private async startLocked(videoIdOverride?: string): Promise<ChatBotServiceStatus> {
    const cfg = this.config();
    const videoId =
      videoIdOverride?.trim() ||
      cfg.broadcastId.trim() ||
      this.options.resolveActiveBroadcastId?.() ||
      '';
    if (!videoId) {
      throw new Error('Keine aktive YouTube-Broadcast-/Video-ID gefunden.');
    }

    if (this.reader && this.activeVideoId === videoId && this.readerState !== 'ended') {
      return this.status();
    }

    await this.stopBotLocked();
    this.activeVideoId = videoId;
    await this.syncReader(videoId, true);
    if (this.readerState === 'connected') {
      this.minigames.reconcile(true);
      this.restream.reconcile();
      this.community.updateTimers(cfg.enabled);
    }
    this.options.logger.info(
      { videoId, outputMode: cfg.outputMode, allowlistEnabled: cfg.allowlistEnabled },
      'YouTube-Chatbot gestartet (InnerTube)',
    );
    return this.status();
  }

  applyRegieSettings(): Promise<void> {
    return this.lifecycle.run(() => this.syncReader(this.activeVideoId || this.dashboardTarget()));
  }

  regieSnapshot() {
    return this.options.regieChat?.snapshot();
  }

  private dashboardTarget(): string | null {
    const settings = this.options.getSettings();
    if (!settings.regie_chat.youtube) return null;
    return settings.broadcast_id.trim() || this.options.resolveActiveBroadcastId?.() || null;
  }

  // The dashboard and bot share one poll loop. Only the bot owns game timers and replies.
  private async syncReader(videoId: string | null, restartEnded = false): Promise<void> {
    const bridge = this.options.regieChat;
    const publish = () => bridge?.configure(this.options.getSettings().regie_chat, this.readerState);
    if (this.reader && this.readerVideoId === videoId && (!restartEnded || this.readerState !== 'ended')) {
      this.reader.setBotActive(this.activeVideoId === videoId);
      publish();
      return;
    }
    const previous = this.reader;
    this.reader = null;
    await previous?.stop();
    this.readerVideoId = videoId;
    this.readerDetail = null;
    this.readerState = videoId ? 'connecting' : 'stopped';
    publish();
    if (!videoId) return;

    const reader = new InnerTubeChatReader({
      videoId,
      logger: this.options.logger.child({ module: 'innertube' }),
      now: this.now,
      fetchImpl: this.options.fetchImpl,
      onMessage: (msg) => {
        if (reader !== this.reader) return;
        bridge?.youtube(videoId, msg);
        if (this.activeVideoId === videoId) this.handleIncomingMessage(msg);
      },
      onStateChange: (state, detail) => {
        if (reader !== this.reader) return;
        const changed = state !== this.readerState;
        this.readerState = state;
        this.readerDetail = detail ?? null;
        publish();
        if (!this.activeVideoId) return;
        if (changed) this.minigames.reconcile(state === 'connected', state === 'ended');
        if (state === 'connected' || state === 'ended') this.restream.reconcile(state === 'ended');
        this.community.updateTimers(this.config().enabled && state === 'connected');
      },
    });
    this.reader = reader;
    reader.setBotActive(this.activeVideoId === videoId);
    reader.start();
  }

  stop(): Promise<void> {
    return this.lifecycle.run(async () => {
      const target = this.dashboardTarget();
      await this.stopBotLocked();
      await this.syncReader(target);
    });
  }

  private async stopBotLocked(): Promise<void> {
    this.activeVideoId = null;
    this.viewer.reset();
    this.minigames.reconcile(false, true);
    this.restream.reconcile(true);
    this.games.shutdown();
    const communityStopped = this.community.stop();
    this.sender.stop();
    await communityStopped;
  }

  /** Reconciles running state after settings updates. */
  applySettings(): Promise<void> {
    return this.lifecycle.run(async () => {
      const cfg = this.config();
      if (!cfg.enabled) {
        const target = this.dashboardTarget();
        if (this.activeVideoId) await this.stopBotLocked();
        await this.syncReader(target);
        this.publishLeaderboard();
        return;
      }
      const targetVideoId =
        cfg.broadcastId.trim() || this.options.resolveActiveBroadcastId?.() || this.activeVideoId;
      if (!targetVideoId) {
        await this.syncReader(null);
      } else if (targetVideoId !== this.activeVideoId) {
        await this.startLocked(targetVideoId);
      } else {
        this.options.regieChat?.configure(this.options.getSettings().regie_chat, this.readerState);
        this.minigames.reconcile(this.readerState === 'connected');
        this.restream.reconcile();
        this.community.updateTimers(this.readerState === 'connected', true);
        this.community.updateOverlay();
      }
      this.publishLeaderboard();
    });
  }

  shutdown(): Promise<void> {
    return this.lifecycle.run(async () => {
      await this.stopBotLocked();
      await this.syncReader(null);
      await this.store.flush();
    });
  }

  private handleIncomingMessage(message: YouTubeInnerTubeMessage): void {
    const cfg = this.config();
    if (!cfg.enabled) return;
    if (this.isEcho(message, cfg)) return;
    if (isChannelBlacklisted(cfg, message)) return;

    this.messagesRead += 1;

    if (!isChannelAllowed(cfg, message)) {
      return;
    }

    const multiplier = message.isSponsor || message.isOwner ? cfg.subscriberMultiplier : 1;
    this.store.recordActivity(message.channelId, message.displayName, {
      nowMs: this.now(),
      intervalMs: Math.max(1, cfg.intervalMinutes) * 60_000,
      pointsPerInterval: cfg.pointsPerInterval,
      pointsPerMessage: cfg.pointsPerMessage,
      messageAwardCooldownMs: Math.max(1, cfg.messageAwardCooldownSeconds) * 1000,
      multiplier,
    });

    const command = parseChatCommand(message.text, cfg.commandPrefix, cfg.commandAliases);
    if (command && this.dispatchCommand(message, command, cfg)) this.commandsHandled++;
    if (message.text.trim()) this.games.recordChatter(message.channelId, message.displayName);
  }

  private dispatchCommand(message: YouTubeInnerTubeMessage, command: ParsedChatCommand, cfg: ChatbotConfig): boolean {
    switch (command.group) {
      case 'longbets':
        if (this.handleLongBet(message, command, cfg)) return true;
        break;
      case 'viewer':
        if (this.viewer.handleMessage(message, command)) return true;
        break;
      case 'minigames':
        if (this.minigames.handleMessage(message, command)) return true;
        break;
      case 'restream':
        if (this.restream.handleMessage(message, command)) return true;
        break;
      case 'points':
      case 'games':
      case 'mod':
        return this.games.handleMessage(message, command);
    }
    // Disabled optional commands can be re-used as custom commands.
    return this.community.handleMessage(message, command);
  }

  publishLongBets(): void {
    try {
      this.options.emitLongBets?.(this.store.longbets.list(this.now()).filter(active));
    } catch (err) {
      this.options.logger.warn({ err }, 'Long bet overlay update failed');
    }
  }

  private sendBet(
    text: string,
    priority: OutboundReply['priority'],
    triggeredBy: string,
    command = 'langwette',
  ) {
    const mode = this.options.getSettings().longbets.output_mode;
    try {
      this.handleReply({
        text: truncateChatMessage(text, 190),
        priority,
        command,
        triggeredBy,
        outputMode: mode === 'inherit' ? undefined : mode,
      });
    } catch (err) {
      this.options.logger.warn({ err }, 'Long bet notification failed');
    }
  }

  async manageLongBet(action: LongBetAction, by = 'Regie') {
    const cfg = this.options.getSettings().longbets;
    if (!cfg.enabled && action.action === 'create')
      throw new BetError('Langzeitwetten zuerst aktivieren und speichern.');
    const text = this.store.longbets.manage(action, this.now(), cfg.max_active);
    await this.store.flush(true);
    this.sendBet(text, 'mod', by, 'wettadmin');
    return text;
  }

  private handleLongBet(m: YouTubeInnerTubeMessage, { id: cmd, args }: ParsedChatCommand, cfg: ChatbotConfig) {
    const settings = this.options.getSettings().longbets;
    if (!settings?.enabled) return false;
    const prefix = cfg.commandPrefix;
    const book = this.store.longbets,
      now = this.now();
    const id = (s?: string) => Number(s?.replace(/^#/, ''));
    const reply = (text: string) => this.sendBet(text, 'info', m.displayName);
    const manage = (action: LongBetAction) => {
      void this.manageLongBet(action, m.displayName).catch((err: unknown) => {
        if (err instanceof BetError) reply(err.message);
        else reply('Wettänderung konnte noch nicht gespeichert werden.');
      });
    };
    try {
      switch (cmd) {
        case 'langwetten': {
          const bets = book.list(now).filter(active);
          if (args[0]) {
            const b = bets.find((x) => x.id === id(args[0]));
            if (!b) throw new BetError('Keine laufende Wette mit dieser ID.');
            reply(
              `#${b.id} · ${b.status === 'open' ? formatChatbotPoints(b.min) + '–' + formatChatbotPoints(b.max) : 'gesperrt'} · ${b.options.map((o, i) => i + 1 + ' ' + truncateChatMessage(o, Math.floor(100 / b.options.length)) + ' (' + formatChatbotPoints(b.totals[i]!) + ')').join(' / ')}`,
            );
          } else {
            const list = bets
              .map(
                (b) =>
                  `#${b.id}${b.status === 'locked' ? ' 🔒' : ''} ${truncateChatMessage(b.question, 30)}`,
              )
              .join(' · ');
            reply(list || formatChatbotMessage('langwetten_empty', cfg.commandTemplates));
          }
          break;
        }
        case 'meinewetten':
          reply(
            book.mine(m.channelId, now).join(' · ') ||
              formatChatbotMessage('meinewetten_empty', cfg.commandTemplates),
          );
          break;
        case 'langwette': {
          if (args.length !== 3)
            throw new BetError(
              `${prefix}${getBuiltInCommandName(cmd, cfg.commandAliases)} ID Option Einsatz`,
            );
          const placed = book.placeDetailed(
            id(args[0]), Number(args[1]), args[2]!, m.channelId, now, cfg.currencyName,
          );
          const text = formatChatbotMessage('langwette_joined', cfg.commandTemplates, {
            user: m.displayName,
            id: placed.id,
            amount: placed.amount,
            currency: cfg.currencyName,
            option: placed.option,
          });
          void this.store.flush(true).then(
            () => this.sendBet(text, 'game', m.displayName, 'longbet_join'),
            () => reply('Einsatz konnte noch nicht gespeichert werden.'),
          );
          break;
        }
        case 'wettadmin': {
          if (!isAdminCommandAllowed(cfg, m)) return true;
          const [action, key, opt] = args;
          if (action === 'create') {
            const [question, ...options] = args
              .slice(1)
              .join(' ')
              .split('|')
              .map((s) => s.trim());
            const closes_at = options.at(-1)?.startsWith('@')
              ? Date.parse(options.pop()!.slice(1))
              : undefined;
            if (closes_at !== undefined && Number.isNaN(closes_at)) {
              throw new BetError('Ungültiger Annahmeschluss (z. B. @2027-01-31T20:00:00+01:00).');
            }
            manage({
              action,
              question: question ?? '',
              options,
              closes_at,
              min: settings.min,
              max: settings.max,
            });
          } else if (action === 'lock' || action === 'cancel') {
            manage({ action, id: id(key) });
          } else if (action === 'resolve') {
            manage({ action, id: id(key), option: Number(opt) });
          } else {
            throw new BetError('create Frage | A | B oder lock/cancel ID oder resolve ID Option');
          }
          break;
        }
        default:
          return false;
      }
    } catch (err) {
      if (!(err instanceof BetError)) throw err;
      reply(err.message);
    }
    return true;
  }

  private isEcho(message: YouTubeInnerTubeMessage, cfg: ChatbotConfig): boolean {
    if (this.sender.wasSentByBot(message.id)) return true;
    const nowMs = this.now();
    for (const [text, expiresAt] of this.recentSentTexts) {
      if (expiresAt < nowMs) this.recentSentTexts.delete(text);
    }
    const normalized = message.text.trim();
    if (
      (message.isOwner || cfg.chatProvider === 'nightbot') &&
      normalized &&
      this.recentSentTexts.has(normalized)
    ) {
      return true;
    }
    return false;
  }

  private handleReply(reply: OutboundReply): void {
    const cfg = this.config();
    if (!cfg.enabled || !this.activeVideoId) return;
    const mode = reply.outputMode ?? cfg.outputMode;
    let useOverlay = mode === 'overlay' || mode === 'both';
    let useChat = mode === 'chat' || mode === 'both';

    const threshold = cfg.chatQueueOverflowThreshold;
    const isDeferrable = reply.priority === 'info' || reply.priority === 'game';
    let overflowedToOverlay = false;
    if (
      useChat &&
      reply.command !== 'heist_join' &&
      reply.command !== 'raid_join' &&
      threshold > 0 &&
      isDeferrable &&
      this.sender.queueDepth() >= threshold
    ) {
      useChat = false;
      useOverlay = true;
      overflowedToOverlay = true;
      this.overflowedToOverlay += 1;
    }

    if (useOverlay) {
      this.emitOverlayToast(
        {
          id: `chatbot-${++this.toastSeq}`,
          command: reply.command,
          triggeredBy: reply.triggeredBy,
          text: reply.text,
          durationMs: cfg.overlayDurationSeconds * 1000,
          forceOverlay:
            reply.outputMode === 'overlay' || reply.outputMode === 'both' || overflowedToOverlay,
          priority: reply.priority,
        },
        overflowedToOverlay ? 'queue_overflow_overlay' : undefined,
      );
    }

    if (useChat) {
      this.recentSentTexts.set(reply.text.trim(), this.now() + RECENT_ECHO_TEXT_TTL_MS);
      this.sender.enqueue(reply);
    }
  }

  private emitOverlayToast(toast: ChatbotToastInput, reason?: string): void {
    this.overlayToastsSent += 1;
    this.options.emitOverlayToast?.(toast);
    this.serviceLogs.push({
      at_ms: this.now(),
      direction: 'overlay',
      command: toast.command,
      triggered_by: toast.triggeredBy,
      text: toast.text,
      ...(reason ? { reason } : {}),
    });
    if (this.serviceLogs.length > MAX_SERVICE_LOGS) {
      this.serviceLogs.shift();
    }
  }
}
