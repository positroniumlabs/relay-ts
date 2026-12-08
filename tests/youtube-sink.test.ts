import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { afterEach, describe, expect, it } from 'vitest';
import type { MediaConfig } from '../src/core/config/loader.js';
import { DEFAULT_SETTINGS } from '../src/core/config/schema.js';
import { metricsSnapshot, resetMetrics } from '../src/core/metrics.js';
import { YouTubeSink } from '../src/core/sink/youtube-sink.js';

const media: MediaConfig = {
  ffmpegBin: 'ffmpeg',
  ytdlpBin: 'yt-dlp',
  youtubeRtmpUrl: 'rtmp://a.rtmp.youtube.com/live2',
  youtubeBackup: false,
  tiktokSessionId: '',
  tiktokTargetIdc: '',
  ytdlpTimeoutSeconds: 45,
  relayHost: '127.0.0.1',
  relayPort: 12345,
  ffmpegLogLevel: 'warning',
  overlayFont: '',
  pauseOnOffline: true,
  sourceUserAgent: 'TestAgent',
};

const tempDirs: string[] = [];

afterEach(() => {
  resetMetrics();
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('YouTubeSink settings', () => {
  it('uses updated settings for the next start', () => {
    const sink = new YouTubeSink({
      media,
      settings: DEFAULT_SETTINGS,
      relay: { host: '127.0.0.1', port: 12345 },
      logger: pino({ level: 'silent' }),
    });
    expect(sink.stats().targetBitrateKbps).toBe(DEFAULT_SETTINGS.video.video_bitrate);

    const next = {
      ...DEFAULT_SETTINGS,
      video: {
        ...DEFAULT_SETTINGS.video,
        video_bitrate: 5000,
        layout: { enabled: true, scale: 60, position_x: 10, position_y: 90 },
      },
    };
    sink.updateSettings(next);
    expect(sink.stats().targetBitrateKbps).toBe(5000);
  });

  it('tracks repeated DTS errors and triggers onUnhealthy once', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'relay-sink-'));
    tempDirs.push(dir);
    const script = join(dir, 'fake-sink.mjs');
    writeFileSync(
      script,
      `#!/usr/bin/env node
console.log('bitrate=4200.0kbits/s');
console.log('fps=25.0');
console.log('progress=continue');
for (let i = 0; i < 12; i++) {
  console.error('Non-monotonous DTS in output stream 0:0; previous: 100, current: 90');
}
setTimeout(() => process.exit(0), 250);
`,
    );
    chmodSync(script, 0o755);

    const reasons: string[] = [];
    const exited = new Promise<void>((resolve) => {
      const sink = new YouTubeSink({
        media: { ...media, ffmpegBin: script },
        settings: DEFAULT_SETTINGS,
        relay: { host: '127.0.0.1', port: 12345 },
        logger: pino({ level: 'silent' }),
        onUnhealthy: (reason) => reasons.push(reason),
        onExit: () => {
          const stats = sink.stats();
          expect(stats.dtsErrors).toBe(12);
          expect(stats.lastError).toContain('Non-monotonous DTS');
          expect(stats.bitrateDriftPercent).toBe(5);
          expect(metricsSnapshot().counters.sink_dts_errors_total).toBe(12);
          expect(reasons).toEqual(['Wiederholte DTS-Sprünge am YouTube-Sink']);
          resolve();
        },
      });
      sink.start('stream-key');
    });
    await exited;
  });

  it('tracks silence_start and silence_end without flagging sink unhealthy', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'relay-sink-silence-'));
    tempDirs.push(dir);
    const script = join(dir, 'fake-sink-silence.mjs');
    writeFileSync(
      script,
      `#!/usr/bin/env node
console.error('[silencedetect @ 0x1] silence_start: 1.5');
setTimeout(() => {
  console.error('[silencedetect @ 0x1] silence_end: 5.0 | silence_duration: 3.5');
  setTimeout(() => process.exit(0), 60);
}, 60);
`,
    );
    chmodSync(script, 0o755);

    const transitions: Array<{ active: boolean; since: string | null }> = [];
    const unhealthy: string[] = [];
    const exited = new Promise<void>((resolve) => {
      const sink = new YouTubeSink({
        media: { ...media, ffmpegBin: script },
        settings: {
          ...DEFAULT_SETTINGS,
          audio: { ...DEFAULT_SETTINGS.audio, silence_detect: true },
        },
        relay: { host: '127.0.0.1', port: 12345 },
        logger: pino({ level: 'silent' }),
        onUnhealthy: (reason) => unhealthy.push(reason),
        onSilenceChange: (active, since) =>
          transitions.push({ active, since: since ? since.toISOString() : null }),
        onExit: () => {
          const stats = sink.stats();
          expect(transitions).toHaveLength(2);
          expect(transitions[0]?.active).toBe(true);
          expect(transitions[0]?.since).toBeTruthy();
          expect(transitions[1]).toEqual({ active: false, since: null });
          expect(stats.silenceActive).toBe(false);
          expect(stats.silenceSince).toBeNull();
          expect(stats.silenceCount).toBe(1);
          expect(metricsSnapshot().counters.sink_silence_events_total).toBe(1);
          expect(unhealthy).toEqual([]);
          resolve();
        },
      });
      sink.start('stream-key');
    });
    await exited;
  });

  it('fans out loopback program preview chunks without buffering when idle (#110)', async () => {
    const sink = new YouTubeSink({
      media,
      settings: DEFAULT_SETTINGS,
      relay: { host: '127.0.0.1', port: 12345 },
      logger: pino({ level: 'silent' }),
    });
    expect(sink.hasPreviewTap).toBe(false);
    const port = await sink.startPreviewServer();
    expect(port).toBeGreaterThan(0);
    expect(sink.hasPreviewTap).toBe(true);

    const received: Buffer[] = [];
    const unsubscribe = sink.subscribePreview((chunk) => {
      received.push(chunk);
    });
    const unsubThrowing = sink.subscribePreview(() => {
      throw new Error('slow client boom');
    });

    await new Promise<void>((resolve, reject) => {
      const sock = connect(port, '127.0.0.1', () => {
        sock.write(Buffer.from('ts-packet-1'));
        setTimeout(() => {
          unsubscribe();
          unsubThrowing();
          sock.write(Buffer.from('ts-packet-2'));
          setTimeout(() => {
            sock.end(() => resolve());
          }, 30);
        }, 30);
      });
      sock.on('error', reject);
    });

    expect(Buffer.concat(received).toString('utf8')).toBe('ts-packet-1');
    await sink.stopPreviewServer();
    expect(sink.hasPreviewTap).toBe(false);
  });

  it('measures sink bitrate from the tee loopback tap when ffmpeg reports bitrate=N/A', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'relay-sink-tee-bitrate-'));
    tempDirs.push(dir);
    const script = join(dir, 'fake-tee-sink.mjs');
    writeFileSync(
      script,
      `#!/usr/bin/env node
import net from 'node:net';
const args = process.argv.slice(2);
const teeArg = args[args.length - 1] || '';
const match = /tcp:\\/\\/127\\.0\\.0\\.1:(\\d+)/.exec(teeArg);
const port = match ? Number(match[1]) : 0;
const sock = port ? net.connect(port, '127.0.0.1') : null;
const payload = Buffer.alloc(250_000, 0x47); // 250 KB = 2000 kbit (>= 1000 kbps even across a 2s boundary)
if (sock) {
  sock.on('connect', () => {
    sock.write(payload);
  });
}
setTimeout(() => {
  console.log('bitrate=N/A');
  console.log('fps=20.0');
  console.log('progress=continue');
}, 1150);
setTimeout(() => {
  sock?.end();
  process.exit(0);
}, 1450);
`,
    );
    chmodSync(script, 0o755);

    let measuredDuringRun: number | null = null;
    const sink = new YouTubeSink({
      media: { ...media, ffmpegBin: script },
      settings: DEFAULT_SETTINGS,
      relay: { host: '127.0.0.1', port: 12345 },
      logger: pino({ level: 'silent' }),
      onExit: () => {
        finish();
      },
    });
    let finish!: () => void;
    const exited = new Promise<void>((resolve) => {
      finish = resolve;
    });
    await sink.startPreviewServer();
    sink.start('stream-key');
    setTimeout(() => {
      measuredDuringRun = sink.stats().bitrateKbps;
    }, 1280);
    await exited;
    await sink.stopPreviewServer();
    expect(measuredDuringRun).not.toBeNull();
    expect(measuredDuringRun!).toBeGreaterThan(500);
  });
});
