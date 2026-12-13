import type { PlaylistConfig, StreamerConfig } from '../config/schema.js';
import { sortStreamersByPriority } from '../streamer-order.js';
import type { PlaylistRunState } from './playlist-controller.js';

export interface PreferredReturnTarget {
  kind: 'streamer' | 'file';
  streamer?: StreamerConfig;
  file?: string;
  key: string;
  playlist?: PlaylistRunState;
  seekSeconds?: number;
}

export class AutoSwitchController {
  private preferredReturn: PreferredReturnTarget | null = null;
  private autoActiveId: string | null = null;
  private readonly endedPreferred = new Map<string, number>();

  get returnTarget(): PreferredReturnTarget | null {
    return this.preferredReturn;
  }

  get autoActivePreferredId(): string | null {
    return this.autoActiveId;
  }

  markAutoActivePreferred(streamerId: string | null): void {
    this.autoActiveId = streamerId;
  }

  setReturnTarget(target: PreferredReturnTarget | null): void {
    this.preferredReturn = target;
  }

  clearReturnTarget(): void {
    this.preferredReturn = null;
  }

  markEnded(streamerId: string): void {
    this.endedPreferred.set(streamerId, Date.now());
  }

  clearEnded(streamerId: string): void {
    this.endedPreferred.delete(streamerId);
  }

  clearAllEnded(): void {
    this.endedPreferred.clear();
  }

  suppressedEntries(now = Date.now()): Array<{ id: string; untilMs: number; remainingSeconds: number }> {
    const result: Array<{ id: string; untilMs: number; remainingSeconds: number }> = [];
    for (const [id, endedAt] of this.endedPreferred) {
      const untilMs = endedAt + 300_000;
      const remainingMs = untilMs - now;
      if (remainingMs <= 0) {
        this.endedPreferred.delete(id);
        continue;
      }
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
    for (const [id, endedAt] of this.endedPreferred) {
      if (!hasStreamer(id) || isStreamerOnline(id) === false || now - endedAt > 300_000) {
        this.endedPreferred.delete(id);
      }
    }
  }

  isSuppressed(id: string, now = Date.now()): boolean {
    const endedAt = this.endedPreferred.get(id);
    if (!endedAt) return false;
    if (now - endedAt > 300_000) {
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
    options?: { idleOnly?: boolean; preemptHigherPriority?: boolean },
  ): StreamerConfig | null {
    const canPreemptAuto =
      options?.preemptHigherPriority !== false &&
      active !== null &&
      active.preferred &&
      active.id === this.autoActiveId;

    if (options?.idleOnly && active && !canPreemptAuto) return null;
    const candidates = sortStreamersByPriority(
      streamers.filter(
        (streamer) =>
          streamer.enabled &&
          streamer.preferred &&
          streamer.id !== active?.id &&
          isOnline(streamer) === true &&
          Boolean(resolveKey(streamer)) &&
          !this.isSuppressed(streamer.id),
      ),
    );
    if (candidates.length === 0) return null;

    const candidate = candidates[0]!;
    if (active?.preferred) {
      // A manually selected preferred streamer is never replaced.
      // Auto-started preferred streams (takeover or idle_only) may only be
      // preempted by a strictly higher priority (smaller priority number).
      if (options?.preemptHigherPriority === false) return null;
      if (!this.preferredReturn && active.id !== this.autoActiveId) return null;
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
