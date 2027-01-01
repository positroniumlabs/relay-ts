import { createCanvas, loadImage } from '@napi-rs/canvas';
import { describe, expect, it } from 'vitest';
import pino from 'pino';
import { renderYouTubeThumbnailSlatePng } from '../src/core/youtube/thumbnail-slate.js';
import { drawSlateBackground, fitHeading } from '../src/core/overlays/slate-art.js';
import { SettingsSchema } from '../src/core/config/schema.js';
import { renderSlatePng } from '../src/core/overlays/slate-renderer.js';
import { resolveSlateConfig } from '../src/core/overlays/pause-screen.js';
import { renderPausePreview } from '../src/core/overlays/pause-preview.js';

describe('SlateRenderer (modern pause & startup screens)', () => {
  it('renders glass_minimal and ultra_clean pause & startup PNGs in 16:9 and 9:16', () => {
    const pausePng = renderSlatePng({
      screen: 'pause',
      width: 1280,
      height: 720,
      text: 'Kurze Pause',
      subtext: 'Gleich geht es weiter.',
      layoutMode: 'glass_minimal',
    });
    expect(pausePng.length).toBeGreaterThan(2000);
    expect(pausePng.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');

    const startupPng = renderSlatePng({
      screen: 'startup',
      width: 720,
      height: 1280,
      text: 'Stream startet gleich',
      subtext: 'Bitte kurz warten…',
      layoutMode: 'ultra_clean',
    });
    expect(startupPng.length).toBeGreaterThan(2000);
    expect(startupPng.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
  });

  it('uses Canvas slate in renderPausePreview when no custom background is set', async () => {
    const settings = SettingsSchema.parse({});
    const buf = await renderPausePreview({
      media: {
        ffmpegBin: 'nonexistent-ffmpeg',
        ytdlpBin: 'yt-dlp',
        youtubeRtmpUrl: 'rtmp://a.rtmp.youtube.com/live2',
        youtubeBackup: false,
        tiktokSessionId: '',
        tiktokTargetIdc: '',
        ytdlpTimeoutSeconds: 20,
        relayHost: '127.0.0.1',
        relayPort: 9000,
        ffmpegLogLevel: 'warning',
        overlayFont: '',
        pauseOnOffline: true,
        sourceUserAgent: '',
      },
      settings,
      overlaysDir: '/tmp/relay-slate-test',
      logger: pino({ level: 'silent' }),
      screen: 'startup',
      draft: { text: 'Gleich live!', subtext: 'Willkommen' },
    });
    expect(buf.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
  });

  it('resolves situation-specific pause configs and previews cleanly', async () => {
    const settings = SettingsSchema.parse({
      pause: {
        background: '/tmp/base-pause.png',
        disconnect_asset: '/tmp/legacy-disconnect.png',
        situations: {
          disconnect: {
            text: 'Verbindung abgerissen',
            subtext: 'Auto-Reconnect läuft',
            background: '/tmp/custom-disconnect.png',
          },
          offline: {
            text: '',
            subtext: '',
            background: '/tmp/custom-offline.png',
          },
          manual: {
            text: 'Kaffeepause',
            subtext: 'Bin gleich wieder da',
            background: '',
          },
        },
      },
    });

    const disconnectCfg = resolveSlateConfig(settings, 'pause', 'disconnect');
    expect(disconnectCfg.text).toBe('Verbindung abgerissen');
    expect(disconnectCfg.background).toBe('/tmp/custom-disconnect.png');
    expect(disconnectCfg.badge).toBe('VERBINDUNG UNTERBROCHEN');

    const offlineCfg = resolveSlateConfig(settings, 'pause', 'offline');
    expect(offlineCfg.text).toBe('');
    expect(offlineCfg.subtext).toBe('');
    expect(offlineCfg.background).toBe('/tmp/custom-offline.png');
    expect(offlineCfg.badge).toBe('STREAMER OFFLINE');

    const manualCfg = resolveSlateConfig(settings, 'pause', 'manual');
    expect(manualCfg.text).toBe('Kaffeepause');
    expect(manualCfg.background).toBe('/tmp/base-pause.png');
    expect(manualCfg.badge).toBe('PAUSE');

    settings.pause.background = '';
    const manualPng = await renderPausePreview({
      media: {
        ffmpegBin: 'nonexistent-ffmpeg',
        ytdlpBin: 'yt-dlp',
        youtubeRtmpUrl: 'rtmp://a.rtmp.youtube.com/live2',
        youtubeBackup: false,
        tiktokSessionId: '',
        tiktokTargetIdc: '',
        ytdlpTimeoutSeconds: 20,
        relayHost: '127.0.0.1',
        relayPort: 9000,
        ffmpegLogLevel: 'warning',
        overlayFont: '',
        pauseOnOffline: true,
        sourceUserAgent: '',
      },
      settings,
      overlaysDir: '/tmp/relay-slate-test',
      logger: pino({ level: 'silent' }),
      screen: 'pause',
      situation: 'manual',
    });
    expect(manualPng.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
  });
});

describe('RELAY artwork', () => {
  it('keeps titles, timestamps and duplicate handles out of the thumbnail', () => {
    const plain = renderYouTubeThumbnailSlatePng({ streamerName: 'Lina', width: 640, height: 360 });
    const withMetadata = renderYouTubeThumbnailSlatePng({
      streamerName: 'Lina',
      handle: '@lina',
      title: 'Heute live',
      now: new Date(0),
      width: 640,
      height: 360,
    });
    expect(plain.equals(withMetadata)).toBe(true);
  });

  it('leaves YouTube controls clear even with long labels and names', async () => {
    const png = renderYouTubeThumbnailSlatePng({
      streamerName: 'Luna Berlin',
      handle: '@' + 'w'.repeat(100),
      badge: 'W'.repeat(32),
    });
    const ctx = createCanvas(1280, 720).getContext('2d');
    ctx.drawImage(await loadImage(png), 0, 0);
    const bg = createCanvas(1280, 720).getContext('2d');
    drawSlateBackground(bg, 1280, 720);
    for (const [x, y, w, h] of [
      [1024, 0, 256, 232],
      [960, 520, 320, 200],
      [0, 640, 1280, 80],
      [708, 0, 40, 720],
    ]) {
      const area = Buffer.from(ctx.getImageData(x, y, w, h).data);
      expect(area.equals(Buffer.from(bg.getImageData(x, y, w, h).data))).toBe(true);
    }
    expect([...ctx.getImageData(820, 280, 1, 1).data]).toEqual([241, 245, 249, 255]);
    expect([...ctx.getImageData(1040, 440, 1, 1).data]).toEqual([59, 130, 246, 255]);
  });

  it('bounds unbroken text and wraps without truncating short words', () => {
    const ctx = createCanvas(640, 360).getContext('2d');
    const long = fitHeading(ctx, 'W'.repeat(120), 320, 90, 32, 2);
    expect(long.lines).toHaveLength(2);
    expect(long.lines.at(-1)).toMatch(/…$/);
    expect(long.lines.every((line) => ctx.measureText(line).width <= 320)).toBe(true);
    const name = fitHeading(ctx, 'Luna Berlin', 320, 90, 32, 2);
    expect(name.lines.join(' ')).toBe('Luna Berlin');
  });
});
