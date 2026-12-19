import { describe, expect, it } from 'vitest';
import {
  blitYuv420pTile,
  fillYuv420pBlack,
  FrameMixer,
  yuv420pByteLength,
  type RawVideoFrame,
} from '../src/core/relay/frame-mixer.js';

function makeSolidFrame(width: number, height: number, y: number, u: number, v: number): RawVideoFrame {
  const ySize = width * height;
  const uvSize = (width >> 1) * (height >> 1);
  const data = Buffer.alloc(ySize + uvSize * 2);
  data.fill(y, 0, ySize);
  data.fill(u, ySize, ySize + uvSize);
  data.fill(v, ySize + uvSize, ySize + uvSize * 2);
  return { width, height, data };
}

function sampleY(buf: Buffer, width: number, x: number, y: number): number {
  return buf[y * width + x]!;
}

function sampleU(buf: Buffer, width: number, height: number, x: number, y: number): number {
  const ySize = width * height;
  const uvW = width >> 1;
  return buf[ySize + (y >> 1) * uvW + (x >> 1)]!;
}

describe('FrameMixer (#111)', () => {
  it('computes exact YUV420p byte length with even rounding', () => {
    expect(yuv420pByteLength(16, 16)).toBe(16 * 16 + 8 * 8 * 2);
    expect(yuv420pByteLength(1920, 1080)).toBe(1920 * 1080 * 1.5);
  });

  it('fills neutral black (Y=0, U=128, V=128)', () => {
    const buf = Buffer.alloc(yuv420pByteLength(8, 8), 255);
    fillYuv420pBlack(buf, 8, 8);
    expect(buf[0]).toBe(0);
    expect(buf[63]).toBe(0);
    expect(buf[64]).toBe(128);
    expect(buf[buf.length - 1]).toBe(128);
  });

  it('returns slot 0 directly without copying in single mode when dimensions match', () => {
    const mixer = new FrameMixer({ width: 16, height: 16 });
    const frame = makeSolidFrame(16, 16, 90, 100, 110);
    const out = mixer.composeVideo('single', [frame]);
    expect(out.buffer).toBe(frame.data.buffer);
    expect(sampleY(out, 16, 0, 0)).toBe(90);
  });

  it('composes split_h left and right halves accurately', () => {
    const mixer = new FrameMixer({ width: 16, height: 16 });
    const left = makeSolidFrame(8, 16, 40, 60, 80);
    const right = makeSolidFrame(8, 16, 200, 180, 160);
    const out = mixer.composeVideo('split_h', [left, right]);

    expect(sampleY(out, 16, 2, 8)).toBe(40);
    expect(sampleU(out, 16, 16, 2, 8)).toBe(60);
    expect(sampleY(out, 16, 12, 8)).toBe(200);
    expect(sampleU(out, 16, 16, 12, 8)).toBe(180);
  });

  it('composes grid_4 with missing slots rendered black', () => {
    const mixer = new FrameMixer({ width: 16, height: 16 });
    const topLeft = makeSolidFrame(16, 16, 120, 90, 70);
    const bottomRight = makeSolidFrame(16, 16, 220, 150, 140);
    const out = mixer.composeVideo('grid_4', [topLeft, null, null, bottomRight]);

    expect(sampleY(out, 16, 2, 2)).toBe(120);
    expect(sampleY(out, 16, 12, 2)).toBe(0); // empty slot -> black
    expect(sampleU(out, 16, 16, 12, 2)).toBe(128); // empty slot -> neutral chroma
    expect(sampleY(out, 16, 12, 12)).toBe(220);
  });

  it('overlays pip slot in requested corner over primary frame', () => {
    const mixer = new FrameMixer({ width: 20, height: 20 });
    const bg = makeSolidFrame(20, 20, 50, 128, 128);
    const pip = makeSolidFrame(10, 10, 240, 200, 100);
    const out = mixer.composeVideo('pip', [bg, pip], 'bottom_right');

    expect(sampleY(out, 20, 1, 1)).toBe(50);
    expect(sampleY(out, 20, 16, 16)).toBe(240);
  });

  it('safely ignores truncated source buffers in blitYuv420pTile', () => {
    const dst = Buffer.alloc(yuv420pByteLength(8, 8));
    fillYuv420pBlack(dst, 8, 8);
    blitYuv420pTile(dst, 8, 8, { width: 8, height: 8, data: Buffer.alloc(4) }, { index: 0, x: 0, y: 0, w: 8, h: 8 });
    expect(dst[0]).toBe(0);
  });

  it('delegates audio mixing with solo/mute/gain', () => {
    const mixer = new FrameMixer({ width: 16, height: 16 });
    const pcmA = Buffer.alloc(4);
    pcmA.writeInt16LE(10000, 0);
    const pcmB = Buffer.alloc(4);
    pcmB.writeInt16LE(6000, 0);

    const mixed = mixer.mixAudio(
      [
        { pcm: pcmA, audio: { muted: true, gain: 100, solo: false } },
        { pcm: pcmB, audio: { muted: false, gain: 50, solo: false } },
      ],
      4,
    );
    expect(mixed.readInt16LE(0)).toBe(3000);
  });
});
