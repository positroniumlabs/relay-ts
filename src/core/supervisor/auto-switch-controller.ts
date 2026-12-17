import type { PlaylistConfig, StreamerConfig } from '../config/schema.js';
import { sortStreamersByPriority } from '../streamer-order.js';
import type { PlaylistRunState } from './playlist-controller.js';

export type SessionOrigin = 'manual' | 'autolive_idle' | 'autolive_takeover';

export interface PreferredReturnTarget {
  kind: 'streamer' | 'file';
  streamer?: StreamerConfig;
  file?: string;
  key: string;
  playlist?: PlaylistRunState;
  seekSeconds?: number;
}

const DEFAULT_COOLDOWN_MS = 300_000;

export class AutoSwitchController {
  private preferredReturn: PreferredReturnTarget | null = null;
  private autoActiveId: string | null = null;
  private sessionOriginState: SessionOrigin | null = null;
  /** Stores cooldown expiry epoch ms (`untilMs`) per streamer ID. */
  private readonly endedPreferred = new Map<string, number>();
  /** Streamers manually stopped by the operator; suppressed until they go offline. */
  private readonly manualStoppedIds = new Set<string>();

  get returnTarget(): PreferredReturnTarget | null {
    return this.preferredReturn;
  }

  get autoActivePreferredId(): string | null {
    return this.autoActiveId;
  }

  get sessionOrigin(): SessionOrigin | null {
    return this.sessionOriginState;
  }

  get isAutoLiveSession(): boolean {
    return (
      this.sessionOriginState === 'autolive_idle' ||
      this.sessionOriginState === 'autolive_takeover'
    );
  }

  setSessionOrigin(origin: SessionOrigin | null): void {
    this.sessionOriginState = origin;
  }

  markAutoActivePreferred(
    streamerId: string | null,
    mode?: 'idle_only' | 'takeover',
  ): void {
    this.autoActiveId = streamerId;
    if (streamerId) {
      this.sessionOriginState = mode === 'takeover' ? 'autolive_takeover' : 'autolive_idle';
    }
  }

  setReturnTarget(target: PreferredReturnTarget | null): void {
    this.preferredReturn = target;
  }

  clearReturnTarget(): void {
    this.preferredReturn = null;
  }

  markEnded(streamerId: string, cooldownMs = DEFAULT_COOLDOWN_MS): void {
    const untilMs = Date.now() + Math.max(1_000, cooldownMs);
    this.endedPreferred.set(streamerId, untilMs);
  }

  markManuallyStopped(streamerId: string): void {
    this.manualStoppedIds.add(streamerId);
  }

  clearEnded(streamerId: string): void {
    this.endedPreferred.delete(streamerId);
    this.manualStoppedIds.delete(streamerId);
  }

  clearAllEnded(): void {
    this.endedPreferred.clear();
    this.manualStoppedIds.clear();
  }

  suppressedEntries(
    now = Date.now(),
  ): Array<{ id: string; untilMs: number; remainingSeconds: number; manual?: boolean }> {
    const result: Array<{
      id: string;
      untilMs: number;
      remainingSeconds: number;
      manual?: boolean;
    }> = [];
    for (const id of this.manualStoppedIds) {
      result.push({
        id,
        untilMs: now + DEFAULT_COOLDOWN_MS,
        remainingSeconds: 0,
        manual: true,
      });
    }
    for (const [id, untilMs] of this.endedPreferred) {
      const remainingMs = untilMs - now;
      if (remainingMs <= 0) {
        this.endedPreferred.delete(id);
        continue;
      }
      if (this.manualStoppedIds.has(id)) continue;
      result.push({
        id,
        untilMs,
        remainingSeconds: Math.ceil(remainingMs / 1000),
      });
    }
    return result;
  }

  cleanEnded(
    now: number,
    isStreamerOnline: (id: string) => boolean | null,
    hasStreamer: (id: string) => boolean,
  ): void {
    for (const id of this.manualStoppedIds) {
      if (!hasStreamer(id) || isStreamerOnline(id) === false) {
        this.manualStoppedIds.delete(id);
      }
    }
    for (const [id, untilMs] of this.endedPreferred) {
      if (!hasStreamer(id) || isStreamerOnline(id) === false || now >= untilMs) {
        this.endedPreferred.delete(id);
      }
    }
  }

  isSuppressed(id: string, now = Date.now()): boolean {
    if (this.manualStoppedIds.has(id)) return true;
    const untilMs = this.endedPreferred.get(id);
    if (!untilMs) return false;
    if (now >= untilMs) {
      this.endedPreferred.delete(id);
      return false;
    }
    return true;
  }

  findPreferredCandidate(
    active: StreamerConfig | null,
    streamers: StreamerConfig[],
    isOnline: (s: StreamerConfig) => boolean | null,
    resolveKey: (s: StreamerConfig) => string | null,
    options?: {
      idleOnly?: boolean;
      preemptHigherPriority?: boolean;
      allowManualPreferredPreempt?: boolean;
      allowAnyPriority?: boolean;
      excludeIds?: ReadonlySet<string>;
    },
  ): StreamerConfig | null {
    const canPreemptAuto =
      options?.preemptHigherPriority !== false &&
      active !== null &&
      active.preferred &&
      active.id === this.autoActiveId;

    if (options?.idleOnly && active && !canPreemptAuto && !options?.allowAnyPriority) return null;
    const candidates = sortStreamersByPriority(
      streamers.filter(
        (streamer) =>
          streamer.enabled &&
          streamer.preferred &&
          streamer.id !== active?.id &&
          !options?.excludeIds?.has(streamer.id) &&
          isOnline(streamer) === true &&
          Boolean(resolveKey(streamer)) &&
          !this.isSuppressed(streamer.id),
      ),
    );
    if (candidates.length === 0) return null;

    const candidate = candidates[0]!;
    if (active?.preferred && !options?.allowAnyPriority) {
      // A manually selected preferred streamer is only replaced when manual
      // preemption is explicitly enabled (e.g. Assist mode with priority order).
      // Auto-started preferred streams may only be preempted by strictly higher priority.
      if (options?.preemptHigherPriority === false) return null;
      if (
        !options?.allowManualPreferredPreempt &&
        !this.preferredReturn &&
        active.id !== this.autoActiveId
      ) {
        return null;
      }
      if (candidate.priority >= active.priority) return null;
    }
    return candidate;
  }

  captureReturnTarget(
    sinkKey: string | null,
    activeStreamer: StreamerConfig | null,
    activeMediaFile: string | null,
    mediaPosition: number,
    currentPlaylist: PlaylistRunState | null,
  ): PreferredReturnTarget | null {
    if (!sinkKey) return null;
    if (activeMediaFile) {
      if (!currentPlaylist) return null;
      return {
        kind: 'file',
        file: activeMediaFile,
        key: sinkKey,
        playlist: currentPlaylist,
        seekSeconds: mediaPosition,
      };
    }
    if (activeStreamer) {
      return {
        kind: 'streamer',
        streamer: activeStreamer,
        key: sinkKey,
        playlist: currentPlaylist ?? undefined,
      };
    }
    return null;
  }

  refreshReturnPlaylist(
    state: PlaylistRunState,
    resolvePlaylist: (id: string) => PlaylistConfig | null,
  ): PlaylistRunState {
    const playlist = resolvePlaylist(state.playlist.id) ?? state.playlist;
    const maxIndex = Math.max(0, playlist.channels.length - 1);
    return { playlist, index: Math.min(Math.max(0, state.index), maxIndex) };
  }

  autoStartCandidates(streamers: StreamerConfig[]): StreamerConfig[] {
    return sortStreamersByPriority(
      streamers.filter((streamer) => streamer.enabled && streamer.auto_start),
    );
  }
}
