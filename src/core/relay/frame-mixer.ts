import {
  computeSlotRects,
  mixSlotAudioPcm,
  type MultiViewLayout,
  type MultiViewSlotAudio,
  type PipCorner,
  type SlotRect,
} from '../multiview/schema.js';

export interface RawVideoFrame {
  width: number;
  height: number;
  /** Planar YUV420p buffer: Y (w*h) + U (w/2*h/2) + V (w/2*h/2). */
  data: Buffer;
}

export interface MultiViewAudioInput {
  pcm: Buffer;
  audio: MultiViewSlotAudio;
}

export function yuv420pByteLength(width: number, height: number): number {
  const w = evenDim(width);
  const h = evenDim(height);
  return w * h + (w >> 1) * (h >> 1) * 2;
}

function evenDim(n: number): number {
  return Math.max(2, Math.floor(n / 2) * 2);
}

function evenOffset(n: number): number {
  return Math.max(0, Math.floor(n / 2) * 2);
}

/**
 * Fills a planar YUV420p buffer with neutral black (Y=0, U=128, V=128).
 */
export function fillYuv420pBlack(buf: Buffer, width: number, height: number): void {
  const ySize = width * height;
  const uvSize = (width >> 1) * (height >> 1);
  buf.fill(0, 0, ySize);
  buf.fill(128, ySize, ySize + uvSize * 2);
}

/**
 * Scales and blits one planar YUV420p source frame into a destination tile
 * rectangle using nearest-neighbor sampling with centered aspect-preserving
 * cover scaling (or direct copy when source and tile sizes match).
 */
export function blitYuv420pTile(
  dst: Buffer,
  dstWidth: number,
  dstHeight: number,
  src: RawVideoFrame,
  rect: SlotRect,
): void {
  const srcW = evenDim(src.width);
  const srcH = evenDim(src.height);
  const expectedSrcBytes = yuv420pByteLength(srcW, srcH);
  if (src.data.length < expectedSrcBytes) return;

  const tileX = Math.max(0, Math.min(dstWidth - 2, evenOffset(rect.x)));
  const tileY = Math.max(0, Math.min(dstHeight - 2, evenOffset(rect.y)));
  const tileW = Math.min(dstWidth - tileX, evenDim(rect.w));
  const tileH = Math.min(dstHeight - tileY, evenDim(rect.h));
  if (tileW <= 0 || tileH <= 0) return;

  const dstYSize = dstWidth * dstHeight;
  const dstUVWidth = dstWidth >> 1;
  const dstUVHeight = dstHeight >> 1;
  const dstUSize = dstUVWidth * dstUVHeight;

  const srcYSize = srcW * srcH;
  const srcUVWidth = srcW >> 1;
  const srcUSize = srcUVWidth * (srcH >> 1);

  // Fast path: full-frame exact copy
  if (tileX === 0 && tileY === 0 && tileW === dstWidth && tileH === dstHeight && srcW === dstWidth && srcH === dstHeight) {
    src.data.copy(dst, 0, 0, expectedSrcBytes);
    return;
  }

  // Fast path: same dimensions, offset copy row by row
  if (srcW === tileW && srcH === tileH) {
    for (let row = 0; row < tileH; row += 1) {
      const srcOff = row * srcW;
      const dstOff = (tileY + row) * dstWidth + tileX;
      src.data.copy(dst, dstOff, srcOff, srcOff + tileW);
    }
    const uvTileX = tileX >> 1;
    const uvTileY = tileY >> 1;
    const uvTileW = tileW >> 1;
    const uvTileH = tileH >> 1;
    for (let row = 0; row < uvTileH; row += 1) {
      const srcUOff = srcYSize + row * srcUVWidth;
      const dstUOff = dstYSize + (uvTileY + row) * dstUVWidth + uvTileX;
      src.data.copy(dst, dstUOff, srcUOff, srcUOff + uvTileW);

      const srcVOff = srcYSize + srcUSize + row * srcUVWidth;
      const dstVOff = dstYSize + dstUSize + (uvTileY + row) * dstUVWidth + uvTileX;
      src.data.copy(dst, dstVOff, srcVOff, srcVOff + uvTileW);
    }
    return;
  }

  // General path: centered aspect-ratio-preserving cover scaling
  const srcAspect = srcW / srcH;
  const dstAspect = tileW / tileH;
  let cropW = srcW;
  let cropH = srcH;
  let cropX = 0;
  let cropY = 0;
  if (srcAspect > dstAspect) {
    cropW = Math.max(2, Math.floor(srcH * dstAspect));
    cropX = Math.floor((srcW - cropW) / 2);
  } else if (srcAspect < dstAspect) {
    cropH = Math.max(2, Math.floor(srcW / dstAspect));
    cropY = Math.floor((srcH - cropH) / 2);
  }

  // Y plane
  for (let row = 0; row < tileH; row += 1) {
    const sy = Math.min(srcH - 1, cropY + Math.floor((row * cropH) / tileH));
    const srcRowOff = sy * srcW;
    const dstRowOff = (tileY + row) * dstWidth + tileX;
    for (let col = 0; col < tileW; col += 1) {
      const sx = Math.min(srcW - 1, cropX + Math.floor((col * cropW) / tileW));
      dst[dstRowOff + col] = src.data[srcRowOff + sx]!;
    }
  }

  // U & V planes (half resolution)
  const uvTileX = tileX >> 1;
  const uvTileY = tileY >> 1;
  const uvTileW = tileW >> 1;
  const uvTileH = tileH >> 1;
  const uvCropX = cropX >> 1;
  const uvCropY = cropY >> 1;
  const uvCropW = Math.max(1, cropW >> 1);
  const uvCropH = Math.max(1, cropH >> 1);
  const srcUVHeight = srcH >> 1;

  for (let row = 0; row < uvTileH; row += 1) {
    const sy = Math.min(srcUVHeight - 1, uvCropY + Math.floor((row * uvCropH) / uvTileH));
    const srcURowOff = srcYSize + sy * srcUVWidth;
    const srcVRowOff = srcYSize + srcUSize + sy * srcUVWidth;
    const dstURowOff = dstYSize + (uvTileY + row) * dstUVWidth + uvTileX;
    const dstVRowOff = dstYSize + dstUSize + (uvTileY + row) * dstUVWidth + uvTileX;
    for (let col = 0; col < uvTileW; col += 1) {
      const sx = Math.min(srcUVWidth - 1, uvCropX + Math.floor((col * uvCropW) / uvTileW));
      dst[dstURowOff + col] = src.data[srcURowOff + sx]!;
      dst[dstVRowOff + col] = src.data[srcVRowOff + sx]!;
    }
  }
}

export interface FrameMixerOptions {
  width: number;
  height: number;
}

/**
 * Multi-Slot Frame & Audio Mixer (#111) for the Compositor.
 * Composites 1..4 YUV420p slot frames into a single output buffer according to
 * the active MultiView layout (`single`, `split_h`, `split_v`, `pip`, `grid_4`)
 * and mixes per-slot s16le PCM audio with mute/solo/gain and soft clipping.
 */
export class FrameMixer {
  private readonly width: number;
  private readonly height: number;
  private readonly frameBytes: number;
  private outputBuffer: Buffer | null = null;

  constructor(options: FrameMixerOptions) {
    this.width = evenDim(options.width);
    this.height = evenDim(options.height);
    this.frameBytes = yuv420pByteLength(this.width, this.height);
  }

  get outputWidth(): number {
    return this.width;
  }

  get outputHeight(): number {
    return this.height;
  }

  /**
   * Composes slot frames (indexed 0..3) into a caller-provided YUV420p buffer.
   * Safe for async stream writes when the caller uses a buffer pool.
   */
  composeVideoInto(
    dst: Buffer,
    layout: MultiViewLayout,
    slots: Array<RawVideoFrame | null | undefined>,
    pipCorner: PipCorner = 'bottom_right',
  ): boolean {
    if (dst.length < this.frameBytes) return false;
    const rects = computeSlotRects(layout, this.width, this.height, pipCorner);
    fillYuv420pBlack(dst, this.width, this.height);
    for (const rect of rects) {
      const frame = slots[rect.index];
      if (!frame) continue;
      blitYuv420pTile(dst, this.width, this.height, frame, rect);
    }
    return true;
  }

  /**
   * Composes slot frames (indexed 0..3) into a YUV420p frame.
   * In `single` mode with an exact-sized slot 0 frame, returns slot 0 directly
   * with zero extra copy.
   */
  composeVideo(
    layout: MultiViewLayout,
    slots: Array<RawVideoFrame | null | undefined>,
    pipCorner: PipCorner = 'bottom_right',
  ): Buffer {
    if (layout === 'single') {
      const primary = slots[0];
      if (
        primary &&
        primary.width === this.width &&
        primary.height === this.height &&
        primary.data.length >= this.frameBytes
      ) {
        return primary.data.subarray(0, this.frameBytes);
      }
    }

    if (!this.outputBuffer || this.outputBuffer.length !== this.frameBytes) {
      this.outputBuffer = Buffer.alloc(this.frameBytes);
    }
    this.composeVideoInto(this.outputBuffer, layout, slots, pipCorner);
    return this.outputBuffer;
  }

  /**
   * Mixes per-slot s16le PCM audio into a single buffer of `byteLength` bytes.
   */
  mixAudio(inputs: MultiViewAudioInput[], byteLength: number): Buffer {
    return mixSlotAudioPcm(inputs, byteLength);
  }
}
