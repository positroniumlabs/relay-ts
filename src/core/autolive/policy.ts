import { sortStreamersByPriority } from '../streamer-order.js';
import type {
  AutoLiveDecision,
  AutoLiveMode,
  AutoLivePolicyInput,
  AutoLiveStreamerInput,
} from './types.js';

/**
 * Pure, side-effect-free decision function for RELAY's AUTOLIVE state machine.
 *
 * Modes:
 * - `off`:    No automatic start, switch, stop, or metadata sync.
 * - `assist`: Never starts from idle and never stops into idle. When a stream is
 *             already active, switches to/between preferred streamers by priority
 *             and keeps YouTube metadata in sync.
 * - `semi`:   Starts a preferred streamer automatically when idle, switches by
 *             priority (including taking over non-preferred streams), and keeps
 *             YouTube metadata in sync. Never auto-stops into idle when all
 *             preferred streamers go offline (restores a takeover return target
 *             if one was captured, otherwise stays in offline pause/reconnect).
 * - `full`:   Starts immediately when enabled or when idle and a preferred
 *             streamer is online, switches by priority, keeps YouTube metadata
 *             in sync, and cleanly stops the stream into idle (+ completes YT
 *             broadcast) once no preferred streamers remain running.
 */
export function decideAutoLiveAction(input: AutoLivePolicyInput): AutoLiveDecision {
  if (input.mode === 'off' || !input.onlineEnabled) {
    return { action: 'noop', reason: 'disabled' };
  }

  if (input.relayState === 'stopping') {
    return { action: 'noop', reason: 'stopping' };
  }

  // Time window enforcement applies to semi/full (assist never auto-starts or auto-stops).
  if (input.mode !== 'assist' && !input.withinWindow) {
    if (
      input.mode === 'full' &&
      input.autoStopOnWindowEnd &&
      (input.sessionOrigin === 'autolive_full' || input.activeStreamer?.preferred) &&
      input.relayState !== 'idle'
    ) {
      return { action: 'stop', reason: 'window_ended' };
    }
    return { action: 'noop', reason: 'outside_window' };
  }

  // Never override an explicit operator pause screen.
  if (input.relayState === 'paused' && input.pauseReason === 'user') {
    return { action: 'noop', reason: 'user_paused' };
  }

  const { bestCandidate, soonestReadyMs } = selectReadyCandidate(input);

  const isIdle =
    (input.relayState === 'idle' || input.relayState === 'error') &&
    input.activeStreamer === null &&
    input.activeMediaFile === null &&
    (input.manualScreen === null || input.idleAllowWhileScreen);

  const isStandbyScreenOnly =
    input.activeStreamer === null &&
    input.activeMediaFile === null &&
    input.manualScreen !== null &&
    !input.idleAllowWhileScreen;

  if (isIdle) {
    if (input.mode === 'assist') {
      return { action: 'noop', reason: 'assist_no_idle_start' };
    }
    if (bestCandidate) {
      return {
        action: 'start',
        streamerId: bestCandidate.id,
        reason: `${input.mode}_idle_start`,
      };
    }
    return {
      action: 'noop',
      reason: soonestReadyMs !== null ? 'start_delay_pending' : 'no_preferred_online',
      soonestReadyMs,
    };
  }

  // A manual screen without an active stream/media does not count as an active stream
  // unless `idleAllowWhileScreen` is enabled (which is handled above as `isIdle`).
  if (isStandbyScreenOnly) {
    return { action: 'noop', reason: 'manual_screen_active' };
  }

  // Non-preferred streamer or local media/playlist is running: preferred streamer takes over.
  if (!input.activeStreamer || !input.activeStreamer.preferred) {
    if (bestCandidate) {
      return {
        action: 'switch',
        streamerId: bestCandidate.id,
        preserveReturn: input.mode === 'semi',
        reason: 'preferred_takeover',
      };
    }
    return {
      action: 'noop',
      reason: soonestReadyMs !== null ? 'start_delay_pending' : 'non_preferred_running',
      soonestReadyMs,
    };
  }

  // A preferred streamer is currently active.
  const active = input.activeStreamer;
  const activeEntry = input.streamers.find((s) => s.id === active.id) ?? null;
  const activeDisconnectedOrPaused =
    input.relayState === 'reconnecting' ||
    input.relayState === 'paused' ||
    input.relayState === 'error';

  // If the active preferred streamer is disconnected/paused and confirmed offline on monitor,
  // switch immediately to another online preferred streamer (regardless of priority).
  if (activeDisconnectedOrPaused && activeEntry?.online === false) {
    if (bestCandidate) {
      return {
        action: 'switch',
        streamerId: bestCandidate.id,
        preserveReturn: input.hasReturnTarget,
        reason: 'active_preferred_offline_switch',
      };
    }
    if (input.mode === 'semi' && input.hasReturnTarget) {
      return { action: 'return_to_origin', reason: 'active_preferred_offline_return' };
    }
    if (input.mode === 'full') {
      return { action: 'stop', reason: 'no_preferred_running' };
    }
  }

  // Priority preemption: strictly smaller priority number wins while active streamer is live.
  if (
    input.preemptHigherPriority &&
    bestCandidate &&
    bestCandidate.priority < active.priority
  ) {
    return {
      action: 'switch',
      streamerId: bestCandidate.id,
      preserveReturn: input.hasReturnTarget,
      reason: 'higher_priority_preempt',
    };
  }

  // Keep YouTube metadata synchronized when switching into assist/semi/full on an active stream.
  if (
    (input.relayState === 'live' || input.relayState === 'starting') &&
    input.lastSyncedStreamerId !== active.id
  ) {
    return {
      action: 'sync_metadata',
      streamerId: active.id,
      reason: `${input.mode}_metadata_sync`,
    };
  }

  return {
    action: 'noop',
    reason: 'active_preferred_ok',
    soonestReadyMs,
  };
}

/**
 * Picks the next decision when an AutoLive-managed source permanently ends
 * (after `autolive_disconnect_grace_seconds` expires or 2x offline confirmation).
 */
export function decideAutoLiveOnSessionEnded(input: {
  mode: AutoLiveMode;
  onlineEnabled: boolean;
  withinWindow: boolean;
  autoStartDelayMs: number;
  now: number;
  endedStreamerId: string | null;
  hasReturnTarget: boolean;
  streamers: AutoLiveStreamerInput[];
}): AutoLiveDecision {
  if (input.mode === 'off' || !input.onlineEnabled) {
    return { action: 'noop', reason: 'disabled' };
  }

  if (input.mode === 'semi' && input.hasReturnTarget) {
    return { action: 'return_to_origin', reason: 'takeover_return' };
  }

  if (input.mode !== 'assist' && !input.withinWindow) {
    if (input.mode === 'full') {
      return { action: 'stop', reason: 'window_ended' };
    }
    return { action: 'noop', reason: 'outside_window' };
  }

  const excludeIds = input.endedStreamerId ? new Set([input.endedStreamerId]) : undefined;
  const { bestCandidate } = selectReadyCandidate({
    streamers: input.streamers,
    activeStreamerId: null,
    autoStartDelayMs: input.autoStartDelayMs,
    now: input.now,
    excludeIds,
  });

  if (bestCandidate) {
    return {
      action: 'switch',
      streamerId: bestCandidate.id,
      preserveReturn: input.mode === 'semi' && input.hasReturnTarget,
      reason: 'session_ended_next_preferred',
    };
  }

  if (input.mode === 'full') {
    return { action: 'stop', reason: 'no_preferred_running' };
  }

  // `assist` and `semi` do not auto-stop into idle when no other preferred streamer is live.
  return { action: 'noop', reason: `${input.mode}_keep_active` };
}

function selectReadyCandidate(params: {
  streamers: AutoLiveStreamerInput[];
  activeStreamer?: { id: string } | null;
  activeStreamerId?: string | null;
  autoStartDelayMs: number;
  now: number;
  excludeIds?: ReadonlySet<string>;
}): { bestCandidate: AutoLiveStreamerInput | null; soonestReadyMs: number | null } {
  const activeId =
    params.activeStreamer !== undefined ? (params.activeStreamer?.id ?? null) : (params.activeStreamerId ?? null);
  const eligible = sortStreamersByPriority(
    params.streamers.filter(
      (s) =>
        s.enabled &&
        s.preferred &&
        s.hasKey &&
        !s.suppressed &&
        s.online === true &&
        s.id !== activeId &&
        !params.excludeIds?.has(s.id),
    ),
  );

  let soonestReadyMs: number | null = null;
  for (const candidate of eligible) {
    if (params.autoStartDelayMs > 0 && candidate.onlineSinceMs !== null) {
      const remaining = params.autoStartDelayMs - (params.now - candidate.onlineSinceMs);
      if (remaining > 0) {
        soonestReadyMs =
          soonestReadyMs === null ? remaining : Math.min(soonestReadyMs, remaining);
        continue;
      }
    }
    return { bestCandidate: candidate, soonestReadyMs };
  }
  return { bestCandidate: null, soonestReadyMs };
}
