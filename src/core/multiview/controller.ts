import {
  computeSlotRects,
  type MultiViewLayout,
  type MultiViewSlotAudio,
  type MultiViewSlotState,
  type MultiViewState,
  type PipCorner,
  type SlotRect,
} from './schema.js';

export interface MultiViewControllerOptions {
  maxSlots?: number;
  width?: number;
  height?: number;
}

/**
 * Coordinates multi-slot (1..4) layout state, slot assignments, swapping,
 * per-slot audio controls (mute/solo/gain), and overlay template variables.
 * In `single` mode, zero extra slots are allocated or rendered.
 */
export class MultiViewController {
  private layout: MultiViewLayout = 'single';
  private pipCorner: PipCorner = 'bottom_right';
  private chatSource: 'primary' | 'all' = 'primary';
  private maxSlots: number;
  private readonly width: number;
  private readonly height: number;
  private readonly slots: MultiViewSlotState[];

  constructor(options: MultiViewControllerOptions = {}) {
    this.maxSlots = Math.max(1, Math.min(4, options.maxSlots ?? 4));
    this.width = options.width ?? 1920;
    this.height = options.height ?? 1080;
    this.slots = Array.from({ length: this.maxSlots }, (_, index) => ({
      index,
      sourceKind: null,
      streamerId: null,
      file: null,
      loop: false,
      label: '',
      status: 'empty' as const,
      // Secondary slots (PiP / MultiView) default to 0% gain so they never overpower main audio.
      audio: { muted: false, gain: index === 0 ? 100 : 0, solo: false },
      bitrateKbps: null,
    }));
  }

  getState(): MultiViewState {
    return {
      layout: this.layout,
      pipCorner: this.pipCorner,
      maxSlots: this.maxSlots,
      slots: this.slots.map((s) => ({ ...s, audio: { ...s.audio } })),
      chatSource: this.chatSource,
    };
  }

  setMaxSlots(maxSlots: number): MultiViewState {
    const next = Math.max(1, Math.min(4, Math.floor(maxSlots)));
    this.maxSlots = next;
    while (this.slots.length < next) {
      this.slots.push({
        index: this.slots.length,
        sourceKind: null,
        streamerId: null,
        file: null,
        loop: false,
        label: '',
        status: 'empty',
        audio: { muted: false, gain: this.slots.length === 0 ? 100 : 0, solo: false },
        bitrateKbps: null,
      });
    }
    if (this.slots.length > next) {
      this.slots.length = next;
    }
    if (next === 1 && this.layout !== 'single') {
      this.layout = 'single';
    }
    return this.getState();
  }

  setLayout(layout: MultiViewLayout, pipCorner?: PipCorner): MultiViewState {
    this.layout = layout;
    if (pipCorner) this.pipCorner = pipCorner;
    if (layout === 'single') {
      // Clear secondary slots when returning to single-stream zero-overhead mode
      for (let i = 1; i < this.slots.length; i += 1) {
        this.clearSlot(i);
      }
    }
    return this.getState();
  }

  setChatSource(source: 'primary' | 'all'): MultiViewState {
    this.chatSource = source;
    return this.getState();
  }

  assignSlot(index: number, streamerId: string, label?: string): MultiViewSlotState {
    const slot = this.requireSlot(index);
    const isNewSource = slot.streamerId !== streamerId || slot.sourceKind !== 'streamer';
    slot.sourceKind = 'streamer';
    slot.streamerId = streamerId;
    slot.file = null;
    slot.loop = false;
    slot.label = label ?? streamerId;
    slot.status = 'connecting';
    slot.bitrateKbps = null;
    if (isNewSource && index > 0) {
      slot.audio = { muted: false, gain: 0, solo: false };
    }
    return { ...slot, audio: { ...slot.audio } };
  }

  assignFileSlot(index: number, file: string, label?: string, loop = true): MultiViewSlotState {
    const slot = this.requireSlot(index);
    const isNewSource = slot.file !== file || slot.sourceKind !== 'file';
    slot.sourceKind = 'file';
    slot.streamerId = null;
    slot.file = file;
    slot.loop = loop;
    slot.label = label ?? file;
    slot.status = 'connecting';
    slot.bitrateKbps = null;
    if (isNewSource && index > 0) {
      slot.audio = { muted: false, gain: 0, solo: false };
    }
    return { ...slot, audio: { ...slot.audio } };
  }

  clearSlot(index: number): MultiViewSlotState {
    const slot = this.requireSlot(index);
    slot.sourceKind = null;
    slot.streamerId = null;
    slot.file = null;
    slot.loop = false;
    slot.label = '';
    slot.status = 'empty';
    slot.bitrateKbps = null;
    slot.audio = { muted: false, gain: index === 0 ? 100 : 0, solo: false };
    return { ...slot, audio: { ...slot.audio } };
  }

  updateSlotStatus(
    index: number,
    status: MultiViewSlotState['status'],
    bitrateKbps?: number | null,
  ): MultiViewSlotState {
    const slot = this.requireSlot(index);
    slot.status = status;
    if (bitrateKbps !== undefined) slot.bitrateKbps = bitrateKbps;
    return { ...slot, audio: { ...slot.audio } };
  }

  updateSlotAudio(index: number, patch: Partial<MultiViewSlotAudio>): MultiViewSlotState {
    const slot = this.requireSlot(index);
    slot.audio = {
      muted: patch.muted ?? slot.audio.muted,
      gain:
        patch.gain === undefined
          ? slot.audio.gain
          : Math.max(0, Math.min(150, patch.gain)),
      solo: patch.solo ?? slot.audio.solo,
    };
    return { ...slot, audio: { ...slot.audio } };
  }

  swapSlots(indexA: number, indexB: number): MultiViewState {
    const a = this.requireSlot(indexA);
    const b = this.requireSlot(indexB);
    const tmp = { ...a, audio: { ...a.audio } };
    a.sourceKind = b.sourceKind;
    a.streamerId = b.streamerId;
    a.file = b.file;
    a.loop = b.loop;
    a.label = b.label;
    a.status = b.status;
    a.bitrateKbps = b.bitrateKbps;
    a.audio = { ...b.audio };
    b.sourceKind = tmp.sourceKind;
    b.streamerId = tmp.streamerId;
    b.file = tmp.file;
    b.loop = tmp.loop;
    b.label = tmp.label;
    b.status = tmp.status;
    b.bitrateKbps = tmp.bitrateKbps;
    b.audio = tmp.audio;
    return this.getState();
  }

  /**
   * Global offline pause should only trigger when every assigned slot is down.
   */
  shouldTriggerGlobalPause(): boolean {
    const assigned = this.slots.filter((s) => s.streamerId !== null || s.file);
    if (assigned.length === 0) return true;
    return assigned.every((s) => s.status !== 'live');
  }

  layoutRects(): SlotRect[] {
    return computeSlotRects(this.layout, this.width, this.height, this.pipCorner);
  }

  overlayVariables(): Record<string, string> {
    const vars: Record<string, string> = {};
    for (const slot of this.slots) {
      vars[`slot_${slot.index + 1}_name`] = slot.label;
      vars[`slot_${slot.index + 1}_status`] = slot.status;
    }
    return vars;
  }

  private requireSlot(index: number): MultiViewSlotState {
    const slot = this.slots[index];
    if (!slot) throw new RangeError(`Ungültiger Slot-Index: ${index}`);
    return slot;
  }
}
