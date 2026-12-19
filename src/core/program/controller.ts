import type { Logger } from 'pino';
import { toErrorMessage } from '../../utils/errors.js';
import type { StatusSnapshot } from '../events.js';
import type { ProgramEngine } from './engine.js';
import type { ProgramFillerConfig, ProgramSlot } from './schema.js';
import type { ProgramPlanStore } from './store.js';

export type ProgramControllerMode =
  | 'disabled'
  | 'manual_hold'
  | 'slot'
  | 'fallback'
  | 'filler'
  | 'idle';

export interface ProgramControllerState {
  enabled: boolean;
  mode: ProgramControllerMode;
  current_slot_id: string | null;
  current_target: string | null;
  waiting_for_filler: boolean;
  last_tick_at: string | null;
  last_action_at: string | null;
  last_action: string | null;
  last_error: string | null;
}

export interface ProgramControllerControl {
  getStatus: () => StatusSnapshot;
  isHold: () => boolean;
  startStreamer: (id: string) => Promise<unknown>;
  playPlaylist: (id: string) => Promise<unknown>;
  playQueue: () => Promise<unknown>;
  playFile: (file: string) => Promise<unknown>;
  showScreen: (type: 'pause' | 'startup') => Promise<unknown>;
  activateScene?: (sceneId: string) => Promise<unknown>;
}

export interface ProgramControllerOptions {
  store: ProgramPlanStore;
  engine: ProgramEngine;
  control: ProgramControllerControl;
  logger: Logger;
  intervalMs?: number;
  now?: () => Date;
  timeZone?: string;
}

function stripFilePrefix(target: string): string {
  return target.startsWith('file:') ? target.slice('file:'.length) : target;
}

function isTargetActive(
  status: StatusSnapshot,
  slot: ProgramSlot,
  target: string,
  usedFallback: boolean,
): boolean {
  if (usedFallback) {
    if (target.startsWith('file:')) {
      return status.media?.file === stripFilePrefix(target);
    }
    if (target.startsWith('screen:')) {
      const screenType = target.endsWith('startup') ? 'startup' : 'pause';
      return status.state === 'paused' && status.manual_screen === screenType;
    }
    return (
      status.active_streamer_id === target &&
      (status.state === 'live' || status.state === 'starting' || status.state === 'reconnecting')
    );
  }

  switch (slot.source_type) {
    case 'streamer':
      return (
        status.active_streamer_id === target &&
        (status.state === 'live' || status.state === 'starting' || status.state === 'reconnecting')
      );
    case 'playlist':
      return status.active_playlist?.id === target && status.state !== 'idle';
    case 'queue':
      return status.active_playlist?.id === '__regie__' && status.state !== 'idle';
    case 'file':
      return status.media?.file === stripFilePrefix(target);
    case 'screen':
      return status.state === 'paused';
    case 'streamer_group':
      return status.active_streamer_id === target && status.state !== 'idle';
  }
}

/**
 * Automates playback according to the TV program plan with a strict priority chain:
 *   1. Manual HOLD / manual screen (never overridden)
 *   2. Active program slot
 *   3. Per-slot fallback chain
 *   4. Filler videos / fallback screen (with wait_seconds_before_filler)
 *   5. Existing idle Auto-Live logic
 *
 * When a higher-priority target (e.g. the primary streamer) comes back online
 * during a fallback or filler, the controller automatically returns to it.
 */
export class ProgramController {
  private readonly intervalMs: number;
  private readonly now: () => Date;
  private readonly timeZone: string;
  private timer: NodeJS.Timeout | null = null;
  private inFlight = false;
  private offlineSince: number | null = null;
  private activeFillerVideo: string | null = null;
  private state: ProgramControllerState;

  constructor(private readonly options: ProgramControllerOptions) {
    this.intervalMs = options.intervalMs ?? 15_000;
    this.now = options.now ?? (() => new Date());
    this.timeZone = options.timeZone ?? 'Europe/Berlin';
    this.state = {
      enabled: options.store.getPlan().auto_enabled,
      mode: options.store.getPlan().auto_enabled ? 'idle' : 'disabled',
      current_slot_id: null,
      current_target: null,
      waiting_for_filler: false,
      last_tick_at: null,
      last_action_at: null,
      last_action: null,
      last_error: null,
    };
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.tick();
    }, this.intervalMs);
    this.timer.unref?.();
    void this.tick();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  getState(): ProgramControllerState {
    return { ...this.state };
  }

  async tick(at: Date = this.now()): Promise<ProgramControllerState> {
    if (this.inFlight) return this.getState();
    this.inFlight = true;
    this.state.last_tick_at = at.toISOString();

    try {
      const plan = this.options.store.getPlan();
      this.state.enabled = plan.auto_enabled;

      // Priority 0: Opt-in automation switch
      if (!plan.auto_enabled) {
        this.offlineSince = null;
        this.activeFillerVideo = null;
        this.state.waiting_for_filler = false;
        this.state.mode = 'disabled';
        this.state.current_slot_id = null;
        this.state.current_target = null;
        return this.getState();
      }

      const status = this.options.control.getStatus();

      // Priority 1: Manual HOLD / manual screen wins over automation
      if (status.manual_screen !== null || this.options.control.isHold()) {
        this.state.mode = 'manual_hold';
        this.state.waiting_for_filler = false;
        return this.getState();
      }

      const res = this.options.engine.evaluate(at, this.timeZone, { advanceFiller: false });

      // Priority 2 & 3: Active slot + fallback chain
      if (res.activeSlot) {
        if (this.state.current_slot_id !== res.activeSlot.id) {
          this.offlineSince = null;
          this.activeFillerVideo = null;
          this.state.current_slot_id = res.activeSlot.id;
        }

        if (res.selectedTarget) {
          this.offlineSince = null;
          this.activeFillerVideo = null;
          this.state.waiting_for_filler = false;
          const nextMode: ProgramControllerMode = res.usedFallback ? 'fallback' : 'slot';
          this.state.mode = nextMode;
          this.state.current_target = res.selectedTarget;

          if (!isTargetActive(status, res.activeSlot, res.selectedTarget, res.usedFallback)) {
            await this.launchTarget(res.activeSlot, res.selectedTarget, res.usedFallback);
            this.recordAction(
              `${nextMode}:${res.selectedTarget}`,
              at,
            );
          }
          this.state.last_error = null;
          return this.getState();
        }

        // Slot active, primary & fallbacks offline -> Priority 4: Filler after wait period
        if (res.activeSlot.filler_enabled && plan.filler.enabled) {
          await this.handleFiller(at, plan.filler, status);
          return this.getState();
        }

        this.state.waiting_for_filler = false;
        this.state.mode = 'idle';
        this.state.current_target = null;
        return this.getState();
      }

      // Gap (no active slot)
      if (this.state.current_slot_id !== null) {
        this.state.current_slot_id = null;
        this.offlineSince = null;
        this.activeFillerVideo = null;
      }

      if (plan.filler.enabled) {
        await this.handleFiller(at, plan.filler, status, true);
        return this.getState();
      }

      // Priority 5: Leave control to existing Auto-Live in idle
      this.offlineSince = null;
      this.activeFillerVideo = null;
      this.state.waiting_for_filler = false;
      this.state.mode = 'idle';
      this.state.current_target = null;
      this.state.last_error = null;
      return this.getState();
    } catch (error) {
      const msg = toErrorMessage(error);
      this.state.last_error = msg;
      this.options.logger.warn({ err: msg }, 'TV-Programm-Planer Tick fehlgeschlagen');
      return this.getState();
    } finally {
      this.inFlight = false;
    }
  }

  private async handleFiller(
    at: Date,
    filler: ProgramFillerConfig,
    status: StatusSnapshot,
    skipWait = false,
  ): Promise<void> {
    if (!skipWait) {
      if (this.offlineSince === null) {
        this.offlineSince = at.getTime();
      }
      const waitMs = Math.max(0, filler.wait_seconds_before_filler) * 1000;
      if (at.getTime() - this.offlineSince < waitMs) {
        this.state.waiting_for_filler = true;
        return;
      }
    }
    this.state.waiting_for_filler = false;
    this.state.mode = 'filler';

    if (filler.videos.length > 0) {
      // Keep playing the current filler clip until it finishes (no skip/spam).
      if (
        this.activeFillerVideo &&
        status.media?.file === stripFilePrefix(this.activeFillerVideo)
      ) {
        this.state.current_target = this.activeFillerVideo;
        return;
      }
      const next = this.options.engine.evaluate(at, this.timeZone, {
        advanceFiller: true,
      }).fillerVideo;
      if (next) {
        await this.options.control.playFile(next);
        this.activeFillerVideo = next;
        this.state.current_target = next;
        this.recordAction(`filler:${next}`, at);
        this.state.last_error = null;
        return;
      }
    }

    if (filler.screen !== 'none') {
      const target = `screen:${filler.screen}`;
      this.state.current_target = target;
      if (status.state !== 'paused') {
        await this.options.control.showScreen(filler.screen);
        this.recordAction(`filler:${target}`, at);
      }
      this.state.last_error = null;
    }
  }

  private async launchTarget(
    slot: ProgramSlot,
    target: string,
    usedFallback: boolean,
  ): Promise<void> {
    if (usedFallback) {
      if (target.startsWith('file:')) {
        await this.options.control.playFile(target);
      } else if (target.startsWith('screen:')) {
        await this.options.control.showScreen(target.endsWith('startup') ? 'startup' : 'pause');
      } else {
        await this.options.control.startStreamer(target);
      }
      return;
    }

    switch (slot.source_type) {
      case 'streamer':
      case 'streamer_group':
        await this.options.control.startStreamer(target);
        break;
      case 'playlist':
        await this.options.control.playPlaylist(target);
        break;
      case 'queue':
        await this.options.control.playQueue();
        break;
      case 'file':
        await this.options.control.playFile(target);
        break;
      case 'screen':
        await this.options.control.showScreen(target === 'startup' ? 'startup' : 'pause');
        break;
    }
    if (slot.scene_id && this.options.control.activateScene) {
      await this.options.control.activateScene(slot.scene_id).catch(() => {});
    }
  }

  private recordAction(action: string, at: Date): void {
    this.state.last_action = action;
    this.state.last_action_at = at.toISOString();
    this.options.logger.info({ action, slotId: this.state.current_slot_id }, 'TV-Programm-Planer Aktion');
  }
}
