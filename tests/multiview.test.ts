import { describe, expect, it } from 'vitest';
import { MultiViewController } from '../src/core/multiview/controller.js';
import { computeSlotRects, mixSlotAudioPcm } from '../src/core/multiview/schema.js';

describe('MultiViewController & Multi-Slot helpers (#111)', () => {
  it('computes even YUV420p-aligned layout rects for single, split_h, pip, and grid_4', () => {
    expect(computeSlotRects('single', 1920, 1080)).toEqual([
      { index: 0, x: 0, y: 0, w: 1920, h: 1080 },
    ]);
    expect(computeSlotRects('split_h', 1920, 1080)).toEqual([
      { index: 0, x: 0, y: 0, w: 960, h: 1080 },
      { index: 1, x: 960, y: 0, w: 960, h: 1080 },
    ]);
    const pip = computeSlotRects('pip', 1920, 1080, 'bottom_right');
    expect(pip).toHaveLength(2);
    expect(pip[0]).toEqual({ index: 0, x: 0, y: 0, w: 1920, h: 1080 });
    expect(pip[1]!.w % 2).toBe(0);
    expect(pip[1]!.h % 2).toBe(0);

    const grid = computeSlotRects('grid_4', 1920, 1080);
    expect(grid).toHaveLength(4);
    expect(grid[3]).toEqual({ index: 3, x: 960, y: 540, w: 960, h: 540 });
  });

  it('mixes s16le PCM with mute, solo, gain, and clipping protection', () => {
    const a = Buffer.alloc(4);
    a.writeInt16LE(20000, 0);
    a.writeInt16LE(-20000, 2);
    const b = Buffer.alloc(4);
    b.writeInt16LE(20000, 0);
    b.writeInt16LE(-20000, 2);

    // Both active -> clamped to Int16 range
    const summed = mixSlotAudioPcm(
      [
        { pcm: a, audio: { muted: false, gain: 100, solo: false } },
        { pcm: b, audio: { muted: false, gain: 100, solo: false } },
      ],
      4,
    );
    expect(summed.readInt16LE(0)).toBe(32767);
    expect(summed.readInt16LE(2)).toBe(-32768);

    // Solo isolates slot 2 with 50% gain
    const soloed = mixSlotAudioPcm(
      [
        { pcm: a, audio: { muted: false, gain: 100, solo: false } },
        { pcm: b, audio: { muted: false, gain: 50, solo: true } },
      ],
      4,
    );
    expect(soloed.readInt16LE(0)).toBe(10000);
    expect(soloed.readInt16LE(2)).toBe(-10000);
  });

  it('isolates slot reconnects, supports swap, and clears secondary slots on single', () => {
    const mv = new MultiViewController({ maxSlots: 4, width: 1920, height: 1080 });
    mv.setLayout('split_h');
    mv.assignSlot(0, 'alice', 'Alice');
    mv.assignSlot(1, 'bob', 'Bob');
    mv.updateSlotStatus(0, 'live', 2500);
    mv.updateSlotStatus(1, 'reconnecting', null);

    // Alice is still live -> no global pause
    expect(mv.shouldTriggerGlobalPause()).toBe(false);

    mv.swapSlots(0, 1);
    expect(mv.getState().slots[0]?.streamerId).toBe('bob');
    expect(mv.getState().slots[1]?.streamerId).toBe('alice');
    expect(mv.overlayVariables().slot_1_name).toBe('Bob');
    expect(mv.overlayVariables().slot_2_name).toBe('Alice');

    // Back to single clears secondary slots
    mv.setLayout('single');
    expect(mv.getState().slots[1]?.streamerId).toBeNull();
  });
});
