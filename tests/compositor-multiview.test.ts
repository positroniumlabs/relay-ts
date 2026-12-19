import { Writable } from 'node:stream';
import { createConnection } from 'node:net';
import pino from 'pino';
import { afterEach, describe, expect, it } from 'vitest';
import {
  COMPOSITOR_AUDIO_FRAME_BYTES,
  CompositorEngine,
} from '../src/core/relay/compositor.js';
import { yuv420pByteLength } from '../src/core/relay/frame-mixer.js';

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

describe('CompositorEngine MultiView (#111)', () => {
  const engines: CompositorEngine[] = [];

  afterEach(async () => {
    while (engines.length > 0) {
      await engines.pop()!.stop();
    }
  });

  function createEngine(width = 16, height = 16) {
    const engine = new CompositorEngine({
      host: '127.0.0.1',
      videoPort: 0,
      audioPort: 0,
      width,
      height,
      fps: 25,
      delaySeconds: 0,
      autoTick: false,
      logger,
    });
    engines.push(engine);
    return engine;
  }

  it('composes 4 parallel TCP slots in grid_4 without tearing during async in-flight writes', async () => {
    const engine = createEngine(16, 16);
    await engine.start();

    const endpoints = engine.slotEndpoints;
    expect(endpoints).toHaveLength(3);

    const videoWrites: Array<{ chunk: Buffer; done: () => void }> = [];
    const sinkVideo = {
      writable: true,
      writableLength: 0,
      writableHighWaterMark: 1024 * 1024,
      destroyed: false,
      on() {
        return this;
      },
      write(chunk: Buffer, cb?: () => void) {
        videoWrites.push({ chunk, done: () => cb?.() });
        return true;
      },
    } as unknown as NodeJS.WritableStream;
    const audioChunks: Buffer[] = [];
    const sinkAudio = new Writable({
      write(chunk: Buffer, _enc, cb) {
        audioChunks.push(Buffer.from(chunk));
        cb();
      },
    });

    engine.attachSink(sinkVideo, sinkAudio);
    engine.setMultiViewLayout('grid_4');

    // Push primary frame (slot 0) directly and secondary frames via TCP sockets
    engine.pushVideoBytes(makeSolidYuv(16, 16, 40));
    const s1 = await connectAndWrite(endpoints[0]!.videoPort, makeSolidYuv(16, 16, 90));
    const s2 = await connectAndWrite(endpoints[1]!.videoPort, makeSolidYuv(16, 16, 140));
    const s3 = await connectAndWrite(endpoints[2]!.videoPort, makeSolidYuv(16, 16, 200));

    // Wait briefly for loopback delivery
    await new Promise((r) => setTimeout(r, 40));

    expect(engine.tickVideo()).toBe(true);
    expect(videoWrites).toHaveLength(1);
    const snapshot1 = Buffer.from(videoWrites[0]!.chunk);
    expect(sampleY(snapshot1, 16, 2, 2)).toBe(40);
    expect(sampleY(snapshot1, 16, 12, 2)).toBe(90);
    expect(sampleY(snapshot1, 16, 2, 12)).toBe(140);
    expect(sampleY(snapshot1, 16, 12, 12)).toBe(200);

    // Push a new frame while write 1 is STILL IN FLIGHT -> write 1 buffer must stay untouched
    engine.pushVideoBytes(makeSolidYuv(16, 16, 250));
    expect(engine.tickVideo()).toBe(true);
    expect(videoWrites).toHaveLength(2);
    expect(videoWrites[0]!.chunk.equals(snapshot1)).toBe(true);
    expect(sampleY(videoWrites[1]!.chunk, 16, 2, 2)).toBe(250);

    // Flush callbacks
    for (const w of videoWrites) w.done();
    expect(engine.stats().framesOut).toBe(2);

    s1.destroy();
    s2.destroy();
    s3.destroy();
  });

  it('swaps logical slots without disconnecting sockets or restarting sink, and isolates audio solo/mute', async () => {
    const engine = createEngine(16, 16);
    await engine.start();
    const ep1 = engine.slotEndpoints[0]!;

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

    engine.setMultiViewLayout('split_h');
    engine.setMultiViewSlotDimensions(1, 8, 16);
    engine.setMultiViewSlotAudio(1, { gain: 100 });

    const v1 = await connectAndWrite(ep1.videoPort, makeSolidYuv(8, 16, 210));
    const a1 = await connectAndWrite(ep1.audioPort, makeConstantPcm(5000));
    const a0 = await connectAndWrite(engine.audioPort, makeConstantPcm(3000));
    await new Promise((r) => setTimeout(r, 20));
    engine.pushVideoBytes(makeSolidYuv(16, 16, 50));

    await new Promise((r) => setTimeout(r, 40));

    expect(engine.tickVideo()).toBe(true);
    expect(engine.tickAudio()).toBe(true);
    expect(sampleY(videoOut[0]!, 16, 2, 8)).toBe(50);
    expect(sampleY(videoOut[0]!, 16, 12, 8)).toBe(210);
    expect(audioOut[0]!.length).toBe(COMPOSITOR_AUDIO_FRAME_BYTES);
    expect(audioOut[0]!.readInt16LE(0)).toBe(8000);

    // Swap slots 0 <-> 1 without disconnecting socket v1/a1
    engine.swapMultiViewSlots(0, 1);
    expect(v1.destroyed).toBe(false);
    expect(a1.destroyed).toBe(false);

    // Re-feed one audio frame each for the swapped tick
    a0.write(makeConstantPcm(3000));
    a1.write(makeConstantPcm(5000));
    await new Promise((r) => setTimeout(r, 30));

    expect(engine.tickVideo()).toBe(true);
    expect(engine.tickAudio()).toBe(true);
    expect(sampleY(videoOut[1]!, 16, 2, 8)).toBe(210);
    expect(sampleY(videoOut[1]!, 16, 12, 8)).toBe(50);

    // Solo slot 0 (which is now physical slot 1 = 5000) with 50% gain -> 2500
    engine.setMultiViewSlotAudio(0, { solo: true, gain: 50 });
    a0.write(makeConstantPcm(3000));
    a1.write(makeConstantPcm(5000));
    await new Promise((r) => setTimeout(r, 30));

    expect(engine.tickAudio()).toBe(true);
    expect(audioOut[2]!.readInt16LE(0)).toBe(2500);

    // Slot 1 disconnects -> slot 0 holds last frame and continues without crash
    v1.destroy();
    a1.destroy();
    a0.destroy();
    await new Promise((r) => setTimeout(r, 20));
    expect(engine.tickVideo()).toBe(true);
    expect(sampleY(videoOut[2]!, 16, 2, 8)).toBe(210);

    // Returning to single frees secondary buffers & restores slot 0 identity
    engine.setMultiViewLayout('single');
    expect(engine.getMultiViewSlotStats()[0]!.lastDataAt).toBeNull();
    expect(engine.tickVideo()).toBe(true);
    expect(videoOut[3]!.length).toBe(yuv420pByteLength(16, 16));
    expect(sampleY(videoOut[3]!, 16, 12, 8)).toBe(50);
  });
});
