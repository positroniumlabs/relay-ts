import { createServer, type Server, type Socket } from 'node:net';
import { yuv420pByteLength, type RawVideoFrame } from './frame-mixer.js';

export interface MultiViewSlotEndpoint {
  index: number;
  host: string;
  videoPort: number;
  audioPort: number;
}

export interface MultiViewSlotTelemetry {
  index: number;
  videoConnected: boolean;
  audioConnected: boolean;
  lastDataAt: Date | null;
  framesIn: number;
  audioUnderruns: number;
  width: number;
  height: number;
}

const AUDIO_FRAME_BYTES = 3840; // 48 kHz * 2 ch * 2 B * 20 ms
const MAX_SLOT_AUDIO_BYTES = AUDIO_FRAME_BYTES * 20; // 400 ms bounded jitter queue

function evenDim(n: number): number {
  return Math.max(2, Math.floor(n / 2) * 2);
}

/**
 * Lightweight, lazy-allocated TCP ingestion buffer for secondary MultiView slots (1..3).
 * Allocates zero frame/audio memory until data actually arrives, and releases it on reset().
 */
export class SecondarySlotBuffer {
  private readonly host: string;
  readonly index: number;
  private width: number;
  private height: number;
  private frameBytes: number;

  private videoServer?: Server;
  private audioServer?: Server;
  private videoSource?: Socket;
  private audioSource?: Socket;
  private activeVideoPort = 0;
  private activeAudioPort = 0;

  private videoScratch: Buffer | null = null;
  private videoFill = 0;
  private latestFrame: Buffer | null = null;
  private spareFrame: Buffer | null = null;

  private audioQueue: Buffer[] = [];
  private audioQueueBytes = 0;
  private audioScratch: Buffer | null = null;

  private lastVideoDataAt: Date | null = null;
  private lastAudioDataAt: Date | null = null;
  private framesIn = 0;
  private audioUnderruns = 0;

  constructor(options: { index: number; host: string; width: number; height: number }) {
    this.index = options.index;
    this.host = options.host;
    this.width = evenDim(options.width);
    this.height = evenDim(options.height);
    this.frameBytes = yuv420pByteLength(this.width, this.height);
  }

  get endpoint(): MultiViewSlotEndpoint {
    return {
      index: this.index,
      host: this.host,
      videoPort: this.activeVideoPort,
      audioPort: this.activeAudioPort,
    };
  }

  async start(): Promise<MultiViewSlotEndpoint> {
    if (this.videoServer && this.audioServer) return this.endpoint;

    this.videoServer = createServer({ allowHalfOpen: false }, (socket) =>
      this.handleVideoSocket(socket),
    );
    this.audioServer = createServer({ allowHalfOpen: false }, (socket) =>
      this.handleAudioSocket(socket),
    );

    await Promise.all([
      this.listen(this.videoServer, (port) => {
        this.activeVideoPort = port;
      }),
      this.listen(this.audioServer, (port) => {
        this.activeAudioPort = port;
      }),
    ]);

    return this.endpoint;
  }

  private listen(server: Server, onPort: (port: number) => void): Promise<void> {
    return new Promise((resolve, reject) => {
      const onError = (err: Error) => {
        server.off('listening', onListening);
        reject(err);
      };
      const onListening = () => {
        server.off('error', onError);
        const addr = server.address();
        if (addr && typeof addr === 'object') onPort(addr.port);
        resolve();
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(0, this.host);
    });
  }

  private handleVideoSocket(socket: Socket): void {
    this.videoSource?.destroy();
    this.videoSource = socket;
    socket.setNoDelay(true);
    this.videoFill = 0;

    socket.on('data', (chunk: Buffer) => this.pushVideoBytes(chunk));
    socket.on('error', () => {
      // Expected on source disconnect/reconnect
    });
    socket.on('close', () => {
      if (this.videoSource === socket) {
        this.videoSource = undefined;
        this.videoFill = 0;
      }
    });
  }

  private handleAudioSocket(socket: Socket): void {
    this.audioSource?.destroy();
    this.audioSource = socket;
    socket.setNoDelay(true);

    socket.on('data', (chunk: Buffer) => this.pushAudioBytes(chunk));
    socket.on('error', () => {
      // Expected on source disconnect/reconnect
    });
    socket.on('close', () => {
      if (this.audioSource === socket) {
        this.audioSource = undefined;
      }
    });
  }

  setDimensions(width: number, height: number): void {
    const w = evenDim(width);
    const h = evenDim(height);
    if (w === this.width && h === this.height) return;
    this.width = w;
    this.height = h;
    this.frameBytes = yuv420pByteLength(w, h);
    this.videoScratch = null;
    this.videoFill = 0;
    this.latestFrame = null;
    this.spareFrame = null;
  }

  pushVideoBytes(chunk: Buffer): void {
    if (chunk.length === 0) return;
    this.lastVideoDataAt = new Date();
    if (!this.videoScratch || this.videoScratch.length !== this.frameBytes) {
      this.videoScratch = Buffer.allocUnsafe(this.frameBytes);
      this.videoFill = 0;
    }

    let offset = 0;
    while (offset < chunk.length) {
      const remaining = this.frameBytes - this.videoFill;
      const toCopy = Math.min(remaining, chunk.length - offset);
      chunk.copy(this.videoScratch, this.videoFill, offset, offset + toCopy);
      this.videoFill += toCopy;
      offset += toCopy;
      if (this.videoFill === this.frameBytes) {
        const completed = this.videoScratch;
        const previous = this.latestFrame;
        this.latestFrame = completed;
        this.videoScratch =
          this.spareFrame && this.spareFrame.length === this.frameBytes
            ? this.spareFrame
            : Buffer.allocUnsafe(this.frameBytes);
        this.spareFrame = previous && previous.length === this.frameBytes ? previous : null;
        this.videoFill = 0;
        this.framesIn += 1;
      }
    }
  }

  pushAudioBytes(chunk: Buffer): void {
    if (chunk.length === 0) return;
    this.lastAudioDataAt = new Date();
    const copy = Buffer.from(chunk);
    this.audioQueue.push(copy);
    this.audioQueueBytes += copy.length;

    while (this.audioQueueBytes > MAX_SLOT_AUDIO_BYTES && this.audioQueue.length > 0) {
      const dropped = this.audioQueue.shift()!;
      this.audioQueueBytes -= dropped.length;
    }
  }

  getLatestVideoFrame(): RawVideoFrame | null {
    if (!this.latestFrame || this.latestFrame.length < this.frameBytes) return null;
    return { width: this.width, height: this.height, data: this.latestFrame };
  }

  popAudioFrame(): Buffer | null {
    if (this.audioQueueBytes < AUDIO_FRAME_BYTES) {
      if (this.audioQueueBytes > 0) {
        if (!this.audioScratch) this.audioScratch = Buffer.alloc(AUDIO_FRAME_BYTES, 0);
        else this.audioScratch.fill(0);
        let offset = 0;
        while (this.audioQueue.length > 0) {
          const chunk = this.audioQueue.shift()!;
          chunk.copy(this.audioScratch, offset);
          offset += chunk.length;
        }
        this.audioQueueBytes = 0;
        this.audioUnderruns += 1;
        return this.audioScratch;
      }
      this.audioUnderruns += 1;
      return null;
    }

    const first = this.audioQueue[0]!;
    if (first.length === AUDIO_FRAME_BYTES) {
      this.audioQueue.shift();
      this.audioQueueBytes -= AUDIO_FRAME_BYTES;
      return first;
    }

    if (!this.audioScratch) this.audioScratch = Buffer.allocUnsafe(AUDIO_FRAME_BYTES);
    let needed = AUDIO_FRAME_BYTES;
    let offset = 0;
    while (needed > 0 && this.audioQueue.length > 0) {
      const head = this.audioQueue[0]!;
      if (head.length <= needed) {
        head.copy(this.audioScratch, offset);
        offset += head.length;
        needed -= head.length;
        this.audioQueue.shift();
      } else {
        head.copy(this.audioScratch, offset, 0, needed);
        this.audioQueue[0] = head.subarray(needed);
        offset += needed;
        needed = 0;
      }
    }
    this.audioQueueBytes -= AUDIO_FRAME_BYTES;
    return this.audioScratch;
  }

  /** Frees all buffered frame/audio memory and disconnects active sockets. */
  reset(): void {
    this.videoSource?.destroy();
    this.audioSource?.destroy();
    this.videoSource = undefined;
    this.audioSource = undefined;
    this.videoScratch = null;
    this.videoFill = 0;
    this.latestFrame = null;
    this.spareFrame = null;
    this.audioQueue = [];
    this.audioQueueBytes = 0;
    this.audioScratch = null;
    this.lastVideoDataAt = null;
    this.lastAudioDataAt = null;
  }

  async stop(): Promise<void> {
    this.reset();
    const close = (srv?: Server) =>
      new Promise<void>((resolve) => {
        if (!srv) return resolve();
        srv.close(() => resolve());
      });
    await Promise.all([close(this.videoServer), close(this.audioServer)]);
    this.videoServer = undefined;
    this.audioServer = undefined;
    this.activeVideoPort = 0;
    this.activeAudioPort = 0;
  }

  stats(): MultiViewSlotTelemetry {
    let lastDataAt: Date | null = this.lastVideoDataAt;
    if (!lastDataAt || (this.lastAudioDataAt && this.lastAudioDataAt > lastDataAt)) {
      lastDataAt = this.lastAudioDataAt;
    }
    return {
      index: this.index,
      videoConnected: Boolean(this.videoSource && !this.videoSource.destroyed),
      audioConnected: Boolean(this.audioSource && !this.audioSource.destroyed),
      lastDataAt,
      framesIn: this.framesIn,
      audioUnderruns: this.audioUnderruns,
      width: this.width,
      height: this.height,
    };
  }
}
