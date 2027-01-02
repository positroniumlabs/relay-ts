import { once } from 'node:events';
import { createConnection } from 'node:net';
import { Writable } from 'node:stream';
import pino from 'pino';
import { describe, expect, it, vi } from 'vitest';
import { formatPrometheusMetrics, metricsSnapshot } from '../src/core/metrics.js';
import { WorkerCompositor } from '../src/core/relay/worker-compositor.js';

const options = {
  host: '127.0.0.1',
  videoPort: 0,
  audioPort: 0,
  width: 64,
  height: 64,
  fps: 25,
  logger: pino({ level: 'silent' }),
};

function capture(target: number[]) {
  return new Writable({
    write(chunk, _, done) {
      target.push(chunk[0]);
      done();
    },
  });
}

describe('worker compositor', () => {
  it('switches TCP producers without replacing the sink and reports runtime metrics', async () => {
    const compositor = new WorkerCompositor(options);
    await compositor.start();
    const frames: number[] = [];
    const samples: number[] = [];
    try {
      compositor.attachSink(capture(frames), capture(samples));
      for (const mark of [77, 99]) {
        const video = createConnection(compositor.videoPort, options.host);
        const audio = createConnection(compositor.audioPort, options.host);
        try {
          await Promise.all([once(video, 'connect'), once(audio, 'connect')]);
          video.write(Buffer.alloc(64 * 64 * 1.5 * 5, mark));
          audio.write(Buffer.alloc(3840 * 10, mark));
          await vi.waitFor(
            () => {
              expect(frames).toContain(mark);
              expect(samples).toContain(mark);
            },
            { timeout: 3000 },
          );
        } finally {
          video.destroy();
          audio.destroy();
        }
      }
      await vi.waitFor(
        () => {
          expect(compositor.lastDataAt).toBeTruthy();
          expect(metricsSnapshot().runtime.compositor_frame_ms).toBeGreaterThan(0);
        },
        { timeout: 3000 },
      );
      const text = formatPrometheusMetrics(metricsSnapshot());
      expect(text).toContain('relay_event_loop_delay_p99_ms');
      expect(text).toContain('# TYPE relay_compositor_frames_dropped_total counter');
      expect(text).toContain('relay_compositor_av_skew_ms');
    } finally {
      await compositor.stop();
    }
  });

  it('reports the source that actually passed the delayed video pipe, ignoring failed starts', async () => {
    const seen: Array<[string | null, number | undefined]> = [];
    const frames: number[] = [];
    const compositor = new WorkerCompositor({
      ...options,
      delaySeconds: 0.4,
      onSourceOutput: (id) => seen.push([id, frames.at(-1)]),
    });
    await compositor.start();
    const sockets: ReturnType<typeof createConnection>[] = [];
    try {
      compositor.attachSink(capture(frames), capture([]));
      compositor.setNextSource('failed');
      const failed = createConnection(compositor.videoPort, options.host);
      await once(failed, 'connect');
      failed.destroy();
      for (const mark of [77, 99]) {
        compositor.setNextSource(String(mark));
        const video = createConnection(compositor.videoPort, options.host);
        const audio = createConnection(compositor.audioPort, options.host);
        sockets.push(video, audio);
        await Promise.all([once(video, 'connect'), once(audio, 'connect')]);
        video.write(Buffer.alloc(64 * 64 * 1.5 * 3, mark));
        audio.write(Buffer.alloc(3840 * 6, mark));
        await new Promise((resolve) => setTimeout(resolve, 100));
        expect(seen).toEqual([]);
      }
      await vi.waitFor(() => expect(seen).toEqual([['77', 77], ['99', 99]]), { timeout: 3000 });
    } finally {
      for (const socket of sockets) socket.destroy();
      await compositor.stop();
    }
  });

  it('restarts on the original ports and resumes the attached sink after a worker exit', async () => {
    const compositor = new WorkerCompositor(options);
    await compositor.start();
    const frames: number[] = [];
    const ports = [compositor.videoPort, compositor.audioPort];
    try {
      compositor.attachSink(capture(frames), capture([]));
      await vi.waitFor(() => expect(frames.length).toBeGreaterThan(0));
      await compositor['worker']!.terminate();
      const before = frames.length;
      await vi.waitFor(() => expect(frames.length).toBeGreaterThan(before + 1), { timeout: 5000 });
      expect([compositor.videoPort, compositor.audioPort]).toEqual(ports);
    } finally {
      await compositor.stop();
    }
  });

  it('isolates a blocked pipe and ignores its late callback after sink replacement', async () => {
    const compositor = new WorkerCompositor(options);
    await compositor.start();
    let release: (() => void) | undefined;
    const slow = new Writable({
      write(_, __, done) {
        release = done;
      },
    });
    const frames: number[] = [];
    try {
      compositor.attachSink(slow, capture([]));
      await vi.waitFor(() => expect(release).toBeDefined());
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(slow.writableLength).toBe(64 * 64 * 1.5);
      compositor.disconnectSink();
      compositor.attachSink(capture(frames), capture([]));
      await vi.waitFor(() => expect(frames.length).toBeGreaterThan(1));
      release?.();
      await vi.waitFor(() => expect(frames.length).toBeGreaterThan(5));
    } finally {
      await compositor.stop();
    }
  });
});
