import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { createCanvas } from '@napi-rs/canvas';
import pino from 'pino';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '../src/core/config/schema.js';
import { OverlayMediaStore } from '../src/core/overlays/media-store.js';
import { UnifiedOverlayEngine } from '../src/core/overlays/unified-overlay-engine.js';

const logger = pino({ level: 'silent' });
const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'relay-overlay-media-'));
  tempDirs.push(dir);
  return dir;
}

function makeTestPng(width = 64, height = 64): Buffer {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ff3366';
  ctx.fillRect(0, 0, width, height);
  return canvas.toBuffer('image/png');
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('OverlayMediaStore', () => {
  it('stores, updates and deletes valid PNG media and rejects invalid bytes', async () => {
    const store = new OverlayMediaStore(makeTempDir(), logger);
    await expect(
      store.addFromBuffer({
        buffer: Buffer.from('not-a-png'),
        originalFilename: 'bad.png',
      }),
    ).rejects.toThrow();

    const png = makeTestPng(80, 40);
    const added = await store.addFromBuffer({
      buffer: png,
      originalFilename: 'Banner Test.png',
      mode: 'pinned',
    });
    expect(added.width).toBe(80);
    expect(added.height).toBe(40);
    expect(added.mode).toBe('pinned');
    expect(store.list()).toHaveLength(1);

    const updated = store.update(added.id, { visible: true, position_x: 20, opacity: 0.75 });
    expect(updated?.visible).toBe(true);
    expect(updated?.position_x).toBe(20);
    expect(updated?.opacity).toBe(0.75);

    expect(store.delete(added.id)).toBe(true);
    expect(store.list()).toHaveLength(0);
  });
});

describe('UnifiedOverlayEngine (#55)', () => {
  it('renders full-resolution RGBA frames, caches dirty state, and updates live without closing the pipe', async () => {
    const store = new OverlayMediaStore(makeTempDir(), logger);
    const settings = {
      ...DEFAULT_SETTINGS,
      video: { ...DEFAULT_SETTINGS.video, resolution: '1280x720' as const },
      overlays: {
        ...DEFAULT_SETTINGS.overlays,
        chat: { ...DEFAULT_SETTINGS.overlays.chat, enabled: false },
        clock: { ...DEFAULT_SETTINGS.overlays.clock, enabled: false },
        text: { ...DEFAULT_SETTINGS.overlays.text, enabled: true, text: 'LIVE' },
      },
    };
    const engine = new UnifiedOverlayEngine({
      settings,
      overlays: settings.overlays,
      logger,
      mediaStore: store,
    });

    const pipe = new PassThrough();
    let ended = false;
    pipe.on('end', () => {
      ended = true;
    });
    engine.attach(pipe);

    const frame1 = engine.renderFrame(1000);
    expect(frame1.length).toBe(1280 * 720 * 4);
    const snapshot1 = Buffer.from(frame1);
    const frame2 = engine.renderFrame(1050);
    // Dirty-frame cache returns the exact same Buffer when nothing changed.
    expect(frame2).toBe(frame1);

    // Updating text/logo config keeps the pipe open and re-renders updated pixels.
    const nextSettings = {
      ...settings,
      overlays: {
        ...settings.overlays,
        text: { ...settings.overlays.text, text: 'NEUER TEXT' },
      },
    };
    engine.updateConfig(nextSettings, nextSettings.overlays);
    const frame3 = engine.renderFrame(1100);
    expect(frame3.equals(snapshot1)).toBe(false);
    expect(ended).toBe(false);

    // Triggering a media alert activates and expires cleanly.
    const entry = await store.addFromBuffer({
      buffer: makeTestPng(64, 64),
      originalFilename: 'alert.png',
      mode: 'alert',
    });
    await engine.triggerMedia(entry);
    expect(engine.getActiveTriggerState().active?.id).toBe(entry.id);
    engine.stopTriggers();
    expect(engine.getActiveTriggerState().active).toBeNull();

    engine.stop();
  });

  it('resumes frame pumping on drain without losing scheduled overlay frames', async () => {
    const store = new OverlayMediaStore(makeTempDir(), logger);
    const settings = {
      ...DEFAULT_SETTINGS,
      video: { ...DEFAULT_SETTINGS.video, resolution: '1280x720' as const },
      overlays: {
        ...DEFAULT_SETTINGS.overlays,
        chat: { ...DEFAULT_SETTINGS.overlays.chat, enabled: false, render_fps: 10 },
        clock: { ...DEFAULT_SETTINGS.overlays.clock, enabled: false },
        text: { ...DEFAULT_SETTINGS.overlays.text, enabled: true, text: 'SYNC' },
      },
    };
    const engine = new UnifiedOverlayEngine({
      settings,
      overlays: settings.overlays,
      logger,
      mediaStore: store,
    });

    // Small highWaterMark forces write() -> false on every RGBA frame (3.68MB > 64 bytes).
    const pipe = new PassThrough({ highWaterMark: 64 });
    const received: number[] = [];
    pipe.on('data', (chunk: Buffer) => received.push(chunk.length));
    engine.attach(pipe);

    await new Promise((r) => setTimeout(r, 260));
    engine.stop();
    const totalBytes = received.reduce((sum, n) => sum + n, 0);
    // At 10 fps over 260ms, initial + 2 ticks = at least 3 frames (3 * 1280 * 720 * 4 bytes).
    expect(totalBytes).toBeGreaterThanOrEqual(3 * 1280 * 720 * 4);
  });

  it('offloads Skia rendering to a worker thread via SharedArrayBuffer and applies live updates', async () => {
    const store = new OverlayMediaStore(makeTempDir(), logger);
    const settings = {
      ...DEFAULT_SETTINGS,
      video: { ...DEFAULT_SETTINGS.video, resolution: '1280x720' as const },
      overlays: {
        ...DEFAULT_SETTINGS.overlays,
        chat: { ...DEFAULT_SETTINGS.overlays.chat, enabled: false, render_fps: 10 },
        clock: { ...DEFAULT_SETTINGS.overlays.clock, enabled: false },
        text: { ...DEFAULT_SETTINGS.overlays.text, enabled: true, text: 'WORKER-1' },
      },
    };
    const engine = new UnifiedOverlayEngine({
      settings,
      overlays: settings.overlays,
      logger,
      mediaStore: store,
      worker: true,
    });

    const pipe = new PassThrough();
    const frameBytes = 1280 * 720 * 4;
    const frames: Buffer[] = [];
    let pending = Buffer.alloc(0);
    pipe.on('data', (chunk: Buffer) => {
      pending = Buffer.concat([pending, chunk]);
      while (pending.length >= frameBytes) {
        frames.push(pending.subarray(0, frameBytes));
        pending = pending.subarray(frameBytes);
      }
    });

    engine.attach(pipe);
    const deadline = Date.now() + 4000;
    while (frames.length < 2 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 40));
    }
    expect(frames.length).toBeGreaterThanOrEqual(2);
    const beforeSnapshot = Buffer.from(frames[frames.length - 1]!);

    const nextSettings = {
      ...settings,
      overlays: {
        ...settings.overlays,
        text: { ...settings.overlays.text, text: 'WORKER-2-UPDATED' },
      },
    };
    engine.updateConfig(nextSettings, nextSettings.overlays);

    const updateDeadline = Date.now() + 4000;
    let changed = false;
    while (Date.now() < updateDeadline) {
      const latest = frames[frames.length - 1];
      if (latest && !latest.equals(beforeSnapshot)) {
        changed = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 40));
    }
    expect(changed).toBe(true);
    engine.stop();
  });
});
