import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import pino from 'pino';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, OverlayLayerSchema } from '../src/core/config/schema.js';
import { CompositorEngine } from '../src/core/relay/compositor.js';
import { UnifiedOverlayEngine } from '../src/core/overlays/unified-overlay-engine.js';
import { SettingsService } from '../src/core/store/settings-service.js';

const logger = pino({ level: 'silent' });
const tempDirs: string[] = [];

function makeTempFile(name: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'relay-res-'));
  tempDirs.push(dir);
  return join(dir, name);
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('Resolution switching (720p <-> 1080p)', () => {
  it('proportionally rescales pixel-based overlay coordinates, fonts and Pro layer styles on video.resolution change', () => {
    const initial = structuredClone(DEFAULT_SETTINGS);
    initial.video.resolution = '1280x720';
    initial.overlays.chat.font_size = 20;
    initial.overlays.chat.panel_width = 360;
    initial.overlays.chat.panel_height = 400;
    initial.overlays.chat.offset_x = 120;
    initial.overlays.chat.offset_y = -40;
    initial.overlays.chat.status_font_size = 0; // auto must remain 0
    initial.overlays.chat.music_offset_y = 54;
    initial.overlays.logo.width = 120;
    initial.overlays.logo.offset_x = 30;
    initial.overlays.clock.font_size = 24;
    initial.earnings.overlay_font_size = 22;
    initial.earnings.overlay_offset_x = 40;
    initial.overlays.layers = [
      OverlayLayerSchema.parse({
        id: 'card-pro',
        name: 'Karte',
        kind: 'card',
        x: 5,
        y: 10,
        width: 40,
        height: 15,
        speed: 100,
        frame_padding: 8,
        style: {
          font_size: 24,
          subtext_size: 16,
          border_width: 4,
          border_radius: 10,
          padding: 14,
        },
      }),
    ];

    const service = new SettingsService(makeTempFile('settings.yml'), initial, logger);
    const { next } = service.update({ video: { resolution: '1920x1080' } });

    expect(next.overlays.chat.font_size).toBe(30);
    expect(next.overlays.chat.panel_width).toBe(540);
    expect(next.overlays.chat.panel_height).toBe(600);
    expect(next.overlays.chat.offset_x).toBe(180);
    expect(next.overlays.chat.offset_y).toBe(-60);
    expect(next.overlays.chat.status_font_size).toBe(0);
    expect(next.overlays.chat.music_offset_y).toBe(81);
    expect(next.overlays.logo.width).toBe(180);
    expect(next.overlays.logo.offset_x).toBe(45);
    expect(next.overlays.clock.font_size).toBe(36);
    expect(next.earnings.overlay_font_size).toBe(33);
    expect(next.earnings.overlay_offset_x).toBe(60);

    const layer = next.overlays.layers[0]!;
    expect(layer.x).toBe(5);
    expect(layer.y).toBe(10);
    expect(layer.width).toBe(40);
    expect(layer.height).toBe(15);
    expect(layer.style.font_size).toBe(36);
    expect(layer.style.subtext_size).toBe(24);
    expect(layer.style.border_width).toBe(6);
    expect(layer.style.border_radius).toBe(15);
    expect(layer.style.padding).toBe(21);
    expect(layer.speed).toBe(150);
    expect(layer.frame_padding).toBe(12);

    // Switching back 1080p -> 720p restores original proportions cleanly
    const { next: reverted } = service.update({ video: { resolution: '1280x720' } });
    expect(reverted.overlays.chat.panel_width).toBe(360);
    expect(reverted.overlays.chat.offset_x).toBe(120);
    expect(reverted.overlays.layers[0]?.style.font_size).toBe(24);

    // Explicitly supplying overlays in the same patch must not double-scale them
    const { next: explicit } = service.update({
      video: { resolution: '1920x1080' },
      overlays: {
        ...reverted.overlays,
        logo: { ...reverted.overlays.logo, width: 111 },
      },
    });
    expect(explicit.overlays.logo.width).toBe(111);
  });

  it('resizes CompositorEngine and UnifiedOverlayEngine cleanly from 720p to 1080p', () => {
    const compositor = new CompositorEngine({
      host: '127.0.0.1',
      videoPort: 0,
      audioPort: 0,
      width: 1280,
      height: 720,
      fps: 25,
      logger,
      autoTick: false,
      layout: { enabled: true, scale: 80, position_x: 50, position_y: 50 },
    });
    const out: Buffer[] = [];
    const vStream = new PassThrough();
    vStream.on('data', (chunk: Buffer) => out.push(chunk));
    compositor.attachSink(vStream, new PassThrough());

    const f720 = Buffer.alloc((1280 * 720 * 3) >> 1, 180);
    compositor.pushVideoBytes(f720, 1000);
    compositor.tickVideo(1040);
    expect(out[0]?.length).toBe((1280 * 720 * 3) >> 1);

    compositor.updateFormat(1920, 1080, 30);
    const f1080 = Buffer.alloc((1920 * 1080 * 3) >> 1, 200);
    compositor.pushVideoBytes(f1080, 2000);
    compositor.tickVideo(2033);
    expect(out[1]?.length).toBe((1920 * 1080 * 3) >> 1);

    const settings720 = structuredClone(DEFAULT_SETTINGS);
    settings720.video.resolution = '1280x720';
    const engine = new UnifiedOverlayEngine({
      settings: settings720,
      overlays: settings720.overlays,
      logger,
    });
    expect(engine.renderFrame(1000).length).toBe(1280 * 720 * 4);

    const settings1080 = structuredClone(settings720);
    settings1080.video.resolution = '1920x1080';
    engine.updateConfig(settings1080, settings1080.overlays);
    expect(engine.panel.width).toBe(1920);
    expect(engine.panel.height).toBe(1080);
    expect(engine.renderFrame(1100).length).toBe(1920 * 1080 * 4);
    engine.stop();
  });
});
