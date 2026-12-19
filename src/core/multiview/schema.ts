import { z } from 'zod';

export const MultiViewLayoutSchema = z.enum([
  'single',
  'studio_pip',
  'split_h',
  'split_v',
  'pip',
  'grid_4',
]);
export type MultiViewLayout = z.infer<typeof MultiViewLayoutSchema>;

export const MultiViewSlotSourceSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('streamer'),
    streamerId: z.string().trim().min(1).max(128),
    label: z.string().trim().max(128).optional(),
  }),
  z.object({
    kind: z.literal('file'),
    file: z.string().trim().min(1).max(255),
    loop: z.boolean().default(true),
    label: z.string().trim().max(128).optional(),
  }),
]);
export type MultiViewSlotSource = z.infer<typeof MultiViewSlotSourceSchema>;

export const PipCornerSchema = z.enum(['top_left', 'top_right', 'bottom_left', 'bottom_right']);
export type PipCorner = z.infer<typeof PipCornerSchema>;

export const MultiViewSlotAudioSchema = z.object({
  muted: z.boolean().default(false),
  gain: z.number().min(0).max(150).default(100),
  solo: z.boolean().default(false),
});
export type MultiViewSlotAudio = z.infer<typeof MultiViewSlotAudioSchema>;

export interface MultiViewSlotState {
  index: number; // 0..3
  sourceKind?: 'streamer' | 'file' | null;
  streamerId: string | null;
  file?: string | null;
  loop?: boolean;
  label: string;
  status: 'empty' | 'connecting' | 'live' | 'reconnecting';
  audio: MultiViewSlotAudio;
  bitrateKbps: number | null;
}

export interface MultiViewState {
  layout: MultiViewLayout;
  pipCorner: PipCorner;
  maxSlots: number;
  slots: MultiViewSlotState[];
  chatSource: 'primary' | 'all';
}

export interface SlotRect {
  index: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

function even(n: number): number {
  return Math.max(2, Math.floor(n / 2) * 2);
}

/**
 * Computes YUV420p-aligned (even dimensions/offsets) tile rectangles for each slot.
 */
export function computeSlotRects(
  layout: MultiViewLayout,
  width: number,
  height: number,
  pipCorner: PipCorner = 'bottom_right',
): SlotRect[] {
  const W = even(width);
  const H = even(height);
  switch (layout) {
    case 'single':
      return [{ index: 0, x: 0, y: 0, w: W, h: H }];
    case 'split_h': {
      const halfW = even(W / 2);
      return [
        { index: 0, x: 0, y: 0, w: halfW, h: H },
        { index: 1, x: halfW, y: 0, w: W - halfW, h: H },
      ];
    }
    case 'split_v': {
      const halfH = even(H / 2);
      return [
        { index: 0, x: 0, y: 0, w: W, h: halfH },
        { index: 1, x: 0, y: halfH, w: W, h: H - halfH },
      ];
    }
    case 'studio_pip':
    case 'pip': {
      const pipW = even(W * 0.3);
      const pipH = even(H * 0.3);
      const padX = even(W * 0.03);
      const padY = even(H * 0.03);
      const x = pipCorner.endsWith('right') ? W - pipW - padX : padX;
      const y = pipCorner.startsWith('bottom') ? H - pipH - padY : padY;
      return [
        { index: 0, x: 0, y: 0, w: W, h: H },
        { index: 1, x, y, w: pipW, h: pipH },
      ];
    }
    case 'grid_4': {
      const halfW = even(W / 2);
      const halfH = even(H / 2);
      return [
        { index: 0, x: 0, y: 0, w: halfW, h: halfH },
        { index: 1, x: halfW, y: 0, w: W - halfW, h: halfH },
        { index: 2, x: 0, y: halfH, w: halfW, h: H - halfH },
        { index: 3, x: halfW, y: halfH, w: W - halfW, h: H - halfH },
      ];
    }
  }
}

/**
 * Mixes multiple 16-bit signed little-endian PCM buffers into a caller-provided
 * output buffer with per-slot mute, solo, gain (0-150%), and clipping protection.
 * Avoids per-tick allocations in the compositor audio hot path.
 */
export function mixSlotAudioPcmInto(
  out: Buffer,
  inputs: Array<{ pcm: Buffer; audio: MultiViewSlotAudio }>,
  byteLength: number,
): Buffer {
  const sampleCount = Math.floor(Math.min(byteLength, out.length) / 2);
  const usedBytes = sampleCount * 2;
  out.fill(0, 0, usedBytes);
  if (inputs.length === 0 || sampleCount === 0) return out;

  // Broadcast mixer semantics: solo isolates soloed channels even when muted,
  // so muting the sole soloed speaker yields silence instead of blasting other slots.
  const hasSolo = inputs.some((item) => item.audio.solo);
  const active = inputs.filter((item) => {
    if (item.audio.muted || item.audio.gain <= 0) return false;
    if (hasSolo) return item.audio.solo;
    return true;
  });
  if (active.length === 0) return out;

  for (let i = 0; i < sampleCount; i += 1) {
    const offset = i * 2;
    let sum = 0;
    for (const item of active) {
      if (offset + 1 >= item.pcm.length) continue;
      sum += item.pcm.readInt16LE(offset) * (item.audio.gain / 100);
    }
    // Soft-limit / clamp to Int16 range to prevent wraparound distortion
    const clamped = Math.max(-32768, Math.min(32767, Math.round(sum)));
    out.writeInt16LE(clamped, offset);
  }
  return out;
}

/**
 * Mixes multiple 16-bit signed little-endian PCM buffers with per-slot mute,
 * solo, gain (0-150%), and soft-clipping protection.
 */
export function mixSlotAudioPcm(
  inputs: Array<{ pcm: Buffer; audio: MultiViewSlotAudio }>,
  byteLength: number,
): Buffer {
  const sampleCount = Math.floor(byteLength / 2);
  const out = Buffer.alloc(sampleCount * 2);
  return mixSlotAudioPcmInto(out, inputs, sampleCount * 2);
}
