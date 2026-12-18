import { describe, expect, it } from 'vitest';
import { decideAutoLiveAction, decideAutoLiveOnSessionEnded } from '../src/core/autolive/policy.js';
import type { AutoLivePolicyInput, AutoLiveStreamerInput } from '../src/core/autolive/types.js';

function mkStreamer(
  overrides: Partial<AutoLiveStreamerInput> & Pick<AutoLiveStreamerInput, 'id'>,
): AutoLiveStreamerInput {
  return {
    name: overrides.id,
    enabled: true,
    preferred: true,
    priority: 1,
    hasKey: true,
    online: false,
    onlineSinceMs: null,
    suppressed: false,
    ...overrides,
  };
}

function mkInput(overrides: Partial<AutoLivePolicyInput> = {}): AutoLivePolicyInput {
  return {
    mode: 'off',
    onlineEnabled: true,
    withinWindow: true,
    autoStopOnWindowEnd: false,
    preemptHigherPriority: true,
    idleAllowWhileScreen: false,
    autoStartDelayMs: 0,
    now: 1_000_000,
    relayState: 'idle',
    activeStreamer: null,
    activeMediaFile: null,
    manualScreen: null,
    pauseReason: null,
    sessionOrigin: null,
    hasReturnTarget: false,
    lastSyncedStreamerId: null,
    streamers: [],
    ...overrides,
  };
}

describe('decideAutoLiveAction (pure AUTOLIVE policy)', () => {
  const prio1 = mkStreamer({ id: 'p1', priority: 1, online: true });
  const prio2 = mkStreamer({ id: 'p2', priority: 2, online: true });
  const regular = mkStreamer({ id: 'reg', preferred: false, priority: 1, online: true });

  describe('Mode 0: off', () => {
    it('always returns noop regardless of online preferred streamers', () => {
      expect(decideAutoLiveAction(mkInput({ mode: 'off', streamers: [prio1] }))).toEqual({
        action: 'noop',
        reason: 'disabled',
      });
    });
  });

  describe('Mode 1: assist', () => {
    it('NEVER starts from idle even when preferred streamers are online', () => {
      const decision = decideAutoLiveAction(
        mkInput({
          mode: 'assist',
          relayState: 'idle',
          streamers: [prio1, prio2],
        }),
      );
      expect(decision).toEqual({ action: 'noop', reason: 'assist_no_idle_start' });
    });

    it('takes over a running non-preferred stream with the highest-priority online preferred streamer', () => {
      const decision = decideAutoLiveAction(
        mkInput({
          mode: 'assist',
          relayState: 'live',
          activeStreamer: { id: 'reg', preferred: false, priority: 1 },
          streamers: [prio2, prio1, regular],
        }),
      );
      expect(decision).toEqual({
        action: 'switch',
        streamerId: 'p1',
        preserveReturn: false,
        reason: 'preferred_takeover',
      });
    });

    it('preempts a lower-priority preferred streamer when a higher-priority one comes online', () => {
      const decision = decideAutoLiveAction(
        mkInput({
          mode: 'assist',
          relayState: 'live',
          activeStreamer: { id: 'p2', preferred: true, priority: 2 },
          lastSyncedStreamerId: 'p2',
          streamers: [prio2, prio1],
        }),
      );
      expect(decision).toEqual({
        action: 'switch',
        streamerId: 'p1',
        preserveReturn: false,
        reason: 'higher_priority_preempt',
      });
    });

    it('requests sync_metadata when assist is enabled while a preferred stream is already live', () => {
      const decision = decideAutoLiveAction(
        mkInput({
          mode: 'assist',
          relayState: 'live',
          activeStreamer: { id: 'p1', preferred: true, priority: 1 },
          lastSyncedStreamerId: null,
          streamers: [prio1],
        }),
      );
      expect(decision).toEqual({
        action: 'sync_metadata',
        streamerId: 'p1',
        reason: 'assist_metadata_sync',
      });
    });

    it('switches to another preferred streamer if active preferred is paused/offline, and NEVER stops to idle', () => {
      const offlineP1 = mkStreamer({ id: 'p1', priority: 1, online: false });
      expect(
        decideAutoLiveAction(
          mkInput({
            mode: 'assist',
            relayState: 'paused',
            pauseReason: 'offline',
            activeStreamer: { id: 'p1', preferred: true, priority: 1 },
            streamers: [offlineP1, prio2],
          }),
        ),
      ).toEqual({
        action: 'switch',
        streamerId: 'p2',
        preserveReturn: false,
        reason: 'active_preferred_offline_switch',
      });

      expect(
        decideAutoLiveAction(
          mkInput({
            mode: 'assist',
            relayState: 'paused',
            pauseReason: 'offline',
            activeStreamer: { id: 'p1', preferred: true, priority: 1 },
            lastSyncedStreamerId: 'p1',
            streamers: [offlineP1],
          }),
        ),
      ).toEqual({
        action: 'noop',
        reason: 'active_preferred_ok',
        soonestReadyMs: null,
      });
    });
  });

  describe('Mode 2: semi (Halbautomatisch)', () => {
    it('starts highest-priority online preferred streamer from idle', () => {
      const decision = decideAutoLiveAction(
        mkInput({
          mode: 'semi',
          relayState: 'idle',
          streamers: [prio2, prio1],
        }),
      );
      expect(decision).toEqual({
        action: 'start',
        streamerId: 'p1',
        reason: 'semi_idle_start',
      });
    });

    it('takes over a running non-preferred stream preserving return target', () => {
      const decision = decideAutoLiveAction(
        mkInput({
          mode: 'semi',
          relayState: 'live',
          activeStreamer: { id: 'reg', preferred: false, priority: 1 },
          streamers: [prio1, regular],
        }),
      );
      expect(decision).toEqual({
        action: 'switch',
        streamerId: 'p1',
        preserveReturn: true,
        reason: 'preferred_takeover',
      });
    });

    it('does NOT auto-stop into idle when active preferred goes offline and no others are online', () => {
      const offlineP1 = mkStreamer({ id: 'p1', priority: 1, online: false });
      const decision = decideAutoLiveAction(
        mkInput({
          mode: 'semi',
          relayState: 'paused',
          pauseReason: 'offline',
          activeStreamer: { id: 'p1', preferred: true, priority: 1 },
          lastSyncedStreamerId: 'p1',
          streamers: [offlineP1],
        }),
      );
      expect(decision).toEqual({
        action: 'noop',
        reason: 'active_preferred_ok',
        soonestReadyMs: null,
      });
    });

    it('returns to origin on session end when takeover returnTarget exists', () => {
      const decision = decideAutoLiveOnSessionEnded({
        mode: 'semi',
        onlineEnabled: true,
        withinWindow: true,
        autoStartDelayMs: 0,
        now: 1_000_000,
        endedStreamerId: 'p1',
        hasReturnTarget: true,
        streamers: [prio2],
      });
      expect(decision).toEqual({ action: 'return_to_origin', reason: 'takeover_return' });
    });
  });

  describe('Mode 3: full (Vollautomatisch)', () => {
    it('starts immediately from idle when preferred streamer is online', () => {
      const decision = decideAutoLiveAction(
        mkInput({
          mode: 'full',
          relayState: 'idle',
          streamers: [prio1],
        }),
      );
      expect(decision).toEqual({
        action: 'start',
        streamerId: 'p1',
        reason: 'full_idle_start',
      });
    });

    it('stops cleanly into idle when active preferred goes offline and no other preferred is live', () => {
      const offlineP1 = mkStreamer({ id: 'p1', priority: 1, online: false });
      expect(
        decideAutoLiveAction(
          mkInput({
            mode: 'full',
            relayState: 'paused',
            pauseReason: 'offline',
            activeStreamer: { id: 'p1', preferred: true, priority: 1 },
            streamers: [offlineP1],
          }),
        ),
      ).toEqual({ action: 'stop', reason: 'no_preferred_running' });

      expect(
        decideAutoLiveOnSessionEnded({
          mode: 'full',
          onlineEnabled: true,
          withinWindow: true,
          autoStartDelayMs: 0,
          now: 1_000_000,
          endedStreamerId: 'p1',
          hasReturnTarget: false,
          streamers: [offlineP1],
        }),
      ).toEqual({ action: 'stop', reason: 'no_preferred_running' });
    });

    it('switches to another online preferred streamer on session end before stopping', () => {
      const offlineP1 = mkStreamer({ id: 'p1', priority: 1, online: false });
      const decision = decideAutoLiveOnSessionEnded({
        mode: 'full',
        onlineEnabled: true,
        withinWindow: true,
        autoStartDelayMs: 0,
        now: 1_000_000,
        endedStreamerId: 'p1',
        hasReturnTarget: false,
        streamers: [offlineP1, prio2],
      });
      expect(decision).toEqual({
        action: 'switch',
        streamerId: 'p2',
        preserveReturn: false,
        reason: 'session_ended_next_preferred',
      });
    });

    it('respects autoStartDelayMs and reports soonestReadyMs', () => {
      const freshOnline = mkStreamer({
        id: 'p1',
        priority: 1,
        online: true,
        onlineSinceMs: 995_000,
      });
      const decision = decideAutoLiveAction(
        mkInput({
          mode: 'full',
          relayState: 'idle',
          autoStartDelayMs: 15_000,
          now: 1_000_000,
          streamers: [freshOnline],
        }),
      );
      expect(decision).toEqual({
        action: 'noop',
        reason: 'start_delay_pending',
        soonestReadyMs: 10_000,
      });
    });

    it('never overrides user-requested pause screen', () => {
      const decision = decideAutoLiveAction(
        mkInput({
          mode: 'full',
          relayState: 'paused',
          pauseReason: 'user',
          activeStreamer: { id: 'p2', preferred: true, priority: 2 },
          streamers: [prio1, prio2],
        }),
      );
      expect(decision).toEqual({ action: 'noop', reason: 'user_paused' });
    });

    it('stops active AutoLive stream when time window closes and autoStopOnWindowEnd is true', () => {
      const decision = decideAutoLiveAction(
        mkInput({
          mode: 'full',
          withinWindow: false,
          autoStopOnWindowEnd: true,
          relayState: 'live',
          sessionOrigin: 'autolive_full',
          activeStreamer: { id: 'p1', preferred: true, priority: 1 },
          streamers: [prio1],
        }),
      );
      expect(decision).toEqual({ action: 'stop', reason: 'window_ended' });
    });
  });
});
