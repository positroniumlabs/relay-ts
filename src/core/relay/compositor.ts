import { delayCapacity } from '../../shared/compositor-budget.js';
import { createServer, type Server, type Socket } from 'node:net';
import type { Logger } from 'pino';
import type { CompositorVideoLayerSpec } from '../overlays/video-layer.js';
import {
  mixSlotAudioPcmInto,
  type MultiViewLayout,
  type MultiViewSlotAudio,
  type PipCorner,
} from '../multiview/schema.js';
import { FrameMixer, type RawVideoFrame } from './frame-mixer.js';
import {
  SecondarySlotBuffer,
  type MultiViewSlotEndpoint,
  type MultiViewSlotTelemetry,
} from './multiview-slot.js';

export interface CompositorVideoLayout {
  enabled: boolean;
  scale: number;
  position_x: number;
  position_y: number;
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
  videoLayers?: CompositorVideoLayerSpec[];
  audioGainDb?: number;
  logger: Logger;
  autoTick?: boolean;
  onSourceOutput?: (id: string | null) => void;
}

interface VideoLayoutPlan {
  source: 'primary' | 'pip';
  sourceWidth: number;
  sourceHeight: number;
  spec?: CompositorVideoLayerSpec;
  identityScale: boolean;
  fullFrameIdentity: boolean;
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
  opacity: number;
  /** Optional rounded-corner/opacity mask for luma (0..255). */
  maskY: Uint8Array | null;
  /** Optional border overlay in YUV + alpha (0..255). */
  borderY: number;
  borderU: number;
  borderV: number;
  borderAlphaY: Uint8Array | null;
}

interface DelayedVideoFrame {
  sourceId: string | null;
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

function clampByte(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : v | 0;
}

function rgbToYuv(r: number, g: number, b: number): { y: number; u: number; v: number } {
  return {
    y: clampByte(((66 * r + 129 * g + 25 * b + 128) >> 8) + 16),
    u: clampByte(((-38 * r - 74 * g + 112 * b + 128) >> 8) + 128),
    v: clampByte(((112 * r - 94 * g - 18 * b + 128) >> 8) + 128),
  };
}

function parseColorRgbaSimple(raw: string): { r: number; g: number; b: number; a: number } {
  const s = (raw ?? '').trim();
  const atIdx = s.indexOf('@');
  const base = (atIdx >= 0 ? s.slice(0, atIdx) : s).trim();
  const alphaSuffix = atIdx >= 0 ? Number(s.slice(atIdx + 1)) : NaN;
  const hex = base.startsWith('#') ? base.slice(1) : base;
  if (/^[0-9a-fA-F]{6}$/.test(hex)) {
    const r = Number.parseInt(hex.slice(0, 2), 16);
    const g = Number.parseInt(hex.slice(2, 4), 16);
    const b = Number.parseInt(hex.slice(4, 6), 16);
    const a = Number.isFinite(alphaSuffix) ? Math.max(0, Math.min(1, alphaSuffix)) : 1;
    return { r, g, b, a };
  }
  const rgbaMatch = s.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i);
  if (rgbaMatch) {
    return {
      r: Number(rgbaMatch[1]) || 0,
      g: Number(rgbaMatch[2]) || 0,
      b: Number(rgbaMatch[3]) || 0,
      a: rgbaMatch[4] !== undefined ? Math.max(0, Math.min(1, Number(rgbaMatch[4]))) : 1,
    };
  }
  return { r: 59, g: 130, b: 246, a: 1 };
}

function roundEven(val: number): number {
  return Math.max(0, Math.round(val / 2) * 2);
}

function buildRoundedMasks(
  w: number,
  h: number,
  radius: number,
  borderWidth: number,
  borderAlpha: number,
): { maskY: Uint8Array | null; borderAlphaY: Uint8Array | null } {
  const r = Math.max(0, Math.min(radius, Math.floor(Math.min(w, h) / 2)));
  const bw = Math.max(0, Math.min(Math.round(borderWidth), Math.floor(Math.min(w, h) / 4)));
  if (r <= 0 && (bw <= 0 || borderAlpha <= 0)) {
    return { maskY: null, borderAlphaY: null };
  }
  const maskY = r > 0 ? new Uint8Array(w * h) : null;
  const borderAlphaY = bw > 0 && borderAlpha > 0 ? new Uint8Array(w * h) : null;
  const innerR = Math.max(0, r - bw);
  for (let y = 0; y < h; y += 1) {
    const dyEdge = Math.min(y, h - 1 - y);
    for (let x = 0; x < w; x += 1) {
      const dxEdge = Math.min(x, w - 1 - x);
      const idx = y * w + x;
      let inside = true;
      let inBorder = false;
      if (r > 0 && dxEdge < r && dyEdge < r) {
        const cx = r - dxEdge - 0.5;
        const cy = r - dyEdge - 0.5;
        const dist = Math.hypot(cx, cy);
        inside = dist <= r;
        if (inside && borderAlphaY && dist >= innerR) {
          inBorder = true;
        }
      } else if (borderAlphaY && (dxEdge < bw || dyEdge < bw)) {
        inBorder = true;
      }
      if (maskY) maskY[idx] = inside ? 255 : 0;
      if (borderAlphaY && inBorder && inside) {
        borderAlphaY[idx] = Math.round(borderAlpha * 255);
      }
    }
  }
  return { maskY, borderAlphaY };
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
  private nextSourceId: string | null = null;
  private videoSourceId: string | null = null;
  private latestSourceId: string | null = null;
  private reportedSourceId: string | null | undefined;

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
  private delayedAudioBytes = 0;
  private capacity: ReturnType<typeof delayCapacity>;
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
  private framesDropped = 0;
  private frameTimeMs = 0;
  private framesHeld = 0;
  private audioUnderruns = 0;

  private currentLayout: CompositorVideoLayout = {
    enabled: false,
    scale: 100,
    position_x: 50,
    position_y: 50,
  };
  private videoLayersSpec: CompositorVideoLayerSpec[] | null = null;
  private detectedRegion: { x: number; y: number; w: number; h: number } | null = null;
  private detectedRegionLockedBySource = false;
  private layoutPlans: VideoLayoutPlan[] = [];
  private underlayBaseYuv: Buffer | null = null;
  private layoutVersion = 0;
  private lastTransformedSrc: Buffer | null = null;
  private lastTransformedPipSrc: Buffer | null = null;
  private lastTransformedVersion = -1;
  private lastTransformedOut: Buffer | null = null;
  private lastRegionCheckedSrc: Buffer | null = null;
  private transformPool: Buffer[] = [];
  private readonly inFlightOut = new Set<Buffer>();
  private audioScratchPool: Buffer[] = [];
  private readonly audioAssemblyScratch = Buffer.allocUnsafe(COMPOSITOR_AUDIO_FRAME_BYTES);
  private readonly inFlightAudio = new Set<Buffer>();

  private gainLinear = 1;

  // MultiView (Issue #111): physical slot 0 uses the primary servers/queues above.
  // Physical slots 1..3 are lazy-buffered loopback TCP endpoints.
  private readonly secondarySlots: SecondarySlotBuffer[] = [];
  private frameMixer: FrameMixer;
  private multiViewLayout: MultiViewLayout = 'single';
  private multiViewPipCorner: PipCorner = 'bottom_right';
  /** Maps logical layout slot index (0..3) -> physical input index (0..3). */
  private slotMap: [number, number, number, number] = [0, 1, 2, 3];
  /** Per logical slot audio controls (mute / gain / solo). Secondary slots default to 0%. */
  private slotAudio: MultiViewSlotAudio[] = Array.from({ length: 4 }, (_, index) => ({
    muted: false,
    gain: index === 0 ? 100 : 0,
    solo: false,
  }));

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
    this.capacity = delayCapacity(this.width, this.height, this.fps, this.delaySeconds);
    this.enabled = options.enabled ?? true;
    this.activeVideoPort = options.videoPort;
    this.activeAudioPort = options.audioPort;
    this.frameMixer = new FrameMixer({ width: this.width, height: this.height });
    for (let i = 1; i <= 3; i += 1) {
      this.secondarySlots.push(
        new SecondarySlotBuffer({
          index: i,
          host: this.options.host,
          width: this.width,
          height: this.height,
        }),
      );
    }
    if (options.videoLayers) {
      this.setVideoLayers(options.videoLayers);
    } else if (options.layout) {
      this.setVideoLayout(options.layout);
    }
    if (options.audioGainDb !== undefined) this.setAudioGainDb(options.audioGainDb);
  }

  setAudioGainDb(gainDb: number): void {
    const clamped = Math.max(-40, Math.min(24, gainDb || 0));
    this.gainLinear = clamped === 0 ? 1 : Math.pow(10, clamped / 20);
  }

  setVideoLayout(layout: CompositorVideoLayout): void {
    this.videoLayersSpec = null;
    this.currentLayout = { ...layout };
    this.rebuildLayoutPlan();
  }

  setVideoLayers(layers: CompositorVideoLayerSpec[]): void {
    this.videoLayersSpec = [...layers].sort((a, b) => a.z_index - b.z_index);
    this.rebuildLayoutPlan();
  }

  /**
   * Pre-bakes an RGBA underlay canvas (all layers below the video layer) into
   * YUV420p blended over broadcast black so per-frame composition only copies once.
   */
  setUnderlayFrame(rgba: Buffer | null): void {
    const expected = this.width * this.height * 4;
    if (!rgba || rgba.length !== expected) {
      if (this.underlayBaseYuv !== null) {
        this.underlayBaseYuv = null;
        this.layoutVersion += 1;
        this.lastTransformedSrc = null;
      }
      return;
    }

    let anyOpaque = false;
    for (let i = 3; i < expected; i += 4) {
      if (rgba[i]! > 0) {
        anyOpaque = true;
        break;
      }
    }
    if (!anyOpaque) {
      if (this.underlayBaseYuv !== null) {
        this.underlayBaseYuv = null;
        this.layoutVersion += 1;
        this.lastTransformedSrc = null;
      }
      return;
    }

    const w = this.width;
    const h = this.height;
    const ySize = w * h;
    const halfW = w >> 1;
    const halfH = h >> 1;
    const uvSize = halfW * halfH;
    const out = Buffer.allocUnsafe(ySize + uvSize * 2);

    // Y plane (blend RGB onto black RGB(0,0,0) -> BT.601 Y)
    for (let i = 0; i < ySize; i += 1) {
      const p = i * 4;
      const a = rgba[p + 3]!;
      if (a === 0) {
        out[i] = 16;
      } else {
        const alpha = a / 255;
        const r = rgba[p]! * alpha;
        const g = rgba[p + 1]! * alpha;
        const b = rgba[p + 2]! * alpha;
        out[i] = clampByte(((66 * r + 129 * g + 25 * b + 128) >> 8) + 16);
      }
    }

    // Subsampled U/V planes (2x2 average)
    const uOff = ySize;
    const vOff = ySize + uvSize;
    for (let hy = 0; hy < halfH; hy += 1) {
      const y0 = hy * 2;
      const y1 = y0 + 1;
      for (let hx = 0; hx < halfW; hx += 1) {
        const x0 = hx * 2;
        const x1 = x0 + 1;
        let sr = 0;
        let sg = 0;
        let sb = 0;
        for (const [px, py] of [
          [x0, y0],
          [x1, y0],
          [x0, y1],
          [x1, y1],
        ] as const) {
          const idx = (py * w + px) * 4;
          const a = rgba[idx + 3]! / 255;
          sr += rgba[idx]! * a;
          sg += rgba[idx + 1]! * a;
          sb += rgba[idx + 2]! * a;
        }
        const r = sr * 0.25;
        const g = sg * 0.25;
        const b = sb * 0.25;
        const uvIdx = hy * halfW + hx;
        out[uOff + uvIdx] = clampByte(((-38 * r - 74 * g + 112 * b + 128) >> 8) + 128);
        out[vOff + uvIdx] = clampByte(((112 * r - 94 * g - 18 * b + 128) >> 8) + 128);
      }
    }

    this.underlayBaseYuv = out;
    this.layoutVersion += 1;
    this.lastTransformedSrc = null;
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
    const primary = this.layoutPlans.find((plan) => plan.source === 'primary');
    if (primary) {
      return {
        x: primary.dstStartX,
        y: primary.dstStartY,
        w: primary.copyW,
        h: primary.copyH,
      };
    }
    if (this.videoLayersSpec !== null) {
      return { x: 0, y: 0, w: 0, h: 0 };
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

  private buildPlanForLegacyLayout(layout: CompositorVideoLayout): VideoLayoutPlan | null {
    if (
      !layout.enabled ||
      (layout.scale === 100 && layout.position_x === 50 && layout.position_y === 50)
    ) {
      return null;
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
    return {
      source: 'primary',
      sourceWidth: this.width,
      sourceHeight: this.height,
      identityScale,
      fullFrameIdentity: false,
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
      opacity: 1,
      maskY: null,
      borderY: 16,
      borderU: 128,
      borderV: 128,
      borderAlphaY: null,
    };
  }

  private buildPlanForVideoLayer(
    spec: CompositorVideoLayerSpec,
    sourceWidth = this.width,
    sourceHeight = this.height,
  ): VideoLayoutPlan | null {
    if (!spec.enabled) return null;
    const isPrimaryCanvas =
      spec.source === 'primary' && sourceWidth === this.width && sourceHeight === this.height;
    const baseSrc = isPrimaryCanvas
      ? (this.detectedRegion ?? { x: 0, y: 0, w: sourceWidth, h: sourceHeight })
      : { x: 0, y: 0, w: sourceWidth, h: sourceHeight };
    const cropL = Math.max(0, Math.min(45, spec.crop?.left ?? 0)) / 100;
    const cropR = Math.max(0, Math.min(45, spec.crop?.right ?? 0)) / 100;
    const cropT = Math.max(0, Math.min(45, spec.crop?.top ?? 0)) / 100;
    const cropB = Math.max(0, Math.min(45, spec.crop?.bottom ?? 0)) / 100;

    const srcX = baseSrc.x + roundEven(baseSrc.w * cropL);
    const srcY = baseSrc.y + roundEven(baseSrc.h * cropT);
    const srcW = Math.max(2, roundEven(baseSrc.w * Math.max(0.1, 1 - cropL - cropR)));
    const srcH = Math.max(2, roundEven(baseSrc.h * Math.max(0.1, 1 - cropT - cropB)));
    const clampedSrcW = Math.min(sourceWidth - srcX, srcW) & ~1;
    const clampedSrcH = Math.min(sourceHeight - srcY, srcH) & ~1;
    if (clampedSrcW < 2 || clampedSrcH < 2) return null;

    const boxX = Math.min(this.width - 2, roundEven((this.width * Math.max(0, Math.min(100, spec.x))) / 100));
    const boxY = Math.min(this.height - 2, roundEven((this.height * Math.max(0, Math.min(100, spec.y))) / 100));
    const boxW = Math.min(this.width - boxX, Math.max(2, roundEven((this.width * Math.max(2, Math.min(100, spec.width))) / 100)));
    const boxH = Math.min(this.height - boxY, Math.max(2, roundEven((this.height * Math.max(2, Math.min(100, spec.height))) / 100)));

    let effSrcX = srcX;
    let effSrcY = srcY;
    let effSrcW = clampedSrcW;
    let effSrcH = clampedSrcH;
    let dstX = boxX;
    let dstY = boxY;
    let dstW = boxW;
    let dstH = boxH;

    if (spec.fit === 'contain') {
      const scale = Math.min(boxW / clampedSrcW, boxH / clampedSrcH);
      dstW = Math.max(2, Math.min(boxW, roundEven(clampedSrcW * scale)));
      dstH = Math.max(2, Math.min(boxH, roundEven(clampedSrcH * scale)));
      dstX = boxX + (roundEven(boxW - dstW) >> 1);
      dstY = boxY + (roundEven(boxH - dstH) >> 1);
    } else if (spec.fit === 'cover') {
      const srcAspect = clampedSrcW / clampedSrcH;
      const boxAspect = boxW / boxH;
      if (srcAspect > boxAspect) {
        effSrcW = Math.max(2, Math.min(clampedSrcW, roundEven(clampedSrcH * boxAspect)));
        effSrcX = srcX + (roundEven(clampedSrcW - effSrcW) >> 1);
      } else if (srcAspect < boxAspect) {
        effSrcH = Math.max(2, Math.min(clampedSrcH, roundEven(clampedSrcW / boxAspect)));
        effSrcY = srcY + (roundEven(clampedSrcH - effSrcH) >> 1);
      }
    }

    dstX = Math.max(0, Math.min(this.width - 2, dstX)) & ~1;
    dstY = Math.max(0, Math.min(this.height - 2, dstY)) & ~1;
    dstW = Math.max(2, Math.min(this.width - dstX, dstW)) & ~1;
    dstH = Math.max(2, Math.min(this.height - dstY, dstH)) & ~1;

    const ySrcX = new Int32Array(dstW);
    for (let dx = 0; dx < dstW; dx += 1) {
      ySrcX[dx] = Math.min(effSrcX + effSrcW - 1, effSrcX + Math.floor((dx * effSrcW) / dstW));
    }
    const ySrcY = new Int32Array(dstH);
    for (let dy = 0; dy < dstH; dy += 1) {
      ySrcY[dy] = Math.min(effSrcY + effSrcH - 1, effSrcY + Math.floor((dy * effSrcH) / dstH));
    }

    const halfSrcX = effSrcX >> 1;
    const halfSrcY = effSrcY >> 1;
    const halfSrcW = Math.max(1, effSrcW >> 1);
    const halfSrcH = Math.max(1, effSrcH >> 1);
    const halfDstW = dstW >> 1;
    const halfDstH = dstH >> 1;

    const uvSrcX = new Int32Array(halfDstW);
    for (let dx = 0; dx < halfDstW; dx += 1) {
      uvSrcX[dx] = Math.min(halfSrcX + halfSrcW - 1, halfSrcX + Math.floor((dx * halfSrcW) / halfDstW));
    }
    const uvSrcY = new Int32Array(halfDstH);
    for (let dy = 0; dy < halfDstH; dy += 1) {
      uvSrcY[dy] = Math.min(halfSrcY + halfSrcH - 1, halfSrcY + Math.floor((dy * halfSrcH) / halfDstH));
    }

    const parsedBorder = parseColorRgbaSimple(spec.border_color);
    const borderYuv = rgbToYuv(parsedBorder.r, parsedBorder.g, parsedBorder.b);
    const { maskY, borderAlphaY } = buildRoundedMasks(
      dstW,
      dstH,
      spec.border_radius ?? 0,
      spec.border_width ?? 0,
      parsedBorder.a,
    );
    const opacity = Math.max(0, Math.min(1, spec.opacity ?? 1));
    const identityScale = dstW === effSrcW && dstH === effSrcH;
    const fullFrameIdentity =
      identityScale &&
      dstX === 0 &&
      dstY === 0 &&
      effSrcX === 0 &&
      effSrcY === 0 &&
      dstW === this.width &&
      dstH === this.height &&
      !maskY &&
      !borderAlphaY &&
      opacity >= 0.999;

    return {
      source: spec.source,
      sourceWidth,
      sourceHeight,
      spec,
      identityScale,
      fullFrameIdentity,
      srcStartX: effSrcX & ~1,
      srcStartY: effSrcY & ~1,
      dstStartX: dstX,
      dstStartY: dstY,
      copyW: dstW,
      copyH: dstH,
      ySrcX,
      ySrcY,
      uvSrcX,
      uvSrcY,
      opacity,
      maskY,
      borderY: borderYuv.y,
      borderU: borderYuv.u,
      borderV: borderYuv.v,
      borderAlphaY,
    };
  }

  private rebuildLayoutPlan(): void {
    this.layoutVersion += 1;
    const prevOut = this.lastTransformedOut;
    this.lastTransformedSrc = null;
    this.lastTransformedPipSrc = null;
    this.lastTransformedOut = null;
    this.releaseTransformBuffer(prevOut);

    if (this.videoLayersSpec !== null) {
      const plans: VideoLayoutPlan[] = [];
      for (const spec of this.videoLayersSpec) {
        const plan = this.buildPlanForVideoLayer(spec);
        if (plan) plans.push(plan);
      }
      this.layoutPlans = plans;
      return;
    }

    const legacyPlan = this.buildPlanForLegacyLayout(this.currentLayout);
    this.layoutPlans = legacyPlan ? [legacyPlan] : [];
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

  private getPhysicalVideoFrame(phys: number): RawVideoFrame | null {
    if (phys === 0) {
      return this.latestFrame
        ? { width: this.width, height: this.height, data: this.latestFrame }
        : null;
    }
    return this.secondarySlots[phys - 1]?.getLatestVideoFrame() ?? null;
  }

  private hasActivePipVideoLayer(): boolean {
    return this.layoutPlans.some((p) => p.source === 'pip');
  }

  private applyVideoLayout(src: Buffer): Buffer {
    const usesVideoLayers = this.videoLayersSpec !== null;
    const pipActive = this.multiViewLayout === 'studio_pip' || this.hasActivePipVideoLayer();
    const primaryPhysFrame = this.slotMap[0] === 0
      ? { width: this.width, height: this.height, data: src }
      : this.getPhysicalVideoFrame(this.slotMap[0]!);
    const pipPhysFrame = pipActive ? this.getPhysicalVideoFrame(this.slotMap[1]!) : null;

    const identityOrDisabled = usesVideoLayers
      ? this.layoutPlans.length === 1 &&
        this.layoutPlans[0]!.source === 'primary' &&
        this.layoutPlans[0]!.fullFrameIdentity &&
        this.slotMap[0] === 0
      : !this.currentLayout.enabled ||
        (this.currentLayout.scale === 100 &&
          this.currentLayout.position_x === 50 &&
          this.currentLayout.position_y === 50);
    if (!this.underlayBaseYuv && this.layoutPlans.length === 0 && !usesVideoLayers && identityOrDisabled) {
      return primaryPhysFrame?.data ?? src;
    }
    if (!this.underlayBaseYuv && identityOrDisabled) {
      return primaryPhysFrame?.data ?? src;
    }
    if (this.slotMap[0] === 0 && src !== this.lastRegionCheckedSrc) {
      this.lastRegionCheckedSrc = src;
      if (!this.detectedRegion) {
        const region = this.detectActiveContentRegion(src);
        if (region) {
          this.detectedRegion = region;
          if (usesVideoLayers || this.currentLayout.enabled) {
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
        if (usesVideoLayers || this.currentLayout.enabled) {
          this.rebuildLayoutPlan();
        }
      }
    }

    if (
      !this.underlayBaseYuv &&
      this.layoutPlans.length === 1 &&
      this.layoutPlans[0]!.source === 'primary' &&
      this.layoutPlans[0]!.fullFrameIdentity &&
      this.slotMap[0] === 0
    ) {
      return src;
    }
    if (this.layoutPlans.length === 0 && !usesVideoLayers && !this.underlayBaseYuv) {
      return primaryPhysFrame?.data ?? src;
    }
    const primaryData = primaryPhysFrame?.data ?? null;
    const pipData = pipPhysFrame?.data ?? null;
    if (
      this.lastTransformedSrc === primaryData &&
      this.lastTransformedPipSrc === pipData &&
      this.lastTransformedVersion === this.layoutVersion &&
      this.lastTransformedOut &&
      !this.inFlightOut.has(this.lastTransformedOut)
    ) {
      return this.lastTransformedOut;
    }

    const prevOut = this.lastTransformedOut;
    const out = this.acquireTransformBuffer();
    if (this.underlayBaseYuv) {
      this.underlayBaseYuv.copy(out);
    } else {
      this.blackFrame.copy(out);
    }

    const dstW = this.width;
    const dstH = this.height;
    const dstYSize = dstW * dstH;
    const dstHalfW = dstW >> 1;
    const dstHalfH = dstH >> 1;
    const dstUvPlaneSize = dstHalfW * dstHalfH;
    const dstUOffset = dstYSize;
    const dstVOffset = dstYSize + dstUvPlaneSize;

    for (let planIdx = 0; planIdx < this.layoutPlans.length; planIdx += 1) {
      let plan = this.layoutPlans[planIdx]!;
      const layerFrame = plan.source === 'pip' ? pipPhysFrame : primaryPhysFrame;
      if (!layerFrame) continue;

      // Rebuild plan dynamically when a source (e.g. PiP or swapped slot) arrives at a different resolution.
      if (
        plan.spec &&
        (layerFrame.width !== plan.sourceWidth || layerFrame.height !== plan.sourceHeight)
      ) {
        const rebuilt = this.buildPlanForVideoLayer(plan.spec, layerFrame.width, layerFrame.height);
        if (!rebuilt) continue;
        plan = rebuilt;
        this.layoutPlans[planIdx] = rebuilt;
      }

      const layerSrc = layerFrame.data;
      const srcW = plan.sourceWidth;
      const srcH = plan.sourceHeight;
      const srcHalfW = srcW >> 1;
      const srcHalfH = srcH >> 1;
      const srcUOffset = srcW * srcH;
      const srcVOffset = srcUOffset + srcHalfW * srcHalfH;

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
        maskY,
        borderAlphaY,
        borderY,
        borderU,
        borderV,
        opacity,
      } = plan;
      const halfDstX = dstStartX >> 1;
      const halfDstY = dstStartY >> 1;
      const hasAlpha = Boolean(maskY) || opacity < 0.999;

      if (identityScale && !hasAlpha && !borderAlphaY) {
        for (let dy = 0; dy < copyH; dy += 1) {
          const sIdx = (srcStartY + dy) * srcW + srcStartX;
          const dIdx = (dstStartY + dy) * dstW + dstStartX;
          layerSrc.copy(out, dIdx, sIdx, sIdx + copyW);
        }
        const halfSrcX = srcStartX >> 1;
        const halfSrcY = srcStartY >> 1;
        const halfCopyW = copyW >> 1;
        const halfCopyH = copyH >> 1;
        for (let dy = 0; dy < halfCopyH; dy += 1) {
          const sRow = (halfSrcY + dy) * srcHalfW + halfSrcX;
          const dRow = (halfDstY + dy) * dstHalfW + halfDstX;
          layerSrc.copy(out, dstUOffset + dRow, srcUOffset + sRow, srcUOffset + sRow + halfCopyW);
          layerSrc.copy(out, dstVOffset + dRow, srcVOffset + sRow, srcVOffset + sRow + halfCopyW);
        }
      } else {
        for (let dy = 0; dy < copyH; dy += 1) {
          const syOffset = ySrcY[dy]! * srcW;
          const dyOffset = (dstStartY + dy) * dstW + dstStartX;
          const mRow = dy * copyW;
          for (let dx = 0; dx < copyW; dx += 1) {
            const mIdx = mRow + dx;
            const mask = maskY ? maskY[mIdx]! : 255;
            if (mask === 0) continue;
            const bAlpha = borderAlphaY ? borderAlphaY[mIdx]! : 0;
            const pxIdx = dyOffset + dx;
            if (bAlpha >= 250) {
              out[pxIdx] = borderY;
              continue;
            }
            let yVal = layerSrc[syOffset + ySrcX[dx]!]!;
            if (opacity < 0.999) {
              yVal = Math.round(out[pxIdx]! * (1 - opacity) + yVal * opacity);
            }
            if (bAlpha > 0) {
              const ba = bAlpha / 255;
              yVal = Math.round(yVal * (1 - ba) + borderY * ba);
            }
            out[pxIdx] = yVal;
          }
        }

        const halfCopyW = uvSrcX.length;
        const halfCopyH = uvSrcY.length;
        for (let dy = 0; dy < halfCopyH; dy += 1) {
          const sRow = uvSrcY[dy]! * srcHalfW;
          const dRow = (halfDstY + dy) * dstHalfW + halfDstX;
          const mRow = (dy * 2) * copyW;
          for (let dx = 0; dx < halfCopyW; dx += 1) {
            const mIdx = mRow + dx * 2;
            const mask = maskY ? maskY[mIdx]! : 255;
            if (mask === 0) continue;
            const bAlpha = borderAlphaY ? borderAlphaY[mIdx]! : 0;
            const outIdx = dRow + dx;
            if (bAlpha >= 250) {
              out[dstUOffset + outIdx] = borderU;
              out[dstVOffset + outIdx] = borderV;
              continue;
            }
            const sx = uvSrcX[dx]!;
            let uVal = layerSrc[srcUOffset + sRow + sx]!;
            let vVal = layerSrc[srcVOffset + sRow + sx]!;
            if (opacity < 0.999) {
              uVal = Math.round(out[dstUOffset + outIdx]! * (1 - opacity) + uVal * opacity);
              vVal = Math.round(out[dstVOffset + outIdx]! * (1 - opacity) + vVal * opacity);
            }
            if (bAlpha > 0) {
              const ba = bAlpha / 255;
              uVal = Math.round(uVal * (1 - ba) + borderU * ba);
              vVal = Math.round(vVal * (1 - ba) + borderV * ba);
            }
            out[dstUOffset + outIdx] = uVal;
            out[dstVOffset + outIdx] = vVal;
          }
        }
      }
    }

    this.lastTransformedSrc = primaryData;
    this.lastTransformedPipSrc = pipData;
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

  get slotEndpoints(): MultiViewSlotEndpoint[] {
    return this.secondarySlots.map((slot) => slot.endpoint);
  }

  slotEndpoint(physicalIndex: number): MultiViewSlotEndpoint | null {
    if (physicalIndex === 0) {
      return {
        index: 0,
        host: this.options.host,
        videoPort: this.activeVideoPort,
        audioPort: this.activeAudioPort,
      };
    }
    return this.secondarySlots[physicalIndex - 1]?.endpoint ?? null;
  }

  setMultiViewLayout(layout: MultiViewLayout, pipCorner?: PipCorner): void {
    this.multiViewLayout = layout;
    if (pipCorner) this.multiViewPipCorner = pipCorner;
    if (layout === 'single') {
      // Zero-overhead return to single-stream mode: free secondary buffers & restore identity map
      for (const slot of this.secondarySlots) {
        slot.reset();
      }
      this.slotMap = [0, 1, 2, 3];
      for (let i = 1; i < this.slotAudio.length; i += 1) {
        this.slotAudio[i] = { muted: false, gain: 0, solo: false };
      }
    }
  }

  setMultiViewSlotAudio(index: number, patch: Partial<MultiViewSlotAudio>): void {
    const current = this.slotAudio[index];
    if (!current) return;
    this.slotAudio[index] = {
      muted: patch.muted ?? current.muted,
      gain: patch.gain === undefined ? current.gain : Math.max(0, Math.min(150, patch.gain)),
      solo: patch.solo ?? current.solo,
    };
  }

  swapMultiViewSlots(a: number, b: number): void {
    if (a < 0 || a > 3 || b < 0 || b > 3 || a === b) return;
    const tmpPhys = this.slotMap[a]!;
    this.slotMap[a] = this.slotMap[b]!;
    this.slotMap[b] = tmpPhys;
    const tmpAudio = this.slotAudio[a]!;
    this.slotAudio[a] = this.slotAudio[b]!;
    this.slotAudio[b] = tmpAudio;
  }

  resetMultiViewSlot(physicalIndex: number): void {
    const slot = this.secondarySlots[physicalIndex - 1];
    slot?.reset();
  }

  setMultiViewSlotDimensions(physicalIndex: number, width: number, height: number): void {
    const slot = this.secondarySlots[physicalIndex - 1];
    slot?.setDimensions(width, height);
  }

  getMultiViewSlotStats(): MultiViewSlotTelemetry[] {
    return this.secondarySlots.map((slot) => slot.stats());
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
      ...this.secondarySlots.map((slot) => slot.start()),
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
      ...this.secondarySlots.map((slot) => slot.stop()),
    ]);
    this.videoServer = undefined;
    this.audioServer = undefined;
  }

  private closeServer(server?: Server): Promise<void> {
    if (!server) return Promise.resolve();
    return new Promise<void>((resolve) => server.close(() => resolve()));
  }

  attachSink(videoStream: NodeJS.WritableStream | null, audioStream: NodeJS.WritableStream | null): void {
    this.reportedSourceId = undefined;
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
    if (formatChanged || fpsChanged) {
      this.reset();
      this.frameMixer = new FrameMixer({ width: w, height: h });
      this.capacity = delayCapacity(w, h, nextFps, this.delaySeconds);
    }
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

      this.detectedRegion = null;
      this.detectedRegionLockedBySource = false;
      this.lastRegionCheckedSrc = null;
      this.lastTransformedSrc = null;
      this.lastTransformedOut = null;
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
    this.capacity = delayCapacity(this.width, this.height, this.fps, this.delaySeconds);
    if (this.delaySeconds === 0) {
      this.flushDelayQueues();
    } else {
      while (this.delayedVideo.length > this.capacity.videoFrames) {
        this.framesDropped += 1;
        this.recycleVideoBuffer(this.delayedVideo.shift()!.frame);
      }
      while (this.delayedAudioBytes > this.capacity.audioBytes) this.shiftDelayedAudio();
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
    this.delayedAudioBytes = 0;
  }

  private shiftDelayedAudio(): DelayedAudioChunk {
    const item = this.delayedAudio.shift()!;
    this.delayedAudioBytes -= item.data.length;
    return item;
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
      this.latestSourceId = this.delayedVideo[this.delayedVideo.length - 1]!.sourceId;
      this.latestFrame = last;
      this.delayedVideo.length = 0;
    }
    while (this.delayedAudio.length > 0) {
      const item = this.shiftDelayedAudio();
      this.pushAudioBytes(item.data);
    }
  }

  private clearLiveVideoQueue(): void {
    while (this.liveVideoQueue.length > 0) {
      this.recycleVideoBuffer(this.liveVideoQueue.pop()!);
    }
  }

  /** Bind the label to the next primary TCP producer, never to frames already buffered. */
  setNextSource(id: string | null): void {
    this.nextSourceId = id;
  }

  private handleVideoSource(socket: Socket): void {
    socket.setNoDelay(true);
    if (this.videoSource && this.videoSource !== socket) {
      this.videoSource.destroy();
    }
    this.videoSourceId = this.nextSourceId;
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
      this.framesDropped += 1;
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
      this.framesDropped += 1;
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
          this.delayedVideo.push({ at, sourceId: this.videoSourceId, frame: this.activeScratch, epochId: this.sourceEpochId, mediaOffsetMs });
          if (this.delayedVideo.length > this.capacity.videoFrames) {
            this.framesDropped += 1;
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
              this.framesDropped += 1;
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
      const maxDelayMs = (this.delaySeconds + 5) * 1000;
      const data = chunk.subarray(-this.capacity.audioBytes);
      while (this.delayedAudio.length > 0 &&
        (now - this.delayedAudio[0]!.at > maxDelayMs ||
          this.delayedAudioBytes + data.length > this.capacity.audioBytes)) {
        this.shiftDelayedAudio();
      }
      this.delayedAudio.push({ at, data: Buffer.from(data), epochId: this.sourceEpochId, mediaOffsetMs });
      this.delayedAudioBytes += data.length;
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
      const delay = !this.sinkVideo && !this.sinkAudio
        ? AUDIO_TICK_MS
        : Math.max(1, Math.min(AUDIO_TICK_MS, Math.round(nextAt - nowAfter)));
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
    const start = monotonicNow();
    const emitted = this.emitVideo(now);
    if (emitted) this.frameTimeMs += monotonicNow() - start;
    return emitted;
  }

  private emitVideo(now: number): boolean {
    const syncGated = this.isSourceSyncGated(now);
    let held = false;
    if (this.delaySeconds > 0) {
      const delayMs = this.delaySeconds * 1000;
      let nextDelayed: Buffer | null = null;
      if (!syncGated) {
        while (this.delayedVideo.length > 0 && now - this.delayedVideo[0]!.at >= delayMs) {
          const { frame: popped, sourceId } = this.delayedVideo.shift()!;
          this.latestSourceId = sourceId;
          if (nextDelayed) {
            this.framesDropped += 1;
            this.recycleVideoBuffer(nextDelayed);
          }
          nextDelayed = popped;
        }
      }
      if (nextDelayed) {
        const prevLatest = this.latestFrame;
        this.latestFrame = nextDelayed;
        if (prevLatest && prevLatest !== nextDelayed) this.recycleVideoBuffer(prevLatest);
      } else if (this.latestFrame) {
        held = true;
      }
    } else if (!syncGated && this.liveVideoQueue.length > 0) {
      this.balanceLiveQueues();
      const prevLatest = this.latestFrame;
      this.latestSourceId = this.videoSourceId;
      this.latestFrame = this.liveVideoQueue.shift()!;
      if (prevLatest && prevLatest !== this.latestFrame) this.recycleVideoBuffer(prevLatest);
    } else if (this.latestFrame) {
      held = true;
    }
    const stream = this.sinkVideo;
    if (!stream || (stream as { destroyed?: boolean }).destroyed) return false;
    if (this.hasVideoBackpressure()) return false;

    const useGridMixer =
      this.multiViewLayout !== 'single' && this.multiViewLayout !== 'studio_pip';
    const hasPipFrame =
      (this.multiViewLayout === 'studio_pip' || this.hasActivePipVideoLayer()) &&
      Boolean(this.getPhysicalVideoFrame(this.slotMap[1]!));
    let frame: Buffer;
    let rawFrame: Buffer | null = null;
    if (useGridMixer) {
      const slotFrames: Array<RawVideoFrame | null> = [null, null, null, null];
      let hasAny = false;
      for (let logical = 0; logical < 4; logical += 1) {
        const sec = this.getPhysicalVideoFrame(this.slotMap[logical]!);
        if (sec) {
          slotFrames[logical] = sec;
          hasAny = true;
        }
      }
      if (!hasAny) {
        frame = this.blackFrame;
      } else {
        const mixed = this.acquireTransformBuffer();
        this.frameMixer.composeVideoInto(
          mixed,
          this.multiViewLayout,
          slotFrames,
          this.multiViewPipCorner,
        );
        frame = mixed;
      }
    } else {
      rawFrame = this.latestFrame ?? this.blackFrame;
      const shouldComposeLayers =
        Boolean(this.latestFrame) ||
        hasPipFrame ||
        this.slotMap[0] !== 0 ||
        Boolean(this.underlayBaseYuv);
      frame = shouldComposeLayers ? this.applyVideoLayout(rawFrame) : rawFrame;
    }
    try {
      if (frame !== this.blackFrame) {
        this.inFlightOut.add(frame);
        const isTransform = useGridMixer || frame !== rawFrame;
        const sourceId = this.latestFrame ? this.latestSourceId : null;
        stream.write(frame, (error) => {
          if (!error && stream === this.sinkVideo && sourceId !== this.reportedSourceId) {
            this.reportedSourceId = sourceId;
            this.options.onSourceOutput?.(sourceId);
          }
          this.inFlightOut.delete(frame);
          if (isTransform) this.releaseTransformBuffer(frame);
          else this.recycleVideoBuffer(frame);
        });
      } else {
        stream.write(frame);
      }
      if (held || (!useGridMixer && !this.latestFrame && !hasPipFrame)) this.framesHeld += 1;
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
        this.pushAudioBytes(this.shiftDelayedAudio().data);
      }
    }
    const stream = this.sinkAudio;
    if (!stream || (stream as { destroyed?: boolean }).destroyed) return false;
    if (this.hasAudioBackpressure()) return false;

    const slot0Audio = this.slotAudio[0]!;
    const slot1Audio = this.slotAudio[1]!;
    const secondary1Connected = Boolean(
      this.secondarySlots[0]?.stats().audioConnected ||
        this.secondarySlots[0]?.stats().videoConnected,
    );
    const multiViewAudio =
      this.multiViewLayout !== 'single' ||
      this.slotMap[0] !== 0 ||
      secondary1Connected ||
      this.hasActivePipVideoLayer() ||
      slot0Audio.muted ||
      slot0Audio.gain !== 100 ||
      slot0Audio.solo ||
      slot1Audio.muted ||
      slot1Audio.gain !== 0 ||
      slot1Audio.solo;

    let out: Buffer;
    let pooledAudio = false;
    if (multiViewAudio) {
      const primaryPcm = this.popAudioFrame(now, true);
      const inputs: Array<{ pcm: Buffer; audio: MultiViewSlotAudio }> = [];
      const activeSlotCount =
        this.multiViewLayout === 'single' && !secondary1Connected && !this.hasActivePipVideoLayer()
          ? 1
          : this.multiViewLayout === 'grid_4'
            ? 4
            : 2;
      for (let logical = 0; logical < 4; logical += 1) {
        const phys = this.slotMap[logical]!;
        let pcm: Buffer | null;
        if (phys === 0) {
          pcm = primaryPcm;
        } else {
          // Always drain connected secondary slots so queues stay bounded
          pcm = this.secondarySlots[phys - 1]?.popAudioFrame() ?? null;
        }
        if (logical < activeSlotCount && pcm && pcm !== this.silenceFrame) {
          inputs.push({ pcm, audio: this.slotAudio[logical]! });
        }
      }
      const mixed = this.audioScratchPool.pop() ?? Buffer.allocUnsafe(COMPOSITOR_AUDIO_FRAME_BYTES);
      mixSlotAudioPcmInto(mixed, inputs, COMPOSITOR_AUDIO_FRAME_BYTES);
      if (this.gainLinear !== 1) {
        const g = this.gainLinear;
        for (let i = 0; i < COMPOSITOR_AUDIO_FRAME_BYTES; i += 2) {
          const scaled = Math.round(mixed.readInt16LE(i) * g);
          const clamped = scaled > 32767 ? 32767 : scaled < -32768 ? -32768 : scaled;
          mixed.writeInt16LE(clamped, i);
        }
      }
      out = mixed;
      pooledAudio = true;
    } else {
      out = this.popAudioFrame(now, this.gainLinear !== 1);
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
    framesDropped: number;
    frameTimeMs: number;
    framesHeld: number;
    audioUnderruns: number;
    audioQueueBytes: number;
    delaySeconds: number;
    delayBytes: number;
  } {
    // Lifetime counters span sink sessions and formats. Compare the current master clock.
    const manual = this.options.autoTick === false;
    const videoEmittedMs = (manual ? this.framesOut : this.sinkVideoTicksEmitted) * (1000 / this.fps);
    const audioEmittedMs = (manual ? this.audioFramesOut : this.sinkAudioTicksEmitted) * AUDIO_TICK_MS;
    return {
      videoConnected: Boolean(this.videoSource && !this.videoSource.destroyed),
      audioConnected: Boolean(this.audioSource && !this.audioSource.destroyed),
      sinkAttached: Boolean(this.sinkVideo && this.sinkAudio),
      framesIn: this.framesIn,
      framesOut: this.framesOut,
      audioFramesOut: this.audioFramesOut,
      avSkewMs: Math.round(videoEmittedMs - audioEmittedMs),
      framesDropped: this.framesDropped,
      frameTimeMs: this.frameTimeMs,
      framesHeld: this.framesHeld,
      audioUnderruns: this.audioUnderruns,
      audioQueueBytes: this.audioQueueBytes,
      delaySeconds: this.delaySeconds,
      delayBytes: this.delayedVideo.length * this.frameBytes + this.delayedAudioBytes,
    };
  }
}
