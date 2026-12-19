import Fastify from 'fastify';
import pino from 'pino';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { registerMultiViewRoutes } from '../src/api/routes/multiview.js';
import { SettingsSchema, StreamerSchema, type StreamerConfig } from '../src/core/config/schema.js';
import type { ResolvedStream } from '../src/core/source/tiktok.js';
import { MultiViewController } from '../src/core/multiview/controller.js';
import { MultiSourceCoordinator } from '../src/core/supervisor/multi-source-coordinator.js';

const logger = pino({ enabled: false });

function makeStreamer(id: string): StreamerConfig {
  return StreamerSchema.parse({
    id,
    name: id.toUpperCase(),
    tiktok: id,
    youtube_key: `key-${id}`,
    enabled: true,
    preferred: false,
    priority: 10,
    video_mode: 'copy',
    tiktok_account: '',
  });
}

function makeResolved(id: string): ResolvedStream {
  return {
    url: `https://example.invalid/${id}.flv`,
    vcodec: 'h264',
    isH264: true,
    height: 1080,
    formatId: 'flv',
    title: id.toUpperCase(),
    resolvedAt: new Date(),
  };
}

describe('MultiView API routes (#111)', () => {
  const apps: Array<ReturnType<typeof Fastify>> = [];

  afterEach(async () => {
    while (apps.length > 0) {
      await apps.pop()!.close();
    }
  });

  async function createApp() {
    const streamers = new Map<string, StreamerConfig>([
      ['alice', makeStreamer('alice')],
      ['bob', makeStreamer('bob')],
    ]);
    const settings = SettingsSchema.parse({
      video: { resolution: '1920x1080', fps: 25 },
      delay_buffer: { enabled: false, size: 0 },
    });
    const coordinator = new MultiSourceCoordinator({
      controller: new MultiViewController({ maxSlots: 4, width: 1920, height: 1080 }),
      compositor: {
        slotEndpoint: (i) => ({ index: i, host: '127.0.0.1', videoPort: 20000 + i, audioPort: 21000 + i }),
        setMultiViewLayout: vi.fn(),
        setMultiViewSlotAudio: vi.fn(),
        swapMultiViewSlots: vi.fn(),
        resetMultiViewSlot: vi.fn(),
        setMultiViewSlotDimensions: vi.fn(),
        getMultiViewSlotStats: () => [],
      },
      resolver: {
        resolve: async (s) => makeResolved(s.id),
      },
      settings: () => settings,
      logger,
      createSecondarySource: () => ({
        running: true,
        bitrateKbps: 2000,
        updateSettings: () => {},
        start: vi.fn(),
        stop: vi.fn(async () => {}),
      }),
    });

    const app = Fastify();
    await registerMultiViewRoutes(app, {
      coordinator,
      resolveStreamer: (id) => streamers.get(id),
    });
    apps.push(app);
    return { app, coordinator };
  }

  it('enforces 404/409/400 contracts and updates layout, slots, audio, and swap', async () => {
    const { app, coordinator } = await createApp();

    // Assigning slot 1 in single mode -> 409
    const conflictSingle = await app.inject({
      method: 'POST',
      url: '/api/multiview/slots/1',
      payload: { streamerId: 'bob' },
    });
    expect(conflictSingle.statusCode).toBe(409);

    // Switch layout -> split_h
    const layoutRes = await app.inject({
      method: 'PUT',
      url: '/api/multiview/layout',
      payload: { layout: 'split_h' },
    });
    expect(layoutRes.statusCode).toBe(200);
    expect(layoutRes.json().layout).toBe('split_h');

    // Unknown streamer -> 404
    const missingRes = await app.inject({
      method: 'POST',
      url: '/api/multiview/slots/1',
      payload: { streamerId: 'nobody' },
    });
    expect(missingRes.statusCode).toBe(404);

    // Invalid slot index -> 400
    const badIdx = await app.inject({
      method: 'POST',
      url: '/api/multiview/slots/9',
      payload: { streamerId: 'bob' },
    });
    expect(badIdx.statusCode).toBe(400);

    // Valid assign + duplicate conflict -> 409
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/multiview/slots/0',
          payload: { streamerId: 'alice' },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/multiview/slots/1',
          payload: { streamerId: 'alice' },
        })
      ).statusCode,
    ).toBe(409);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/multiview/slots/1',
          payload: { streamerId: 'bob' },
        })
      ).statusCode,
    ).toBe(200);

    // Audio patch
    const audioRes = await app.inject({
      method: 'PUT',
      url: '/api/multiview/slots/1/audio',
      payload: { muted: true, gain: 75 },
    });
    expect(audioRes.statusCode).toBe(200);
    expect(audioRes.json().audio).toEqual({ muted: true, gain: 75, solo: false });

    // Swap
    const swapRes = await app.inject({
      method: 'POST',
      url: '/api/multiview/swap',
      payload: { a: 0, b: 1 },
    });
    expect(swapRes.statusCode).toBe(200);
    expect(swapRes.json().slots[0].streamerId).toBe('bob');
    expect(swapRes.json().slots[1].streamerId).toBe('alice');

    // Delete secondary slot
    const delRes = await app.inject({ method: 'DELETE', url: '/api/multiview/slots/0' });
    expect(delRes.statusCode).toBe(200);
    expect(delRes.json().streamerId).toBeNull();

    await coordinator.stopAll();
  });
});
