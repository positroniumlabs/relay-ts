import { createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import type { Logger } from 'pino';
import type { MediaConfig } from '../config/loader.js';
import type { Settings } from '../config/schema.js';
import {
  buildSinkCommand,
  effectiveYoutubeRtmpUrl,
  youtubeUrls,
  type RelayEndpoint,
  type SinkOverlayInput,
  type SinkSoundboardInput,
} from '../source/ffmpeg.js';
import { ManagedProcess } from '../../utils/process.js';
import { FfmpegProgress } from '../../utils/ffmpeg-progress.js';
import { incMetric } from '../metrics.js';

import type { CompositorEngine } from '../relay/compositor.js';

export interface YouTubeSinkOptions {
  media: MediaConfig;
  settings: Settings;
  relay: RelayEndpoint;
  compositor?: CompositorEngine;
  logger: Logger;
  redact?: (text: string) => string;
  onExit?: (code: number | null, signal: NodeJS.Signals | null) => void;
  onUnhealthy?: (reason: string) => void;
  onSilenceChange?: (active: boolean, since: Date | null) => void;
}

const DTS_ERROR_WINDOW_MS = 15_000;
const DTS_ERROR_THRESHOLD = 10;
const MAX_BITRATE_SAMPLES = 12;

const IMPORTANT_STDERR = [
  'error',
  'failed',
  'refused',
  'unable',
  'broken pipe',
  'connection reset',
  'timed out',
  'no route',
  'invalid',
  'non-monotonous',
  'non monotonically',
  'rtmp_readpacket',
  'rtmp_write',
  'av_interleaved_write_frame',
  'write error',
];

export class YouTubeSink {
  private readonly options: YouTubeSinkOptions;
  private process?: ManagedProcess;
  private readonly progress = new FfmpegProgress();
  private startCount = 0;
  private lastError: string | null = null;
  private targetKey = '';
  private dtsErrors = 0;
  private recentDtsErrors: number[] = [];
  private unhealthyTriggered = false;
  private bitrateSamples: number[] = [];
  private silenceActive = false;
  private silenceSince: Date | null = null;
  private silenceCount = 0;
  private previewServer?: Server;
  private previewSocket?: Socket;
  private previewPort: number | null = null;
  private readonly previewSubscribers = new Set<(chunk: Buffer) => void>();
  private readonly tapBuckets: Array<{ sec: number; bytes: number }> = [];

  constructor(options: YouTubeSinkOptions) {
    this.options = options;
  }

  /**
   * Starts a loopback TCP listener so ffmpeg's tee muxer can tap the already
   * encoded program stream (video + overlays + soundboard) with zero re-encoding.
   * When no dashboard viewer is connected, incoming chunks are dropped immediately.
   */
  async startPreviewServer(): Promise<number> {
    if (this.previewServer && this.previewPort !== null) return this.previewPort;
    const server = createServer({ allowHalfOpen: false }, (socket) => {
      socket.setNoDelay(true);
      if (this.previewSocket && this.previewSocket !== socket) {
        this.previewSocket.destroy();
      }
      this.previewSocket = socket;
      socket.on('data', (chunk: Buffer) => {
        this.recordTapBytes(chunk.length);
        if (this.previewSubscribers.size === 0) return;
        for (const subscriber of this.previewSubscribers) {
          try {
            subscriber(chunk);
          } catch {
            /* a preview client must never affect the sink */
          }
        }
      });
      socket.on('error', () => {
        /* isolated from YouTube RTMP output */
      });
      socket.on('close', () => {
        if (this.previewSocket === socket) {
          this.previewSocket = undefined;
        }
      });
    });
    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error) => {
        server.off('listening', onListening);
        reject(error);
      };
      const onListening = () => {
        server.off('error', onError);
        resolve();
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(0, '127.0.0.1');
    });
    const addr = server.address() as AddressInfo | null;
    if (!addr || typeof addr.port !== 'number') {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      throw new Error('Programmvorschau-Port konnte nicht gebunden werden');
    }
    this.previewServer = server;
    this.previewPort = addr.port;
    return addr.port;
  }

  async stopPreviewServer(): Promise<void> {
    this.previewSocket?.destroy();
    this.previewSocket = undefined;
    this.previewPort = null;
    const server = this.previewServer;
    this.previewServer = undefined;
    if (!server) return;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  get hasPreviewTap(): boolean {
    return this.previewPort !== null;
  }

  subscribePreview(listener: (chunk: Buffer) => void): () => void {
    this.previewSubscribers.add(listener);
    return () => this.previewSubscribers.delete(listener);
  }

  private recordTapBytes(byteLength: number): void {
    if (byteLength <= 0) return;
    const sec = Math.floor(Date.now() / 1000);
    const last = this.tapBuckets[this.tapBuckets.length - 1];
    if (last && last.sec === sec) {
      last.bytes += byteLength;
    } else {
      this.tapBuckets.push({ sec, bytes: byteLength });
      while (this.tapBuckets.length > 6) {
        this.tapBuckets.shift();
      }
    }
  }

  /**
   * Computes output bitrate (kbps) from completed 1-second buckets on the tee
   * loopback tap. Used as a fallback because ffmpeg's `tee` muxer reports
   * `bitrate=N/A` on `-progress pipe:1`.
   */
  private measuredTapBitrateKbps(): number | null {
    if (!this.running || this.tapBuckets.length === 0) return null;
    const currentSec = Math.floor(Date.now() / 1000);
    const windowStartSec = Math.max(this.tapBuckets[0]!.sec, currentSec - 3);
    if (windowStartSec >= currentSec) return null;
    let totalBytes = 0;
    for (const bucket of this.tapBuckets) {
      if (bucket.sec >= windowStartSec && bucket.sec < currentSec) {
        totalBytes += bucket.bytes;
      }
    }
    const spanSec = currentSec - windowStartSec;
    if (spanSec <= 0) return null;
    return Math.round(((totalBytes * 8) / 1000 / spanSec) * 10) / 10;
  }

  /** Keeps the next start on the current settings after a settings update. */
  updateSettings(settings: Settings): void {
    this.options.settings = settings;
  }

  get running(): boolean {
    return this.process?.running ?? false;
  }

  get pid(): number | null {
    return this.process?.pid ?? null;
  }

  get bitrateKbps(): number | null {
    return this.progress.bitrateKbps ?? this.measuredTapBitrateKbps();
  }

  get outputTimeSeconds(): number | null {
    return this.progress.outTimeUs === null ? null : this.progress.outTimeUs / 1_000_000;
  }

  get lastProgressAt(): Date | null {
    return this.progress.lastUpdate;
  }

  get startedAt(): Date | null {
    return this.process?.startedAt ?? null;
  }

  get error(): string | null {
    return this.lastError;
  }

  start(
    key: string,
    overlayFilters: string[] = [],
    overlayInput?: SinkOverlayInput,
    logoInput?: SinkOverlayInput,
    soundboardInput?: SinkSoundboardInput,
  ): void {
    if (!key.trim()) throw new Error('YouTube-Stream-Key ist leer');
    if (this.process?.running) {
      if (this.targetKey === key) return;
      throw new Error('Sink läuft bereits mit einem anderen Key');
    }
    this.targetKey = key;
    this.progress.reset();
    this.lastError = null;
    this.dtsErrors = 0;
    this.recentDtsErrors = [];
    this.unhealthyTriggered = false;
    this.bitrateSamples = [];
    this.silenceActive = false;
    this.silenceSince = null;
    this.silenceCount = 0;
    this.tapBuckets.length = 0;
    const args = buildSinkCommand({
      media: this.options.media,
      settings: this.options.settings,
      key,
      relay: this.options.relay,
      overlayFilters,
      overlayInput,
      logoInput,
      soundboardInput,
      compositor: Boolean(this.options.compositor),
      previewEndpoint: this.previewPort !== null ? { host: '127.0.0.1', port: this.previewPort } : undefined,
    });
    // Validate URLs early (before spawning) and keep keys out of logs.
    youtubeUrls(this.options.media, key, effectiveYoutubeRtmpUrl(this.options.media, this.options.settings));
    const useCompositor = Boolean(this.options.compositor);
    const process = new ManagedProcess({
      name: 'youtube-sink',
      command: this.options.media.ffmpegBin,
      args,
      logger: this.options.logger,
      redact: this.options.redact,
      stdinMode: useCompositor ? 'pipe' : 'ignore',
      // Always reserve fd 3 (chat) and fd 4 (logo) so the overlay engines keep
      // stable pipe descriptors even when only one overlay is active.
      // fd 5 is reserved for the soundboard PCM stream when enabled.
      // fd 6 is reserved for the compositor PCM stream when enabled.
      extraPipes: useCompositor
        ? 4
        : soundboardInput
          ? 3
          : overlayInput || logoInput
            ? 2
            : 0,
      onLine: (line, stream) => {
        if (stream === 'stdout') {
          this.progress.push(line);
          const kbps = this.bitrateKbps;
          if (line.startsWith('progress=') && kbps !== null && kbps > 0) {
            this.bitrateSamples.push(kbps);
            if (this.bitrateSamples.length > MAX_BITRATE_SAMPLES) {
              this.bitrateSamples.shift();
            }
            // Clear transient mid-GOP decoder errors once the sink is encoding steadily.
            if (
              this.lastError?.includes('Error submitting packet to decoder') &&
              this.progress.fps !== null &&
              this.progress.fps > 0 &&
              this.startedAt &&
              Date.now() - this.startedAt.getTime() >= 10_000
            ) {
              this.lastError = null;
            }
          }
          return;
        }
        const lower = line.toLowerCase();
        if (IMPORTANT_STDERR.some((needle) => lower.includes(needle))) {
          this.lastError = line;
          this.options.logger.warn({ sink: true, line }, 'YouTube-Sink meldet ein Problem');
        } else {
          this.options.logger.debug({ sink: true, line }, 'ffmpeg sink');
        }
        if (lower.includes('silence_start:')) {
          if (!this.silenceActive) {
            this.silenceActive = true;
            this.silenceSince = new Date();
            this.silenceCount += 1;
            incMetric('sink_silence_events_total');
            this.options.logger.warn({ line }, 'Audio-Stille am YouTube-Sink erkannt');
            this.options.onSilenceChange?.(true, this.silenceSince);
          }
        } else if (lower.includes('silence_end:')) {
          if (this.silenceActive) {
            this.silenceActive = false;
            this.silenceSince = null;
            this.options.logger.info({ line }, 'Audio-Signal am YouTube-Sink wieder vorhanden');
            this.options.onSilenceChange?.(false, null);
          }
        }
        if (lower.includes('non-monotonous') || lower.includes('non monotonically')) {
          const now = Date.now();
          this.dtsErrors += 1;
          incMetric('sink_dts_errors_total');
          this.recentDtsErrors.push(now);
          const cutoff = now - DTS_ERROR_WINDOW_MS;
          while (this.recentDtsErrors.length > 0 && this.recentDtsErrors[0]! < cutoff) {
            this.recentDtsErrors.shift();
          }
          if (this.recentDtsErrors.length >= DTS_ERROR_THRESHOLD && !this.unhealthyTriggered) {
            this.unhealthyTriggered = true;
            this.options.onUnhealthy?.('Wiederholte DTS-Sprünge am YouTube-Sink');
          }
        }
      },
      onExit: (code, signal) => {
        this.options.compositor?.disconnectSink();
        this.options.logger.warn({ code, signal }, 'YouTube-Sink beendet');
        this.options.onExit?.(code, signal);
      },
    });
    this.process = process;
    this.startCount += 1;
    process.start();
    if (this.options.compositor) {
      this.options.compositor.attachSink(process.stdin, process.extraStream(6));
    }
    this.options.logger.info({
      key: '***',
      urls: youtubeUrls(this.options.media, key, effectiveYoutubeRtmpUrl(this.options.media, this.options.settings)).length,
    }, 'YouTube-Sink gestartet');
  }

  async stop(): Promise<void> {
    this.options.compositor?.disconnectSink();
    const process = this.process;
    this.process = undefined;
    this.targetKey = '';
    this.tapBuckets.length = 0;
    if (process) await process.stop();
  }

  overlayStream(): NodeJS.WritableStream | null {
    return this.process?.extraStream(3) ?? null;
  }

  logoStream(): NodeJS.WritableStream | null {
    return this.process?.extraStream(4) ?? null;
  }

  soundboardStream(): NodeJS.WritableStream | null {
    return this.process?.extraStream(5) ?? null;
  }

  stats(): {
    running: boolean;
    pid: number | null;
    bitrateKbps: number | null;
    targetBitrateKbps: number;
    fps: number | null;
    droppedFrames: number;
    speed: string | null;
    lastProgressAt: Date | null;
    restarts: number;
    dtsErrors: number;
    bitrateDriftPercent: number | null;
    silenceActive: boolean;
    silenceSince: Date | null;
    silenceCount: number;
    lastError: string | null;
  } {
    const targetBitrateKbps = this.options.settings.video.video_bitrate;
    let bitrateDriftPercent: number | null = null;
    if (this.bitrateSamples.length > 0 && targetBitrateKbps > 0) {
      const avg =
        this.bitrateSamples.reduce((sum, sample) => sum + sample, 0) / this.bitrateSamples.length;
      bitrateDriftPercent = Math.round(((avg - targetBitrateKbps) / targetBitrateKbps) * 100);
    }
    return {
      running: this.running,
      pid: this.pid,
      bitrateKbps: this.bitrateKbps,
      targetBitrateKbps,
      fps: this.progress.fps,
      droppedFrames: this.progress.droppedFrames,
      speed: this.progress.speed,
      lastProgressAt: this.progress.lastUpdate,
      restarts: Math.max(0, this.startCount - 1),
      dtsErrors: this.dtsErrors,
      bitrateDriftPercent,
      silenceActive: this.silenceActive,
      silenceSince: this.silenceSince,
      silenceCount: this.silenceCount,
      lastError: this.lastError,
    };
  }
}
