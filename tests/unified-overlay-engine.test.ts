import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { createCanvas } from '@napi-rs/canvas';
import pino from 'pino';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, OverlayLayerSchema } from '../src/core/config/schema.js';
import { MediaAlertStore } from '../src/core/overlays/alert-store.js';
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

describe('OverlayMediaStore & MediaAlertStore', () => {
  it('stores, renames and deletes valid PNG media assets and rejects invalid bytes', async () => {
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
    });
    expect(added.width).toBe(80);
    expect(added.height).toBe(40);
    expect(store.list()).toHaveLength(1);

    const updated = store.update(added.id, { name: 'Neuer Banner' });
    expect(updated?.name).toBe('Neuer Banner');

    expect(store.delete(added.id)).toBe(true);
    expect(store.list()).toHaveLength(0);
  });

  it('manages standalone One-Shot Media-Alerts separately from layer assets', async () => {
    const dir = makeTempDir();
    const mediaStore = new OverlayMediaStore(dir, logger);
    const alertStore = new MediaAlertStore(join(dir, 'alerts.json'), logger);
    const asset = await mediaStore.addFromBuffer({
      buffer: makeTestPng(64, 64),
      originalFilename: 'horn.png',
    });

    const alert = alertStore.create({
      name: 'Alarm',
      asset_id: asset.id,
      duration_ms: 4000,
      position_x: 75,
      position_y: 25,
    });
    expect(alert.asset_id).toBe(asset.id);
    expect(alertStore.list()).toHaveLength(1);

    const updated = alertStore.update(alert.id, { duration_ms: 2500, width_pct: 20 });
    expect(updated?.duration_ms).toBe(2500);
    expect(updated?.width_pct).toBe(20);

    expect(alertStore.delete(alert.id)).toBe(true);
    expect(alertStore.list()).toHaveLength(0);
  });
});

describe('UnifiedOverlayEngine (#55 & Underlay/Overlay Split)', () => {
  it('renders full-resolution RGBA frames, caches dirty state, splits underlay/overlay by video z_index, and updates live without closing the pipe', async () => {
    const dir = makeTempDir();
    const store = new OverlayMediaStore(dir, logger);
    const alertStore = new MediaAlertStore(join(dir, 'alerts.json'), logger);
    const underlayFrames: Buffer[] = [];

    const textLayer = OverlayLayerSchema.parse({
      id: 'txt-front',
      name: 'Live Text',
      kind: 'text',
      text: 'LIVE',
      x: 50,
      y: 50,
      width: 40,
      height: 15,
      z_index: 20,
      style: { bg_color: '#112233', text_color: '#ffffff' },
      animation: { enter: 'none', enter_ms: 0, loop: 'none' },
    });
    const underlayCard = OverlayLayerSchema.parse({
      id: 'bg-slate',
      name: 'Underlay Slate',
      kind: 'card',
      x: 0,
      y: 0,
      width: 25,
      height: 25,
      z_index: 5,
      style: { bg_color: '#ff0000' },
      animation: { enter: 'none', enter_ms: 0, loop: 'none' },
    });
    const videoLayer = OverlayLayerSchema.parse({
      id: 'video-main',
      name: 'Hauptvideo',
      kind: 'video',
      x: 10,
      y: 10,
      width: 80,
      height: 80,
      z_index: 10,
    });

    const settings = {
      ...DEFAULT_SETTINGS,
      video: { ...DEFAULT_SETTINGS.video, resolution: '1280x720' as const },
      overlays: {
        ...DEFAULT_SETTINGS.overlays,
        chat: { ...DEFAULT_SETTINGS.overlays.chat, enabled: false },
        layers: [underlayCard, videoLayer, textLayer],
      },
    };
    const engine = new UnifiedOverlayEngine({
      settings,
      overlays: settings.overlays,
      logger,
      mediaStore: store,
      onUnderlayFrame: (rgba) => {
        if (rgba) underlayFrames.push(Buffer.from(rgba));
      },
    });

    const pipe = new PassThrough();
    let ended = false;
    pipe.on('end', () => {
      ended = true;
    });
    engine.attach(pipe);

    const frame1 = engine.renderFrame(1000);
    expect(frame1.length).toBe(1280 * 720 * 4);
    // Underlay received z_index < 10 card (pixel (20,20) red); front overlay frame is transparent at (20,20)
    expect(underlayFrames.length).toBe(1);
    const ul = underlayFrames[0]!;
    expect(ul[(20 * 1280 + 20) * 4 + 0]).toBeGreaterThan(200);
    expect(frame1[(20 * 1280 + 20) * 4 + 3]).toBe(0);

    const snapshot1 = Buffer.from(frame1);
    const frame2 = engine.renderFrame(1050);
    // Dirty-frame cache returns the exact same Buffer when nothing changed.
    expect(frame2).toBe(frame1);
    expect(underlayFrames.length).toBe(1);

    // Updating layer text keeps the pipe open and re-renders updated pixels.
    const nextSettings = {
      ...settings,
      overlays: {
        ...settings.overlays,
        layers: [
          underlayCard,
          videoLayer,
          { ...textLayer, text: 'NEUER TEXT' },
        ],
      },
    };
    engine.updateConfig(nextSettings, nextSettings.overlays);
    const frame3 = engine.renderFrame(1100);
    expect(frame3.equals(snapshot1)).toBe(false);
    expect(ended).toBe(false);

    // Triggering a MediaAlert activates and stops cleanly without modifying layers.
    const entry = await store.addFromBuffer({
      buffer: makeTestPng(64, 64),
      originalFilename: 'alert.png',
    });
    const alert = alertStore.create({
      name: 'Alert Pop',
      asset_id: entry.id,
      duration_ms: 3000,
    });
    await engine.triggerAlert(alert, entry);
    expect(engine.getActiveTriggerState().active?.id).toBe(alert.id);
    engine.stopTriggers();
    expect(engine.getActiveTriggerState().active).toBeNull();

    engine.stop();
  });

  it('resumes frame pumping on drain without losing scheduled overlay frames', async () => {
    const store = new OverlayMediaStore(makeTempDir(), logger);
    const textLayer = OverlayLayerSchema.parse({
      id: 'txt-sync',
      name: 'Sync Text',
      kind: 'text',
      text: 'SYNC',
      x: 5,
      y: 5,
      width: 30,
      height: 15,
      z_index: 20,
    });
    const settings = {
      ...DEFAULT_SETTINGS,
      video: { ...DEFAULT_SETTINGS.video, resolution: '1280x720' as const },
      overlays: {
        ...DEFAULT_SETTINGS.overlays,
        chat: { ...DEFAULT_SETTINGS.overlays.chat, enabled: false, render_fps: 10 },
        layers: [textLayer],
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

  it.each(['fallback', 'Pro layer'])('keeps the %s Chatbot panel visible after answers expire', (mode) => {
    const layer = OverlayLayerSchema.parse({
      id: 'chatbot-panel',
      kind: 'chatbot',
      x: 60,
      y: 60,
      width: 35,
      height: 30,
      animation: { enter: 'none' },
      style: { bg_color: '#0d1119@0.94' },
    });
    const settings = {
      ...DEFAULT_SETTINGS,
      chatbot: { ...DEFAULT_SETTINGS.chatbot, enabled: true },
      video: { ...DEFAULT_SETTINGS.video, resolution: '1280x720' as const },
      overlays: {
        ...DEFAULT_SETTINGS.overlays,
        layers: mode === 'Pro layer' ? [layer] : [],
      },
    };
    const engine = new UnifiedOverlayEngine({ settings, overlays: settings.overlays, logger });
    const idle = engine.renderFrame(1000);
    const panelAlpha = (550 * 1280 + 850) * 4 + 3;
    expect(idle[panelAlpha]).toBeGreaterThan(0);
    expect(engine.renderFrame(1500)).toBe(idle);

    const toast = {
      id: 'points-reply',
      command: 'points',
      triggeredBy: 'Viewer',
      text: 'Du hast 100 Coins.',
      durationMs: 2000,
      priority: 'info',
    } as const;
    engine.triggerChatbotToast(toast, 2000);
    expect(engine.renderFrame(2000).equals(idle)).toBe(false);
    const expired = engine.renderFrame(4000);
    expect(expired.equals(idle)).toBe(true);
    expect(engine.renderFrame(4500)).toBe(expired);

    engine.triggerChatbotToast({ ...toast, durationMs: 0 }, 5000);
    const persistent = engine.renderFrame(5000);
    expect(persistent.equals(idle)).toBe(false);
    expect(engine.renderFrame(70_000)).toBe(persistent);

    const round = {
      ...toast,
      id: 'chatbot-round',
      command: 'quiz',
      text: 'Welche Farbe?',
      durationMs: 0,
      live: { deadlineMs: 75_000 },
    };
    engine.triggerChatbotToast(round, 70_000);
    const questionFrame = engine.renderFrame(70_000);
    expect(questionFrame.equals(persistent)).toBe(false);
    expect(engine.renderFrame(70_100)).toBe(questionFrame);
    expect(engine.renderFrame(71_000).equals(questionFrame)).toBe(false);
    engine.triggerChatbotToast({ ...round, dismiss: true }, 71_000);
    expect(engine.renderFrame(71_000).equals(persistent)).toBe(true);

    engine.updateConfig({
      ...settings,
      chatbot: { ...settings.chatbot, output_mode: 'chat' },
    }, settings.overlays);
    expect(engine.renderFrame(71_000)[panelAlpha]).toBe(0);
    engine.triggerChatbotToast({ ...toast, forceOverlay: true }, 71_000);
    expect(engine.renderFrame(71_000)[panelAlpha]).toBeGreaterThan(0);
  });

  it('offloads Skia rendering to a worker thread via SharedArrayBuffer and applies live updates', async () => {
    const store = new OverlayMediaStore(makeTempDir(), logger);
    const textLayer = OverlayLayerSchema.parse({
      id: 'txt-worker',
      name: 'Worker Text',
      kind: 'text',
      text: 'WORKER-1',
      x: 10,
      y: 10,
      width: 40,
      height: 15,
      z_index: 20,
    });
    const chatbotLayer = OverlayLayerSchema.parse({
      id: 'chatbot-worker',
      name: 'Chatbot',
      kind: 'chatbot',
      x: 60,
      y: 60,
      width: 35,
      height: 30,
      z_index: 30,
      animation: { enter: 'none', enter_ms: 0, loop: 'none' },
    });
    const settings = {
      ...DEFAULT_SETTINGS,
      video: { ...DEFAULT_SETTINGS.video, resolution: '1280x720' as const },
      overlays: {
        ...DEFAULT_SETTINGS.overlays,
        chat: { ...DEFAULT_SETTINGS.overlays.chat, enabled: false, render_fps: 10 },
        layers: [textLayer, chatbotLayer],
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

    engine.triggerChatbotToast({
      id: 'before-attach',
      command: 'test',
      triggeredBy: 'Dashboard',
      text: 'Overlay-Test',
      durationMs: 6000,
      priority: 'info',
    });
    engine.attach(pipe);
    const deadline = Date.now() + 4000;
    while (frames.length < 5 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 40));
    }
    expect(frames.length).toBeGreaterThanOrEqual(5);
    const beforeSnapshot = Buffer.from(frames[frames.length - 1]!);
    const chatbotHeaderAlpha = (440 * 1280 + 800) * 4 + 3;
    expect(beforeSnapshot[chatbotHeaderAlpha]).toBeGreaterThan(0);

    const nextSettings = {
      ...settings,
      overlays: {
        ...settings.overlays,
        layers: [{ ...textLayer, text: 'WORKER-2-UPDATED' }, chatbotLayer],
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
