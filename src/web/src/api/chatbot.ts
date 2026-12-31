import type { LongBet, LongBetAction } from '../../../shared/longbets.js';
import type { ChatbotCommandAliases } from '../../../shared/chatbot-commands.js';
import type { ChatbotMessageTemplates } from '../../../shared/chatbot-templates.js';
import type { ChatbotCommunitySettings, ChatbotSettings as PersistedChatbotSettings } from '../../../core/config/schema.js';
import type { ChatbotPointEntry } from '../../../core/chatbot/points-store.js';
import { request } from './http.js';

export type ChatbotOutputMode = 'overlay' | 'chat' | 'both';
export type ChatbotChatProvider = 'youtube_api' | 'nightbot';

export interface ChatbotNightbotSettings {
  client_id: string;
  client_secret?: string;
  client_secret_set?: boolean;
  redirect_uri: string;
  chat_id: string;
}

export interface NightbotStatus {
  oauth_configured: boolean;
  connected: boolean;
  source: 'oauth' | 'manual' | null;
  account: {
    id: string;
    name: string;
    display_name: string;
    provider: string;
    provider_id: string;
  } | null;
  expires_at: string | null;
  needs_reconnect: boolean;
}

export interface ChatbotGambleSettings {
  enabled: boolean;
  min_bet: number;
  max_bet: number;
  win_chance_percent: number;
  jackpot_chance_percent: number;
}

export interface ChatbotSlotsSettings {
  enabled: boolean;
  min_bet: number;
  max_bet: number;
  symbols: string[];
  two_of_kind_multiplier: number;
  three_of_kind_multiplier: number;
  jackpot_symbol: string;
  jackpot_multiplier: number;
}

export interface ChatbotHeistSettings {
  enabled: boolean;
  min_bet: number;
  max_bet: number;
  join_seconds: number;
  cooldown_seconds: number;
  success_chance_percent: number;
  payout_multiplier: number;
}

export interface ChatbotSettings {
  enabled: boolean;
  output_mode: ChatbotOutputMode;
  chat_provider: ChatbotChatProvider;
  nightbot: ChatbotNightbotSettings;
  overlay_duration_seconds: number;
  dry_run: boolean;
  allowlist_enabled: boolean;
  allowlist_channels: string[];
  admin_allowlist_enabled: boolean;
  admin_allowlist_channels: string[];
  blacklist_channels: string[];
  leaderboard_blacklist: string[];
  broadcast_id: string;
  currency_name: string;
  command_prefix: string;
  longbets: PersistedChatbotSettings['longbets'];
  viewer: PersistedChatbotSettings['viewer'];
  minigames: {
    raid: boolean; raid_hp: number; raid_max: number; raid_seconds: number;
    daily: boolean; streak: boolean; daily_points: number; streak_bonus: number;
    vote: boolean; vote_seconds: number; question: string; choices: string[];
    wort: boolean; word_minutes: number; word_seconds: number; word_points: number; words: string;
  };
  restream: Record<'streamer' | 'uptime' | 'zuschauer' | 'queue' | 'next' | 'wette' | 'claim' | 'announce', boolean> & {
    max_bet: number; bet_cutoff_minutes: number; gift_coins: number; claim_seconds: number; claim_points: number;
  };
  silvester: PersistedChatbotSettings['silvester'];
  command_aliases: ChatbotCommandAliases;
  command_templates: ChatbotMessageTemplates;
  daily_quota_budget: number;
  points_per_interval: number;
  interval_minutes: number;
  points_per_message: number;
  message_award_cooldown_seconds: number;
  subscriber_multiplier: number;
  user_cooldown_seconds: number;
  global_cooldown_seconds: number;
  chat_queue_overflow_threshold: number;
  gamble: ChatbotGambleSettings;
  slots: ChatbotSlotsSettings;
  heist: ChatbotHeistSettings;
  community: ChatbotCommunitySettings;
}

export interface ChatbotStatusResponse {
  enabled: boolean;
  output_mode: ChatbotOutputMode;
  chat_provider: ChatbotChatProvider;
  dry_run: boolean;
  reader_state: 'stopped' | 'connecting' | 'connected' | 'degraded' | 'ended';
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
  wishes: { id: string; handle: string; displayName: string; amount: number; createdAt: number }[];
  heist: {
    phase: 'idle' | 'recruiting' | 'cooldown';
    participants: number;
    totalPool: number;
    endsAtMs: number | null;
  };
  community: {
    round: { kind: string; ends_at_ms: number; participants: number } | null;
    goal: { pledged: number; target: number } | null;
  };
  silvester?: {
    enabled: boolean;
    rakete_count: number;
    rakete_goal: number;
    gift_rush_active: boolean;
    gift_rush_until_ms: number | null;
    prost: {
      active: boolean;
      title: string;
      participants: number;
      bonus: number;
      ends_at_ms: number;
    } | null;
    tipp: {
      active: boolean;
      metric: 'viewers' | 'gifts';
      mode: 'duration' | 'midnight';
      prompt: string;
      prize: number;
      entries: number;
      current_value: number;
      ends_at_ms: number;
    } | null;
  };
  sender: {
    sent_today: number;
    quota_used_today: number;
    daily_quota_budget: number;
    dropped_budget: number;
    dropped_queue: number;
    queue_depth: number;
    dry_run_count: number;
    reset_date_pt: string;
  };
  youtube_quota: {
    used_today: number;
    auto_update_used_today: number;
    auto_update_daily_limit: number;
    daily_quota_limit: number;
    exhausted: boolean;
    reset_date_pt: string;
  };
  nightbot: NightbotStatus;
  settings: ChatbotSettings;
}

export interface ChatbotUserRecord {
  channel_id: string;
  display_name: string;
  points: number;
  messages: number;
  games_played: number;
  wins: number;
  losses: number;
  total_wagered: number;
  last_seen_at: number;
}

export interface ChatbotLogEntry {
  at_ms: number;
  direction: 'out' | 'dropped' | 'dry_run' | 'overlay';
  command: string;
  triggered_by: string;
  text: string;
  reason?: string;
}

export const chatbot = {
  status: () => request<ChatbotStatusResponse>('/api/chatbot/status'),
  start: (videoId?: string) =>
    request<ChatbotStatusResponse>('/api/chatbot/start', {
      method: 'POST',
      body: videoId ? { video_id: videoId } : {},
    }),
  stop: () => request<ChatbotStatusResponse>('/api/chatbot/stop', { method: 'POST' }),
  setRegieChat: (platform: 'tiktok' | 'youtube', enabled: boolean) =>
    request('/api/chatbot/settings', {
      method: 'PUT',
      body: { regie_chat: { [platform]: enabled } },
    }),
  saveSettings: (settings: ChatbotSettings) =>
    request<{ settings: ChatbotSettings; status: ChatbotStatusResponse }>('/api/chatbot/settings', {
      method: 'PUT',
      body: { ...settings, regie_chat: undefined },
    }),
  leaderboard: (limit = 50, q = '') =>
    request<{ items: ChatbotUserRecord[]; currency_name: string }>(
      `/api/chatbot/leaderboard?limit=${encodeURIComponent(String(limit))}&q=${encodeURIComponent(q)}`,
    ),
  adjustUser: (channelId: string, body: { points?: number; delta?: number; display_name?: string }) =>
    request<{ user: ChatbotUserRecord }>(`/api/chatbot/users/${encodeURIComponent(channelId)}`, {
      method: 'PATCH',
      body,
    }),
  pointHistory: (channelId: string, signal?: AbortSignal) =>
    request<{ items: ChatbotPointEntry[] }>(
      `/api/chatbot/users/${encodeURIComponent(channelId)}/history`,
      { signal },
    ),
  longBet: (body: LongBetAction) => request<{ message: string }>('/api/chatbot/longbets', { method: 'POST', body }),
  resolveWish: (id: string, decision: 'accept' | 'reject') =>
    request<Pick<ChatbotStatusResponse, 'wishes'>>(`/api/chatbot/wishes/${encodeURIComponent(id)}`, {
      method: 'POST', body: { decision },
    }),
  startPoll: () => request<{ started: boolean }>('/api/chatbot/poll', { method: 'POST' }),
  startSilvesterProst: (body?: { title?: string; seconds?: number; bonus?: number }) =>
    request<{ started: boolean; silvester: ChatbotStatusResponse['silvester'] }>(
      '/api/chatbot/silvester/prost',
      { method: 'POST', body: body ?? {} },
    ),
  startSilvesterTipp: (body: {
    metric: 'viewers' | 'gifts';
    mode: 'duration' | 'midnight';
    seconds?: number;
    prize?: number;
  }) =>
    request<{ started: boolean; silvester: ChatbotStatusResponse['silvester'] }>(
      '/api/chatbot/silvester/tipp/start',
      { method: 'POST', body },
    ),
  stopSilvesterTipp: (resolve = true) =>
    request<{ stopped: boolean; silvester: ChatbotStatusResponse['silvester'] }>(
      '/api/chatbot/silvester/tipp/stop',
      { method: 'POST', body: { resolve } },
    ),
  startQuiz: (body: { seconds: number; prize: number; fastest_bonus: number; answer: 'A' | 'B' | 'C'; question: string; choices: string[] }) =>
    request<ChatbotStatusResponse['community']>('/api/chatbot/quiz', { method: 'POST', body }),
  logs: (limit = 50) =>
    request<{ items: ChatbotLogEntry[] }>(`/api/chatbot/logs?limit=${encodeURIComponent(String(limit))}`),
  testToast: (text?: string) =>
    request<{ ok: boolean }>('/api/chatbot/test-toast', {
      method: 'POST',
      body: text ? { text } : {},
    }),
  nightbotOAuthStart: () => request<{ url: string }>('/api/chatbot/nightbot/oauth/start'),
  nightbotSetToken: (accessToken: string) =>
    request<{ nightbot: NightbotStatus; status: ChatbotStatusResponse }>('/api/chatbot/nightbot/token', {
      method: 'POST',
      body: { access_token: accessToken },
    }),
  nightbotDisconnect: () =>
    request<{ nightbot: NightbotStatus; status: ChatbotStatusResponse }>('/api/chatbot/nightbot/disconnect', {
      method: 'POST',
    }),
  nightbotTest: (text?: string) =>
    request<{ ok: boolean }>('/api/chatbot/nightbot/test', {
      method: 'POST',
      body: text ? { text } : {},
    }),
};
