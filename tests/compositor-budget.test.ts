import pino from 'pino';
import { describe, expect, it } from 'vitest';
import { SettingsSchema } from '../src/core/config/schema.js';
import { CompositorEngine } from '../src/core/relay/compositor.js';
import { delayCapacity } from '../src/shared/compositor-budget.js';

describe('compositor delay budget', () => {
  it('accepts the exact rounded budget, rejects smaller budgets and skips disabled delay', () => {
    const video = { resolution: '1920x1080', fps: 60 };
    const delay = {
      size: 30,
      compositor_max_mib: Math.ceil((1920 * 1080 * 1.5 * 60 * 32 + 35 * 192000) / 1048576),
    };
    expect(SettingsSchema.safeParse({ video, delay_buffer: delay }).success).toBe(true);
    delay.compositor_max_mib--;
    expect(SettingsSchema.safeParse({ video, delay_buffer: delay }).success).toBe(false);
    expect(
      SettingsSchema.safeParse({ video, delay_buffer: { ...delay, enabled: false } }).success,
    ).toBe(true);
    expect(SettingsSchema.safeParse({ video, delay_buffer: { size: 300 } }).success).toBe(false);
    expect(
      SettingsSchema.safeParse({ video, delay_buffer: { size: 0, compositor_max_mib: 1 } }).success,
    ).toBe(true);
  });

  it('bounds simultaneous bursts and releases both queues on reconfiguration', () => {
    const engine = new CompositorEngine({
      width: 4,
      height: 4,
      fps: 25,
      delaySeconds: 2,
      autoTick: false,
      host: '127.0.0.1',
      audioPort: 0,
      videoPort: 0,
      logger: pino({ level: 'silent' }),
    });
    engine.pushVideoBytes(Buffer.alloc(24 * 200), 1000);
    expect(engine.stats().framesDropped).toBe(100);
    const pcm = Buffer.alloc(192000);
    for (let i = 0; i < 10; i++) engine.ingestAudio(pcm, 1000);
    expect(engine.stats().delayBytes).toBe(delayCapacity(4, 4, 25, 2).bytes);
    engine.setDelay(1);
    expect(engine.stats().delayBytes).toBe(delayCapacity(4, 4, 25, 1).bytes);
    engine.updateFormat(4, 4, 30);
    expect(engine.stats().delayBytes).toBe(0);
    engine.ingestAudio(pcm, 2000);
    engine.setDelay(0);
    expect(engine.stats().delayBytes).toBe(0);
  });
});
