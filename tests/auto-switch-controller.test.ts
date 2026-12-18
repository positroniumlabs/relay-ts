import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, PlaylistSchema, StreamerSchema } from '../src/core/config/schema.js';
import { AutoLiveEngine } from '../src/core/autolive/engine.js';
import { StreamerStore } from '../src/core/store/streamer-store.js';
import { AsyncLock } from '../src/utils/process.js';

const logger = pino({ level: 'silent' });

function makeEngine(dir: string, extra?: { activeStreamer?: any; activeMediaFile?: string | null; mediaPos?: number; playlist?: any; sinkKey?: string }) {
  const store = new StreamerStore(join(dir, 'streamers.yml'), { streamers: [], playlists: [] }, logger);
  const settings = structuredClone(DEFAULT_SETTINGS);
  const engine = new AutoLiveEngine({
    lock: new AsyncLock(),
    store,
    logger,
    media: {
      file: extra?.activeMediaFile ?? null,
      currentPosition: () => extra?.mediaPos ?? 0,
    } as never,
    playlistController: { isAdvancePending: false, current: extra?.playlist ?? null } as never,
    isShuttingDown: () => false,
    getState: () => 'idle',
    getSettings: () => settings,
    getActiveStreamer: () => extra?.activeStreamer ?? null,
    getActiveTitle: () => '',
    getOnline: () => undefined,
    getPauseController: () => ({ manualScreen: null, pauseReason: null }) as never,
    getSinkController: () => ({ key: extra?.sinkKey ?? '', running: Boolean(extra?.sinkKey) }) as never,
    setLastError: () => undefined,
    resolvePlaylist: () => null,
    emitStreamers: () => undefined,
    emitStatus: () => undefined,
    start: async () => ({}) as never,
    startStreamerLocked: async () => ({}) as never,
    startFileLocked: async () => ({}) as never,
    stopInternalLocked: async () => ({}) as never,
  });
  return engine;
}

describe('AutoLiveEngine controller primitives', () => {
  it('tracks ended preferred streamers with suppression cooldown', () => {
    const dir = mkdtempSync(join(tmpdir(), 'relay-autolive-ctrl-'));
    try {
      const engine = makeEngine(dir);
      expect(engine.isSuppressed('streamer-1')).toBe(false);

      engine.markEnded('streamer-1', 120_000);
      expect(engine.isSuppressed('streamer-1')).toBe(true);
      expect(engine.isSuppressed('streamer-1', Date.now() + 121_000)).toBe(false);
      engine.dispose();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('captures return target accurately for streamers and media files', () => {
    const dir = mkdtempSync(join(tmpdir(), 'relay-autolive-ret-'));
    try {
      const streamer = StreamerSchema.parse({
        id: 'streamer',
        name: 'Streamer',
        tiktok: 'streamer',
      });
      const playlist = {
        playlist: PlaylistSchema.parse({ id: 'pl-1', name: 'PL1', channels: ['streamer'] }),
        index: 0,
      };

      const engineStreamer = makeEngine(dir, {
        activeStreamer: streamer,
        playlist,
        sinkKey: 'key-123',
      });
      expect(engineStreamer.capturePreferredReturnTarget()).toEqual({
        kind: 'streamer',
        streamer,
        key: 'key-123',
        playlist,
      });
      engineStreamer.dispose();

      const engineFile = makeEngine(dir, {
        activeMediaFile: 'intro.mp4',
        mediaPos: 42,
        playlist,
        sinkKey: 'key-123',
      });
      expect(engineFile.capturePreferredReturnTarget()).toEqual({
        kind: 'file',
        file: 'intro.mp4',
        key: 'key-123',
        playlist,
        seekSeconds: 42,
      });
      engineFile.dispose();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('filters and sorts auto-start candidates', () => {
    const dir = mkdtempSync(join(tmpdir(), 'relay-autolive-cand-'));
    try {
      const engine = makeEngine(dir);
      const s1 = StreamerSchema.parse({
        id: 's1',
        name: 'S1',
        tiktok: 's1',
        auto_start: true,
        priority: 5,
      });
      const s2 = StreamerSchema.parse({
        id: 's2',
        name: 'S2',
        tiktok: 's2',
        auto_start: true,
        priority: 2,
      });
      const s3 = StreamerSchema.parse({
        id: 's3',
        name: 'S3',
        tiktok: 's3',
        auto_start: false,
        priority: 1,
      });

      const candidates = engine.autoStartCandidates([s1, s2, s3]);
      expect(candidates.map((c) => c.id)).toEqual(['s2', 's1']);
      engine.dispose();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
