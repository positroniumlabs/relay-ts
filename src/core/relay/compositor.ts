import { createServer, type Server, type Socket } from 'node:net';
import type { Logger } from 'pino';

export interface CompositorVideoLayout {
  enabled: boolean;
  scale: number;
  position_x: number;
  position_y: number;
}

export interface CompositorNightVision {
  enabled: boolean;
  preset: 'nvg_green' | 'amber_crt' | 'bw_ir';
  gain: number;
  gamma: number;
}

export interface CompositorOptions {
  host: string;
  videoPort: number;
  audioPort: number;
  width: number;
  height: number;
  fps: number;
  delaySeconds?: number;
  enabled?: boolean;
  layout?: CompositorVideoLayout;
  nightVision?: CompositorNightVision;
  audioGainDb?: number;
  logger: Logger;
  autoTick?: boolean;
}

interface VideoLayoutPlan {
  identityScale: boolean;
  srcStartX: number;
  srcStartY: number;
  dstStartX: number;
  dstStartY: number;
  copyW: number;
  copyH: number;
  ySrcX: Int32Array;
  ySrcY: Int32Array;
  uvSrcX: Int32Array;
  uvSrcY: Int32Array;
}

interface DelayedVideoFrame {
  at: number;
  frame: Buffer;
  epochId: number;
  mediaOffsetMs: number;
}

interface DelayedAudioChunk {
  at: number;
  data: Buffer;
  epochId: number;
  mediaOffsetMs: number;
}

const AUDIO_SAMPLE_RATE = 48_000;
const AUDIO_CHANNELS = 2;
const AUDIO_BYTES_PER_SAMPLE = 2;
const AUDIO_TICK_MS = 20;
const AUDIO_BYTES_PER_MS = (AUDIO_SAMPLE_RATE * AUDIO_CHANNELS * AUDIO_BYTES_PER_SAMPLE) / 1000; // 192
export const COMPOSITOR_AUDIO_FRAME_BYTES =
  (AUDIO_SAMPLE_RATE * AUDIO_CHANNELS * AUDIO_BYTES_PER_SAMPLE * AUDIO_TICK_MS) / 1000; // 3840

const MAX_LIVE_AUDIO_BYTES = COMPOSITOR_AUDIO_FRAME_BYTES * 12; // 240 ms preroll/delay cap
const LIVE_TARGET_BUFFER_MS = 240;
const STEADY_LIVE_TARGET_BUFFER_MS = 400; // 400 ms steady jitter buffer absorbs TikTok CDN bursts while capping latency <0.45s
const STEADY_MAX_LIVE_AUDIO_BYTES = COMPOSITOR_AUDIO_FRAME_BYTES * 20; // 400 ms steady audio headroom
const MAX_PREROLL_AUDIO_BYTES = COMPOSITOR_AUDIO_FRAME_BYTES * 300; // 6s max A/V source startup skew buffer
const MAX_PREROLL_VIDEO_SECONDS = 6;
const AV_SELF_HEAL_SKEW_MULTIPLIER = 3;
const SOURCE_TIMELINE_JITTER_MS = 350;
const SYNC_GATE_AUDIO_CONNECT_TIMEOUT_MS = 1_500;
const SYNC_GATE_STREAM_TIMEOUT_MS = 5_000;
const MAX_VIDEO_BACKPRESSURE_FRAMES = 120; // ~8s @ 15fps (absorbs loudnorm/RTMP startup without frame drops)
const MAX_AUDIO_BACKPRESSURE_FRAMES = 400; // 8s @ 20ms (matches video backpressure headroom)

function monotonicNow(): number {
  return performance.now();
}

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

  private freeVideoPool: Buffer[] = [];
  private activeScratch: Buffer;
  private videoFill = 0;
  private liveVideoQueue: Buffer[] = [];
  private latestFrame: Buffer | null = null;
  private delayedVideo: DelayedVideoFrame[] = [];
  private awaitingFirstVideoFrame = false;
  private awaitingFirstAudioChunk = false;
  private syncGateStartedAt = 0;
  private sourceEpochId = 0;
  private sourceClockOriginMs = 0;
  private sourceVideoFrames = 0;
  private sourceAudioBytes = 0;

  private audioQueue: Buffer[] = [];
  private audioQueueBytes = 0;
  private delayedAudio: DelayedAudioChunk[] = [];
  private readonly silenceFrame = Buffer.alloc(COMPOSITOR_AUDIO_FRAME_BYTES, 0);

  private masterTimer?: NodeJS.Timeout;
  private sinkClockOriginMs = 0;
  private sinkVideoTicksEmitted = 0;
  private sinkAudioTicksEmitted = 0;

  private lastVideoDataAt: Date | null = null;
  private lastAudioDataAt: Date | null = null;
  private framesIn = 0;
  private framesOut = 0;
  private audioFramesOut = 0;
  private framesHeld = 0;
  private audioUnderruns = 0;

  private currentLayout: CompositorVideoLayout = {
    enabled: false,
    scale: 100,
    position_x: 50,
    position_y: 50,
  };
  private detectedRegion: { x: number; y: number; w: number; h: number } | null = null;
  private detectedRegionLockedBySource = false;
  private layoutPlan: VideoLayoutPlan | null = null;
  private layoutVersion = 0;
  private lastTransformedSrc: Buffer | null = null;
  private lastTransformedVersion = -1;
  private lastTransformedOut: Buffer | null = null;
  private lastRegionCheckedSrc: Buffer | null = null;
  private transformPool: Buffer[] = [];
  private readonly inFlightOut = new Set<Buffer>();
  private audioScratchPool: Buffer[] = [];
  private readonly audioAssemblyScratch = Buffer.allocUnsafe(COMPOSITOR_AUDIO_FRAME_BYTES);
  private readonly inFlightAudio = new Set<Buffer>();

  private gainLinear = 1;

  private nvPlan: { yLut: Uint8Array; uVal: number; vVal: number } | null = null;
  private nvVersion = 0;
  private lastNvSrc: Buffer | null = null;
  private lastNvVersion = -1;
  private lastNvOut: Buffer | null = null;

  private acquireTransformBuffer(): Buffer {
    return this.transformPool.pop() ?? Buffer.allocUnsafe(this.frameBytes);
  }

  private releaseTransformBuffer(buf: Buffer | null): void {
    if (
      !buf ||
      buf.length !== this.frameBytes ||
      this.inFlightOut.has(buf) ||
      buf === this.latestFrame ||
      buf === this.blackFrame ||
      buf === this.lastTransformedOut ||
      buf === this.lastNvOut ||
      this.transformPool.length >= 8
    ) {
      return;
    }
    this.transformPool.push(buf);
  }

  constructor(options: CompositorOptions) {
    this.options = options;
    this.width = Math.max(2, Math.round(options.width / 2) * 2);
    this.height = Math.max(2, Math.round(options.height / 2) * 2);
    this.fps = Math.max(1, Math.round(options.fps));
    this.frameBytes = (this.width * this.height * 3) >> 1;
    this.blackFrame = makeBlackYuv420pFrame(this.width, this.height);
    for (let i = 0; i < 8; i += 1) {
      this.freeVideoPool.push(Buffer.allocUnsafe(this.frameBytes));
    }
    this.activeScratch = this.freeVideoPool.pop()!;
    this.delaySeconds = options.enabled !== false ? Math.max(0, options.delaySeconds ?? 0) : 0;
    this.enabled = options.enabled ?? true;
    this.activeVideoPort = options.videoPort;
    this.activeAudioPort = options.audioPort;
    if (options.layout) this.setVideoLayout(options.layout);
    if (options.nightVision) this.setNightVision(options.nightVision);
    if (options.audioGainDb !== undefined) this.setAudioGainDb(options.audioGainDb);
  }

  setNightVision(cfg: CompositorNightVision): void {
    this.nvVersion += 1;
    const prevNvOut = this.lastNvOut;
    this.lastNvSrc = null;
    this.lastNvOut = null;
    this.releaseTransformBuffer(prevNvOut);
    if (!cfg.enabled) {
      this.nvPlan = null;
      return;
    }
    const gain = Math.max(0.5, Math.min(3, cfg.gain || 1.6));
    const gamma = Math.max(0.4, Math.min(1.5, cfg.gamma || 0.7));
    const yLut = new Uint8Array(256);
    for (let i = 0; i < 256; i += 1) {
      const norm = Math.max(0, (i - 16) / 219);
      const boosted = Math.pow(norm, gamma) * gain;
      const y = Math.round(16 + Math.min(1, boosted) * 219);
      yLut[i] = y < 16 ? 16 : y > 235 ? 235 : y;
    }
    const chroma =
      cfg.preset === 'amber_crt'
        ? { uVal: 84, vVal: 166 }
        : cfg.preset === 'bw_ir'
          ? { uVal: 128, vVal: 128 }
          : { uVal: 82, vVal: 72 }; // nvg_green
    this.nvPlan = { yLut, ...chroma };
  }

  private applyNightVision(src: Buffer): Buffer {
    const plan = this.nvPlan;
    if (!plan) return src;
    if (this.lastNvSrc === src && this.lastNvVersion === this.nvVersion && this.lastNvOut) {
      return this.lastNvOut;
    }
    const prevOut = this.lastNvOut;
    const out = this.acquireTransformBuffer();
    const ySize = this.width * this.height;
    const uvPlane = ySize >> 2;
    const { yLut, uVal, vVal } = plan;
    for (let i = 0; i < ySize; i += 1) {
      out[i] = yLut[src[i]!]!;
    }
    out.fill(uVal, ySize, ySize + uvPlane);
    out.fill(vVal, ySize + uvPlane, ySize + uvPlane * 2);
    this.lastNvSrc = src;
    this.lastNvVersion = this.nvVersion;
    this.lastNvOut = out;
    this.releaseTransformBuffer(prevOut);
    return out;
  }

  setAudioGainDb(gainDb: number): void {
    const clamped = Math.max(-40, Math.min(24, gainDb || 0));
    this.gainLinear = clamped === 0 ? 1 : Math.pow(10, clamped / 20);
  }

  setVideoLayout(layout: CompositorVideoLayout): void {
    this.currentLayout = { ...layout };
    this.rebuildLayoutPlan();
  }

  /**
   * Sets the native decoded source dimensions (from ffmpeg stderr) so landscape 16:9 streams
   * are never mistakenly cropped on dark intro scenes while portrait 9:16 streams know their
   * exact centered pillarbox bounds immediately.
   */
  setSourceDimensions(srcWidth: number, srcHeight: number): void {
    if (!Number.isFinite(srcWidth) || !Number.isFinite(srcHeight) || srcWidth <= 0 || srcHeight <= 0) {
      return;
    }
    const scale = Math.min(this.width / srcWidth, this.height / srcHeight);
    const fitW = Math.max(2, Math.min(this.width, Math.round((srcWidth * scale) / 2) * 2));
    const fitH = Math.max(2, Math.min(this.height, Math.round((srcHeight * scale) / 2) * 2));
    const padX = Math.max(0, Math.round((this.width - fitW) / 2) & ~1);
    const padY = Math.max(0, Math.round((this.height - fitH) / 2) & ~1);
    this.detectedRegion = { x: padX, y: padY, w: fitW, h: fitH };
    this.detectedRegionLockedBySource = true;
    this.rebuildLayoutPlan();
  }

  getActiveVideoRect(): { x: number; y: number; w: number; h: number } {
    if (this.layoutPlan) {
      return {
        x: this.layoutPlan.dstStartX,
        y: this.layoutPlan.dstStartY,
        w: this.layoutPlan.copyW,
        h: this.layoutPlan.copyH,
      };
    }
    return this.detectedRegion
      ? { ...this.detectedRegion }
      : { x: 0, y: 0, w: this.width, h: this.height };
  }

  private detectActiveContentRegion(
    frame: Buffer,
  ): { x: number; y: number; w: number; h: number } | null {
    const w = this.width;
    const h = this.height;
    const sampleRows = [0.15, 0.3, 0.5, 0.7, 0.85].map((r) =>
      Math.min(h - 1, Math.floor(h * r)),
    );
    const sampleCols = [0.15, 0.3, 0.5, 0.7, 0.85].map((c) =>
      Math.min(w - 1, Math.floor(w * c)),
    );
    const threshold = 24;

    let maxLum = 0;
    for (const r of sampleRows) {
      const off = r * w;
      for (const c of sampleCols) {
        const v = frame[off + c]!;
        if (v > maxLum) maxLum = v;
      }
    }
    if (maxLum <= threshold) return null;

    let left = 0;
    while (left < Math.floor(w * 0.45)) {
      if (sampleRows.some((r) => frame[r * w + left]! > threshold)) break;
      left += 2;
    }
    let right = w - 1;
    while (right > Math.ceil(w * 0.55)) {
      if (sampleRows.some((r) => frame[r * w + right]! > threshold)) break;
      right -= 2;
    }
    let top = 0;
    while (top < Math.floor(h * 0.45)) {
      if (sampleCols.some((c) => frame[top * w + c]! > threshold)) break;
      top += 2;
    }
    let bottom = h - 1;
    while (bottom > Math.ceil(h * 0.55)) {
      if (sampleCols.some((c) => frame[bottom * w + c]! > threshold)) break;
      bottom -= 2;
    }

    const leftGap = left;
    const rightGap = w - 1 - right;
    const topGap = top;
    const bottomGap = h - 1 - bottom;
    const symmetricH = leftGap >= 16 && rightGap >= 16 && Math.abs(leftGap - rightGap) <= 12;
    const symmetricV = topGap >= 16 && bottomGap >= 16 && Math.abs(topGap - bottomGap) <= 12;

    const x = symmetricH ? left & ~1 : 0;
    const rx = symmetricH ? Math.min(w, (right + 2) & ~1) : w;
    const y = symmetricV ? top & ~1 : 0;
    const by = symmetricV ? Math.min(h, (bottom + 2) & ~1) : h;
    const activeW = Math.max(2, (rx - x) & ~1);
    const activeH = Math.max(2, (by - y) & ~1);
    if (activeW < Math.floor(w * 0.2) || activeH < Math.floor(h * 0.2)) {
      return { x: 0, y: 0, w, h };
    }
    return { x, y, w: activeW, h: activeH };
  }

  private rebuildLayoutPlan(): void {
    const layout = this.currentLayout;
    this.layoutVersion += 1;
    const prevOut = this.lastTransformedOut;
    this.lastTransformedSrc = null;
    this.lastTransformedOut = null;
    this.releaseTransformBuffer(prevOut);
    if (
      !layout.enabled ||
      (layout.scale === 100 && layout.position_x === 50 && layout.position_y === 50)
    ) {
      this.layoutPlan = null;
      return;
    }

    const srcBox = this.detectedRegion ?? { x: 0, y: 0, w: this.width, h: this.height };
    const scale = Math.max(0.25, Math.min(4, layout.scale / 100));
    const posX = Math.max(0, Math.min(100, layout.position_x));
    const posY = Math.max(0, Math.min(100, layout.position_y));
    const scaledW = Math.max(2, Math.round((srcBox.w * scale) / 2) * 2);
    const scaledH = Math.max(2, Math.round((srcBox.h * scale) / 2) * 2);

    const srcRelX = scaledW > this.width ? Math.round(((scaledW - this.width) * posX) / 100) : 0;
    const dstStartX = scaledW < this.width ? Math.round(((this.width - scaledW) * posX) / 100) : 0;
    const copyW = Math.min(this.width, scaledW) & ~1;

    const srcRelY = scaledH > this.height ? Math.round(((scaledH - this.height) * posY) / 100) : 0;
    const dstStartY = scaledH < this.height ? Math.round(((this.height - scaledH) * posY) / 100) : 0;
    const copyH = Math.min(this.height, scaledH) & ~1;

    const ySrcX = new Int32Array(copyW);
    for (let dx = 0; dx < copyW; dx += 1) {
      ySrcX[dx] = Math.min(
        srcBox.x + srcBox.w - 1,
        srcBox.x + Math.floor(((srcRelX + dx) * srcBox.w) / scaledW),
      );
    }
    const ySrcY = new Int32Array(copyH);
    for (let dy = 0; dy < copyH; dy += 1) {
      ySrcY[dy] = Math.min(
        srcBox.y + srcBox.h - 1,
        srcBox.y + Math.floor(((srcRelY + dy) * srcBox.h) / scaledH),
      );
    }

    const halfBoxX = srcBox.x >> 1;
    const halfBoxY = srcBox.y >> 1;
    const halfBoxW = Math.max(1, srcBox.w >> 1);
    const halfBoxH = Math.max(1, srcBox.h >> 1);
    const halfScaledW = Math.max(1, scaledW >> 1);
    const halfScaledH = Math.max(1, scaledH >> 1);
    const halfCopyW = copyW >> 1;
    const halfCopyH = copyH >> 1;
    const halfSrcRelX = srcRelX >> 1;
    const halfSrcRelY = srcRelY >> 1;

    const uvSrcX = new Int32Array(halfCopyW);
    for (let dx = 0; dx < halfCopyW; dx += 1) {
      uvSrcX[dx] = Math.min(
        halfBoxX + halfBoxW - 1,
        halfBoxX + Math.floor(((halfSrcRelX + dx) * halfBoxW) / halfScaledW),
      );
    }
    const uvSrcY = new Int32Array(halfCopyH);
    for (let dy = 0; dy < halfCopyH; dy += 1) {
      uvSrcY[dy] = Math.min(
        halfBoxY + halfBoxH - 1,
        halfBoxY + Math.floor(((halfSrcRelY + dy) * halfBoxH) / halfScaledH),
      );
    }

    const identityScale = scaledW === srcBox.w && scaledH === srcBox.h;
    this.layoutPlan = {
      identityScale,
      srcStartX: (srcBox.x + srcRelX) & ~1,
      srcStartY: (srcBox.y + srcRelY) & ~1,
      dstStartX: dstStartX & ~1,
      dstStartY: dstStartY & ~1,
      copyW,
      copyH,
      ySrcX,
      ySrcY,
      uvSrcX,
      uvSrcY,
    };
  }

  private hasOuterContent(
    frame: Buffer,
    region: { x: number; y: number; w: number; h: number },
  ): boolean {
    const w = this.width;
    const h = this.height;
    const threshold = 28;
    const rows = [0.15, 0.5, 0.85].map((r) => Math.min(h - 1, Math.floor(h * r)));
    const cols = [0.15, 0.5, 0.85].map((c) => Math.min(w - 1, Math.floor(w * c)));

    if (region.x >= 16) {
      const xA = 8;
      const xB = Math.max(8, region.x - 10);
      for (const r of rows) {
        if (frame[r * w + xA]! > threshold || frame[r * w + xB]! > threshold) return true;
      }
    }
    const rightEdge = region.x + region.w;
    if (w - rightEdge >= 16) {
      const xA = w - 9;
      const xB = Math.min(w - 1, rightEdge + 10);
      for (const r of rows) {
        if (frame[r * w + xA]! > threshold || frame[r * w + xB]! > threshold) return true;
      }
    }
    if (region.y >= 16) {
      const yA = 8;
      const yB = Math.max(8, region.y - 10);
      for (const c of cols) {
        if (frame[yA * w + c]! > threshold || frame[yB * w + c]! > threshold) return true;
      }
    }
    const bottomEdge = region.y + region.h;
    if (h - bottomEdge >= 16) {
      const yA = h - 9;
      const yB = Math.min(h - 1, bottomEdge + 10);
      for (const c of cols) {
        if (frame[yA * w + c]! > threshold || frame[yB * w + c]! > threshold) return true;
      }
    }
    return false;
  }

  private applyVideoLayout(src: Buffer): Buffer {
    const identityOrDisabled =
      !this.currentLayout.enabled ||
      (this.currentLayout.scale === 100 &&
        this.currentLayout.position_x === 50 &&
        this.currentLayout.position_y === 50);
    if (!this.layoutPlan && identityOrDisabled) {
      return src;
    }
    if (src !== this.lastRegionCheckedSrc) {
      this.lastRegionCheckedSrc = src;
      if (!this.detectedRegion) {
        const region = this.detectActiveContentRegion(src);
        if (region) {
          this.detectedRegion = region;
          if (this.currentLayout.enabled) {
            this.rebuildLayoutPlan();
          }
        }
      } else if (
        !this.detectedRegionLockedBySource &&
        (this.detectedRegion.x > 0 ||
          this.detectedRegion.y > 0 ||
          this.detectedRegion.w < this.width ||
          this.detectedRegion.h < this.height) &&
        this.hasOuterContent(src, this.detectedRegion)
      ) {
        this.detectedRegion = { x: 0, y: 0, w: this.width, h: this.height };
        if (this.currentLayout.enabled) {
          this.rebuildLayoutPlan();
        }
      }
    }
    const plan = this.layoutPlan;
    if (!plan) return src;
    if (
      this.lastTransformedSrc === src &&
      this.lastTransformedVersion === this.layoutVersion &&
      this.lastTransformedOut
    ) {
      return this.lastTransformedOut;
    }

    const prevOut = this.lastTransformedOut;
    const out = this.acquireTransformBuffer();
    this.blackFrame.copy(out);

    const srcW = this.width;
    const srcH = this.height;
    const {
      identityScale,
      srcStartX,
      srcStartY,
      dstStartX,
      dstStartY,
      copyW,
      copyH,
      ySrcX,
      ySrcY,
      uvSrcX,
      uvSrcY,
    } = plan;

    const srcYSize = srcW * srcH;
    const halfW = srcW >> 1;
    const halfH = srcH >> 1;
    const uvPlaneSize = halfW * halfH;
    const srcUOffset = srcYSize;
    const srcVOffset = srcYSize + uvPlaneSize;
    const halfDstX = dstStartX >> 1;
    const halfDstY = dstStartY >> 1;

    if (identityScale) {
      for (let dy = 0; dy < copyH; dy += 1) {
        const sIdx = (srcStartY + dy) * srcW + srcStartX;
        const dIdx = (dstStartY + dy) * srcW + dstStartX;
        src.copy(out, dIdx, sIdx, sIdx + copyW);
      }
      const halfSrcX = srcStartX >> 1;
      const halfSrcY = srcStartY >> 1;
      const halfCopyW = copyW >> 1;
      const halfCopyH = copyH >> 1;
      for (let dy = 0; dy < halfCopyH; dy += 1) {
        const sRow = (halfSrcY + dy) * halfW + halfSrcX;
        const dRow = (halfDstY + dy) * halfW + halfDstX;
        src.copy(out, srcUOffset + dRow, srcUOffset + sRow, srcUOffset + sRow + halfCopyW);
        src.copy(out, srcVOffset + dRow, srcVOffset + sRow, srcVOffset + sRow + halfCopyW);
      }
    } else {
      for (let dy = 0; dy < copyH; dy += 1) {
        const syOffset = ySrcY[dy]! * srcW;
        const dyOffset = (dstStartY + dy) * srcW + dstStartX;
        for (let dx = 0; dx < copyW; dx += 1) {
          out[dyOffset + dx] = src[syOffset + ySrcX[dx]!]!;
        }
      }

      const halfCopyW = uvSrcX.length;
      const halfCopyH = uvSrcY.length;
      for (let dy = 0; dy < halfCopyH; dy += 1) {
        const sRow = uvSrcY[dy]! * halfW;
        const dRow = (halfDstY + dy) * halfW + halfDstX;
        for (let dx = 0; dx < halfCopyW; dx += 1) {
          const sx = uvSrcX[dx]!;
          out[srcUOffset + dRow + dx] = src[srcUOffset + sRow + sx]!;
          out[srcVOffset + dRow + dx] = src[srcVOffset + sRow + sx]!;
        }
      }
    }

    this.lastTransformedSrc = src;
    this.lastTransformedVersion = this.layoutVersion;
    this.lastTransformedOut = out;
    this.releaseTransformBuffer(prevOut);
    return out;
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
    if (this.options.autoTick !== false && (videoStream || audioStream)) {
      // Lock A/V master clock cleanly to sink start and emit frame 0 together.
      this.stopTickers();
      const now = monotonicNow();
      this.sinkClockOriginMs = now;
      this.sinkVideoTicksEmitted = 0;
      this.sinkAudioTicksEmitted = 0;
      if (this.tickVideo(now)) this.sinkVideoTicksEmitted += 1;
      if (this.tickAudio(now)) this.sinkAudioTicksEmitted += 1;
      this.startTickers();
    }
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
      this.freeVideoPool = [];
      for (let i = 0; i < 8; i += 1) {
        this.freeVideoPool.push(Buffer.allocUnsafe(this.frameBytes));
      }
      this.activeScratch = this.freeVideoPool.pop()!;
      this.videoFill = 0;
      this.liveVideoQueue.length = 0;
      this.latestFrame = null;
    this.lastRegionCheckedSrc = null;
      this.delayedVideo.length = 0;
      this.detectedRegion = null;
      this.detectedRegionLockedBySource = false;
      this.lastRegionCheckedSrc = null;
      this.lastTransformedSrc = null;
      this.lastTransformedOut = null;
      this.lastNvSrc = null;
      this.lastNvOut = null;
      this.transformPool = [];
      this.inFlightOut.clear();
      this.rebuildLayoutPlan();
    }
    if (fpsChanged && this.options.autoTick !== false && this.masterTimer) {
      const now = monotonicNow();
      const audioMs = this.sinkAudioTicksEmitted * AUDIO_TICK_MS;
      this.sinkClockOriginMs = now - audioMs;
      this.sinkVideoTicksEmitted = Math.round(audioMs / (1000 / this.fps));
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

  private recycleVideoBuffer(buf: Buffer): void {
    if (
      buf.length === this.frameBytes &&
      buf !== this.latestFrame &&
      buf !== this.blackFrame &&
      buf !== this.activeScratch &&
      !this.inFlightOut.has(buf) &&
      this.freeVideoPool.length < 32
    ) {
      if (this.lastTransformedSrc === buf) this.lastTransformedSrc = null;
      if (this.lastNvSrc === buf) this.lastNvSrc = null;
      if (this.lastRegionCheckedSrc === buf) this.lastRegionCheckedSrc = null;
      this.freeVideoPool.push(buf);
    }
  }

  reset(): void {
    this.videoFill = 0;
    while (this.liveVideoQueue.length > 0) {
      this.recycleVideoBuffer(this.liveVideoQueue.pop()!);
    }
    while (this.delayedVideo.length > 0) {
      this.recycleVideoBuffer(this.delayedVideo.pop()!.frame);
    }
    this.latestFrame = null;
    this.lastRegionCheckedSrc = null;
    this.lastVideoDataAt = null;
    this.lastAudioDataAt = null;
    this.awaitingFirstVideoFrame = false;
    this.awaitingFirstAudioChunk = false;
    this.syncGateStartedAt = 0;
    this.sourceEpochId += 1;
    this.sourceClockOriginMs = 0;
    this.sourceVideoFrames = 0;
    this.sourceAudioBytes = 0;
    this.audioQueue.length = 0;
    this.audioQueueBytes = 0;
    this.delayedAudio.length = 0;
  }

  private dropFrontAudioBytes(bytesToDrop: number): void {
    let remaining = bytesToDrop;
    while (remaining > 0 && this.audioQueue.length > 0) {
      const head = this.audioQueue[0]!;
      if (head.length <= remaining) {
        this.audioQueue.shift();
        this.audioQueueBytes -= head.length;
        remaining -= head.length;
      } else {
        this.audioQueue[0] = head.subarray(remaining);
        this.audioQueueBytes -= remaining;
        remaining = 0;
      }
    }
  }

  private trimAudioQueueTo(maxBytes: number): void {
    while (this.audioQueueBytes > maxBytes && this.audioQueue.length > 1) {
      const dropped = this.audioQueue.shift()!;
      this.audioQueueBytes -= dropped.length;
    }
    if (this.audioQueueBytes > maxBytes && this.audioQueue.length === 1) {
      const excess = (this.audioQueueBytes - maxBytes) & ~3;
      if (excess > 0) {
        this.audioQueue[0] = this.audioQueue[0]!.subarray(excess);
        this.audioQueueBytes -= excess;
      }
    }
  }

  private flushDelayQueues(): void {
    if (this.delayedVideo.length > 0) {
      const last = this.delayedVideo[this.delayedVideo.length - 1]!.frame;
      for (let i = 0; i < this.delayedVideo.length - 1; i += 1) {
        const frame = this.delayedVideo[i]!.frame;
        if (frame !== last) this.recycleVideoBuffer(frame);
      }
      this.latestFrame = last;
      this.delayedVideo.length = 0;
    }
    while (this.delayedAudio.length > 0) {
      const item = this.delayedAudio.shift()!;
      this.pushAudioBytes(item.data);
    }
  }

  private clearLiveVideoQueue(): void {
    while (this.liveVideoQueue.length > 0) {
      this.recycleVideoBuffer(this.liveVideoQueue.pop()!);
    }
  }

  private handleVideoSource(socket: Socket): void {
    socket.setNoDelay(true);
    if (this.videoSource && this.videoSource !== socket) {
      this.videoSource.destroy();
    }
    this.videoSource = socket;
    this.videoFill = 0;
    this.detectedRegion = null;
    this.detectedRegionLockedBySource = false;
    this.lastRegionCheckedSrc = null;
    this.rebuildLayoutPlan();
    this.clearLiveVideoQueue();
    const now = monotonicNow();
    const noActiveAudio = !this.audioSource || this.audioSource.destroyed || this.sourceAudioBytes === 0;
    if (noActiveAudio) {
      this.sourceEpochId += 1;
      this.sourceClockOriginMs = 0;
      this.sourceAudioBytes = 0;
      this.syncGateStartedAt = now;
    }
    this.sourceVideoFrames = 0;
    this.awaitingFirstVideoFrame = true;
    this.awaitingFirstAudioChunk = noActiveAudio;
    if (this.delaySeconds > 0 && this.audioQueueBytes > MAX_LIVE_AUDIO_BYTES) {
      this.trimAudioQueueTo(MAX_LIVE_AUDIO_BYTES);
    }
    socket.on('data', (chunk: Buffer) => this.pushVideoBytes(chunk));
    socket.on('error', () => {
      /* source disconnects are handled cleanly by frame-hold */
    });
    socket.on('close', () => {
      if (this.videoSource === socket) {
        this.videoSource = undefined;
        this.videoFill = 0;
        this.awaitingFirstVideoFrame = false;
      }
    });
  }

  private handleAudioSource(socket: Socket): void {
    socket.setNoDelay(true);
    if (this.audioSource && this.audioSource !== socket) {
      this.audioSource.destroy();
    }
    this.audioSource = socket;
    const now = monotonicNow();
    const noActiveVideo = !this.videoSource || this.videoSource.destroyed || this.sourceVideoFrames === 0;
    if (noActiveVideo) {
      this.sourceEpochId += 1;
      this.sourceClockOriginMs = 0;
      this.sourceVideoFrames = 0;
      this.syncGateStartedAt = now;
    }
    this.sourceAudioBytes = 0;
    if (this.delaySeconds === 0) {
      this.audioQueue.length = 0;
      this.audioQueueBytes = 0;
    } else if (this.audioQueueBytes > MAX_LIVE_AUDIO_BYTES) {
      this.trimAudioQueueTo(MAX_LIVE_AUDIO_BYTES);
    }
    this.awaitingFirstAudioChunk = true;
    if (!this.videoSource || this.videoSource.destroyed) {
      this.awaitingFirstVideoFrame = true;
    }
    socket.on('data', (chunk: Buffer) => this.ingestAudio(chunk));
    socket.on('error', () => {
      /* source disconnects are handled cleanly by silence-fill */
    });
    socket.on('close', () => {
      if (this.audioSource === socket) {
        this.audioSource = undefined;
        this.awaitingFirstAudioChunk = false;
      }
    });
  }

  private establishSourceEpoch(now: number): void {
    this.sourceClockOriginMs = now;
    const epochId = this.sourceEpochId;
    for (const item of this.delayedVideo) {
      if (item.epochId === epochId) {
        item.at = Math.round(now + item.mediaOffsetMs);
      }
    }
    for (const item of this.delayedAudio) {
      if (item.epochId === epochId) {
        item.at = Math.round(now + item.mediaOffsetMs);
      }
    }
  }

  private computeSourceTimestamp(now: number, mediaOffsetMs: number): number {
    if (this.sourceClockOriginMs === 0) return now;
    const expectedAt = this.sourceClockOriginMs + mediaOffsetMs;
    if (now - expectedAt > SOURCE_TIMELINE_JITTER_MS) {
      this.sourceClockOriginMs += now - expectedAt - SOURCE_TIMELINE_JITTER_MS;
    } else if (expectedAt - now > SOURCE_TIMELINE_JITTER_MS) {
      this.sourceClockOriginMs -= expectedAt - now - SOURCE_TIMELINE_JITTER_MS;
    }
    return Math.round(this.sourceClockOriginMs + mediaOffsetMs);
  }

  private hasSyncedLiveStreams(): boolean {
    return Boolean(
      this.delaySeconds === 0 &&
        this.videoSource &&
        !this.videoSource.destroyed &&
        this.audioSource &&
        !this.audioSource.destroyed &&
        !this.awaitingFirstVideoFrame &&
        !this.awaitingFirstAudioChunk &&
        this.sourceVideoFrames > 0 &&
        this.sourceAudioBytes > 0,
    );
  }

  private videoHeadMs(): number {
    return (this.sourceVideoFrames - this.liveVideoQueue.length) * (1000 / this.fps);
  }

  private videoTailMs(): number {
    return this.sourceVideoFrames * (1000 / this.fps);
  }

  private audioHeadMs(): number {
    return (this.sourceAudioBytes - this.audioQueueBytes) / AUDIO_BYTES_PER_MS;
  }

  private audioTailMs(): number {
    return this.sourceAudioBytes / AUDIO_BYTES_PER_MS;
  }

  private trimLiveVideoToHeadMs(targetHeadMs: number, minKeep = 1): void {
    const frameMs = 1000 / this.fps;
    while (
      this.liveVideoQueue.length > minKeep &&
      (this.sourceVideoFrames - this.liveVideoQueue.length + 1) * frameMs <= targetHeadMs
    ) {
      this.recycleVideoBuffer(this.liveVideoQueue.shift()!);
    }
  }

  private trimAudioToHeadMs(targetHeadMs: number): void {
    const currentHeadBytes = this.sourceAudioBytes - this.audioQueueBytes;
    const rawTargetBytes = Math.min(
      this.sourceAudioBytes,
      Math.max(0, Math.floor((targetHeadMs * AUDIO_BYTES_PER_MS) / 4) * 4),
    );
    const dropBytes = (rawTargetBytes - currentHeadBytes) & ~3;
    if (dropBytes <= 0) return;
    this.dropFrontAudioBytes(Math.min(this.audioQueueBytes, dropBytes));
  }

  private alignLiveQueuesOnSync(): void {
    if (!this.hasSyncedLiveStreams()) return;
    const commonTailMs = Math.min(this.videoTailMs(), this.audioTailMs());
    const targetHeadMs = Math.max(0, commonTailMs - LIVE_TARGET_BUFFER_MS);
    this.trimLiveVideoToHeadMs(targetHeadMs);
    this.trimAudioToHeadMs(targetHeadMs);
  }

  private balanceLiveQueues(): void {
    if (!this.hasSyncedLiveStreams()) return;
    const maxLiveFrames = Math.max(8, Math.round(this.fps * 0.45));
    const hardMaxFrames = Math.max(maxLiveFrames, this.fps * MAX_PREROLL_VIDEO_SECONDS);
    const frameMs = 1000 / this.fps;
    const commonTailMs = Math.min(this.videoTailMs(), this.audioTailMs());
    const targetHeadMs = Math.max(0, commonTailMs - STEADY_LIVE_TARGET_BUFFER_MS);

    if (this.liveVideoQueue.length > maxLiveFrames && this.videoHeadMs() < targetHeadMs) {
      this.trimLiveVideoToHeadMs(targetHeadMs);
    }
    if (this.audioQueueBytes > STEADY_MAX_LIVE_AUDIO_BYTES && this.audioHeadMs() < targetHeadMs) {
      this.trimAudioToHeadMs(targetHeadMs);
    }

    while (this.liveVideoQueue.length > hardMaxFrames) {
      this.recycleVideoBuffer(this.liveVideoQueue.shift()!);
    }
    if (this.audioQueueBytes > MAX_PREROLL_AUDIO_BYTES) {
      this.trimAudioQueueTo(MAX_PREROLL_AUDIO_BYTES);
    }

    if (this.liveVideoQueue.length > 0 && this.audioQueueBytes >= COMPOSITOR_AUDIO_FRAME_BYTES) {
      const skewThreshold = Math.max(100, frameMs * AV_SELF_HEAL_SKEW_MULTIPLIER);
      const vHead = this.videoHeadMs();
      const aHead = this.audioHeadMs();
      if (aHead - vHead > skewThreshold && this.liveVideoQueue.length > 1) {
        this.trimLiveVideoToHeadMs(aHead);
      } else if (vHead - aHead > skewThreshold) {
        this.trimAudioToHeadMs(vHead);
      }
    }
  }

  /** Exposed for deterministic unit tests. */
  pushVideoBytes(chunk: Buffer, now = monotonicNow()): void {
    if (chunk.length === 0) return;
    this.lastVideoDataAt = new Date();
    let justSynced = false;
    let srcOffset = 0;
    while (srcOffset < chunk.length) {
      const remainingInFrame = this.frameBytes - this.videoFill;
      const take = Math.min(remainingInFrame, chunk.length - srcOffset);
      chunk.copy(this.activeScratch, this.videoFill, srcOffset, srcOffset + take);
      this.videoFill += take;
      srcOffset += take;
      if (this.videoFill === this.frameBytes) {
        this.videoFill = 0;
        this.framesIn += 1;
        const frameIdx = this.sourceVideoFrames;
        this.sourceVideoFrames += 1;
        const mediaOffsetMs = frameIdx * (1000 / this.fps);
        if (this.awaitingFirstVideoFrame) {
          this.awaitingFirstVideoFrame = false;
          if (!this.awaitingFirstAudioChunk) {
            justSynced = true;
            if (this.sourceClockOriginMs === 0 && (this.videoSource || this.audioSource)) {
              this.establishSourceEpoch(now);
            }
          }
        }
        if (this.delaySeconds > 0) {
          const at = this.computeSourceTimestamp(now, mediaOffsetMs);
          this.delayedVideo.push({ at, frame: this.activeScratch, epochId: this.sourceEpochId, mediaOffsetMs });
          const maxFrames = Math.max(30, Math.ceil((this.delaySeconds + 2) * this.fps));
          if (this.delayedVideo.length > maxFrames) {
            this.recycleVideoBuffer(this.delayedVideo.shift()!.frame);
          }
          this.activeScratch =
            this.freeVideoPool.pop() ?? Buffer.allocUnsafe(this.frameBytes);
        } else {
          this.liveVideoQueue.push(this.activeScratch);
          this.activeScratch =
            this.freeVideoPool.pop() ?? Buffer.allocUnsafe(this.frameBytes);
          if (!this.hasSyncedLiveStreams()) {
            const maxLiveFrames = this.awaitingFirstAudioChunk
              ? Math.max(10, this.fps * MAX_PREROLL_VIDEO_SECONDS)
              : Math.max(4, Math.round(this.fps * 0.25));
            while (this.liveVideoQueue.length > maxLiveFrames) {
              this.recycleVideoBuffer(this.liveVideoQueue.shift()!);
            }
          }
        }
      }
    }
    if (justSynced) {
      this.alignLiveQueuesOnSync();
    } else if (this.delaySeconds === 0) {
      this.balanceLiveQueues();
    }
  }

  /** Exposed for deterministic unit tests. */
  ingestAudio(chunk: Buffer, now = monotonicNow()): void {
    if (chunk.length === 0) return;
    this.lastAudioDataAt = new Date();
    const mediaOffsetMs = this.sourceAudioBytes / AUDIO_BYTES_PER_MS;
    this.sourceAudioBytes += chunk.length;
    let justSynced = false;
    if (this.awaitingFirstAudioChunk) {
      this.awaitingFirstAudioChunk = false;
      if (!this.awaitingFirstVideoFrame) {
        justSynced = true;
        if (this.sourceClockOriginMs === 0 && (this.videoSource || this.audioSource)) {
          this.establishSourceEpoch(now);
        }
      }
    }
    if (this.delaySeconds > 0) {
      const at = this.computeSourceTimestamp(now, mediaOffsetMs);
      this.delayedAudio.push({ at, data: Buffer.from(chunk), epochId: this.sourceEpochId, mediaOffsetMs });
      const maxDelayMs = (this.delaySeconds + 5) * 1000;
      while (this.delayedAudio.length > 0 && now - this.delayedAudio[0]!.at > maxDelayMs) {
        this.delayedAudio.shift();
      }
      return;
    }
    this.pushAudioBytes(chunk);
    if (justSynced) {
      this.alignLiveQueuesOnSync();
    } else {
      this.balanceLiveQueues();
    }
  }

  private isSourceSyncGated(now: number): boolean {
    if (!this.awaitingFirstVideoFrame && !this.awaitingFirstAudioChunk) return false;
    if (this.syncGateStartedAt > 0 && now - this.syncGateStartedAt >= SYNC_GATE_STREAM_TIMEOUT_MS) {
      this.awaitingFirstVideoFrame = false;
      this.awaitingFirstAudioChunk = false;
      if (this.sourceClockOriginMs === 0 && (this.videoSource || this.audioSource)) {
        this.establishSourceEpoch(now);
      }
      return false;
    }
    if (
      !this.awaitingFirstVideoFrame &&
      !this.audioSource &&
      this.syncGateStartedAt > 0 &&
      now - this.syncGateStartedAt >= SYNC_GATE_AUDIO_CONNECT_TIMEOUT_MS
    ) {
      this.awaitingFirstAudioChunk = false;
      if (this.sourceClockOriginMs === 0 && this.videoSource) {
        this.establishSourceEpoch(now);
      }
      return false;
    }
    return true;
  }

  private pushAudioBytes(chunk: Buffer): void {
    this.audioQueue.push(chunk);
    this.audioQueueBytes += chunk.length;
    if (!this.hasSyncedLiveStreams()) {
      const maxBytes =
        this.delaySeconds === 0 && this.awaitingFirstVideoFrame
          ? MAX_PREROLL_AUDIO_BYTES
          : MAX_LIVE_AUDIO_BYTES;
      this.trimAudioQueueTo(maxBytes);
    }
  }

  private hasVideoBackpressure(): boolean {
    const stream = this.sinkVideo;
    if (!stream || (stream as { destroyed?: boolean }).destroyed) return false;
    const writableLen = (stream as { writableLength?: number }).writableLength ?? 0;
    const maxBackpressureBytes =
      this.frameBytes * Math.max(MAX_VIDEO_BACKPRESSURE_FRAMES, this.fps * 8);
    return writableLen > maxBackpressureBytes;
  }

  private hasAudioBackpressure(): boolean {
    const stream = this.sinkAudio;
    if (!stream || (stream as { destroyed?: boolean }).destroyed) return false;
    const writableLen = (stream as { writableLength?: number }).writableLength ?? 0;
    return writableLen > COMPOSITOR_AUDIO_FRAME_BYTES * MAX_AUDIO_BACKPRESSURE_FRAMES;
  }

  private startTickers(): void {
    const videoIntervalMs = 1000 / this.fps;
    if (this.sinkClockOriginMs === 0) {
      this.sinkClockOriginMs = monotonicNow();
      this.sinkVideoTicksEmitted = 0;
      this.sinkAudioTicksEmitted = 0;
    }

    const scheduleMaster = () => {
      const now = monotonicNow();
      const elapsed = Math.max(0, now - this.sinkClockOriginMs);
      const minEmittedMs = Math.min(
        this.sinkVideoTicksEmitted * videoIntervalMs,
        this.sinkAudioTicksEmitted * AUDIO_TICK_MS,
      );
      if (elapsed - minEmittedMs > 5_000) {
        // Shift the shared origin only on major stalls (>5s) so sub-second pauses catch up smoothly.
        this.sinkClockOriginMs = now - minEmittedMs;
      }

      const adjElapsed = Math.max(0, now - this.sinkClockOriginMs);
      const videoBusy = this.hasVideoBackpressure();
      const audioBusy = this.hasAudioBackpressure();
      let steps = 0;

      while (steps < 16) {
        const videoEmittedMs = this.sinkVideoTicksEmitted * videoIntervalMs;
        const audioEmittedMs = this.sinkAudioTicksEmitted * AUDIO_TICK_MS;
        const videoDue = videoEmittedMs <= adjElapsed;
        const audioDue = audioEmittedMs <= adjElapsed;
        if (!videoDue && !audioDue) break;

        const canVideo =
          videoDue &&
          !videoBusy &&
          videoEmittedMs <= audioEmittedMs + Math.max(60, videoIntervalMs * 2);
        const canAudio =
          audioDue &&
          !audioBusy &&
          audioEmittedMs <= videoEmittedMs + 60;
        if (!canVideo && !canAudio) break;

        if (canVideo && (!canAudio || videoEmittedMs <= audioEmittedMs)) {
          if (!this.tickVideo(now)) break;
          this.sinkVideoTicksEmitted += 1;
        } else {
          if (!this.tickAudio(now)) break;
          this.sinkAudioTicksEmitted += 1;
        }
        steps += 1;
      }

      const nextVideoAt = this.sinkClockOriginMs + this.sinkVideoTicksEmitted * videoIntervalMs;
      const nextAudioAt = this.sinkClockOriginMs + this.sinkAudioTicksEmitted * AUDIO_TICK_MS;
      const nextAt = Math.min(nextVideoAt, nextAudioAt);
      const nowAfter = monotonicNow();
      const delay = nextAt <= nowAfter ? 1 : Math.max(1, Math.min(AUDIO_TICK_MS, Math.round(nextAt - nowAfter)));
      this.masterTimer = setTimeout(scheduleMaster, delay);
      this.masterTimer.unref?.();
    };

    const nextVideoAt = this.sinkClockOriginMs + this.sinkVideoTicksEmitted * videoIntervalMs;
    const nextAudioAt = this.sinkClockOriginMs + this.sinkAudioTicksEmitted * AUDIO_TICK_MS;
    const firstDelay = Math.max(1, Math.min(AUDIO_TICK_MS, Math.round(Math.min(nextVideoAt, nextAudioAt) - monotonicNow())));
    this.masterTimer = setTimeout(scheduleMaster, firstDelay);
    this.masterTimer.unref?.();
  }

  private stopTickers(): void {
    if (this.masterTimer) clearTimeout(this.masterTimer);
    this.masterTimer = undefined;
  }

  /** Exposed for deterministic unit tests. */
  tickVideo(now = monotonicNow()): boolean {
    const syncGated = this.isSourceSyncGated(now);
    if (this.delaySeconds > 0) {
      const delayMs = this.delaySeconds * 1000;
      let nextDelayed: Buffer | null = null;
      if (!syncGated) {
        while (this.delayedVideo.length > 0 && now - this.delayedVideo[0]!.at >= delayMs) {
          const popped = this.delayedVideo.shift()!.frame;
          if (nextDelayed) this.recycleVideoBuffer(nextDelayed);
          nextDelayed = popped;
        }
      }
      if (nextDelayed) {
        const prevLatest = this.latestFrame;
        this.latestFrame = nextDelayed;
        if (prevLatest && prevLatest !== nextDelayed) this.recycleVideoBuffer(prevLatest);
      } else if (this.latestFrame) {
        this.framesHeld += 1;
      }
    } else if (!syncGated && this.liveVideoQueue.length > 0) {
      this.balanceLiveQueues();
      const prevLatest = this.latestFrame;
      this.latestFrame = this.liveVideoQueue.shift()!;
      if (prevLatest && prevLatest !== this.latestFrame) this.recycleVideoBuffer(prevLatest);
    } else if (this.latestFrame) {
      this.framesHeld += 1;
    }
    const stream = this.sinkVideo;
    if (!stream || (stream as { destroyed?: boolean }).destroyed) return false;
    if (this.hasVideoBackpressure()) return false;

    const rawFrame = this.latestFrame ?? this.blackFrame;
    if (!this.latestFrame) {
      this.framesHeld += 1;
    }
    const layoutFrame = this.latestFrame ? this.applyVideoLayout(rawFrame) : rawFrame;
    const frame = this.nvPlan ? this.applyNightVision(layoutFrame) : layoutFrame;
    try {
      if (frame !== this.blackFrame) {
        this.inFlightOut.add(frame);
        const isTransform = frame !== rawFrame;
        stream.write(frame, () => {
          this.inFlightOut.delete(frame);
          if (isTransform) this.releaseTransformBuffer(frame);
          else this.recycleVideoBuffer(frame);
        });
      } else {
        stream.write(frame);
      }
      this.framesOut += 1;
      return true;
    } catch {
      this.inFlightOut.delete(frame);
      this.sinkVideo = null;
      return false;
    }
  }

  /** Exposed for deterministic unit tests. */
  tickAudio(now = monotonicNow()): boolean {
    const syncGated = this.isSourceSyncGated(now);
    if (this.delaySeconds > 0 && !syncGated) {
      const delayMs = this.delaySeconds * 1000;
      while (this.delayedAudio.length > 0 && now - this.delayedAudio[0]!.at >= delayMs) {
        this.pushAudioBytes(this.delayedAudio.shift()!.data);
      }
    }
    const stream = this.sinkAudio;
    if (!stream || (stream as { destroyed?: boolean }).destroyed) return false;
    if (this.hasAudioBackpressure()) return false;

    let out = this.popAudioFrame(now, this.gainLinear !== 1);
    let pooledAudio = false;
    if (this.gainLinear !== 1 && out !== this.silenceFrame) {
      const g = this.gainLinear;
      const gained = this.audioScratchPool.pop() ?? Buffer.allocUnsafe(COMPOSITOR_AUDIO_FRAME_BYTES);
      for (let i = 0; i < COMPOSITOR_AUDIO_FRAME_BYTES; i += 2) {
        const scaled = Math.round(out.readInt16LE(i) * g);
        const clamped = scaled > 32767 ? 32767 : scaled < -32768 ? -32768 : scaled;
        gained.writeInt16LE(clamped, i);
      }
      out = gained;
      pooledAudio = true;
    }
    try {
      if (pooledAudio) {
        this.inFlightAudio.add(out);
        const written = out;
        stream.write(written, () => {
          this.inFlightAudio.delete(written);
          if (this.audioScratchPool.length < 32) {
            this.audioScratchPool.push(written);
          }
        });
      } else {
        stream.write(out);
      }
      this.audioFramesOut += 1;
      return true;
    } catch {
      this.inFlightAudio.delete(out);
      this.sinkAudio = null;
      return false;
    }
  }

  private popAudioFrame(now = monotonicNow(), reuseStaging = false): Buffer {
    if (this.isSourceSyncGated(now)) {
      this.audioUnderruns += 1;
      return this.silenceFrame;
    }
    if (this.delaySeconds === 0) {
      this.balanceLiveQueues();
    }
    if (this.audioQueueBytes < COMPOSITOR_AUDIO_FRAME_BYTES) {
      this.audioUnderruns += 1;
      if (this.audioQueueBytes === 0) return this.silenceFrame;
      // Drain partial tail padded with silence
      const out = reuseStaging
        ? this.audioAssemblyScratch.fill(0)
        : Buffer.alloc(COMPOSITOR_AUDIO_FRAME_BYTES, 0);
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
    let out: Buffer;
    if (first.length === COMPOSITOR_AUDIO_FRAME_BYTES) {
      this.audioQueue.shift();
      this.audioQueueBytes -= COMPOSITOR_AUDIO_FRAME_BYTES;
      out = first;
    } else {
      out = reuseStaging
        ? this.audioAssemblyScratch
        : Buffer.allocUnsafe(COMPOSITOR_AUDIO_FRAME_BYTES);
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
    }
    return out;
  }

  stats(): {
    videoConnected: boolean;
    audioConnected: boolean;
    sinkAttached: boolean;
    framesIn: number;
    framesOut: number;
    audioFramesOut: number;
    avSkewMs: number;
    framesHeld: number;
    audioUnderruns: number;
    audioQueueBytes: number;
    delaySeconds: number;
  } {
    const videoEmittedMs = this.framesOut * (1000 / this.fps);
    const audioEmittedMs = this.audioFramesOut * AUDIO_TICK_MS;
    return {
      videoConnected: Boolean(this.videoSource && !this.videoSource.destroyed),
      audioConnected: Boolean(this.audioSource && !this.audioSource.destroyed),
      sinkAttached: Boolean(this.sinkVideo && this.sinkAudio),
      framesIn: this.framesIn,
      framesOut: this.framesOut,
      audioFramesOut: this.audioFramesOut,
      avSkewMs: Math.round(videoEmittedMs - audioEmittedMs),
      framesHeld: this.framesHeld,
      audioUnderruns: this.audioUnderruns,
      audioQueueBytes: this.audioQueueBytes,
      delaySeconds: this.delaySeconds,
    };
  }
}
