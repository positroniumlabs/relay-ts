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

  it('never overwrites queued stream.write buffers while backpressured', () => {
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
    const vs = new PassThrough({ highWaterMark: 1 });
    const as = new PassThrough({ highWaterMark: 1 });
    const writtenRefs: Buffer[] = [];
    const origWrite = vs.write.bind(vs);
    vs.write = ((chunk: Buffer, ...rest: unknown[]) => {
      writtenRefs.push(chunk);
      return (origWrite as (...a: unknown[]) => boolean)(chunk, ...rest);
    }) as typeof vs.write;
    vs.pause();
    compositor.attachSink(vs, as);

    // Push 20 distinct frames while sink is paused/backpressured (pool size is 8)
    for (let i = 1; i <= 20; i += 1) {
      compositor.pushVideoBytes(Buffer.alloc(frameBytes, i), 1000 + i * 67);
      compositor.tickVideo(1000 + i * 67);
    }
    expect(writtenRefs).toHaveLength(20);
    for (let i = 0; i < 20; i += 1) {
      expect(writtenRefs[i]![0]).toBe(i + 1);
    }
  });

  it('gates early audio behind silence until first video frame arrives so A/V start in sync', async () => {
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

      // Simulate ffmpeg opening audio socket 300ms before video socket & sending Audio PTS=0
      const aSock = createConnection(compositor.audioPort, '127.0.0.1');
      await new Promise<void>((r) => aSock.once('connect', () => r()));
      const pcmFirst = Buffer.alloc(COMPOSITOR_AUDIO_FRAME_BYTES, 0x44);
      const pcmSecond = Buffer.alloc(COMPOSITOR_AUDIO_FRAME_BYTES, 0x55);
      aSock.write(pcmFirst);
      aSock.write(pcmSecond);
      await new Promise((r) => setTimeout(r, 40));

      // Before video connects, ticks must emit black/silence without draining audio PTS=0
      compositor.tickVideo();
      compositor.tickAudio();
      expect(videoOut[0]![0]).toBe(16);
      expect(audioOut[0]!.every((b) => b === 0)).toBe(true);

      // Video connects and emits Video PTS=0 -> both Video PTS=0 and Audio PTS=0 release together
      const vSock = createConnection(compositor.videoPort, '127.0.0.1');
      await new Promise<void>((r) => vSock.once('connect', () => r()));
      const frame0 = Buffer.alloc(24, 0xaa);
      vSock.write(frame0);
      await new Promise((r) => setTimeout(r, 40));

      compositor.tickVideo();
      compositor.tickAudio();
      expect(videoOut[1]!.equals(frame0)).toBe(true);
      expect(audioOut[1]!.equals(pcmFirst)).toBe(true);

      vSock.destroy();
      aSock.destroy();
    } finally {
      await compositor.stop();
    }
  });

  it('detects symmetric pillarboxes and shifts the active region horizontally at scale 100', () => {
    const width = 128;
    const height = 64;
    const ySize = width * height;
    const uvSize = ySize >> 2;
    const frameSize = ySize + uvSize * 2;
    const compositor = new CompositorEngine({
      host: '127.0.0.1',
      videoPort: 0,
      audioPort: 0,
      width,
      height,
      fps: 15,
      logger,
      autoTick: false,
      layout: { enabled: true, scale: 100, position_x: 0, position_y: 50 },
    });
    const videoOut: Buffer[] = [];
    const videoStream = new PassThrough();
    const audioStream = new PassThrough();
    videoStream.on('data', (c: Buffer) => videoOut.push(c));
    compositor.attachSink(videoStream, audioStream);

    // Build centered 9:16-like bright pillarboxed strip [32..95] inside 128x64 black frame
    const srcFrame = Buffer.alloc(frameSize, 16);
    srcFrame.fill(128, ySize);
    for (let y = 0; y < height; y += 1) {
      srcFrame.fill(200, y * width + 32, y * width + 96);
    }

    compositor.pushVideoBytes(srcFrame, 1000);
    compositor.tickVideo(1033);
    expect(videoOut).toHaveLength(1);
    const leftShifted = videoOut[0]!;
    expect(leftShifted[32 * width + 0]).toBe(200);
    expect(leftShifted[32 * width + 80]).toBe(16);

    // Shift to the right edge at scale 100
    compositor.setVideoLayout({ enabled: true, scale: 100, position_x: 100, position_y: 50 });
    compositor.tickVideo(1100);
    expect(videoOut).toHaveLength(2);
    const rightShifted = videoOut[1]!;
    expect(rightShifted[32 * width + 0]).toBe(16);
    expect(rightShifted[32 * width + 96]).toBe(200);
  });

  it('expands detectedRegion back to full 16:9 frame when outer margins light up after a dark intro', () => {
    const width = 128;
    const height = 64;
    const ySize = width * height;
    const uvSize = ySize >> 2;
    const frameSize = ySize + uvSize * 2;
    const compositor = new CompositorEngine({
      host: '127.0.0.1',
      videoPort: 0,
      audioPort: 0,
      width,
      height,
      fps: 15,
      logger,
      autoTick: false,
      layout: { enabled: true, scale: 90, position_x: 50, position_y: 50 },
    });
    const videoOut: Buffer[] = [];
    const videoStream = new PassThrough();
    videoStream.on('data', (c: Buffer) => videoOut.push(c));
    compositor.attachSink(videoStream, new PassThrough());

    // Frame 1: dark cinema intro with only center logo bright [32..95]
    const darkIntro = Buffer.alloc(frameSize, 16);
    darkIntro.fill(128, ySize);
    for (let y = 0; y < height; y += 1) {
      darkIntro.fill(180, y * width + 32, y * width + 96);
    }
    compositor.pushVideoBytes(darkIntro, 1000);
    compositor.tickVideo(1033);

    // Frame 2: full-width 16:9 content across all columns [0..127]
    const full16x9 = Buffer.alloc(frameSize, 210);
    full16x9.fill(128, ySize);
    compositor.pushVideoBytes(full16x9, 1066);
    compositor.tickVideo(1100);

    const out = videoOut[1]!;
    // With full-frame 90% scaling centered on 128px, x=12 is inside [7..120] and must NOT be cropped black!
    expect(out[32 * width + 12]).toBe(210);
    expect(out[32 * width + 115]).toBe(210);
  });

  it('uses explicit 16:9 setSourceDimensions so dark edges on frame 1 never crop landscape streams', () => {
    const width = 128;
    const height = 64;
    const ySize = width * height;
    const uvSize = ySize >> 2;
    const frameSize = ySize + uvSize * 2;
    const compositor = new CompositorEngine({
      host: '127.0.0.1',
      videoPort: 0,
      audioPort: 0,
      width,
      height,
      fps: 15,
      logger,
      autoTick: false,
      layout: { enabled: true, scale: 90, position_x: 50, position_y: 50 },
    });
    compositor.setSourceDimensions(1280, 640);
    const active = compositor.getActiveVideoRect();
    expect(active.w).toBeGreaterThanOrEqual(112);

    const videoOut: Buffer[] = [];
    const videoStream = new PassThrough();
    videoStream.on('data', (c: Buffer) => videoOut.push(c));
    compositor.attachSink(videoStream, new PassThrough());

    // Even if frame 1 has dark borders except center, frame 2 keeps full-frame layout
    const f1 = Buffer.alloc(frameSize, 16);
    f1.fill(128, ySize);
    for (let y = 0; y < height; y += 1) f1.fill(180, y * width + 32, y * width + 96);
    compositor.pushVideoBytes(f1, 1000);
    compositor.tickVideo(1033);

    const f2 = Buffer.alloc(frameSize, 210);
    f2.fill(128, ySize);
    compositor.pushVideoBytes(f2, 1066);
    compositor.tickVideo(1100);
    expect(videoOut[1]![32 * width + 12]).toBe(210);
  });

  it('never overwrites queued stream.write buffers while backpressured in delay mode', () => {
    const compositor = new CompositorEngine({
      host: '127.0.0.1',
      videoPort: 0,
      audioPort: 0,
      width: 4,
      height: 4,
      fps: 10,
      delaySeconds: 1,
      enabled: true,
      logger,
      autoTick: false,
    });
    const frameBytes = 24;
    const vs = new PassThrough({ highWaterMark: 1 });
    const as = new PassThrough({ highWaterMark: 1 });
    const writtenRefs: Buffer[] = [];
    const origWrite = vs.write.bind(vs);
    vs.write = ((chunk: Buffer, ...rest: unknown[]) => {
      writtenRefs.push(chunk);
      return (origWrite as (...a: unknown[]) => boolean)(chunk, ...rest);
    }) as typeof vs.write;
    vs.pause();
    compositor.attachSink(vs, as);

    // Push 40 frames (exceeds maxFrames = (1+2)*10 = 30 -> oldest 10 evicted, remaining start at at=2100)
    for (let i = 1; i <= 40; i += 1) {
      compositor.pushVideoBytes(Buffer.alloc(frameBytes, i), 1000 + i * 100);
    }
    // Tick across release window (at=2100 + 1000ms delay = 3100ms+) under backpressure
    for (let i = 1; i <= 20; i += 1) {
      compositor.tickVideo(3000 + i * 100);
    }
    // Every written buffer must retain its exact released byte value (no in-place overwrite by pool reuse)
    expect(writtenRefs.length).toBeGreaterThanOrEqual(15);
    for (let i = 1; i < writtenRefs.length; i += 1) {
      expect(writtenRefs[i]![0]).toBeGreaterThanOrEqual(writtenRefs[i - 1]![0]!);
      expect(writtenRefs[i]!.every((b) => b === writtenRefs[i]![0])).toBe(true);
    }
  });

  it('prevents delay-mode audio backlog bloat and aligns early audio with delayed first video frame', async () => {
    const compositor = new CompositorEngine({
      host: '127.0.0.1',
      videoPort: 0,
      audioPort: 0,
      width: 4,
      height: 4,
      fps: 20,
      delaySeconds: 1,
      enabled: true,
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

      // Audio socket connects and bursts 300ms ahead of first video frame
      const aSock = createConnection(compositor.audioPort, '127.0.0.1');
      await new Promise<void>((r) => aSock.once('connect', () => r()));
      const pcmFirst = Buffer.alloc(COMPOSITOR_AUDIO_FRAME_BYTES, 0x44);
      for (let i = 0; i < 15; i += 1) {
        aSock.write(i === 0 ? pcmFirst : Buffer.alloc(COMPOSITOR_AUDIO_FRAME_BYTES, 0x33));
      }
      await new Promise((r) => setTimeout(r, 120));

      // Before video frame 0 arrives, delay mode stays sync-gated (black + silence)
      compositor.tickVideo();
      compositor.tickAudio();
      expect(videoOut[0]![0]).toBe(16);
      expect(audioOut[0]!.every((b) => b === 0)).toBe(true);

      // First video frame connects & arrives later -> establishes shared epoch
      const vSock = createConnection(compositor.videoPort, '127.0.0.1');
      await new Promise<void>((r) => vSock.once('connect', () => r()));
      const frame0 = Buffer.alloc(24, 0xab);
      vSock.write(frame0);
      await new Promise((r) => setTimeout(r, 40));

      // After 1050ms delay elapses from epoch, BOTH frame0 and pcmFirst release on the same tick
      const future = Math.floor(performance.now()) + 1_100;
      compositor.tickVideo(future);
      compositor.tickAudio(future);
      expect(videoOut[videoOut.length - 1]!.equals(frame0)).toBe(true);
      expect(audioOut[audioOut.length - 1]!.equals(pcmFirst)).toBe(true);

      // Flood 3 seconds of surplus audio -> audioQueue stays bounded <= 240 ms (12 * 3840 bytes)
      for (let i = 0; i < 150; i += 1) {
        compositor.ingestAudio(Buffer.alloc(COMPOSITOR_AUDIO_FRAME_BYTES, 0x22), future + i * 20);
      }
      compositor.tickAudio(future + 4_500);
      expect(compositor.stats().audioQueueBytes).toBeLessThanOrEqual(
        COMPOSITOR_AUDIO_FRAME_BYTES * 12,
      );

      vSock.destroy();
      aSock.destroy();
    } finally {
      await compositor.stop();
    }
  });

  it('keeps A/V emitted timestamps in tight lockstep under autoTick and backpressure', async () => {
    const compositor = new CompositorEngine({
      host: '127.0.0.1',
      videoPort: 0,
      audioPort: 0,
      width: 4,
      height: 4,
      fps: 20,
      logger,
      autoTick: true,
    });
    const vs = new PassThrough();
    const as = new PassThrough();
    vs.resume();
    as.resume();
    await compositor.start();
    try {
      compositor.attachSink(vs, as);
      await new Promise((r) => setTimeout(r, 250));
      const s = compositor.stats();
      expect(s.framesOut).toBeGreaterThanOrEqual(4);
      expect(s.audioFramesOut).toBeGreaterThanOrEqual(10);
      expect(Math.abs(s.avSkewMs)).toBeLessThanOrEqual(60);
    } finally {
      await compositor.stop();
    }
  });

  it('aligns video and audio head timestamps on streamer switch when audio arrives 1.2s before video burst', async () => {
    const compositor = new CompositorEngine({
      host: '127.0.0.1',
      videoPort: 0,
      audioPort: 0,
      width: 4,
      height: 4,
      fps: 20,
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

      // Streamer A sends 1 frame + 1 chunk, then disconnects
      const aSock1 = createConnection(compositor.audioPort, '127.0.0.1');
      const vSock1 = createConnection(compositor.videoPort, '127.0.0.1');
      await Promise.all([
        new Promise<void>((r) => aSock1.once('connect', () => r())),
        new Promise<void>((r) => vSock1.once('connect', () => r())),
      ]);
      vSock1.write(Buffer.alloc(24, 1));
      aSock1.write(Buffer.alloc(COMPOSITOR_AUDIO_FRAME_BYTES, 1));
      await new Promise((r) => setTimeout(r, 30));
      compositor.tickVideo();
      compositor.tickAudio();
      vSock1.destroy();
      aSock1.destroy();
      await new Promise((r) => setTimeout(r, 30));

      // Streamer B connects: audio bursts 1.5s (75 x 20ms chunks, each tagged with chunk index % 200)
      const aSock2 = createConnection(compositor.audioPort, '127.0.0.1');
      const vSock2 = createConnection(compositor.videoPort, '127.0.0.1');
      await Promise.all([
        new Promise<void>((r) => aSock2.once('connect', () => r())),
        new Promise<void>((r) => vSock2.once('connect', () => r())),
      ]);
      for (let i = 0; i < 75; i += 1) {
        // Chunk i = i*20ms; tag bytes in chunks [0..199] with Math.floor((i*20)/50) (matching 20fps frame index!)
        aSock2.write(Buffer.alloc(COMPOSITOR_AUDIO_FRAME_BYTES, Math.min(250, Math.floor((i * 20) / 50) + 10)));
      }
      await new Promise((r) => setTimeout(r, 60));

      // Video IDR arrives later and bursts 24 frames (1.2s = frames 0..23, tagged i + 10)
      for (let f = 0; f < 24; f += 1) {
        vSock2.write(Buffer.alloc(24, f + 10));
      }
      await new Promise((r) => setTimeout(r, 60));

      const vLenBefore = videoOut.length;
      const aLenBefore = audioOut.length;
      compositor.tickVideo();
      compositor.tickAudio();
      const vTag = videoOut[vLenBefore]![0]! - 10; // video frame index
      const aTag = audioOut[aLenBefore]![0]! - 10; // matching frame index for audio chunk
      // Both video and audio must advance together near frame ~19-20 (skew <= 2 frames = 100ms)
      expect(vTag).toBeGreaterThanOrEqual(15);
      expect(Math.abs(vTag - aTag)).toBeLessThanOrEqual(2);

      vSock2.destroy();
      aSock2.destroy();
    } finally {
      await compositor.stop();
    }
  });

  it('aligns video and audio head timestamps when video bursts 1.2s before audio arrives', async () => {
    const compositor = new CompositorEngine({
      host: '127.0.0.1',
      videoPort: 0,
      audioPort: 0,
      width: 4,
      height: 4,
      fps: 20,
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

      // Video arrives first for 24 frames (1.2s)
      for (let f = 0; f < 24; f += 1) {
        vSock.write(Buffer.alloc(24, f + 10));
      }
      await new Promise((r) => setTimeout(r, 60));
      compositor.tickVideo();
      compositor.tickAudio();

      // Audio arrives late with 60 chunks (1.2s)
      for (let i = 0; i < 60; i += 1) {
        aSock.write(Buffer.alloc(COMPOSITOR_AUDIO_FRAME_BYTES, Math.min(250, Math.floor((i * 20) / 50) + 10)));
      }
      await new Promise((r) => setTimeout(r, 60));

      const vLenBefore = videoOut.length;
      const aLenBefore = audioOut.length;
      compositor.tickVideo();
      compositor.tickAudio();
      const vTag = videoOut[vLenBefore]![0]! - 10;
      const aTag = audioOut[aLenBefore]![0]! - 10;
      expect(vTag).toBeGreaterThanOrEqual(15);
      expect(Math.abs(vTag - aTag)).toBeLessThanOrEqual(2);

      vSock.destroy();
      aSock.destroy();
    } finally {
      await compositor.stop();
    }
  });

  it('assembles unaligned PCM chunks with gain applied without aliasing previous frames', () => {
    const compositor = new CompositorEngine({
      host: '127.0.0.1',
      videoPort: 0,
      audioPort: 0,
      width: 4,
      height: 4,
      fps: 20,
      audioGainDb: -6,
      logger,
      autoTick: false,
    });
    const videoStream = new PassThrough();
    const audioStream = new PassThrough();
    const audioOut: Buffer[] = [];
    audioStream.on('data', (c: Buffer) => audioOut.push(c));
    compositor.attachSink(videoStream, audioStream);

    const chunkA = Buffer.alloc(4096);
    for (let i = 0; i < chunkA.length; i += 2) chunkA.writeInt16LE(10000, i);
    const chunkB = Buffer.alloc(4096);
    for (let i = 0; i < chunkB.length; i += 2) chunkB.writeInt16LE(20000, i);

    compositor.ingestAudio(chunkA, 1000);
    compositor.ingestAudio(chunkB, 1020);
    compositor.tickAudio(1040);
    compositor.tickAudio(1060);

    expect(audioOut).toHaveLength(2);
    expect(audioOut[0]!.length).toBe(COMPOSITOR_AUDIO_FRAME_BYTES);
    expect(audioOut[1]!.length).toBe(COMPOSITOR_AUDIO_FRAME_BYTES);
    const sample0 = audioOut[0]!.readInt16LE(0);
    const sample1 = audioOut[1]!.readInt16LE(COMPOSITOR_AUDIO_FRAME_BYTES - 2);
    // -6 dB halves amplitude (~5012 vs ~10024) and frames must stay distinct.
    expect(sample0).toBeGreaterThan(4500);
    expect(sample0).toBeLessThan(5500);
    expect(sample1).toBeGreaterThan(9000);
    expect(sample1).toBeLessThan(11000);
  });
});
