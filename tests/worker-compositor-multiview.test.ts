import { Writable } from 'node:stream';
import { createConnection } from 'node:net';
import pino from 'pino';
import { afterEach, describe, expect, it } from 'vitest';
import { WorkerCompositor } from '../src/core/relay/worker-compositor.js';

const logger = pino({ enabled: false });

function makeSolidYuv(width: number, height: number, y: number): Buffer {
  const ySize = width * height;
  const uvSize = (width >> 1) * (height >> 1);
  const buf = Buffer.alloc(ySize + uvSize * 2);
  buf.fill(y, 0, ySize);
  buf.fill(128, ySize);
  return buf;
}

describe('WorkerCompositor MultiView (#111)', () => {
  const compositors: WorkerCompositor[] = [];

  afterEach(async () => {
    while (compositors.length > 0) {
      await compositors.pop()!.stop();
    }
  });

  it('exposes secondary slotEndpoints and composes split_h frames over the worker boundary', async () => {
    const wc = new WorkerCompositor({
      host: '127.0.0.1',
      videoPort: 0,
      audioPort: 0,
      width: 16,
      height: 16,
      fps: 25,
      delaySeconds: 0,
      autoTick: true,
      logger,
    });
    compositors.push(wc);
    await wc.start();

    expect(wc.slotEndpoints).toHaveLength(3);
    const ep1 = wc.slotEndpoint(1);
    expect(ep1?.videoPort).toBeGreaterThan(0);
    expect(ep1?.audioPort).toBeGreaterThan(0);

    const videoOut: Buffer[] = [];
    const sinkVideo = new Writable({
      write(chunk: Buffer, _enc, cb) {
        videoOut.push(Buffer.from(chunk));
        cb();
      },
    });
    const sinkAudio = new Writable({
      write(_chunk: Buffer, _enc, cb) {
        cb();
      },
    });

    wc.attachSink(sinkVideo, sinkAudio);
    wc.setMultiViewLayout('split_h');
    wc.setMultiViewSlotDimensions(1, 8, 16);

    const primarySock = createConnection({ host: '127.0.0.1', port: wc.videoPort });
    const secSock = createConnection({ host: '127.0.0.1', port: ep1!.videoPort });
    await Promise.all([
      new Promise<void>((res, rej) => {
        primarySock.once('connect', res);
        primarySock.once('error', rej);
      }),
      new Promise<void>((res, rej) => {
        secSock.once('connect', res);
        secSock.once('error', rej);
      }),
    ]);

    primarySock.write(makeSolidYuv(16, 16, 60));
    secSock.write(makeSolidYuv(8, 16, 220));

    // Wait for worker tick to compose and transfer frame
    const deadline = Date.now() + 3000;
    let matched = false;
    while (Date.now() < deadline && !matched) {
      await new Promise((r) => setTimeout(r, 40));
      matched = videoOut.some(
        (frame) => frame[8 * 16 + 2] === 60 && frame[8 * 16 + 12] === 220,
      );
    }
    expect(matched).toBe(true);

    // Swap slots 0 <-> 1 without closing sockets or sink
    wc.swapMultiViewSlots(0, 1);
    let swapped = false;
    const swapDeadline = Date.now() + 3000;
    while (Date.now() < swapDeadline && !swapped) {
      await new Promise((r) => setTimeout(r, 40));
      swapped = videoOut.some(
        (frame) => frame[8 * 16 + 2] === 220 && frame[8 * 16 + 12] === 60,
      );
    }
    expect(swapped).toBe(true);

    // Reset back to single frees slot 1
    wc.setMultiViewLayout('single');
    await new Promise((r) => setTimeout(r, 80));

    primarySock.destroy();
    secSock.destroy();
  });
});
