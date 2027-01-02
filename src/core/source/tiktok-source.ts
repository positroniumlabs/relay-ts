import type { Logger } from 'pino';
import type { MediaConfig } from '../config/loader.js';
import type { Settings, StreamerConfig } from '../config/schema.js';
import { ManagedProcess } from '../../utils/process.js';
import { FfmpegProgress } from '../../utils/ffmpeg-progress.js';
import {
  buildSourceCommand,
  type CompositorEndpoint,
  type RelayEndpoint,
} from './ffmpeg.js';
import type { ResolvedStream } from './tiktok.js';

export interface TikTokSourceOptions {
  media: MediaConfig;
  settings: Settings;
  relay: RelayEndpoint;
  compositor?: CompositorEndpoint;
  compositorTargetSize?: { width: number; height: number };
  compositorOnly?: boolean;
  loop?: boolean;
  logger: Logger;
  redact?: (text: string) => string;
  onProducerStart?: (id: string) => void;
  onExit?: (code: number | null, signal: NodeJS.Signals | null) => void;
  onCodecProblem?: (line: string) => void;
  onSourceDimensions?: (width: number, height: number) => void;
}

const CODEC_PROBLEMS = [
  'could not find codec parameters',
  'unknown decoder',
  'non-existing pps',
  'invalid data found',
  'unsupported codec',
  'decoder not found',
  'error while decoding',
];

const IMPORTANT_STDERR = [
  'error',
  'failed',
  'forbidden',
  'unauthorized',
  'timed out',
  'connection reset',
  'connection refused',
  'server returned 4',
  'server returned 5',
  'no route',
];

export class TikTokSource {
  private readonly options: TikTokSourceOptions;
  private process?: ManagedProcess;
  private readonly progress = new FfmpegProgress();
  private streamer?: StreamerConfig;
  private stream?: ResolvedStream;
  private forceReencode = false;
  private lastError: string | null = null;

  constructor(options: TikTokSourceOptions) {
    this.options = options;
  }

  get running(): boolean {
    return this.process?.running ?? false;
  }

  get pid(): number | null {
    return this.process?.pid ?? null;
  }

  get resolved(): ResolvedStream | null {
    return this.stream ?? null;
  }

  get currentStreamer(): StreamerConfig | null {
    return this.streamer ?? null;
  }

  get bitrateKbps(): number | null {
    return this.progress.bitrateKbps;
  }

  get outputTimeSeconds(): number | null {
    return this.progress.outTimeUs === null ? null : this.progress.outTimeUs / 1_000_000;
  }

  get startedAt(): Date | null {
    return this.process?.startedAt ?? null;
  }

  get error(): string | null {
    return this.lastError;
  }

  updateSettings(settings: Settings): void {
    this.options.settings = settings;
  }

  setCompositorTargetSize(size?: { width: number; height: number }): void {
    this.options.compositorTargetSize = size;
  }

  start(
    streamer: StreamerConfig,
    stream: ResolvedStream,
    forceReencode = false,
    timestampOffset = 0,
    seekSeconds = 0,
    forceCodecReencode = false,
  ): void {
    if (this.process?.running) throw new Error('Quelle läuft bereits');
    this.streamer = streamer;
    this.stream = stream;
    this.forceReencode = forceReencode;
    this.progress.reset();
    this.lastError = null;
    const args = buildSourceCommand({
      media: this.options.media,
      settings: this.options.settings,
      streamer,
      stream,
      relay: this.options.relay,
      compositor: this.options.compositor,
      compositorTargetSize: this.options.compositorTargetSize,
      compositorOnly: this.options.compositorOnly,
      loop: this.options.loop,
      forceReencode,
      forceCodecReencode,
      timestampOffset,
      seekSeconds,
    });
    let reportedDimensions = false;
    let codecProblemReported = false;
    const process = new ManagedProcess({
      name: `source-${streamer.id}`,
      command: this.options.media.ffmpegBin,
      args,
      logger: this.options.logger,
      redact: this.options.redact,
      onLine: (line, streamType) => {
        if (streamType === 'stdout') {
          this.progress.push(line);
          return;
        }
        if (!reportedDimensions && /^\s*Stream #0:\d+.*Video:/.test(line)) {
          const dimMatch = /\b(\d{2,5})x(\d{2,5})\b/.exec(line);
          if (dimMatch) {
            const w = Number(dimMatch[1]);
            const h = Number(dimMatch[2]);
            if (w > 0 && h > 0) {
              reportedDimensions = true;
              this.options.onSourceDimensions?.(w, h);
            }
          }
        }
        const lower = line.toLowerCase();
        // Live FLV streams often lack width/height until the first SPS/PPS tag arrives;
        // killing ffmpeg on this probe notice causes needless restart loops.
        const isFlvProbeNotice =
          lower.includes('could not find codec parameters') &&
          lower.includes('video: h264') &&
          lower.includes('unspecified size');
        if (
          !isFlvProbeNotice &&
          !codecProblemReported &&
          CODEC_PROBLEMS.some((needle) => lower.includes(needle))
        ) {
          codecProblemReported = true;
          this.lastError = line;
          if (!forceCodecReencode && streamer.video_mode !== 'reencode' && stream.isH264) {
            this.options.onCodecProblem?.(line);
          } else {
            this.options.logger.warn(
              { source: streamer.id, line },
              'Quell-Codec-Warnung (Re-Encoding bereits aktiv)',
            );
          }
          return;
        }
        if (IMPORTANT_STDERR.some((needle) => lower.includes(needle))) {
          this.lastError = line;
          this.options.logger.warn({ source: streamer.id, line }, 'Quelle meldet ein Problem');
        } else {
          this.options.logger.debug({ source: streamer.id, line }, 'ffmpeg Quelle');
        }
      },
      onExit: (code, signal) => {
        this.options.logger.warn({ code, signal, streamer: streamer.id }, 'Stream-Quelle beendet');
        this.options.onExit?.(code, signal);
      },
    });
    this.process = process;
    this.options.onProducerStart?.(streamer.id);
    process.start();
    this.options.logger.info(
      {
        streamer: streamer.id,
        vcodec: stream.vcodec,
        height: stream.height,
        reencode: Boolean(
          (!this.options.compositor && forceReencode) ||
            forceCodecReencode ||
            streamer.video_mode === 'reencode' ||
            !stream.isH264,
        ),
      },
      'Stream-Quelle gestartet',
    );
  }

  async stop(): Promise<void> {
    const process = this.process;
    this.process = undefined;
    if (process) await process.stop(1500);
    this.streamer = undefined;
    this.stream = undefined;
  }

  stats(): {
    pid: number | null;
    running: boolean;
    bitrateKbps: number | null;
    lastError: string | null;
    forceReencode: boolean;
    fps: number | null;
    lastProgressAt: Date | null;
  } {
    return {
      pid: this.pid,
      running: this.running,
      bitrateKbps: this.progress.bitrateKbps,
      lastError: this.lastError,
      forceReencode: this.forceReencode,
      fps: this.progress.fps,
      lastProgressAt: this.progress.lastUpdate,
    };
  }
}
