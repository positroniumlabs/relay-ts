import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../src/core/config/schema.js';
import { MediaPlaybackController } from '../src/core/supervisor/media-playback-controller.js';
import { SourceRecoveryController, type SourceRecoveryDeps } from '../src/core/supervisor/source-recovery.js';
import type { PlaylistRunState, PlaylistStartOptions } from '../src/core/supervisor/playlist-controller.js';
import { AsyncLock } from '../src/utils/process.js';

const PLAYLIST_RUN: PlaylistRunState = {
  playlist: {
    id: '__regie__',
    name: 'Regie',
    channels: ['file:long-hevc.mp4', 'file:next.mp4'],
    auto_advance: true,
    wrap: false,
    advance_delay_seconds: 0,
    enabled: true,
  },
  index: 0,
};

function createHarness(options?: {
  resumeMediaFile?: (file: string, opts: PlaylistStartOptions) => Promise<void>;
}) {
  const media = new MediaPlaybackController();
  const advanceAfterFile = vi.fn().mockResolvedValue(null);
  const resumeMediaFile = vi.fn(options?.resumeMediaFile ?? (async () => {}));
  const setLastError = vi.fn();
  const emitStatus = vi.fn();
  const emitAll = vi.fn();

  const deps: SourceRecoveryDeps = {
    sourceSession: { stopping: 0 } as unknown as SourceRecoveryDeps['sourceSession'],
    pauseController: {} as SourceRecoveryDeps['pauseController'],
    sinkController: { key: 'yt-key' } as SourceRecoveryDeps['sinkController'],
    overlayRuntime: {} as SourceRecoveryDeps['overlayRuntime'],
    autoRefresh: {} as SourceRecoveryDeps['autoRefresh'],
    playlistController: {
      current: PLAYLIST_RUN,
      advanceAfterFile,
    } as unknown as SourceRecoveryDeps['playlistController'],
    autoSwitch: {} as SourceRecoveryDeps['autoSwitch'],
    media,
    watchdog: {} as SourceRecoveryDeps['watchdog'],
    lock: new AsyncLock(),
    logger: pino({ level: 'silent' }),
    getSettings: () => DEFAULT_SETTINGS,
    getActiveStreamer: () => null,
    getState: () => 'live',
    isShuttingDown: () => false,
    transitionTo: vi.fn(),
    emitStatus,
    emitAll,
    applyConfiguredDelay: vi.fn(),
    markSinkGrace: vi.fn(),
    startSinkOrPrefill: vi.fn(),
    returnToPreferredOrigin: vi.fn().mockResolvedValue(false),
    setLastError,
    setActiveTitle: vi.fn(),
    isForceReencodeNext: () => false,
    setForceReencodeNext: vi.fn(),
    resumeMediaFile,
  };

  return {
    controller: new SourceRecoveryController(deps),
    media,
    advanceAfterFile,
    resumeMediaFile,
    setLastError,
    emitStatus,
    emitAll,
  };
}

describe('SourceRecoveryController local media exit handling', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2027-01-01T12:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('advances normally on clean exit (code 0)', async () => {
    const { controller, media, advanceAfterFile, resumeMediaFile, setLastError } = createHarness();
    media.start('long-hevc.mp4', 0, 3600);
    vi.advanceTimersByTime(30_000);

    controller.handleSourceExit(0, null);
    await vi.runAllTimersAsync();

    expect(resumeMediaFile).not.toHaveBeenCalled();
    expect(advanceAfterFile).toHaveBeenCalledTimes(1);
    expect(setLastError).not.toHaveBeenCalled();
    expect(media.isPlaying).toBe(false);
  });

  it('resumes a local video past the crash point on unexpected non-zero exit', async () => {
    const { controller, media, advanceAfterFile, resumeMediaFile, setLastError } = createHarness({
      resumeMediaFile: async (file, opts) => {
        media.start(file, opts.seekSeconds ?? 0, 3600, opts.recoveryAttempt ?? 0);
      },
    });
    media.start('long-hevc.mp4', 0, 3600);
    vi.advanceTimersByTime(120_000);

    controller.handleSourceExit(1, null);
    await vi.runAllTimersAsync();

    expect(advanceAfterFile).not.toHaveBeenCalled();
    expect(resumeMediaFile).toHaveBeenCalledTimes(1);
    expect(resumeMediaFile).toHaveBeenCalledWith('long-hevc.mp4', {
      key: 'yt-key',
      playlist: PLAYLIST_RUN,
      seekSeconds: 121,
      recoveryAttempt: 1,
    });
    expect(media.recoveryAttempts).toBe(1);
    expect(setLastError).toHaveBeenLastCalledWith(null);

    // Second unexpected exit skips 3s further and uses recoveryAttempt=2.
    vi.advanceTimersByTime(60_000);
    controller.handleSourceExit(null, 'SIGKILL');
    await vi.runAllTimersAsync();

    expect(resumeMediaFile).toHaveBeenCalledTimes(2);
    expect(resumeMediaFile).toHaveBeenLastCalledWith('long-hevc.mp4', {
      key: 'yt-key',
      playlist: PLAYLIST_RUN,
      seekSeconds: 184,
      recoveryAttempt: 2,
    });
    expect(media.recoveryAttempts).toBe(2);

    // Third unexpected exit exceeds the retry cap and advances the playlist.
    vi.advanceTimersByTime(60_000);
    controller.handleSourceExit(1, null);
    await vi.runAllTimersAsync();

    expect(resumeMediaFile).toHaveBeenCalledTimes(2);
    expect(advanceAfterFile).toHaveBeenCalledTimes(1);
    expect(media.isPlaying).toBe(false);
    expect(setLastError).toHaveBeenLastCalledWith(expect.stringContaining('Code 1'));
  });

  it('does not loop when a broken file crashes immediately or near the end', async () => {
    const { controller, media, advanceAfterFile, resumeMediaFile } = createHarness();

    // Immediate crash (< 3s played)
    media.start('broken.mp4', 0, 600);
    vi.advanceTimersByTime(1_000);
    controller.handleSourceExit(1, null);
    await vi.runAllTimersAsync();

    expect(resumeMediaFile).not.toHaveBeenCalled();
    expect(advanceAfterFile).toHaveBeenCalledTimes(1);

    // Crash within final 5 seconds of video
    media.start('long-hevc.mp4', 590, 600);
    vi.advanceTimersByTime(7_000);
    controller.handleSourceExit(1, null);
    await vi.runAllTimersAsync();

    expect(resumeMediaFile).not.toHaveBeenCalled();
    expect(advanceAfterFile).toHaveBeenCalledTimes(2);
  });

  it('falls back to advanceAfterFile when resumeMediaFile rejects', async () => {
    const { controller, media, advanceAfterFile, resumeMediaFile, setLastError } = createHarness({
      resumeMediaFile: async () => {
        throw new Error('Datei nicht lesbar');
      },
    });
    media.start('long-hevc.mp4', 0, 1200);
    vi.advanceTimersByTime(30_000);

    controller.handleSourceExit(1, null);
    await vi.runAllTimersAsync();

    expect(resumeMediaFile).toHaveBeenCalledTimes(1);
    expect(advanceAfterFile).toHaveBeenCalledTimes(1);
    expect(media.isPlaying).toBe(false);
    expect(setLastError).toHaveBeenLastCalledWith(
      'Lokales Video konnte nicht fortgesetzt werden: Datei nicht lesbar',
    );
  });
});
