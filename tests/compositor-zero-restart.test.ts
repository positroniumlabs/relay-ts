import { PassThrough } from 'node:stream';
import pino from 'pino';
import { describe, expect, it } from 'vitest';
import { COMPOSITOR_AUDIO_FRAME_BYTES, CompositorEngine } from '../src/core/relay/compositor.js';

const logger = pino({ level: 'silent' });

describe('CompositorEngine zero-restart transforms', () => {
  it('applies video.layout shrink and zoom in-memory on yuv420p frames', () => {
    const width = 16;
    const height = 16;
    const comp = new CompositorEngine({
      host: '127.0.0.1',
      videoPort: 0,
      audioPort: 0,
      width,
      height,
      fps: 30,
      logger,
      autoTick: false,
    });

    const outChunks: Buffer[] = [];
    const videoSink = new PassThrough();
    videoSink.on('data', (chunk: Buffer) => outChunks.push(chunk));
    const audioSink = new PassThrough();
    comp.attachSink(videoSink, audioSink);

    // Bright white Y=235 frame
    const frameSize = (width * height * 3) >> 1;
    const whiteFrame = Buffer.alloc(frameSize, 128);
    whiteFrame.fill(235, 0, width * height);
    comp.pushVideoBytes(whiteFrame);

    // 50% scale centered -> corners should be broadcast black (Y=16), center white (Y=235)
    comp.setVideoLayout({ enabled: true, scale: 50, position_x: 50, position_y: 50 });
    comp.tickVideo();

    expect(outChunks.length).toBe(1);
    const out = outChunks[0]!;
    expect(out.length).toBe(frameSize);
    expect(out[0]).toBe(16); // top-left padded black
    expect(out[8 * width + 8]).toBe(235); // center white

    // Disabling layout restores full frame pass-through without restarting sink
    comp.setVideoLayout({ enabled: false, scale: 50, position_x: 50, position_y: 50 });
    comp.tickVideo();
    expect(outChunks.length).toBe(2);
    expect(outChunks[1]![0]).toBe(235);
  });

  it('scales s16le PCM audio gain live with Int16 clamping', () => {
    const comp = new CompositorEngine({
      host: '127.0.0.1',
      videoPort: 0,
      audioPort: 0,
      width: 16,
      height: 16,
      fps: 30,
      audioGainDb: 6, // ~2x
      logger,
      autoTick: false,
    });

    const audioChunks: Buffer[] = [];
    const videoSink = new PassThrough();
    const audioSink = new PassThrough();
    audioSink.on('data', (chunk: Buffer) => audioChunks.push(chunk));
    comp.attachSink(videoSink, audioSink);

    const pcm = Buffer.alloc(COMPOSITOR_AUDIO_FRAME_BYTES);
    pcm.writeInt16LE(1000, 0);
    pcm.writeInt16LE(25000, 2); // should clamp to 32767 at +6dB
    comp.ingestAudio(pcm);
    comp.tickAudio();

    expect(audioChunks.length).toBe(1);
    const sample0 = audioChunks[0]!.readInt16LE(0);
    const sample1 = audioChunks[0]!.readInt16LE(2);
    expect(sample0).toBeGreaterThan(1900);
    expect(sample0).toBeLessThan(2100);
    expect(sample1).toBe(32767);

    // Live gain update to 0 dB without restart
    comp.setAudioGainDb(0);
    comp.ingestAudio(pcm);
    comp.tickAudio();
    expect(audioChunks[1]!.readInt16LE(0)).toBe(1000);
    expect(audioChunks[1]!.readInt16LE(1 * 2)).toBe(25000);
  });

  it('caps pre-keyframe audio while waiting for first video frame on source switch', () => {
    const width = 16;
    const height = 16;
    const comp = new CompositorEngine({
      host: '127.0.0.1',
      videoPort: 0,
      audioPort: 0,
      width,
      height,
      fps: 30,
      logger,
      autoTick: false,
    });

    const audioChunks: Buffer[] = [];
    const audioSink = new PassThrough();
    audioSink.on('data', (chunk: Buffer) => audioChunks.push(chunk));
    comp.attachSink(new PassThrough(), audioSink);

    // Simulate new source connect waiting for first video frame
    (comp as unknown as { awaitingFirstVideoFrame: boolean }).awaitingFirstVideoFrame = true;
    // Push 10 audio frames (200 ms) before any video frame arrives
    for (let i = 0; i < 10; i += 1) {
      comp.ingestAudio(Buffer.alloc(COMPOSITOR_AUDIO_FRAME_BYTES, i + 1));
    }

    // Drain audio: at most 2 frames (40 ms) should have been kept, then silence
    for (let i = 0; i < 4; i += 1) comp.tickAudio();
    const nonZeroFrames = audioChunks.filter((b) => b[0] !== 0).length;
    expect(nonZeroFrames).toBeLessThanOrEqual(2);
  });

  it('composites an RGBA underlay behind scaled video layers in-memory via setVideoLayers and setUnderlayFrame', () => {
    const width = 16;
    const height = 16;
    const comp = new CompositorEngine({
      host: '127.0.0.1',
      videoPort: 0,
      audioPort: 0,
      width,
      height,
      fps: 30,
      logger,
      autoTick: false,
    });

    const outChunks: Buffer[] = [];
    const videoSink = new PassThrough();
    videoSink.on('data', (chunk: Buffer) => outChunks.push(chunk));
    comp.attachSink(videoSink, new PassThrough());

    const frameSize = (width * height * 3) >> 1;
    const whiteFrame = Buffer.alloc(frameSize, 128);
    whiteFrame.fill(235, 0, width * height);
    comp.pushVideoBytes(whiteFrame);

    // Bright green RGBA underlay covering the whole 16x16 canvas
    const underlay = Buffer.alloc(width * height * 4);
    for (let i = 0; i < width * height; i += 1) {
      underlay[i * 4 + 0] = 30;
      underlay[i * 4 + 1] = 220;
      underlay[i * 4 + 2] = 60;
      underlay[i * 4 + 3] = 255;
    }
    comp.setUnderlayFrame(underlay);
    comp.setVideoLayers([
      {
        id: 'video-main',
        source: 'primary',
        enabled: true,
        z_index: 10,
        x: 25,
        y: 25,
        width: 50,
        height: 50,
        fit: 'fill',
        crop: { top: 0, right: 0, bottom: 0, left: 0 },
        opacity: 1,
        border_radius: 0,
        border_width: 0,
        border_color: '#ffffff',
        glow_color: '',
      },
    ]);
    comp.tickVideo();

    expect(outChunks.length).toBe(1);
    const out = outChunks[0]!;
    // Corner (0,0) shows underlay luma (bright green Y > 100), not black Y=16
    expect(out[0]).toBeGreaterThan(100);
    // Center (8,8) shows white video luma (Y=235)
    expect(out[8 * width + 8]).toBe(235);
  });
});
