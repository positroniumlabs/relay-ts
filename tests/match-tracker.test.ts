import { describe, expect, it } from 'vitest';
import { OverlayLayerSchema } from '../src/core/config/schema.js';
import {
  computeMatchRemainingSeconds,
  emptyMatchSnapshot,
  isMatchOverlayEnabled,
  isMatchVisible,
  MatchStateTracker,
  parseTokTrackerMatch,
  sampleMatchSnapshot,
} from '../src/core/earnings/match.js';
import { isLayerVisible, resolveLayerTemplates } from '../src/core/overlays/layer-templates.js';
import { parseWebcastMatchEvent } from '../src/core/source/webcast/live-room-client.js';

describe('TikTok Match / Battle overlay (#119)', () => {
  it('returns false from isMatchOverlayEnabled when no match layer/token is active (zero-overhead)', () => {
    const disabledLayer = OverlayLayerSchema.parse({
      id: 'match-off',
      kind: 'match_hud',
      enabled: false,
    });
    const plainText = OverlayLayerSchema.parse({
      id: 'text-plain',
      kind: 'text',
      enabled: true,
      text: 'Hallo {{streamer}}',
    });
    expect(isMatchOverlayEnabled([])).toBe(false);
    expect(isMatchOverlayEnabled([disabledLayer, plainText])).toBe(false);

    const enabledHud = OverlayLayerSchema.parse({
      id: 'match-on',
      kind: 'match_hud',
      enabled: true,
    });
    const tokenText = OverlayLayerSchema.parse({
      id: 'match-token',
      kind: 'text',
      enabled: true,
      text: 'Match: {{match_self_score}} vs {{match_opponent_score}}',
    });
    expect(isMatchOverlayEnabled([enabledHud])).toBe(true);
    expect(isMatchOverlayEnabled([tokenText])).toBe(true);
  });

  it('parses TokTracker match payloads without extra requests', () => {
    expect(parseTokTrackerMatch({ coins: 100 }, { streamerId: 's1' })).toBeNull();

    const parsed = parseTokTrackerMatch(
      {
        match: {
          battle_id: 'b-42',
          status: 'active',
          started_at: '2026-12-19T18:00:00.000Z',
          duration_seconds: 180,
          self: { username: 'alice', display_name: 'Alice', score: 1500 },
          opponent: { username: 'bob', display_name: 'Bob', score: 900 },
        },
      },
      { streamerId: 's1', selfUsername: 'alice', nowMs: Date.parse('2026-12-19T18:01:00.000Z') },
    );

    expect(parsed).not.toBeNull();
    expect(parsed?.active).toBe(true);
    expect(parsed?.source).toBe('toktracker');
    expect(parsed?.battle_id).toBe('b-42');
    expect(parsed?.self?.score).toBe(1500);
    expect(parsed?.challenger?.username).toBe('bob');
    expect(parsed?.outcome).toBe('winning');
    expect(
      computeMatchRemainingSeconds(parsed, Date.parse('2026-12-19T18:01:00.000Z')),
    ).toBe(120);
  });

  it('parses webcast battle and punish_finish events', () => {
    const event = parseWebcastMatchEvent(
      'battle',
      {
        battleId: 'wb-9',
        battleSettings: { duration: 180, startTimeMs: 1_700_000_000_000 },
        anchorsInfo: [
          { userId: '1', user: { uniqueId: 'alice', nickname: 'Alice' } },
          { userId: '2', user: { uniqueId: 'rival', nickname: 'Rival' } },
        ],
        armies: [
          { userId: '1', score: 420 },
          { userId: '2', score: 500 },
        ],
      },
      'alice',
      1_700_000_010_000,
    );
    expect(event?.battleId).toBe('wb-9');
    expect(event?.status).toBe('active');
    expect(event?.self?.score).toBe(420);
    expect(event?.opponents[0]?.score).toBe(500);

    const endEvent = parseWebcastMatchEvent(
      'punish_finish',
      { battleId: 'wb-9' },
      'alice',
      1_700_000_190_000,
    );
    expect(endEvent?.status).toBe('finished');
  });

  it('enforces epoch guard, monotonicity, and source priority in MatchStateTracker', () => {
    const tracker = new MatchStateTracker({
      sourceMode: 'auto',
      webcastStaleGraceMs: 30_000,
      finishGraceMs: 8_000,
    });
    tracker.reset('s1');
    const staleToken = tracker.beginRequest();

    // Switch streamer before async TokTracker poll returns
    tracker.reset('s2');
    const discarded = tracker.applyUpdate(
      {
        ...emptyMatchSnapshot('s2'),
        active: true,
        source: 'toktracker',
        battle_id: 'old-b',
        status: 'active',
        updated_at_ms: 1000,
      },
      staleToken,
      1000,
    );
    expect(discarded).toBe(false);
    expect(tracker.getSnapshot().battle_id).toBeNull();

    // Webcast takes priority over TokTracker in auto mode while fresh
    const webcastSnap = {
      ...emptyMatchSnapshot('s2'),
      active: true,
      source: 'webcast' as const,
      battle_id: 'b-1',
      status: 'active' as const,
      updated_at_ms: 10_000,
      self: { username: 'a', display_name: 'A', score: 500 },
      challenger: { username: 'b', display_name: 'B', score: 300 },
      opponents: [{ username: 'b', display_name: 'B', score: 300 }],
      outcome: 'winning' as const,
    };
    expect(tracker.applyUpdate(webcastSnap, undefined, 10_000)).toBe(true);

    // TokTracker update within 30 s grace is ignored
    expect(
      tracker.applyUpdate(
        { ...webcastSnap, source: 'toktracker', updated_at_ms: 15_000, self: { username: 'a', display_name: 'A', score: 900 } },
        undefined,
        15_000,
      ),
    ).toBe(false);

    // Stale webcast timestamp for same battle is ignored
    expect(
      tracker.applyUpdate(
        { ...webcastSnap, updated_at_ms: 9_000, self: { username: 'a', display_name: 'A', score: 100 } },
        undefined,
        20_000,
      ),
    ).toBe(false);

    // After 30 s stale grace, TokTracker fallback succeeds
    expect(
      tracker.applyUpdate(
        { ...webcastSnap, source: 'toktracker', updated_at_ms: 45_000, self: { username: 'a', display_name: 'A', score: 900 } },
        undefined,
        45_000,
      ),
    ).toBe(true);
    expect(tracker.getSnapshot().source).toBe('toktracker');
    expect(tracker.getSnapshot().self?.score).toBe(900);
  });

  it('resolves {{match_*}} templates and respects visible_when: in_match', () => {
    const nowMs = Date.parse('2026-12-19T18:10:00.000Z');
    const snap = sampleMatchSnapshot(nowMs);
    const layer = OverlayLayerSchema.parse({
      id: 'match-1',
      kind: 'match_hud',
      enabled: true,
      visible_when: 'in_match',
    });

    expect(isMatchVisible(emptyMatchSnapshot('s1'), nowMs)).toBe(false);
    expect(isLayerVisible(layer, { width: 1920, height: 1080, nowMs, match: emptyMatchSnapshot('s1') })).toBe(false);
    expect(isLayerVisible(layer, { width: 1920, height: 1080, nowMs, match: snap })).toBe(true);

    const rendered = resolveLayerTemplates(
      '{{match_status}} | {{match_self_score}} vs {{match_opponent}} ({{match_opponent_score}}) | {{match_diff}} | {{match_remaining}}',
      layer,
      { width: 1920, height: 1080, nowMs, match: snap },
    );
    expect(rendered).toContain('Match läuft');
    expect(rendered).toContain('Rival TV');
    expect(rendered).toContain('01:45');
  });
});
