import assert from 'node:assert/strict';
import { Writable } from 'node:stream';
import { setImmediate } from 'node:timers/promises';
import pino from 'pino';
import { CompositorEngine, COMPOSITOR_AUDIO_FRAME_BYTES } from '../src/core/relay/compositor.js';
import { delayCapacity, MIB } from '../src/shared/compositor-budget.js';

// Accelerated media time. Yield between frames so write callbacks release pooled buffers.
for (const [width, height, fps, seconds] of [
  [1920, 1080, 60, 5],
  [720, 1280, 25, 30],
]) {
  const capacity = delayCapacity(width, height, fps, seconds);
  const engine = new CompositorEngine({
    host: '127.0.0.1',
    videoPort: 0,
    audioPort: 0,
    width,
    height,
    fps,
    delaySeconds: seconds,
    autoTick: false,
    logger: pino({ level: 'silent' }),
  });
  const frame = Buffer.alloc(width * height * 1.5, 128);
  const pcm = Buffer.alloc(COMPOSITOR_AUDIO_FRAME_BYTES);
  let video = 0;
  let audio = 0;
  engine.attachSink(
    new Writable({
      write(data, _, done) {
        video = data.readUInt32LE();
        done();
      },
    }),
    new Writable({
      write(data, _, done) {
        audio = data.readUInt32LE();
        done();
      },
    }),
  );
  let peak = 0;
  const start = performance.now();
  for (let ms = 0; ms < (seconds + 5) * 1000; ms++) {
    const now = 1000 + ms;
    const index = Math.floor((ms * fps) / 1000);
    if (ms === Math.ceil((index * 1000) / fps)) {
      frame.writeUInt32LE(index + 1);
      engine.pushVideoBytes(frame, now);
      assert(engine.tickVideo(now));
      assert.equal(video, ms < seconds * 1000 ? 0x10101010 : index + 1 - seconds * fps);
      await setImmediate();
    }
    if (ms % 20 === 0) {
      pcm.writeUInt32LE(ms / 20 + 1);
      engine.ingestAudio(pcm, now);
      assert(engine.tickAudio(now));
      assert.equal(audio, Math.max(0, ms / 20 + 1 - seconds * 50));
    }
    peak = Math.max(peak, engine.stats().delayBytes);
    assert(peak <= capacity.bytes);
  }
  assert.equal(engine.stats().avSkewMs, 0);
  assert.equal(peak, seconds * (fps * frame.length + 192000));
  engine.reset();
  assert.equal(engine.stats().delayBytes, 0);
  console.log(
    `${width}x${height} @ ${fps} fps, ${seconds}s delay: ${Math.ceil(peak / MIB)} MiB peak payload, ${Math.round(performance.now() - start)} ms elapsed`,
  );
}
