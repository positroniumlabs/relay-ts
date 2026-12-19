import type { Logger } from 'pino';
import type { Settings, StreamerConfig } from '../config/schema.js';
import { MultiViewController } from '../multiview/controller.js';
import {
  computeSlotRects,
  type MultiViewLayout,
  type MultiViewSlotAudio,
  type MultiViewSlotState,
  type MultiViewState,
  type PipCorner,
  type SlotRect,
} from '../multiview/schema.js';
import type { MultiViewSlotEndpoint, MultiViewSlotTelemetry } from '../relay/multiview-slot.js';
import type { ResolvedStream } from '../source/tiktok.js';
import type { SourceResolver } from './source-session.js';
import { reconnectDelay } from './reconnect-policy.js';

export class MultiViewError extends Error {
  constructor(
    public readonly statusCode: 400 | 404 | 409,
    message: string,
  ) {
    super(message);
    this.name = 'MultiViewError';
  }
}

export interface MultiViewCompositorPort {
  slotEndpoint(physicalIndex: number): MultiViewSlotEndpoint | null;
  setMultiViewLayout(layout: MultiViewLayout, pipCorner?: PipCorner): void;
  setMultiViewSlotAudio(index: number, patch: Partial<MultiViewSlotAudio>): void;
  swapMultiViewSlots(a: number, b: number): void;
  resetMultiViewSlot(physicalIndex: number): void;
  setMultiViewSlotDimensions(physicalIndex: number, width: number, height: number): void;
  getMultiViewSlotStats(): MultiViewSlotTelemetry[];
}

export interface SlotMediaSource {
  readonly running: boolean;
  readonly bitrateKbps: number | null;
  updateSettings(settings: Settings): void;
  setCompositorTargetSize?(size?: { width: number; height: number }): void;
  start(
    streamer: StreamerConfig,
    stream: ResolvedStream,
    forceReencode: boolean,
    timestampOffset: number,
  ): void;
  stop(): Promise<void>;
}

export interface SecondarySlotFactoryArgs {
  physicalIndex: number;
  endpoint: MultiViewSlotEndpoint;
  targetSize: { width: number; height: number };
  settings: Settings;
  onExit: (code: number | null, signal: NodeJS.Signals | null) => void;
  onSourceDimensions: (width: number, height: number) => void;
}

interface SecondaryManagedSlot {
  physicalIndex: number;
  streamer: StreamerConfig | null;
  source: SlotMediaSource | null;
  stopping: boolean;
  resolving: boolean;
  reconnectAttempts: number;
  reconnectTimer?: NodeJS.Timeout;
  generation: number;
  status: MultiViewSlotState['status'];
}

export interface MultiSourceCoordinatorDeps {
  controller: MultiViewController;
  compositor: MultiViewCompositorPort;
  resolver: SourceResolver;
  settings: () => Settings;
  logger: Logger;
  createSecondarySource: (args: SecondarySlotFactoryArgs) => SlotMediaSource;
  startPrimaryStreamer?: (streamer: StreamerConfig) => Promise<void>;
  stopPrimaryStreamer?: () => Promise<void>;
  getPrimaryStreamerId?: () => string | null;
  ensureSinkStarted?: (streamer: StreamerConfig) => Promise<void>;
  onChange?: (state: MultiViewState) => void;
}

/**
 * Coordinates 1..4 parallel TikTok live sources across the CompositorEngine (#111).
 *
 * Physical slot 0 delegates to the Supervisor's existing primary SourceSession.
 * Physical slots 1..3 each own an isolated media source, reconnect backoff, and
 * loopback compositor endpoint (`compositorOnly: true`).
 *
 * Live layout switches (Option A) never restart running decoders: existing sources
 * continue uninterrupted via compositor cover-scaling and pick up new tile dimensions
 * only on their next start or reconnect.
 */
export class MultiSourceCoordinator {
  private readonly controller: MultiViewController;
  private readonly compositor: MultiViewCompositorPort;
  private readonly resolver: SourceResolver;
  private readonly getSettings: () => Settings;
  private readonly logger: Logger;
  private readonly createSecondarySource: MultiSourceCoordinatorDeps['createSecondarySource'];
  private readonly startPrimaryStreamer?: MultiSourceCoordinatorDeps['startPrimaryStreamer'];
  private readonly stopPrimaryStreamer?: MultiSourceCoordinatorDeps['stopPrimaryStreamer'];
  private readonly getPrimaryStreamerId?: MultiSourceCoordinatorDeps['getPrimaryStreamerId'];
  private readonly ensureSinkStarted?: MultiSourceCoordinatorDeps['ensureSinkStarted'];
  private readonly onChange?: MultiSourceCoordinatorDeps['onChange'];

  /** Maps logical layout slot index (0..3) -> physical input index (0..3). */
  private logicalToPhysical: [number, number, number, number] = [0, 1, 2, 3];
  private readonly secondary = new Map<number, SecondaryManagedSlot>();

  constructor(deps: MultiSourceCoordinatorDeps) {
    this.controller = deps.controller;
    this.compositor = deps.compositor;
    this.resolver = deps.resolver;
    this.getSettings = deps.settings;
    this.logger = deps.logger;
    this.createSecondarySource = deps.createSecondarySource;
    this.startPrimaryStreamer = deps.startPrimaryStreamer;
    this.stopPrimaryStreamer = deps.stopPrimaryStreamer;
    this.getPrimaryStreamerId = deps.getPrimaryStreamerId;
    this.ensureSinkStarted = deps.ensureSinkStarted;
    this.onChange = deps.onChange;

    for (let phys = 1; phys <= 3; phys += 1) {
      this.secondary.set(phys, {
        physicalIndex: phys,
        streamer: null,
        source: null,
        stopping: false,
        resolving: false,
        reconnectAttempts: 0,
        generation: 0,
        status: 'empty',
      });
    }
  }

  getState(): MultiViewState {
    this.refreshSlotTelemetry();
    return this.controller.getState();
  }

  layoutRects(): SlotRect[] {
    return this.controller.layoutRects();
  }

  overlayVariables(): Record<string, string> {
    return this.controller.overlayVariables();
  }

  get isMultiViewActive(): boolean {
    return this.controller.getState().layout !== 'single';
  }

  shouldAllowGlobalPause(): boolean {
    if (!this.isMultiViewActive) return true;
    this.refreshSlotTelemetry();
    return this.controller.shouldTriggerGlobalPause();
  }

  updateSettings(settings: Settings): void {
    const nextMax = Math.max(1, Math.min(4, Math.floor(settings.multiview?.max_slots ?? 4)));
    this.controller.setMaxSlots(nextMax);
    for (const slot of this.secondary.values()) {
      slot.source?.updateSettings(settings);
      if (slot.physicalIndex >= nextMax && slot.streamer) {
        void this.stopSecondarySlot(slot.physicalIndex);
      }
    }
    this.emitChange();
  }

  setPrimarySlotState(
    streamerId: string | null,
    label?: string,
    status?: MultiViewSlotState['status'],
    bitrateKbps?: number | null,
    emit = true,
  ): void {
    const logical = this.findLogicalForPhysical(0);
    if (logical === -1) return;
    if (!streamerId) {
      if (this.controller.getState().slots[logical]?.streamerId === null) return;
      this.controller.clearSlot(logical);
    } else {
      const current = this.controller.getState().slots[logical];
      if (!current || current.streamerId !== streamerId) {
        this.controller.assignSlot(logical, streamerId, label ?? streamerId);
      }
      if (status) this.controller.updateSlotStatus(logical, status, bitrateKbps);
    }
    if (emit) this.emitChange();
  }

  async setLayout(layout: MultiViewLayout, pipCorner?: PipCorner): Promise<MultiViewState> {
    if (layout === 'single') {
      await this.clearSecondarySlots();
      this.logicalToPhysical = [0, 1, 2, 3];
    }
    this.controller.setLayout(layout, pipCorner);
    this.compositor.setMultiViewLayout(layout, pipCorner);
    const state = this.getState();
    this.emitChange();
    return state;
  }

  setChatSource(chatSource: 'primary' | 'all'): MultiViewState {
    const state = this.controller.setChatSource(chatSource);
    this.emitChange();
    return state;
  }

  updateSlotAudio(logicalIndex: number, patch: Partial<MultiViewSlotAudio>): MultiViewSlotState {
    this.assertSlotIndex(logicalIndex);
    const slot = this.controller.updateSlotAudio(logicalIndex, patch);
    this.compositor.setMultiViewSlotAudio(logicalIndex, patch);
    this.emitChange();
    return slot;
  }

  swapSlots(a: number, b: number): MultiViewState {
    this.assertSlotIndex(a);
    this.assertSlotIndex(b);
    if (a === b) return this.getState();

    const tmpPhys = this.logicalToPhysical[a]!;
    this.logicalToPhysical[a] = this.logicalToPhysical[b]!;
    this.logicalToPhysical[b] = tmpPhys;

    this.controller.swapSlots(a, b);
    this.compositor.swapMultiViewSlots(a, b);
    const state = this.getState();
    this.emitChange();
    return state;
  }

  async assignSlot(
    logicalIndex: number,
    streamer: StreamerConfig,
    label?: string,
  ): Promise<MultiViewSlotState> {
    this.assertSlotIndex(logicalIndex);
    const state = this.controller.getState();
    if (logicalIndex > 0 && state.layout === 'single') {
      throw new MultiViewError(
        409,
        'Im Single-Modus kann nur Slot 1 belegt werden. Bitte zuerst ein MultiView-Layout wählen.',
      );
    }

    // Prevent assigning the same streamer to two different slots simultaneously
    const duplicate = state.slots.find(
      (s) => s.index !== logicalIndex && s.streamerId === streamer.id,
    );
    if (duplicate) {
      throw new MultiViewError(
        409,
        `Streamer "${streamer.id}" läuft bereits in Slot ${duplicate.index + 1}.`,
      );
    }

    const physicalIndex = this.logicalToPhysical[logicalIndex]!;
    const assigned = this.controller.assignSlot(logicalIndex, streamer.id, label ?? streamer.name);
    this.emitChange();

    if (physicalIndex === 0) {
      if (this.startPrimaryStreamer) {
        await this.startPrimaryStreamer(streamer);
      }
      return this.controller.getState().slots[logicalIndex] ?? assigned;
    }

    await this.ensureSinkStarted?.(streamer);
    await this.startSecondarySlot(physicalIndex, streamer);
    this.refreshSlotTelemetry();
    this.emitChange();
    return this.controller.getState().slots[logicalIndex] ?? assigned;
  }

  async clearSlot(logicalIndex: number): Promise<MultiViewSlotState> {
    this.assertSlotIndex(logicalIndex);
    const physicalIndex = this.logicalToPhysical[logicalIndex]!;
    if (physicalIndex === 0) {
      if (this.stopPrimaryStreamer) {
        await this.stopPrimaryStreamer();
      }
    } else {
      await this.stopSecondarySlot(physicalIndex);
    }
    const cleared = this.controller.clearSlot(logicalIndex);
    this.emitChange();
    return cleared;
  }

  /** Stops all secondary slot decoders, clears all reconnect timers, and frees buffers. */
  async clearSecondarySlots(): Promise<void> {
    await Promise.all([1, 2, 3].map((phys) => this.stopSecondarySlot(phys)));
    for (let logical = 0; logical < this.controller.getState().maxSlots; logical += 1) {
      const phys = this.logicalToPhysical[logical];
      if (phys !== undefined && phys > 0) {
        this.controller.clearSlot(logical);
      }
    }
  }

  async stopAll(): Promise<void> {
    await this.clearSecondarySlots();
    this.logicalToPhysical = [0, 1, 2, 3];
    this.controller.setLayout('single');
    this.compositor.setMultiViewLayout('single');
    this.emitChange();
  }

  /** Returns active reconnect timer count (useful for leak assertions in tests). */
  get activeReconnectTimerCount(): number {
    let count = 0;
    for (const slot of this.secondary.values()) {
      if (slot.reconnectTimer) count += 1;
    }
    return count;
  }

  /** Exposes physical slot mapping for diagnostics/tests. */
  physicalIndexForSlot(logicalIndex: number): number {
    this.assertSlotIndex(logicalIndex);
    return this.logicalToPhysical[logicalIndex]!;
  }

  private assertSlotIndex(index: number): void {
    const maxSlots = this.controller.getState().maxSlots;
    if (!Number.isInteger(index) || index < 0 || index >= maxSlots) {
      throw new MultiViewError(400, `Ungültiger Slot-Index: ${index} (erlaubt: 0..${maxSlots - 1})`);
    }
  }

  private findLogicalForPhysical(physicalIndex: number): number {
    return this.logicalToPhysical.indexOf(physicalIndex);
  }

  private tileSizeForLogical(logicalIndex: number): { width: number; height: number } {
    const settings = this.getSettings();
    const [outW, outH] = settings.video.resolution.split('x').map(Number) as [number, number];
    const state = this.controller.getState();
    const rects = computeSlotRects(state.layout, outW, outH, state.pipCorner);
    const rect = rects.find((r) => r.index === logicalIndex);
    if (rect) return { width: rect.w, height: rect.h };
    return { width: outW, height: outH };
  }

  private async startSecondarySlot(physicalIndex: number, streamer: StreamerConfig): Promise<void> {
    const slot = this.secondary.get(physicalIndex);
    if (!slot) return;

    await this.stopSecondarySlot(physicalIndex);
    const generation = ++slot.generation;
    slot.streamer = streamer;
    slot.stopping = false;
    slot.status = 'connecting';
    slot.reconnectAttempts = 0;

    await this.launchSecondary(slot, generation);
  }

  private async launchSecondary(slot: SecondaryManagedSlot, generation: number): Promise<void> {
    const streamer = slot.streamer;
    if (!streamer || slot.stopping || slot.generation !== generation) return;

    const endpoint = this.compositor.slotEndpoint(slot.physicalIndex);
    if (!endpoint || endpoint.videoPort <= 0 || endpoint.audioPort <= 0) {
      this.logger.warn(
        { slot: slot.physicalIndex, streamer: streamer.id },
        'MultiView-Slot-Endpoint nicht bereit',
      );
      this.scheduleSecondaryReconnect(slot, generation);
      return;
    }

    const logical = this.findLogicalForPhysical(slot.physicalIndex);
    const targetSize = this.tileSizeForLogical(logical >= 0 ? logical : slot.physicalIndex);
    this.compositor.setMultiViewSlotDimensions(slot.physicalIndex, targetSize.width, targetSize.height);

    slot.resolving = true;
    let stream: ResolvedStream;
    try {
      stream = await this.resolver.resolve(streamer);
    } catch (err) {
      slot.resolving = false;
      if (slot.stopping || slot.generation !== generation) return;
      this.logger.warn(
        { err, slot: slot.physicalIndex, streamer: streamer.id },
        'MultiView-Slot konnte nicht aufgelöst werden – Reconnect geplant',
      );
      slot.status = 'reconnecting';
      this.updateLogicalStatus(slot.physicalIndex, 'reconnecting', null);
      this.scheduleSecondaryReconnect(slot, generation);
      return;
    }
    slot.resolving = false;
    if (slot.stopping || slot.generation !== generation) return;

    // Reset reconnect backoff on successful resolve
    const source = this.createSecondarySource({
      physicalIndex: slot.physicalIndex,
      endpoint,
      targetSize,
      settings: this.getSettings(),
      onExit: (code, signal) => {
        if (slot.stopping || slot.generation !== generation) return;
        this.logger.warn(
          { slot: slot.physicalIndex, streamer: streamer.id, code, signal },
          'MultiView-Slot beendet – isolierter Reconnect gestartet',
        );
        slot.source = null;
        slot.status = 'reconnecting';
        this.updateLogicalStatus(slot.physicalIndex, 'reconnecting', null);
        this.scheduleSecondaryReconnect(slot, generation);
      },
      onSourceDimensions: () => {
        // Secondary decoder already outputs exact targetSize to compositor slot
      },
    });
    slot.source = source;
    try {
      source.start(streamer, stream, false, 0);
      slot.status = 'live';
      slot.reconnectAttempts = 0;
      this.updateLogicalStatus(slot.physicalIndex, 'live', source.bitrateKbps);
    } catch (err) {
      slot.source = null;
      this.logger.error(
        { err, slot: slot.physicalIndex, streamer: streamer.id },
        'MultiView-Slot Start fehlgeschlagen',
      );
      slot.status = 'reconnecting';
      this.updateLogicalStatus(slot.physicalIndex, 'reconnecting', null);
      this.scheduleSecondaryReconnect(slot, generation);
    }
  }

  private scheduleSecondaryReconnect(slot: SecondaryManagedSlot, generation: number): void {
    if (slot.stopping || slot.generation !== generation || slot.reconnectTimer) return;
    slot.reconnectAttempts += 1;
    const delayMs = reconnectDelay(slot.reconnectAttempts, this.getSettings());
    slot.reconnectTimer = setTimeout(() => {
      slot.reconnectTimer = undefined;
      if (slot.stopping || slot.generation !== generation) return;
      void this.launchSecondary(slot, generation);
    }, delayMs);
    slot.reconnectTimer.unref?.();
  }

  private async stopSecondarySlot(physicalIndex: number): Promise<void> {
    const slot = this.secondary.get(physicalIndex);
    if (!slot) return;
    slot.stopping = true;
    slot.generation += 1;
    if (slot.reconnectTimer) {
      clearTimeout(slot.reconnectTimer);
      slot.reconnectTimer = undefined;
    }
    const source = slot.source;
    slot.source = null;
    slot.streamer = null;
    slot.resolving = false;
    slot.reconnectAttempts = 0;
    slot.status = 'empty';
    if (source) {
      try {
        await source.stop();
      } catch (err) {
        this.logger.debug({ err, slot: physicalIndex }, 'Fehler beim Stoppen des MultiView-Slots');
      }
    }
    this.compositor.resetMultiViewSlot(physicalIndex);
  }

  private updateLogicalStatus(
    physicalIndex: number,
    status: MultiViewSlotState['status'],
    bitrateKbps: number | null,
  ): void {
    const logical = this.findLogicalForPhysical(physicalIndex);
    if (logical < 0) return;
    const maxSlots = this.controller.getState().maxSlots;
    if (logical >= maxSlots) return;
    this.controller.updateSlotStatus(logical, status, bitrateKbps);
    this.emitChange();
  }

  private refreshSlotTelemetry(): void {
    const maxSlots = this.controller.getState().maxSlots;
    const primaryId = this.getPrimaryStreamerId?.();
    for (let logical = 0; logical < maxSlots; logical += 1) {
      const phys = this.logicalToPhysical[logical]!;
      if (phys === 0) {
        if (!primaryId && this.controller.getState().slots[logical]?.streamerId === null) {
          continue;
        }
        continue;
      }
      const sec = this.secondary.get(phys);
      if (!sec || !sec.streamer) continue;
      const bitrate = sec.source?.bitrateKbps ?? null;
      this.controller.updateSlotStatus(logical, sec.status, bitrate);
    }
  }

  private emitChange(): void {
    this.onChange?.(this.controller.getState());
  }
}
