import pino from 'pino';
import { describe, expect, it, vi } from 'vitest';
import { StreamerSchema, type StreamerConfig } from '../src/core/config/schema.js';
import type { MultiViewState } from '../src/core/multiview/schema.js';
import { MultiViewChatAggregator } from '../src/core/supervisor/multiview-chat.js';
import { resolveLayerTemplates } from '../src/core/overlays/layer-templates.js';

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

function makeMvState(overrides: Partial<MultiViewState> = {}): MultiViewState {
  return {
    layout: 'split_h',
    pipCorner: 'bottom_right',
    maxSlots: 4,
    chatSource: 'primary',
    slots: [
      { index: 0, streamerId: 'alice', label: 'Alice', status: 'live', audio: { muted: false, gain: 100, solo: false }, bitrateKbps: 3000 },
      { index: 1, streamerId: 'bob', label: 'Bob', status: 'live', audio: { muted: false, gain: 100, solo: false }, bitrateKbps: 2500 },
      { index: 2, streamerId: null, label: '', status: 'empty', audio: { muted: false, gain: 100, solo: false }, bitrateKbps: null },
      { index: 3, streamerId: null, label: '', status: 'empty', audio: { muted: false, gain: 100, solo: false }, bitrateKbps: null },
    ],
    ...overrides,
  };
}

describe('MultiView chat aggregation & overlay variables (#111 Phase 3)', () => {
  it('allocates zero clients in primary/single mode and tags messages in all mode', () => {
    const streamers = new Map<string, StreamerConfig>([
      ['alice', makeStreamer('alice')],
      ['bob', makeStreamer('bob')],
    ]);
    const clients: Array<{
      handle: string;
      start: ReturnType<typeof vi.fn>;
      stop: ReturnType<typeof vi.fn>;
      emitMsg: (id: string, user: string, text: string) => void;
      emitViewers: (n: number) => void;
    }> = [];
    const onMessage = vi.fn();

    const agg = new MultiViewChatAggregator({
      logger,
      resolveStreamer: (id) => streamers.get(id),
      onMessage,
      createClient: ({ handle, onChatMessage, onViewerUpdate }) => {
        const start = vi.fn();
        const stop = vi.fn();
        clients.push({
          handle,
          start,
          stop,
          emitMsg: (id, username, text) => onChatMessage({ id, username, text }),
          emitViewers: (n) => onViewerUpdate(n),
        });
        return { start, stop };
      },
    });

    // Primary mode -> zero extra clients
    agg.sync(makeMvState({ chatSource: 'primary' }), 'alice');
    expect(agg.activeCount).toBe(0);

    // Switch to all -> creates 1 client for secondary slot (bob)
    agg.sync(makeMvState({ chatSource: 'all' }), 'alice');
    expect(agg.activeCount).toBe(1);
    expect(clients[0]!.handle).toBe('bob');
    expect(clients[0]!.start).toHaveBeenCalledTimes(1);

    clients[0]!.emitMsg('m1', 'lisa', 'Hallo!');
    clients[0]!.emitViewers(420);
    expect(onMessage).toHaveBeenCalledWith('Bob', 'lisa', 'Hallo!', 'mv-bob-m1');
    expect(agg.getSlotViewers(1)).toBe(420);

    // Returning to single stops all extra clients
    agg.sync(makeMvState({ layout: 'single', chatSource: 'all' }), 'alice');
    expect(agg.activeCount).toBe(0);
    expect(clients[0]!.stop).toHaveBeenCalledTimes(1);
  });

  it('resolves multiview_layout and slot_1..4 template variables for Ebenen Pro', () => {
    const out = resolveLayerTemplates(
      '{{multiview_layout}} | {{slot_1_name}} ({{slot_1_status}}) | {{slot_2_name}} ({{slot_2_status}})',
      { id: 'mv-test', name: 'MV', kind: 'text' } as never,
      {
        width: 1920,
        height: 1080,
        nowMs: Date.now(),
        streamState: 'live',
        multiview: makeMvState(),
      },
    );
    expect(out).toBe('split_h | Alice (live) | Bob (live)');
  });
});
