import type { Logger } from 'pino';
import type { Settings } from '../config/schema.js';
import type { PauseScreen, PauseSituation } from '../overlays/pause-screen.js';
import type { AsyncLock } from '../../utils/process.js';
import { pauseLimitDelayMs } from './pause-limit.js';
import { incMetric } from '../metrics.js';

export interface PauseControllerHooks {
  isShuttingDown(): boolean;
  isPaused(): boolean;
  nextOffset(): number;
  markProducerStarted(offset: number): void;
  emitStatus(): void;
  emitAll(): void;
  canScheduleOfflinePause(): boolean;
  canStartOfflinePause(): boolean;
  startOfflinePause(): Promise<void>;
  onPauseLimit(minutes: number): Promise<void>;
  onAutoLiveDisconnectGraceExpired?: () => Promise<void>;
}

export interface PauseControllerDeps {
  pauseScreen: PauseScreen;
  startupScreen: PauseScreen;
  settings: Settings;
  logger: Logger;
  lock: AsyncLock;
  hooks: PauseControllerHooks;
}

/** Owns pause/startup screen processes, manual screen state and pause timers. */
export class PauseController {
  private readonly pauseScreen: PauseScreen;
  private readonly startupScreen: PauseScreen;
  private settings: Settings;
  private readonly logger: Logger;
  private readonly lock: AsyncLock;
  private readonly hooks: PauseControllerHooks;

  private pauseRestartTimer?: NodeJS.Timeout;
  private pauseLimitTimer?: NodeJS.Timeout;
  private startupTimer?: NodeJS.Timeout;
  private offlinePauseTimer?: NodeJS.Timeout;
  private autoLiveGraceTimer?: NodeJS.Timeout;
  private autoLiveGraceDeadlineMs: number | null = null;
  private autoLiveOfflineConfirmationsCount = 0;
  private pauseReasonState: 'user' | 'offline' | null = null;
  private manualScreenState: 'startup' | 'pause' | null = null;
  private pauseSituationState: PauseSituation | null = null;
  private disconnectProtectionActiveState = false;
  private disconnectProtectionEventsCount = 0;
  private disconnectProtectionStartedAt: Date | null = null;

  constructor(deps: PauseControllerDeps) {
    this.pauseScreen = deps.pauseScreen;
    this.startupScreen = deps.startupScreen;
    this.settings = deps.settings;
    this.logger = deps.logger;
    this.lock = deps.lock;
    this.hooks = deps.hooks;
  }

  updateSettings(settings: Settings): void {
    this.settings = settings;
    this.pauseScreen.updateSettings(settings);
    this.startupScreen.updateSettings(settings);
  }

  get manualScreen(): 'startup' | 'pause' | null {
    return this.manualScreenState;
  }

  set manualScreen(value: 'startup' | 'pause' | null) {
    this.manualScreenState = value;
  }

  get pauseReason(): 'user' | 'offline' | null {
    return this.pauseReasonState;
  }

  set pauseReason(value: 'user' | 'offline' | null) {
    this.pauseReasonState = value;
  }

  get pauseRunning(): boolean {
    return this.pauseScreen.running;
  }

  get startupRunning(): boolean {
    return this.startupScreen.running;
  }

  screen(type: 'startup' | 'pause'): PauseScreen {
    return type === 'startup' ? this.startupScreen : this.pauseScreen;
  }

  markDisconnectProtection(active: boolean): void {
    if (active) {
      if (!this.disconnectProtectionActiveState) {
        this.disconnectProtectionActiveState = true;
        this.disconnectProtectionEventsCount += 1;
        this.disconnectProtectionStartedAt = new Date();
        incMetric('disconnect_protection_events_total');
        this.logger.warn('Disconnect Protection aktiviert');
      }
    } else {
      if (this.disconnectProtectionActiveState) {
        this.disconnectProtectionActiveState = false;
        this.disconnectProtectionStartedAt = null;
        this.logger.info('Disconnect Protection deaktiviert');
      }
    }
  }

  get disconnectProtection(): { active: boolean; events: number; started_at: string | null } {
    return {
      active: this.disconnectProtectionActiveState,
      events: this.disconnectProtectionEventsCount,
      started_at: this.disconnectProtectionStartedAt
        ? this.disconnectProtectionStartedAt.toISOString()
        : null,
    };
  }

  get pauseSituation(): PauseSituation | null {
    return this.pauseSituationState;
  }

  set pauseSituation(value: PauseSituation | null) {
    this.pauseSituationState = value;
  }

  get isDisconnectProtectionActive(): boolean {
    return this.disconnectProtectionActiveState;
  }

  async startPause(
    offset: number,
    backgroundOverride?: string,
    situation: PauseSituation = 'default',
  ): Promise<void> {
    this.pauseSituationState = situation;
    await this.pauseScreen.start(undefined, undefined, offset, backgroundOverride, situation);
  }

  async refreshRunningPause(offset: number): Promise<void> {
    if (!this.pauseScreen.running) return;
    const situation = this.pauseSituationState ?? this.pauseScreen.situation ?? 'default';
    await this.pauseScreen.stop();
    await this.pauseScreen.start(undefined, undefined, offset, undefined, situation);
  }

  async startStartup(offset: number): Promise<void> {
    await this.startupScreen.start(undefined, undefined, offset);
  }

  async stopPause(): Promise<void> {
    await this.pauseScreen.stop();
  }

  async stopStartup(): Promise<void> {
    await this.startupScreen.stop();
  }

  async stopScreens(): Promise<void> {
    if (this.pauseScreen.running) await this.pauseScreen.stop();
    if (this.startupScreen.running) await this.startupScreen.stop();
  }

  clearState(): void {
    this.pauseReasonState = null;
    this.manualScreenState = null;
    this.pauseSituationState = null;
    this.disconnectProtectionActiveState = false;
    this.disconnectProtectionStartedAt = null;
    this.clearAutoLiveGrace();
  }

  get autoLiveDisconnectRemainingSeconds(): number | null {
    if (this.autoLiveGraceDeadlineMs === null) return null;
    return Math.max(0, Math.ceil((this.autoLiveGraceDeadlineMs - Date.now()) / 1000));
  }

  get autoLiveOfflineConfirmations(): number {
    return this.autoLiveOfflineConfirmationsCount;
  }

  recordAutoLiveOfflineConfirmation(): number {
    this.autoLiveOfflineConfirmationsCount += 1;
    return this.autoLiveOfflineConfirmationsCount;
  }

  /**
   * Starts the AutoLive disconnect grace countdown if not already running.
   * Returns `true` when `seconds <= 0` so callers can terminate immediately.
   */
  startAutoLiveDisconnectGrace(seconds: number): boolean {
    const clamped = Math.max(0, Math.round(seconds));
    if (clamped <= 0) {
      this.clearAutoLiveGrace();
      return true;
    }
    if (this.autoLiveGraceTimer || this.autoLiveGraceDeadlineMs !== null) {
      return false;
    }
    const delayMs = clamped * 1000;
    this.autoLiveGraceDeadlineMs = Date.now() + delayMs;
    this.autoLiveGraceTimer = setTimeout(() => {
      this.autoLiveGraceTimer = undefined;
      this.autoLiveGraceDeadlineMs = null;
      void this.lock.run(async () => {
        if (this.hooks.isShuttingDown()) return;
        this.logger.info({ graceSeconds: clamped }, 'AutoLive-Abbruchkulanz abgelaufen – beende Session');
        await this.hooks.onAutoLiveDisconnectGraceExpired?.();
      });
    }, delayMs);
    this.autoLiveGraceTimer.unref?.();
    return false;
  }

  clearAutoLiveGrace(): void {
    if (this.autoLiveGraceTimer) clearTimeout(this.autoLiveGraceTimer);
    this.autoLiveGraceTimer = undefined;
    this.autoLiveGraceDeadlineMs = null;
    this.autoLiveOfflineConfirmationsCount = 0;
  }

  scheduleStartupFinish(delaySeconds: number, onFinish: () => void): void {
    this.clearStartupTimer();
    this.startupTimer = setTimeout(() => {
      this.startupTimer = undefined;
      onFinish();
    }, delaySeconds * 1000);
    this.startupTimer.unref?.();
  }

  clearStartupTimer(): void {
    if (this.startupTimer) clearTimeout(this.startupTimer);
    this.startupTimer = undefined;
  }

  scheduleOfflinePause(): void {
    if (this.offlinePauseTimer || !this.settings.pause.enabled || !this.hooks.canScheduleOfflinePause()) {
      return;
    }
    const delayMs = Math.max(0, this.settings.pause.grace_seconds) * 1000;
    this.offlinePauseTimer = setTimeout(() => {
      this.offlinePauseTimer = undefined;
      void this.lock.run(async () => {
        if (this.hooks.isShuttingDown() || !this.hooks.canStartOfflinePause()) return;
        await this.hooks.startOfflinePause();
        this.hooks.emitAll();
      });
    }, delayMs);
  }

  clearOfflinePauseTimer(): void {
    if (this.offlinePauseTimer) clearTimeout(this.offlinePauseTimer);
    this.offlinePauseTimer = undefined;
  }

  schedulePauseLimit(): void {
    this.clearPauseLimit();
    if (this.autoLiveGraceDeadlineMs !== null) return;
    const minutes =
      this.disconnectProtectionActiveState && this.settings.pause.disconnect_max_minutes > 0
        ? this.settings.pause.disconnect_max_minutes
        : this.settings.pause.max_minutes;
    const delayMs = pauseLimitDelayMs(minutes);
    if (delayMs === null) return;
    this.pauseLimitTimer = setTimeout(() => {
      this.pauseLimitTimer = undefined;
      void this.lock.run(async () => {
        if (this.hooks.isShuttingDown() || !this.hooks.isPaused()) return;
        this.logger.warn({ minutes }, 'Maximale Pausendauer erreicht – Stream wird gestoppt');
        await this.hooks.onPauseLimit(minutes);
      });
    }, delayMs);
    this.pauseLimitTimer.unref?.();
  }

  rearmPauseLimitIfPaused(): void {
    if (this.hooks.isPaused() && this.pauseReasonState === 'offline') {
      this.schedulePauseLimit();
    }
  }

  clearPauseLimit(): void {
    if (this.pauseLimitTimer) clearTimeout(this.pauseLimitTimer);
    this.pauseLimitTimer = undefined;
  }

  handlePauseScreenExit(): void {
    if (this.hooks.isShuttingDown() || !this.hooks.isPaused()) return;
    this.schedulePauseRestart();
  }

  schedulePauseRestart(): void {
    if (this.pauseRestartTimer || this.hooks.isShuttingDown()) return;
    this.pauseRestartTimer = setTimeout(() => {
      this.pauseRestartTimer = undefined;
      void this.lock.run(async () => {
        if (this.hooks.isShuttingDown() || !this.hooks.isPaused() || this.pauseScreen.running) return;
        const timestampOffset = this.hooks.nextOffset();
        const situation = this.pauseSituationState ?? 'default';
        await this.pauseScreen.start(undefined, undefined, timestampOffset, undefined, situation);
        this.hooks.markProducerStarted(timestampOffset);
        this.hooks.emitStatus();
      });
    }, 2000);
    this.pauseRestartTimer.unref?.();
  }

  clearTimers(): void {
    this.clearStartupTimer();
    this.clearOfflinePauseTimer();
    this.clearPauseLimit();
    this.clearAutoLiveGrace();
    if (this.pauseRestartTimer) clearTimeout(this.pauseRestartTimer);
    this.pauseRestartTimer = undefined;
  }
}
