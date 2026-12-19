import type { Logger } from 'pino';
import type { StreamerConfig } from '../config/schema.js';
import type { MultiViewState } from '../multiview/schema.js';
import { WebcastLiveRoomClient } from '../source/webcast/live-room-client.js';

export interface MultiViewChatAggregatorDeps {
  logger: Logger;
  resolveStreamer: (id: string) => StreamerConfig | undefined;
  resolveCookiesFile?: (streamer: StreamerConfig) => string | undefined;
  onMessage: (slotLabel: string, username: string, text: string, id?: string) => void;
  onViewersChange?: (slotIndex: number, viewers: number | null) => void;
  createClient?: (opts: {
    handle: string;
    cookiesFile?: string;
    onChatMessage: (msg: { id: string; username: string; text: string }) => void;
    onViewerUpdate: (viewers: number) => void;
  }) => { start(): void; stop(): void };
}

interface ActiveSlotChat {
  streamerId: string;
  label: string;
  client: { start(): void; stop(): void };
  viewers: number | null;
}

/**
 * Manages lightweight WebcastLiveRoomClient instances for secondary MultiView
 * slots (index 1..3) when `chatSource === 'all'` (#111).
 * In `primary` or `single` mode, zero extra clients are allocated.
 */
export class MultiViewChatAggregator {
  private readonly deps: MultiViewChatAggregatorDeps;
  private readonly active = new Map<number, ActiveSlotChat>();

  constructor(deps: MultiViewChatAggregatorDeps) {
    this.deps = deps;
  }

  get activeCount(): number {
    return this.active.size;
  }

  getSlotViewers(slotIndex: number): number | null {
    return this.active.get(slotIndex)?.viewers ?? null;
  }

  sync(state: MultiViewState, primaryStreamerId: string | null): void {
    const enabled = state.layout !== 'single' && state.chatSource === 'all';
    if (!enabled) {
      this.stopAll();
      return;
    }

    const wanted = new Map<number, { streamerId: string; label: string }>();
    for (const slot of state.slots) {
      if (!slot.streamerId || slot.streamerId === primaryStreamerId) continue;
      if (slot.status === 'empty') continue;
      wanted.set(slot.index, { streamerId: slot.streamerId, label: slot.label || slot.streamerId });
    }

    // Stop removed or changed slots
    for (const [slotIndex, entry] of this.active) {
      const target = wanted.get(slotIndex);
      if (!target || target.streamerId !== entry.streamerId) {
        entry.client.stop();
        this.active.delete(slotIndex);
      } else {
        entry.label = target.label;
      }
    }

    // Start newly added slots
    for (const [slotIndex, target] of wanted) {
      if (this.active.has(slotIndex)) continue;
      const streamer = this.deps.resolveStreamer(target.streamerId);
      if (!streamer) continue;
      const cookiesFile = this.deps.resolveCookiesFile?.(streamer);
      const client = this.deps.createClient
        ? this.deps.createClient({
            handle: streamer.tiktok,
            cookiesFile,
            onChatMessage: (msg) => {
              const current = this.active.get(slotIndex);
              this.deps.onMessage(current?.label ?? target.label, msg.username, msg.text, `mv-${target.streamerId}-${msg.id}`);
            },
            onViewerUpdate: (viewers) => {
              const current = this.active.get(slotIndex);
              if (current) current.viewers = viewers;
              this.deps.onViewersChange?.(slotIndex, viewers);
            },
          })
        : new WebcastLiveRoomClient({
            handle: streamer.tiktok,
            logger: this.deps.logger,
            cookiesFile,
            onChatMessage: (msg) => {
              const current = this.active.get(slotIndex);
              this.deps.onMessage(current?.label ?? target.label, msg.username, msg.text, `mv-${target.streamerId}-${msg.id}`);
            },
            onViewerUpdate: (viewers) => {
              const current = this.active.get(slotIndex);
              if (current) current.viewers = viewers;
              this.deps.onViewersChange?.(slotIndex, viewers);
            },
          });
      this.active.set(slotIndex, {
        streamerId: target.streamerId,
        label: target.label,
        client,
        viewers: null,
      });
      client.start();
    }
  }

  stopAll(): void {
    for (const entry of this.active.values()) {
      entry.client.stop();
    }
    this.active.clear();
  }
}
