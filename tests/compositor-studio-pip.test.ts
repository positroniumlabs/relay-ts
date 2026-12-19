import { Writable } from 'node:stream';
import { createConnection } from 'node:net';
import pino from 'pino';
import { afterEach, describe, expect, it } from 'vitest';
import {
  COMPOSITOR_AUDIO_FRAME_BYTES,
  CompositorEngine,
} from '../src/core/relay/compositor.js';

const logger = pino({ enabled: false });

function makeSolidYuv(width: number, height: number, y: number, u = 128, v = 128): Buffer {
  const ySize = width * height;
  const uvSize = (width >> 1) * (height >> 1);
  const buf = Buffer.alloc(ySize + uvSize * 2);
  buf.fill(y, 0, ySize);
  buf.fill(u, ySize, ySize + uvSize);
  buf.fill(v, ySize + uvSize, ySize + uvSize * 2);
  return buf;
}

function makeConstantPcm(sample: number, bytes = COMPOSITOR_AUDIO_FRAME_BYTES): Buffer {
  const buf = Buffer.alloc(bytes);
  for (let i = 0; i < bytes; i += 2) {
    buf.writeInt16LE(sample, i);
  }
  return buf;
}

function sampleY(buf: Buffer, width: number, x: number, y: number): number {
  return buf[y * width + x]!;
}

async function connectAndWrite(port: number, data: Buffer) {
  const socket = createConnection({ host: '127.0.0.1', port });
  await new Promise<void>((resolve, reject) => {
    socket.once('connect', resolve);
    socket.once('error', reject);
  });
  await new Promise<void>((resolve) => socket.write(data, () => resolve()));
  return socket;
}

describe('CompositorEngine Studio PiP-Video layer (#111 Dual-Source)', () => {
  const engines: CompositorEngine[] = [];

  afterEach(async () => {
    while (engines.length > 0) {
      await engines.pop()!.stop();
    }
  });

  it('renders real slot-2 pixels inside Studio PiP box, skips when empty, invalidates cache on PiP update, and mixes audio with 0% PiP default', async () => {
    const engine = new CompositorEngine({
      host: '127.0.0.1',
      videoPort: 0,
      audioPort: 0,
      width: 16,
      height: 16,
      fps: 25,
      delaySeconds: 0,
      autoTick: false,
      logger,
    });
    engines.push(engine);
    await engine.start();

    const videoOut: Buffer[] = [];
    const audioOut: Buffer[] = [];
    engine.attachSink(
      new Writable({
        write(chunk: Buffer, _enc, cb) {
          videoOut.push(Buffer.from(chunk));
          cb();
        },
      }),
      new Writable({
        write(chunk: Buffer, _enc, cb) {
          audioOut.push(Buffer.from(chunk));
          cb();
        },
      }),
    );

    engine.setVideoLayers([
      {
        id: 'main',
        source: 'primary',
        enabled: true,
        z_index: 10,
        x: 0,
        y: 0,
        width: 100,
        height: 100,
        fit: 'cover',
        crop: { top: 0, right: 0, bottom: 0, left: 0 },
        opacity: 1,
        border_radius: 0,
        border_width: 0,
        border_color: '#3b82f6',
        glow_color: '',
      },
      {
        id: 'pip-box',
        source: 'pip',
        enabled: true,
        z_index: 20,
        x: 50,
        y: 50,
        width: 50,
        height: 50,
        fit: 'cover',
        crop: { top: 0, right: 0, bottom: 0, left: 0 },
        opacity: 1,
        border_radius: 0,
        border_width: 0,
        border_color: '#3b82f6',
        glow_color: '',
      },
    ]);
    engine.setMultiViewLayout('studio_pip');

    // Feed primary ONLY -> PiP box must NOT show black or corrupt main image
    engine.pushVideoBytes(makeSolidYuv(16, 16, 55));
    expect(engine.tickVideo()).toBe(true);
    expect(sampleY(videoOut[0]!, 16, 2, 2)).toBe(55);
    expect(sampleY(videoOut[0]!, 16, 12, 12)).toBe(55);

    // Connect secondary slot 1 at a DIFFERENT resolution (8x8)
    const ep1 = engine.slotEndpoints[0]!;
    engine.setMultiViewSlotDimensions(1, 8, 8);
    const v1 = await connectAndWrite(ep1.videoPort, makeSolidYuv(8, 8, 210));
    const a1 = await connectAndWrite(ep1.audioPort, makeConstantPcm(6000));
    const a0 = await connectAndWrite(engine.audioPort, makeConstantPcm(4000));
    await new Promise((r) => setTimeout(r, 40));

    // Push primary frame after audio socket connected (sync gate)
    engine.pushVideoBytes(makeSolidYuv(16, 16, 55));
    await new Promise((r) => setTimeout(r, 20));

    expect(engine.tickVideo()).toBe(true);
    expect(sampleY(videoOut[1]!, 16, 2, 2)).toBe(55); // primary area
    expect(sampleY(videoOut[1]!, 16, 12, 12)).toBe(210); // Studio PiP box = slot 1!

    // Cache invalidation: primary stays frozen, ONLY PiP frame changes to 180
    v1.write(makeSolidYuv(8, 8, 180));
    await new Promise((r) => setTimeout(r, 30));
    expect(engine.tickVideo()).toBe(true);
    expect(sampleY(videoOut[2]!, 16, 2, 2)).toBe(55);
    expect(sampleY(videoOut[2]!, 16, 12, 12)).toBe(180);

    // Audio default: PiP (slot 1) starts at 0% -> only primary (4000) heard!
    expect(engine.tickAudio()).toBe(true);
    expect(audioOut[0]!.readInt16LE(0)).toBe(4000);

    // Raise PiP volume to 50% -> 4000 + 3000 = 7000
    engine.setMultiViewSlotAudio(1, { gain: 50 });
    a0.write(makeConstantPcm(4000));
    a1.write(makeConstantPcm(6000));
    await new Promise((r) => setTimeout(r, 30));
    expect(engine.tickAudio()).toBe(true);
    expect(audioOut[1]!.readInt16LE(0)).toBe(7000);

    // Swap main <-> PiP without disconnecting sockets
    engine.swapMultiViewSlots(0, 1);
    expect(v1.destroyed).toBe(false);
    expect(engine.tickVideo()).toBe(true);
    expect(sampleY(videoOut[3]!, 16, 2, 2)).toBe(180); // now main = old PiP
    expect(sampleY(videoOut[3]!, 16, 12, 12)).toBe(55); // now PiP = old main

    a0.destroy();
    a1.destroy();
    v1.destroy();
  });
});
