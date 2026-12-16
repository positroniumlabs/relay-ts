import pino from 'pino';
import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, OverlayLayerSchema } from '../src/core/config/schema.js';
import { renderStudioPreview, splitTextLines } from '../src/core/overlays/studio-preview.js';

const logger = pino({ level: 'silent' });

function settingsWith(overlays: Partial<(typeof DEFAULT_SETTINGS)['overlays']>) {
  return {
    ...DEFAULT_SETTINGS,
    overlays: { ...DEFAULT_SETTINGS.overlays, ...overlays },
  };
}

describe('studio preview', () => {
  it('renders a PNG with chat and text layers', () => {
    const settings = settingsWith({
      chat: {
        ...DEFAULT_SETTINGS.overlays.chat,
        enabled: true,
        style: 'panel',
        show_stats: true,
        show_tiers: true,
        name_colors: true,
        max_messages: 40,
        panel_height: 320,
      },
      layers: [
        OverlayLayerSchema.parse({ id: 'v1', name: 'Hauptvideo', kind: 'video', x: 0, y: 0, width: 100, height: 100, z_index: 10 }),
        OverlayLayerSchema.parse({ id: 't1', name: 'Text', kind: 'text', text: 'Studio Test', x: 4, y: 4, width: 30, height: 10, z_index: 20 }),
      ],
    });
    const png = renderStudioPreview({
      settings,
      overlays: settings.overlays,
      logger,
      sample: true,
      earningsText: '12,50 € · 1200 Coins',
      maxDimension: 720,
    });
    expect(png[0]).toBe(0x89);
    expect(png.subarray(1, 4).toString()).toBe('PNG');
    expect(png.length).toBeGreaterThan(1000);
  });

  it('renders live messages and layer cards', () => {
    const settings = settingsWith({
      chat: {
        ...DEFAULT_SETTINGS.overlays.chat,
        enabled: true,
        style: 'bubbles',
        offset_x: 40,
        offset_y: -30,
      },
      layers: [
        OverlayLayerSchema.parse({ id: 'v1', name: 'Hauptvideo', kind: 'video', x: 0, y: 0, width: 100, height: 100, z_index: 10 }),
        OverlayLayerSchema.parse({ id: 'clk', name: 'Uhr', kind: 'text', text: '{{time}}', x: 75, y: 86, width: 20, height: 10, z_index: 20 }),
      ],
    });
    const png = renderStudioPreview({
      settings,
      overlays: settings.overlays,
      logger,
      sample: false,
      chatMessages: [
        { id: '1', username: 'real', text: 'Echte Nachricht', receivedAt: new Date() },
      ],
      maxDimension: 480,
    });
    expect(png.subarray(1, 4).toString()).toBe('PNG');
    expect(png.length).toBeGreaterThan(500);
  });

  it('renders the earnings overlay with studio offsets and colors', () => {
    const settings = {
      ...DEFAULT_SETTINGS,
      earnings: {
        ...DEFAULT_SETTINGS.earnings,
        overlay_enabled: true,
        overlay_position: 'bottom-right' as const,
        overlay_font_size: 26,
        overlay_margin: 48,
        overlay_offset_x: 24,
        overlay_offset_y: -18,
        overlay_font_color: '#ff0000',
        overlay_box_color: 'black@0.5',
        overlay_show_box: false,
      },
    };
    const png = renderStudioPreview({
      settings,
      overlays: settings.overlays,
      logger,
      sample: true,
      earningsText: '205,28 € · 42.505 Coins',
      maxDimension: 480,
    });
    expect(png.subarray(1, 4).toString()).toBe('PNG');
    expect(png.length).toBeGreaterThan(500);
  });

  it('splits multi-line overlay text and renders it', () => {
    expect(splitTextLines('Heute\n205,28 €\r\n42.505 Coins\n')).toEqual([
      'Heute',
      '205,28 €',
      '42.505 Coins',
    ]);
    const settings = {
      ...DEFAULT_SETTINGS,
      earnings: {
        ...DEFAULT_SETTINGS.earnings,
        overlay_enabled: true,
        overlay_template: '{period}\n{net} €\n{coins} Coins',
      },
    };
    const png = renderStudioPreview({
      settings,
      overlays: settings.overlays,
      logger,
      sample: true,
      earningsText: 'Heute\n205,28 €\n42.505 Coins',
      maxDimension: 480,
    });
    expect(png.subarray(1, 4).toString()).toBe('PNG');
    expect(png.length).toBeGreaterThan(500);
  });

  it('renders a schematic video layer for scaled and positioned layouts (including PiP)', () => {
    const settings = settingsWith({
      layers: [
        OverlayLayerSchema.parse({
          id: 'main-v',
          name: 'Hauptvideo',
          kind: 'video',
          video_source: 'primary',
          x: 10,
          y: 10,
          width: 75,
          height: 80,
          z_index: 10,
        }),
        OverlayLayerSchema.parse({
          id: 'pip-v',
          name: 'PiP',
          kind: 'video',
          video_source: 'pip',
          x: 68,
          y: 66,
          width: 26,
          height: 28,
          z_index: 20,
        }),
      ],
    });
    const png = renderStudioPreview({
      settings,
      overlays: settings.overlays,
      logger,
      sample: true,
      videoAspect: '9:16',
      earningsText: '205,28 € · 42.505 Coins',
      maxDimension: 480,
    });
    expect(png.subarray(1, 4).toString()).toBe('PNG');
    expect(png.length).toBeGreaterThan(500);
  });

  it('renders an empty stage when all overlays are disabled', () => {
    const png = renderStudioPreview({
      settings: DEFAULT_SETTINGS,
      overlays: DEFAULT_SETTINGS.overlays,
      logger,
      sample: true,
    });
    expect(png[0]).toBe(0x89);
    expect(png.length).toBeGreaterThan(500);
  });
});
