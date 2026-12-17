import type { Settings, StreamerConfig } from '../config/schema.js';
import type { ResolveOptions } from '../source/resolver.js';
import type { ResolvedStream } from '../source/tiktok.js';
import type { TikTokSource } from '../source/tiktok-source.js';
import { reconnectDelay } from './reconnect-policy.js';

export interface SourceResolver {
  resolve(streamer: StreamerConfig, options?: ResolveOptions): Promise<ResolvedStream>;
  updateSettings?(settings: Settings): void;
  invalidate?(streamerOrHandle: StreamerConfig | string, mode?: 'stream' | 'all'): void;
}

export interface SourceSessionDeps {
  source: TikTokSource;
  resolver: SourceResolver;
  settings: Settings;
  sinkOutTimeSeconds?: () => number | null;
  bufferSeconds?: () => number;
}

export interface ReconnectSchedule {
  attempt: number;
  delayMs: number;
}

/** Owns the TikTok source process, producer timeline and reconnect timing. */
export class SourceSession {
  private readonly source: TikTokSource;
  private readonly resolver: SourceResolver;
  private readonly sinkOutTimeSeconds?: () => number | null;
  private readonly bufferSeconds?: () => number;
  private settings: Settings;
  private reconnectsValue = 0;
  private reconnectAttemptsValue = 0;
  private reconnectTimer?: NodeJS.Timeout;
  private stoppingValue = 0;
  private resolvingValue = false;
  private producerOffset = 0;
  private producerStartedAt: number | null = null;
  private lastOutputTimeSeconds: number | null = null;

  constructor(deps: SourceSessionDeps) {
    this.source = deps.source;
    this.resolver = deps.resolver;
    this.sinkOutTimeSeconds = deps.sinkOutTimeSeconds;
    this.bufferSeconds = deps.bufferSeconds;
    this.settings = deps.settings;
  }

  updateSettings(settings: Settings): void {
    this.settings = settings;
    this.source.updateSettings(settings);
    this.resolver.updateSettings?.(settings);
  }

  get running(): boolean {
    return this.source.running;
  }

  get startedAt(): Date | null {
    return this.source.startedAt;
  }

  get outputTimeSeconds(): number | null {
    return this.source.outputTimeSeconds;
  }

  get bitrateKbps(): number | null {
    return this.source.bitrateKbps;
  }

  get resolved(): ResolvedStream | null {
    return this.source.resolved;
  }

  get currentStreamer(): StreamerConfig | null {
    return this.source.currentStreamer;
  }

  stats(): ReturnType<TikTokSource['stats']> {
    return this.source.stats();
  }

  get reconnects(): number {
    return this.reconnectsValue;
  }

  get reconnectAttempts(): number {
    return this.reconnectAttemptsValue;
  }

  get reconnecting(): boolean {
    return Boolean(this.reconnectTimer);
  }

  get resolving(): boolean {
    return this.resolvingValue;
  }

  get stopping(): number {
    return this.stoppingValue;
  }

  resolve(streamer: StreamerConfig, options?: ResolveOptions): Promise<ResolvedStream> {
    return options ? this.resolver.resolve(streamer, options) : this.resolver.resolve(streamer);
  }

  invalidateCache(streamerOrHandle: StreamerConfig | string, mode: 'stream' | 'all' = 'stream'): void {
    this.resolver.invalidate?.(streamerOrHandle, mode);
  }

  start(
    streamer: StreamerConfig,
    stream: ResolvedStream,
    forceReencode: boolean,
    offset: number,
    seekSeconds = 0,
    forceCodecReencode = false,
  ): void {
    this.lastOutputTimeSeconds = null;
    if (forceCodecReencode) {
      this.source.start(streamer, stream, forceReencode, offset, seekSeconds, true);
    } else {
      this.source.start(streamer, stream, forceReencode, offset, seekSeconds);
    }
  }

  async stop(): Promise<void> {
    if (!this.source.running && !this.source.currentStreamer) return;
    const outTime = this.source.outputTimeSeconds;
    if (outTime !== null && Number.isFinite(outTime) && outTime >= 0) {
      this.lastOutputTimeSeconds = outTime;
    }
    this.stoppingValue += 1;
    try {
      await this.source.stop();
    } finally {
      this.stoppingValue -= 1;
    }
  }

  beginResolve(): void {
    this.resolvingValue = true;
  }

  endResolve(): void {
    this.resolvingValue = false;
  }

  incrementReconnects(): void {
    this.reconnectsValue += 1;
  }

  resetReconnectAttempts(): void {
    this.reconnectAttemptsValue = 0;
  }

  scheduleReconnect(delayMs: number | undefined, onReconnect: () => void): ReconnectSchedule | null {
    if (this.reconnectTimer) return null;
    this.reconnectAttemptsValue += 1;
    const delay = reconnectDelay(this.reconnectAttemptsValue, this.settings, delayMs);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      onReconnect();
    }, delay);
    this.reconnectTimer.unref?.();
    return { attempt: this.reconnectAttemptsValue, delayMs: delay };
  }

  clearReconnectTimer(): void {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = undefined;
  }

  nextOffset(): number {
    if (this.producerStartedAt === null) return this.producerOffset;
    const elapsed = Math.max(0, (Date.now() - this.producerStartedAt) / 1000);
    const sinkOut = this.sinkOutTimeSeconds?.();
    if (sinkOut !== null && sinkOut !== undefined && Number.isFinite(sinkOut) && sinkOut >= 0) {
      const buffered = Math.max(0, this.bufferSeconds?.() ?? 0);
      const sinkTimeline = sinkOut + buffered;
      const sourceTimeline = this.producerOffset + (this.lastOutputTimeSeconds ?? 0);
      const base = Math.max(sinkTimeline, sourceTimeline, this.producerOffset);
      const wallCap = this.producerOffset + elapsed + 1;
      return (
        Math.round(
          Math.max(this.producerOffset + 0.2, Math.min(wallCap, base + 0.5)) * 1000,
        ) / 1000
      );
    }
    // Cap the offset using actual produced media time when available so a
    // stalled/buffering source does not cause a multi-second PTS jump on switch.
    if (this.lastOutputTimeSeconds !== null) {
      const mediaElapsed = Math.min(elapsed, this.lastOutputTimeSeconds + 0.5);
      return Math.round((this.producerOffset + Math.max(0.2, mediaElapsed + 0.1)) * 1000) / 1000;
    }
    return Math.round((this.producerOffset + Math.max(2, elapsed + 1)) * 1000) / 1000;
  }

  markProducerStarted(offset: number): void {
    this.producerOffset = offset;
    this.producerStartedAt = Date.now();
    this.lastOutputTimeSeconds = null;
  }

  resetTimeline(): void {
    this.producerOffset = 0;
    this.producerStartedAt = null;
    this.lastOutputTimeSeconds = null;
  }
}
