import { PassThrough } from 'node:stream';
import { createConnection } from 'node:net';
import pino from 'pino';
import { describe, expect, it } from 'vitest';
import {
  COMPOSITOR_AUDIO_FRAME_BYTES,
  CompositorEngine,
} from '../src/core/relay/compositor.js';

const logger = pino({ level: 'silent' });

describe('CompositorEngine', () => {
  it('assembles partial YUV420p chunks and holds the latest frame on source stall', () => {
    const compositor = new CompositorEngine({
      host: '127.0.0.1',
      videoPort: 0,
      audioPort: 0,
      width: 4,
      height: 4,
      fps: 15,
      logger,
      autoTick: false,
    });
    const frameSize = (4 * 4 * 3) / 2; // 24 bytes
    const videoOut: Buffer[] = [];
    const audioOut: Buffer[] = [];
    const videoStream = new PassThrough();
    const audioStream = new PassThrough();
    videoStream.on('data', (c: Buffer) => videoOut.push(c));
    audioStream.on('data', (c: Buffer) => audioOut.push(c));

    compositor.attachSink(videoStream, audioStream);

    // Before any frame arrives, tickVideo emits broadcast-black frame
    compositor.tickVideo(1000);
    expect(videoOut).toHaveLength(1);
    expect(videoOut[0]!.length).toBe(frameSize);
    expect(videoOut[0]![0]).toBe(16);

    // Push frame split across two chunks
    const frame1 = Buffer.alloc(frameSize, 0xaa);
    compositor.pushVideoBytes(frame1.subarray(0, 10), 1020);
    compositor.pushVideoBytes(frame1.subarray(10), 1040);

    compositor.tickVideo(1066);
    compositor.tickVideo(1133); // Hold same frame when no new frame arrived
    expect(videoOut).toHaveLength(3);
    expect(videoOut[1]!.equals(frame1)).toBe(true);
    expect(videoOut[2]!.equals(frame1)).toBe(true);
  });

  it('fills audio underruns with exact 20ms silence frames', () => {
    const compositor = new CompositorEngine({
      host: '127.0.0.1',
      videoPort: 0,
      audioPort: 0,
      width: 4,
      height: 4,
      fps: 15,
      logger,
      autoTick: false,
    });
    const videoStream = new PassThrough();
    const audioStream = new PassThrough();
    const audioOut: Buffer[] = [];
    audioStream.on('data', (c: Buffer) => audioOut.push(c));
    compositor.attachSink(videoStream, audioStream);

    // Underrun emits 3840 zero bytes
    compositor.tickAudio(1000);
    expect(audioOut).toHaveLength(1);
    expect(audioOut[0]!.length).toBe(COMPOSITOR_AUDIO_FRAME_BYTES);
    expect(audioOut[0]!.every((b) => b === 0)).toBe(true);

    // Push 1.5 audio frames (5760 bytes) -> first tick gets full 3840, second gets 1920 + 1920 silence
    const pcm = Buffer.alloc(COMPOSITOR_AUDIO_FRAME_BYTES + 1920, 0x11);
    compositor.ingestAudio(pcm, 1010);
    compositor.tickAudio(1020);
    compositor.tickAudio(1040);
    expect(audioOut[1]!.every((b) => b === 0x11)).toBe(true);
    expect(audioOut[2]!.length).toBe(COMPOSITOR_AUDIO_FRAME_BYTES);
    expect(audioOut[2]!.subarray(0, 1920).every((b) => b === 0x11)).toBe(true);
    expect(audioOut[2]!.subarray(1920).every((b) => b === 0)).toBe(true);
  });

  it('delays video frames and audio chunks when delaySeconds > 0', () => {
    const compositor = new CompositorEngine({
      host: '127.0.0.1',
      videoPort: 0,
      audioPort: 0,
      width: 4,
      height: 4,
      fps: 15,
      delaySeconds: 2,
      enabled: true,
      logger,
      autoTick: false,
    });
    const frameSize = 24;
    const videoOut: Buffer[] = [];
    const videoStream = new PassThrough();
    videoStream.on('data', (c: Buffer) => videoOut.push(c));
    compositor.attachSink(videoStream, new PassThrough());

    const f1 = Buffer.alloc(frameSize, 0x55);
    compositor.pushVideoBytes(f1, 1000);
    compositor.tickVideo(2000); // Only 1s elapsed -> still black hold
    expect(videoOut[0]![0]).toBe(16);

    compositor.tickVideo(3100); // >2s elapsed -> releases f1
    expect(videoOut[1]!.equals(f1)).toBe(true);
  });

  it('accepts rawvideo and PCM over local TCP sockets', async () => {
    const compositor = new CompositorEngine({
      host: '127.0.0.1',
      videoPort: 0,
      audioPort: 0,
      width: 4,
      height: 4,
      fps: 15,
      logger,
      autoTick: false,
    });
    await compositor.start();
    try {
      const videoOut: Buffer[] = [];
      const audioOut: Buffer[] = [];
      const vs = new PassThrough();
      const as = new PassThrough();
      vs.on('data', (c: Buffer) => videoOut.push(c));
      as.on('data', (c: Buffer) => audioOut.push(c));
      compositor.attachSink(vs, as);

      const vSock = createConnection(compositor.videoPort, '127.0.0.1');
      const aSock = createConnection(compositor.audioPort, '127.0.0.1');
      await Promise.all([
        new Promise<void>((r) => vSock.once('connect', () => r())),
        new Promise<void>((r) => aSock.once('connect', () => r())),
      ]);

      const frame = Buffer.alloc(24, 0x77);
      const pcm = Buffer.alloc(COMPOSITOR_AUDIO_FRAME_BYTES, 0x22);
      vSock.write(frame);
      aSock.write(pcm);
      await new Promise((r) => setTimeout(r, 40));

      compositor.tickVideo();
      compositor.tickAudio();
      expect(videoOut[0]!.equals(frame)).toBe(true);
      expect(audioOut[0]!.equals(pcm)).toBe(true);

      vSock.destroy();
      aSock.destroy();
    } finally {
      await compositor.stop();
    }
  });

  it('keeps feeding frames across >3s startup backpressure without dropping video/audio desync', () => {
    const compositor = new CompositorEngine({
      host: '127.0.0.1',
      videoPort: 0,
      audioPort: 0,
      width: 4,
      height: 4,
      fps: 15,
      logger,
      autoTick: false,
    });
    const frameBytes = 24;
    // Pause reading so writableLength fills cleanly (> 4 frames, < 75 frames).
    const vs = new PassThrough({ highWaterMark: 1 });
    const as = new PassThrough({ highWaterMark: 1 });
    vs.pause();
    as.pause();
    compositor.attachSink(vs, as);

    const frame = Buffer.alloc(frameBytes, 0x33);
    compositor.pushVideoBytes(frame, 1000);
    for (let i = 0; i < 45; i += 1) {
      compositor.tickVideo(1000 + i * 67);
      compositor.tickAudio(1000 + i * 20);
    }
    expect(compositor.stats().framesOut).toBe(45);
  });
});
