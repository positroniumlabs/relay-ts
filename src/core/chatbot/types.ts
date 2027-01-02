import { DEFAULT_CHATBOT_POINTS_PER_INTERVAL } from '../../shared/chatbot-points.js';
import type { ChatbotCommandAliases } from '../../shared/chatbot-commands.js';
import type { ChatbotMessageTemplates } from '../../shared/chatbot-templates.js';

export type ChatMessageKind = 'text' | 'super_chat' | 'membership';

export interface YouTubeInnerTubeMessage {
  id: string;
  kind: ChatMessageKind;
  channelId: string;
  displayName: string;
  text: string;
  isOwner: boolean;
  isModerator: boolean;
  isSponsor: boolean;
  publishedAtMs: number;
  superChatAmount?: string;
}

export interface ChatbotGambleConfig {
  enabled: boolean;
  minBet: number;
  maxBet: number;
  /** Roll 1..100; roll >= (101 - winChancePercent) wins 2x. */
  winChancePercent: number;
  /** Roll >= (101 - jackpotChancePercent) wins 3x. Must be <= winChancePercent. */
  jackpotChancePercent: number;
}

export interface ChatbotSlotsConfig {
  enabled: boolean;
  minBet: number;
  maxBet: number;
  symbols: string[];
  twoOfKindMultiplier: number;
  threeOfKindMultiplier: number;
  jackpotSymbol: string;
  jackpotMultiplier: number;
}

export interface ChatbotHeistConfig {
  enabled: boolean;
  minBet: number;
  maxBet: number;
  joinSeconds: number;
  cooldownSeconds: number;
  successChancePercent: number;
  payoutMultiplier: number;
}

export type ChatbotOutputMode = 'overlay' | 'chat' | 'both';
export type ChatbotChatProvider = 'youtube_api' | 'nightbot';

export interface ChatbotNightbotConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  chatId: string;
}

export interface ChatbotConfig {
  enabled: boolean;
  /** Default `overlay`: 0 YouTube API units/day. `chat` sends via `chatProvider`. */
  outputMode: ChatbotOutputMode;
  chatProvider: ChatbotChatProvider;
  nightbot: ChatbotNightbotConfig;
  overlayDurationSeconds: number;
  dryRun: boolean;
  allowlistEnabled: boolean;
  /** Allowed YouTube channel IDs (UC...) or @handles (case-insensitive). */
  allowlistChannels: string[];
  /** Restricts chat admin commands to channel owner + `adminAllowlistChannels`. */
  adminAllowlistEnabled: boolean;
  /** YouTube channel IDs (UC...) or @handles allowed to run chat admin commands. */
  adminAllowlistChannels: string[];
  /** Blocked YouTube channel IDs (UC...) or @handles/display names (never earn points or trigger commands). */
  blacklistChannels: string[];
  leaderboardBlacklist: string[];
  /** Optional broadcast/video ID override (empty = active RELAY broadcast). */
  broadcastId: string;
  currencyName: string;
  commandPrefix: string;
  commandAliases: ChatbotCommandAliases;
  commandTemplates?: ChatbotMessageTemplates;
  dailyQuotaBudget: number;
  pointsPerInterval: number;
  intervalMinutes: number;
  pointsPerMessage: number;
  messageAwardCooldownSeconds: number;
  subscriberMultiplier: number;
  userCooldownSeconds: number;
  globalCooldownSeconds: number;
  chatQueueOverflowThreshold: number;
  gamble: ChatbotGambleConfig;
  slots: ChatbotSlotsConfig;
  heist: ChatbotHeistConfig;
}

export interface ChatbotToastInput {
  id: string;
  command: string;
  triggeredBy: string;
  text: string;
  durationMs: number;
  forceOverlay?: boolean;
  live?: { deadlineMs?: number; progress?: number };
  dismiss?: boolean;
  priority: ChatBotPriority;
}

export const DEFAULT_CHATBOT_CONFIG: ChatbotConfig = {
  enabled: false,
  outputMode: 'overlay',
  chatProvider: 'youtube_api',
  nightbot: {
    clientId: '',
    clientSecret: '',
    redirectUri: '',
    chatId: '',
  },
  overlayDurationSeconds: 6,
  dryRun: false,
  allowlistEnabled: true,
  allowlistChannels: [],
  adminAllowlistEnabled: false,
  adminAllowlistChannels: [],
  blacklistChannels: [],
  leaderboardBlacklist: [],
  broadcastId: '',
  currencyName: 'Coins',
  commandPrefix: '!',
  commandAliases: {},
  commandTemplates: {},
  dailyQuotaBudget: 6_000,
  pointsPerInterval: DEFAULT_CHATBOT_POINTS_PER_INTERVAL,
  intervalMinutes: 5,
  pointsPerMessage: 0,
  messageAwardCooldownSeconds: 60,
  subscriberMultiplier: 1.5,
  userCooldownSeconds: 15,
  globalCooldownSeconds: 2,
  chatQueueOverflowThreshold: 3,
  gamble: {
    enabled: true,
    minBet: 10,
    maxBet: 10_000,
    winChancePercent: 48,
    jackpotChancePercent: 2,
  },
  slots: {
    enabled: true,
    minBet: 10,
    maxBet: 10_000,
    symbols: ['🍒', '🍋', '🔔', '⭐', '💎'],
    twoOfKindMultiplier: 1.5,
    threeOfKindMultiplier: 5,
    jackpotSymbol: '💎',
    jackpotMultiplier: 10,
  },
  heist: {
    enabled: true,
    minBet: 50,
    maxBet: 5_000,
    joinSeconds: 60,
    cooldownSeconds: 300,
    successChancePercent: 55,
    payoutMultiplier: 2,
  },
};

export const YOUTUBE_LIVE_CHAT_INSERT_COST = 20;
export const YOUTUBE_CHAT_MAX_LENGTH = 200;

export type ChatBotPriority = 'heist_result' | 'mod' | 'reward' | 'game' | 'info';

export interface ChatbotLeaderboardEntry {
  channel_id: string;
  display_name: string;
  points: number;
}

export type InnerTubeReaderState = 'stopped' | 'connecting' | 'connected' | 'degraded' | 'ended';

/** Formats a YouTube display name or @handle as a single-`@` mention without `@@`. */
export function formatMention(displayName: string): string {
  const clean = displayName.trim().replace(/^@+/, '');
  return clean ? `@${clean}` : '@YouTube';
}

/**
 * Checks whether a chat author matches any entry in a channel ID / @handle / display name list.
 */
export function matchesChannelList(
  entries: readonly string[],
  author: Pick<YouTubeInnerTubeMessage, 'channelId' | 'displayName'>,
): boolean {
  if (entries.length === 0) return false;
  const channelId = author.channelId.trim().toLowerCase();
  const displayName = author.displayName.trim().toLowerCase();
  const displayWithoutAt = displayName.startsWith('@') ? displayName.slice(1) : displayName;

  for (const rawEntry of entries) {
    const entry = rawEntry.trim().toLowerCase();
    if (!entry) continue;
    if (entry === channelId) return true;
    const entryWithoutAt = entry.startsWith('@') ? entry.slice(1) : entry;
    if (entryWithoutAt && entryWithoutAt === displayWithoutAt) return true;
  }
  return false;
}

export function isExcludedFromLeaderboard(
  config: Pick<ChatbotConfig, 'leaderboardBlacklist'>,
  user: { channel_id: string; display_name: string },
): boolean {
  return matchesChannelList(config.leaderboardBlacklist, {
    channelId: user.channel_id,
    displayName: user.display_name,
  });
}

/**
 * Checks whether a chat author is explicitly blocked by the bot blacklist.
 */
export function isChannelBlacklisted(
  config: Partial<Pick<ChatbotConfig, 'blacklistChannels'>>,
  author: Pick<YouTubeInnerTubeMessage, 'channelId' | 'displayName'>,
): boolean {
  return matchesChannelList(config.blacklistChannels ?? [], author);
}

/**
 * Checks whether a chat author is allowed under the configured blacklist and test allowlist.
 * Blacklisted channels are always denied. When `allowlistEnabled` is false, all non-blacklisted users are allowed.
 * Entries may be YouTube channel IDs (`UC...`) or `@handle` / display names (case-insensitive).
 */
export function isChannelAllowed(
  config: Pick<ChatbotConfig, 'allowlistEnabled' | 'allowlistChannels'> &
    Partial<Pick<ChatbotConfig, 'blacklistChannels'>>,
  author: Pick<YouTubeInnerTubeMessage, 'channelId' | 'displayName'>,
): boolean {
  if (isChannelBlacklisted(config, author)) return false;
  if (!config.allowlistEnabled) return true;
  if (config.allowlistChannels.length === 0) return false;
  return matchesChannelList(config.allowlistChannels, author);
}

/**
 * Checks whether a chat author is allowed to run chatbot admin/moderator commands.
 * When `adminAllowlistEnabled` is true, only the channel owner and `adminAllowlistChannels`
 * entries are permitted (YouTube moderators not in the list are denied). When disabled,
 * owners, YouTube moderators, and explicitly listed `adminAllowlistChannels` entries are allowed.
 */
export function isAdminCommandAllowed(
  config: Partial<
    Pick<ChatbotConfig, 'adminAllowlistEnabled' | 'adminAllowlistChannels' | 'blacklistChannels'>
  >,
  author: Pick<YouTubeInnerTubeMessage, 'channelId' | 'displayName' | 'isOwner' | 'isModerator'>,
): boolean {
  if (isChannelBlacklisted(config, author)) return false;
  const adminList = config.adminAllowlistChannels ?? [];
  if (config.adminAllowlistEnabled) {
    return author.isOwner || matchesChannelList(adminList, author);
  }
  return author.isOwner || author.isModerator || matchesChannelList(adminList, author);
}
