import { createServer, type Server, type Socket } from 'node:net';
import type { Logger } from 'pino';

export interface CompositorOptions {
  host: string;
  videoPort: number;
  audioPort: number;
  width: number;
  height: number;
  fps: number;
  delaySeconds?: number;
  enabled?: boolean;
  logger: Logger;
  autoTick?: boolean;
}

interface DelayedVideoFrame {
  at: number;
  frame: Buffer;
}

interface DelayedAudioChunk {
  at: number;
  data: Buffer;
}

const AUDIO_SAMPLE_RATE = 48_000;
const AUDIO_CHANNELS = 2;
const AUDIO_BYTES_PER_SAMPLE = 2;
const AUDIO_TICK_MS = 20;
export const COMPOSITOR_AUDIO_FRAME_BYTES =
  (AUDIO_SAMPLE_RATE * AUDIO_CHANNELS * AUDIO_BYTES_PER_SAMPLE * AUDIO_TICK_MS) / 1000; // 3840

const MAX_LIVE_AUDIO_BYTES = COMPOSITOR_AUDIO_FRAME_BYTES * 25; // 500 ms max jitter buffer
const MAX_VIDEO_BACKPRESSURE_FRAMES = 4;
const MAX_AUDIO_BACKPRESSURE_FRAMES = 10;

function makeBlackYuv420pFrame(width: number, height: number): Buffer {
  const ySize = width * height;
  const uvSize = ySize >> 1;
  const buf = Buffer.allocUnsafe(ySize + uvSize);
  buf.fill(16, 0, ySize); // Broadcast black Y=16
  buf.fill(128, ySize); // Neutral chroma U/V=128
  return buf;
}

/**
 * OBS-style continuous frame & PCM compositor.
 *
 * Sources push raw YUV420p video frames and 48 kHz stereo s16le PCM over local
 * TCP sockets. The compositor ticks at a strict, drift-compensated wall-clock
 * cadence (1000/fps ms for video, 20 ms for audio) and feeds the YouTubeSink
 * with monotonic, gap-free raw streams. If a source stalls, disconnects, or
 * switches, the compositor holds the last valid frame and emits silence so
 * the encoder and RTMP connection never see PTS jumps or mid-GOP breaks.
 */
export class CompositorEngine {
  private readonly options: CompositorOptions;
  private width: number;
  private height: number;
  private fps: number;
  private frameBytes: number;
  private blackFrame: Buffer;
  private delaySeconds: number;
  private enabled: boolean;

  private videoServer?: Server;
  private audioServer?: Server;
  private videoSource?: Socket;
  private audioSource?: Socket;
  private activeVideoPort: number;
  private activeAudioPort: number;

  private sinkVideo: NodeJS.WritableStream | null = null;
  private sinkAudio: NodeJS.WritableStream | null = null;

  private videoAccum: Buffer = Buffer.alloc(0);
  private latestFrame: Buffer | null = null;
  private delayedVideo: DelayedVideoFrame[] = [];

  private audioQueue: Buffer[] = [];
  private audioQueueBytes = 0;
  private delayedAudio: DelayedAudioChunk[] = [];
  private readonly silenceFrame = Buffer.alloc(COMPOSITOR_AUDIO_FRAME_BYTES, 0);

  private videoTimer?: NodeJS.Timeout;
  private audioTimer?: NodeJS.Timeout;
  private videoTickOrigin = 0;
  private videoTickCount = 0;
  private audioTickOrigin = 0;
  private audioTickCount = 0;

  private lastVideoDataAt: Date | null = null;
  private lastAudioDataAt: Date | null = null;
  private framesIn = 0;
  private framesOut = 0;
  private framesHeld = 0;
  private audioUnderruns = 0;

  constructor(options: CompositorOptions) {
    this.options = options;
    this.width = Math.max(2, Math.round(options.width / 2) * 2);
    this.height = Math.max(2, Math.round(options.height / 2) * 2);
    this.fps = Math.max(1, Math.round(options.fps));
    this.frameBytes = (this.width * this.height * 3) >> 1;
    this.blackFrame = makeBlackYuv420pFrame(this.width, this.height);
    this.delaySeconds = options.enabled !== false ? Math.max(0, options.delaySeconds ?? 0) : 0;
    this.enabled = options.enabled ?? true;
    this.activeVideoPort = options.videoPort;
    this.activeAudioPort = options.audioPort;
  }

  get videoPort(): number {
    return this.activeVideoPort;
  }

  get audioPort(): number {
    return this.activeAudioPort;
  }

  get lastDataAt(): Date | null {
    if (!this.lastVideoDataAt) return this.lastAudioDataAt;
    if (!this.lastAudioDataAt) return this.lastVideoDataAt;
    return this.lastVideoDataAt > this.lastAudioDataAt ? this.lastVideoDataAt : this.lastAudioDataAt;
  }

  async start(): Promise<void> {
    this.videoServer = createServer({ allowHalfOpen: false }, (socket) =>
      this.handleVideoSource(socket),
    );
    this.audioServer = createServer({ allowHalfOpen: false }, (socket) =>
      this.handleAudioSource(socket),
    );

    await Promise.all([
      this.listenServer(this.videoServer, this.options.videoPort, (port) => {
        this.activeVideoPort = port;
      }),
      this.listenServer(this.audioServer, this.options.audioPort, (port) => {
        this.activeAudioPort = port;
      }),
    ]);

    if (this.options.autoTick !== false) {
      this.startTickers();
    }

    this.options.logger.info(
      {
        videoPort: this.activeVideoPort,
        audioPort: this.activeAudioPort,
        resolution: `${this.width}x${this.height}`,
        fps: this.fps,
        delaySeconds: this.delaySeconds,
      },
      'OBS-Compositor gestartet',
    );
  }

  private listenServer(
    server: Server,
    port: number,
    onPort: (assigned: number) => void,
  ): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const onError = (error: Error) => {
        server.off('listening', onListening);
        reject(error);
      };
      const onListening = () => {
        server.off('error', onError);
        const addr = server.address();
        if (addr && typeof addr === 'object') onPort(addr.port);
        resolve();
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(port, this.options.host);
    });
  }

  async stop(): Promise<void> {
    this.stopTickers();
    this.disconnectSink();
    this.videoSource?.destroy();
    this.audioSource?.destroy();
    this.videoSource = undefined;
    this.audioSource = undefined;
    await Promise.all([
      this.closeServer(this.videoServer),
      this.closeServer(this.audioServer),
    ]);
    this.videoServer = undefined;
    this.audioServer = undefined;
  }

  private closeServer(server?: Server): Promise<void> {
    if (!server) return Promise.resolve();
    return new Promise<void>((resolve) => server.close(() => resolve()));
  }

  attachSink(videoStream: NodeJS.WritableStream | null, audioStream: NodeJS.WritableStream | null): void {
    this.sinkVideo = videoStream;
    this.sinkAudio = audioStream;
    videoStream?.on('error', () => {
      if (this.sinkVideo === videoStream) this.sinkVideo = null;
    });
    audioStream?.on('error', () => {
      if (this.sinkAudio === audioStream) this.sinkAudio = null;
    });
  }

  disconnectSink(): void {
    this.sinkVideo = null;
    this.sinkAudio = null;
  }

  updateFormat(width: number, height: number, fps: number): void {
    const w = Math.max(2, Math.round(width / 2) * 2);
    const h = Math.max(2, Math.round(height / 2) * 2);
    const nextFps = Math.max(1, Math.round(fps));
    const formatChanged = w !== this.width || h !== this.height;
    const fpsChanged = nextFps !== this.fps;
    this.width = w;
    this.height = h;
    this.fps = nextFps;
    if (formatChanged) {
      this.frameBytes = (w * h * 3) >> 1;
      this.blackFrame = makeBlackYuv420pFrame(w, h);
      this.videoAccum = Buffer.alloc(0);
      this.latestFrame = null;
      this.delayedVideo.length = 0;
    }
    if (fpsChanged && this.options.autoTick !== false && this.videoTimer) {
      this.stopTickers();
      this.startTickers();
    }
  }

  setDelay(seconds: number, enabled = this.enabled): void {
    this.enabled = enabled;
    this.delaySeconds = enabled ? Math.max(0, seconds) : 0;
    if (this.delaySeconds === 0) {
      this.flushDelayQueues();
    }
  }

  reset(): void {
    this.videoAccum = Buffer.alloc(0);
    this.latestFrame = null;
    this.delayedVideo.length = 0;
    this.audioQueue.length = 0;
    this.audioQueueBytes = 0;
    this.delayedAudio.length = 0;
  }

  private flushDelayQueues(): void {
    if (this.delayedVideo.length > 0) {
      this.latestFrame = this.delayedVideo[this.delayedVideo.length - 1]!.frame;
      this.delayedVideo.length = 0;
    }
    while (this.delayedAudio.length > 0) {
      const item = this.delayedAudio.shift()!;
      this.pushAudioBytes(item.data);
    }
  }

  private handleVideoSource(socket: Socket): void {
    socket.setNoDelay(true);
    if (this.videoSource && this.videoSource !== socket) {
      this.videoSource.destroy();
    }
    this.videoSource = socket;
    this.videoAccum = Buffer.alloc(0);
    socket.on('data', (chunk: Buffer) => this.pushVideoBytes(chunk));
    socket.on('error', () => {
      /* source disconnects are handled cleanly by frame-hold */
    });
    socket.on('close', () => {
      if (this.videoSource === socket) {
        this.videoSource = undefined;
        this.videoAccum = Buffer.alloc(0);
      }
    });
  }

  private handleAudioSource(socket: Socket): void {
    socket.setNoDelay(true);
    if (this.audioSource && this.audioSource !== socket) {
      this.audioSource.destroy();
    }
    this.audioSource = socket;
    socket.on('data', (chunk: Buffer) => this.ingestAudio(chunk));
    socket.on('error', () => {
      /* source disconnects are handled cleanly by silence-fill */
    });
    socket.on('close', () => {
      if (this.audioSource === socket) {
        this.audioSource = undefined;
      }
    });
  }

  /** Exposed for deterministic unit tests. */
  pushVideoBytes(chunk: Buffer, now = Date.now()): void {
    if (chunk.length === 0) return;
    this.lastVideoDataAt = new Date(now);
    const combined = this.videoAccum.length > 0 ? Buffer.concat([this.videoAccum, chunk]) : chunk;
    let offset = 0;
    while (offset + this.frameBytes <= combined.length) {
      const frame = Buffer.from(combined.subarray(offset, offset + this.frameBytes));
      offset += this.frameBytes;
      this.framesIn += 1;
      if (this.delaySeconds > 0) {
        this.delayedVideo.push({ at: now, frame });
        const maxFrames = Math.max(30, Math.ceil((this.delaySeconds + 5) * this.fps));
        if (this.delayedVideo.length > maxFrames) {
          this.delayedVideo.shift();
        }
      } else {
        this.latestFrame = frame;
      }
    }
    this.videoAccum = offset < combined.length ? Buffer.from(combined.subarray(offset)) : Buffer.alloc(0);
  }

  /** Exposed for deterministic unit tests. */
  ingestAudio(chunk: Buffer, now = Date.now()): void {
    if (chunk.length === 0) return;
    this.lastAudioDataAt = new Date(now);
    if (this.delaySeconds > 0) {
      this.delayedAudio.push({ at: now, data: Buffer.from(chunk) });
      const maxDelayMs = (this.delaySeconds + 5) * 1000;
      while (this.delayedAudio.length > 0 && now - this.delayedAudio[0]!.at > maxDelayMs) {
        this.delayedAudio.shift();
      }
      return;
    }
    this.pushAudioBytes(chunk);
  }

  private pushAudioBytes(chunk: Buffer): void {
    this.audioQueue.push(chunk);
    this.audioQueueBytes += chunk.length;
    const maxBytes =
      this.delaySeconds > 0
        ? Math.max(MAX_LIVE_AUDIO_BYTES, COMPOSITOR_AUDIO_FRAME_BYTES * 100)
        : MAX_LIVE_AUDIO_BYTES;
    while (this.audioQueueBytes > maxBytes && this.audioQueue.length > 1) {
      const dropped = this.audioQueue.shift()!;
      this.audioQueueBytes -= dropped.length;
    }
  }

  private startTickers(): void {
    const videoIntervalMs = 1000 / this.fps;
    this.videoTickOrigin = Date.now();
    this.videoTickCount = 0;
    const scheduleVideo = () => {
      this.videoTickCount += 1;
      const target = this.videoTickOrigin + this.videoTickCount * videoIntervalMs;
      const delay = Math.max(1, Math.round(target - Date.now()));
      this.videoTimer = setTimeout(() => {
        this.tickVideo();
        scheduleVideo();
      }, delay);
      this.videoTimer.unref?.();
    };
    scheduleVideo();

    this.audioTickOrigin = Date.now();
    this.audioTickCount = 0;
    const scheduleAudio = () => {
      this.audioTickCount += 1;
      const target = this.audioTickOrigin + this.audioTickCount * AUDIO_TICK_MS;
      const delay = Math.max(1, Math.round(target - Date.now()));
      this.audioTimer = setTimeout(() => {
        this.tickAudio();
        scheduleAudio();
      }, delay);
      this.audioTimer.unref?.();
    };
    scheduleAudio();
  }

  private stopTickers(): void {
    if (this.videoTimer) clearTimeout(this.videoTimer);
    if (this.audioTimer) clearTimeout(this.audioTimer);
    this.videoTimer = undefined;
    this.audioTimer = undefined;
  }

  /** Exposed for deterministic unit tests. */
  tickVideo(now = Date.now()): void {
    if (this.delaySeconds > 0) {
      const delayMs = this.delaySeconds * 1000;
      while (this.delayedVideo.length > 0 && now - this.delayedVideo[0]!.at >= delayMs) {
        this.latestFrame = this.delayedVideo.shift()!.frame;
      }
    }
    const stream = this.sinkVideo;
    if (!stream || (stream as { destroyed?: boolean }).destroyed) return;
    const writableLen = (stream as { writableLength?: number }).writableLength ?? 0;
    if (writableLen > this.frameBytes * MAX_VIDEO_BACKPRESSURE_FRAMES) return;

    const frame = this.latestFrame ?? this.blackFrame;
    if (!this.latestFrame) {
      this.framesHeld += 1;
    }
    try {
      stream.write(frame);
      this.framesOut += 1;
    } catch {
      this.sinkVideo = null;
    }
  }

  /** Exposed for deterministic unit tests. */
  tickAudio(now = Date.now()): void {
    if (this.delaySeconds > 0) {
      const delayMs = this.delaySeconds * 1000;
      while (this.delayedAudio.length > 0 && now - this.delayedAudio[0]!.at >= delayMs) {
        this.pushAudioBytes(this.delayedAudio.shift()!.data);
      }
    }
    const stream = this.sinkAudio;
    if (!stream || (stream as { destroyed?: boolean }).destroyed) return;
    const writableLen = (stream as { writableLength?: number }).writableLength ?? 0;
    if (writableLen > COMPOSITOR_AUDIO_FRAME_BYTES * MAX_AUDIO_BACKPRESSURE_FRAMES) return;

    const out = this.popAudioFrame();
    try {
      stream.write(out);
    } catch {
      this.sinkAudio = null;
    }
  }

  private popAudioFrame(): Buffer {
    if (this.audioQueueBytes < COMPOSITOR_AUDIO_FRAME_BYTES) {
      this.audioUnderruns += 1;
      if (this.audioQueueBytes === 0) return this.silenceFrame;
      // Drain partial tail padded with silence
      const out = Buffer.alloc(COMPOSITOR_AUDIO_FRAME_BYTES, 0);
      let offset = 0;
      while (this.audioQueue.length > 0) {
        const chunk = this.audioQueue.shift()!;
        chunk.copy(out, offset);
        offset += chunk.length;
      }
      this.audioQueueBytes = 0;
      return out;
    }

    const first = this.audioQueue[0]!;
    if (first.length === COMPOSITOR_AUDIO_FRAME_BYTES) {
      this.audioQueue.shift();
      this.audioQueueBytes -= COMPOSITOR_AUDIO_FRAME_BYTES;
      return first;
    }

    const out = Buffer.allocUnsafe(COMPOSITOR_AUDIO_FRAME_BYTES);
    let needed = COMPOSITOR_AUDIO_FRAME_BYTES;
    let offset = 0;
    while (needed > 0 && this.audioQueue.length > 0) {
      const head = this.audioQueue[0]!;
      if (head.length <= needed) {
        head.copy(out, offset);
        offset += head.length;
        needed -= head.length;
        this.audioQueue.shift();
      } else {
        head.copy(out, offset, 0, needed);
        this.audioQueue[0] = head.subarray(needed);
        offset += needed;
        needed = 0;
      }
    }
    this.audioQueueBytes -= COMPOSITOR_AUDIO_FRAME_BYTES;
    return out;
  }

  stats(): {
    videoConnected: boolean;
    audioConnected: boolean;
    sinkAttached: boolean;
    framesIn: number;
    framesOut: number;
    framesHeld: number;
    audioUnderruns: number;
    audioQueueBytes: number;
    delaySeconds: number;
  } {
    return {
      videoConnected: Boolean(this.videoSource && !this.videoSource.destroyed),
      audioConnected: Boolean(this.audioSource && !this.audioSource.destroyed),
      sinkAttached: Boolean(this.sinkVideo && this.sinkAudio),
      framesIn: this.framesIn,
      framesOut: this.framesOut,
      framesHeld: this.framesHeld,
      audioUnderruns: this.audioUnderruns,
      audioQueueBytes: this.audioQueueBytes,
      delaySeconds: this.delaySeconds,
    };
  }
}
