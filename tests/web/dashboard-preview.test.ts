import { describe, expect, it } from 'vitest';
import type { QueueSnapshot, Streamer } from '../../src/web/src/api/types.js';
import { selectPreviewTarget } from '../../src/web/src/utils/dashboard-preview.js';

function streamer(id: string, online: boolean | null, active = false): Streamer {
  return {
    id,
    name: id,
    tiktok: id,
    status: { online, active },
    quality: 'best',
    priority: 1,
    enabled: true,
    preferred: false,
    auto_start: false,
    own_stream: false,
    video_mode: 'copy',
    youtube_key_set: false,
    youtube_key_source: 'none',
    tiktok_account: '',
    tiktok_account_label: '',
    tiktok_account_missing: false,
  };
}

const queue: QueueSnapshot = {
  playing: true,
  index: 0,
  entries: [
    { id: '1', channel: 'screen:pause', kind: 'screen', label: 'Pause' },
    { id: '2', channel: 'cue', kind: 'streamer', label: 'Cue' },
  ],
};

describe('dashboard preview selection', () => {
  const standby = streamer('standby', true);
  const offline = streamer('cue', false);
  it('keeps an explicit selection even when the streamer is offline', () => {
    expect(selectPreviewTarget([standby, offline], queue, 'cue')).toMatchObject({
      kind: 'streamer',
      streamer: offline,
    });
  });
  it('keeps an unknown cue and skips a confirmed offline cue only with a live standby', () => {
    const cue = { kind: 'queue', queueIndex: 1 };
    expect(selectPreviewTarget([standby, streamer('cue', null)], queue, null)).toMatchObject(cue);
    expect(selectPreviewTarget([standby, offline], queue, null)).toMatchObject({
      streamer: standby,
    });
    expect(
      selectPreviewTarget([streamer('active', true, true), offline], queue, null),
    ).toMatchObject(cue);
  });
  it('starts from the first idle cue and handles removed selections and queue end', () => {
    expect(selectPreviewTarget([], { ...queue, playing: false }, 'removed')).toMatchObject({
      kind: 'queue',
      queueIndex: 0,
    });
    expect(selectPreviewTarget([], { ...queue, index: 1 }, null).kind).toBe('empty');
    expect(selectPreviewTarget([standby], null, null)).toMatchObject({ streamer: standby });
  });
});
