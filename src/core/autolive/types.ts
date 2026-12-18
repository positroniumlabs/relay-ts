import type { PlaylistConfig, StreamerConfig } from '../config/schema.js';
import type { StreamState } from '../events.js';
import type { PlaylistRunState } from '../supervisor/playlist-controller.js';

export type AutoLiveMode = 'off' | 'assist' | 'semi' | 'full';

export type AutoLiveSessionOrigin =
  | 'manual'
  | 'autolive_assist'
  | 'autolive_semi'
  | 'autolive_full';

export interface PreferredReturnTarget {
  kind: 'streamer' | 'file';
  streamer?: StreamerConfig;
  file?: string;
  key: string;
  playlist?: PlaylistRunState;
  seekSeconds?: number;
}

export interface AutoLiveStreamerInput {
  id: string;
  name: string;
  enabled: boolean;
  preferred: boolean;
  priority: number;
  hasKey: boolean;
  online: boolean | null;
  onlineSinceMs: number | null;
  suppressed: boolean;
}

export interface AutoLivePolicyInput {
  mode: AutoLiveMode;
  onlineEnabled: boolean;
  withinWindow: boolean;
  autoStopOnWindowEnd: boolean;
  preemptHigherPriority: boolean;
  idleAllowWhileScreen: boolean;
  autoStartDelayMs: number;
  now: number;
  relayState: StreamState;
  activeStreamer: { id: string; preferred: boolean; priority: number } | null;
  activeMediaFile: string | null;
  manualScreen: 'startup' | 'pause' | null;
  pauseReason: 'user' | 'offline' | null;
  sessionOrigin: AutoLiveSessionOrigin | null;
  hasReturnTarget: boolean;
  lastSyncedStreamerId: string | null;
  streamers: AutoLiveStreamerInput[];
}

export type AutoLiveDecision =
  | { action: 'noop'; reason: string; soonestReadyMs?: number | null }
  | { action: 'start'; streamerId: string; reason: string }
  | { action: 'switch'; streamerId: string; preserveReturn: boolean; reason: string }
  | { action: 'return_to_origin'; reason: string }
  | { action: 'stop'; reason: string }
  | { action: 'sync_metadata'; streamerId: string; reason: string };

export interface AutoLiveSuppressedEntry {
  id: string;
  untilMs: number;
  remainingSeconds: number;
  manual?: boolean;
}

export interface AutoLiveEngineRuntimeContext {
  autoLiveMode: AutoLiveMode;
  assistActive: boolean;
  assistStreamerId: string | null;
  assistFallbackActive: boolean;
  assistFallbackMode: 'off';
  pendingStartDelays: Array<{
    streamer_id: string;
    streamer_name: string;
    ready_at: string;
    remaining_seconds: number;
  }>;
  suppressedStreamers: Array<{
    streamer_id: string;
    streamer_name: string;
    until: string;
    remaining_seconds: number;
  }>;
  windowActive: boolean;
  windowOpensAt: string | null;
  windowClosesAt: string | null;
}

export function refreshReturnPlaylistState(
  state: PlaylistRunState,
  resolvePlaylist: (id: string) => PlaylistConfig | null,
): PlaylistRunState {
  const playlist = resolvePlaylist(state.playlist.id) ?? state.playlist;
  const maxIndex = Math.max(0, playlist.channels.length - 1);
  return { playlist, index: Math.min(Math.max(0, state.index), maxIndex) };
}
