import { describe, expect, it, vi } from 'vitest';
import { QueuePlaybackCoordinator } from '../src/core/supervisor/queue-playback-coordinator.js';
import { QUEUE_PLAYLIST_ID, type QueueController } from '../src/core/supervisor/queue-controller.js';
import type { PlaylistController } from '../src/core/supervisor/playlist-controller.js';
import type { MediaPlaybackController } from '../src/core/supervisor/media-playback-controller.js';
import { AsyncLock } from '../src/utils/process.js';
import pino from 'pino';

describe('QueuePlaybackCoordinator', () => {
  it('manages queue operations and snapshots', async () => {
    const queueEntries: Array<{ id: string; channel: string }> = [];
    const queueMock = {
      snapshot: vi.fn().mockReturnValue({ entries: queueEntries, loop: false, active_index: null }),
      add: vi.fn((ch: string) => {
        const entry = { id: `id-${queueEntries.length}`, channel: ch };
        queueEntries.push(entry);
        return entry;
      }),
      remove: vi.fn((id: string) => {
        const idx = queueEntries.findIndex((e) => e.id === id);
        if (idx >= 0) {
          queueEntries.splice(idx, 1);
          return true;
        }
        return false;
      }),
      indexOfId: vi.fn((id: string) => queueEntries.findIndex((e) => e.id === id)),
      entryIdAt: vi.fn((idx: number) => queueEntries[idx]?.id ?? null),
      setLoop: vi.fn(),
      setLoopMode: vi.fn(),
      clear: vi.fn(() => queueEntries.splice(0, queueEntries.length)),
      clearPlayback: vi.fn(),
      get: vi.fn().mockReturnValue(queueEntries),
    } as unknown as QueueController;

    const playlistMock = {
      current: null,
      play: vi.fn().mockResolvedValue({ state: 'playing' }),
      next: vi.fn().mockResolvedValue({ state: 'playing' }),
      setIndex: vi.fn(),
    } as unknown as PlaylistController;

    const mediaMock = {} as unknown as MediaPlaybackController;

    const coordinator = new QueuePlaybackCoordinator({
      queue: queueMock,
      playlistController: playlistMock,
      media: mediaMock,
      getSinkKey: () => 'test-key',
      lock: new AsyncLock(),
      logger: pino({ level: 'silent' }),
      emitQueue: vi.fn(),
      stopInternalLocked: vi.fn().mockResolvedValue({}),
      stop: vi.fn().mockResolvedValue({}),
      startFileLocked: vi.fn().mockResolvedValue({}),
    });

    const snap1 = await coordinator.add('test-channel');
    expect(snap1).toBeDefined();
    expect(queueMock.add).toHaveBeenCalledWith('test-channel');

    await coordinator.setLoop(true);
    // The boolean API now maps onto the loop mode (#94).
    expect(queueMock.setLoopMode).toHaveBeenCalledWith('all');

    await coordinator.clear();
    expect(queueMock.clear).toHaveBeenCalled();
  });

  it('jumps to existing channel in playNow without duplicating and wraps previous on loop all', async () => {
    const queueEntries: Array<{ id: string; channel: string }> = [
      { id: '1', channel: 'alpha' },
      { id: '2', channel: 'bravo' },
    ];
    let loopAll = true;
    const queueMock = {
      snapshot: vi.fn((_playing: boolean, index: number | null) => ({
        entries: queueEntries,
        playing: true,
        index,
        loop: loopAll,
        loop_mode: loopAll ? 'all' : 'off',
      })),
      get: vi.fn(() => queueEntries),
      isLoop: vi.fn(() => loopAll),
      loopModeValue: vi.fn(() => (loopAll ? 'all' : 'off')),
      indexOfChannel: vi.fn((ch: string) => queueEntries.findIndex((e) => e.channel === ch)),
      insertAt: vi.fn((ch: string, idx: number) => {
        const entry = { id: `id-${queueEntries.length + 1}`, channel: ch };
        queueEntries.splice(idx, 0, entry);
        return entry;
      }),
    } as unknown as QueueController;

    const playlistMock = {
      current: { playlist: { id: QUEUE_PLAYLIST_ID }, index: 0 },
      play: vi.fn(async (_id: string, index = 0) => ({ state: 'live', index })),
      next: vi.fn(async () => ({ state: 'live' })),
    } as unknown as PlaylistController;

    const coordinator = new QueuePlaybackCoordinator({
      queue: queueMock,
      playlistController: playlistMock,
      media: {} as MediaPlaybackController,
      getSinkKey: () => 'test-key',
      lock: new AsyncLock(),
      logger: pino({ level: 'silent' }),
      emitQueue: vi.fn(),
      stopInternalLocked: vi.fn().mockResolvedValue({}),
      stop: vi.fn().mockResolvedValue({}),
      startFileLocked: vi.fn().mockResolvedValue({}),
    });

    // Jumping to existing entry does not insert a duplicate and runs in strict mode.
    await coordinator.playNow('bravo');
    expect(queueMock.insertAt).not.toHaveBeenCalled();
    expect(playlistMock.play).toHaveBeenCalledWith(QUEUE_PLAYLIST_ID, 1, undefined, {
      strict: true,
    });

    // Jumping to a new entry inserts right after active index (0 -> 1) in strict mode.
    await coordinator.playNow('charlie');
    expect(queueMock.insertAt).toHaveBeenCalledWith('charlie', 1);
    expect(playlistMock.play).toHaveBeenCalledWith(QUEUE_PLAYLIST_ID, 1, undefined, {
      strict: true,
    });

    // Explicit play(index, { strict: true }) forwards strict mode.
    await coordinator.play(0, { strict: true });
    expect(playlistMock.play).toHaveBeenCalledWith(QUEUE_PLAYLIST_ID, 0, undefined, {
      strict: true,
    });

    // Wrapping previous at index 0 plays the last entry when loop_mode is all.
    await coordinator.previous();
    expect(playlistMock.play).toHaveBeenCalledWith(
      QUEUE_PLAYLIST_ID,
      queueEntries.length - 1,
      undefined,
      undefined,
    );
    loopAll = false;
  });
});
