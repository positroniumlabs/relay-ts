import { describe, expect, it } from 'vitest';
import { OverlayLayerSchema } from '../src/core/config/schema.js';
import {
  computeMatchBetCutoff,
  computeMatchRemainingSeconds,
  emptyMatchSnapshot,
  isMatchOverlayEnabled,
  isMatchVisible,
  MatchStateTracker,
  parseTokTrackerMatch,
  sampleMatchSnapshot,
} from '../src/core/earnings/match.js';
import { isLayerVisible, resolveLayerTemplates } from '../src/core/overlays/layer-templates.js';
import { drawMatchHud, resolveMatchHudData } from '../src/core/overlays/layer-hud-renderers.js';
import { createCanvas } from '@napi-rs/canvas';
import { parseWebcastMatchEvent } from '../src/core/source/webcast/live-room-client.js';
import { DirectWebcastClient } from '../src/core/source/webcast/direct-client.js';
import pino from 'pino';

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

  it('parses 2v2 teams, FFA 4-way outcomes, and does not let empty TokTracker polls clobber fresh Webcast', () => {
    const teamMatch = parseTokTrackerMatch(
      {
        live_active_battles: [
          {
            username: 'host_a',
            display_name: 'Host A',
            battle: {
              battle_id: 'b-2v2',
              battle_mode: '2v2',
              streamer_score: 400,
              teammate_username: 'mate_b',
              teammate_display_name: 'Mate B',
              teammate_score: 400,
              opponent_username: 'opp_c',
              opponent_display_name: 'Opp C',
              opponent_score: 250,
              opponent2_username: 'opp_d',
              opponent2_display_name: 'Opp D',
              opponent2_score: 250,
            },
          },
        ],
      },
      { streamerId: 's2', selfUsername: 'mate_b', nowMs: 5000 },
    );
    expect(teamMatch).toMatchObject({
      active: true,
      mode: '2v2',
      outcome: 'winning',
      self: { username: 'mate_b', display_name: 'Host A & Mate B', score: 400 },
      challenger: { display_name: 'Opp C & Opp D', score: 250 },
    });

    const ffaMatch = parseTokTrackerMatch(
      {
        live_active_battles: [
          {
            username: 'p1',
            battle: {
              battle_id: 'b-ffa',
              battle_mode: '1v1v1v1',
              is_ffa: true,
              participants: [
                { username: 'p1', score: 500 },
                { username: 'p2', score: 300 },
                { username: 'p3', score: 250 },
                { username: 'p4', score: 100 },
              ],
            },
          },
        ],
      },
      { streamerId: 's1', selfUsername: 'p1', nowMs: 6000 },
    );
    expect(ffaMatch?.outcome).toBe('winning');
    expect(ffaMatch?.opponents).toHaveLength(3);

    const tracker = new MatchStateTracker({ sourceMode: 'auto', webcastStaleGraceMs: 30_000 });
    tracker.reset('s1');
    tracker.applyUpdate(
      {
        ...emptyMatchSnapshot('s1', 'webcast'),
        active: true,
        source: 'webcast',
        battle_id: 'wb-1',
        status: 'active',
        updated_at_ms: 10_000,
      },
      undefined,
      10_000,
    );
    const emptyTok = parseTokTrackerMatch(
      { live_active_battles: [] },
      { streamerId: 's1', selfUsername: 'p1', nowMs: 12_000 },
    )!;
    expect(emptyTok.source).toBe('toktracker');
    expect(tracker.applyUpdate(emptyTok, undefined, 12_000)).toBe(false);
    expect(tracker.getSnapshot().active).toBe(true);
  });

  it('prevents numeric user IDs from leaking in webcast score updates and shows usernames in Match HUD', () => {
    const events: unknown[] = [];
    const client = new DirectWebcastClient({
      handle: 'alice',
      roomId: 'room-1',
      logger: pino({ level: 'silent' }),
      onMatchEvent: (evt) => events.push(evt),
    });

    // Mid-battle battleScore without prior battle/chat user mapping must NOT emit numeric hostUserIds
    (client as any).handleLiveEvent({
      type: 'battleScore',
      battleId: 'b-mid',
      reason: 'scoreUpdate',
      timestamp: 1_000,
      teams: [
        { hostUserId: '7111111111111111111', score: 100, topGifters: [] },
        { hostUserId: '7222222222222222222', score: 80, topGifters: [] },
      ],
    });
    expect(events).toHaveLength(0);

    // Once BattleEvent arrives with handles, subsequent battleScore updates carry real usernames
    (client as any).handleLiveEvent({
      type: 'battle',
      battleId: 'b-mid',
      status: 'started',
      action: 'open',
      durationSeconds: 300,
      timestamp: 2_000,
      hosts: [
        { user: { userId: '7111111111111111111', uniqueId: 'alice', nickname: 'Alice Live', profilePictureUrl: '' } },
        { user: { userId: '7222222222222222222', uniqueId: 'bob_tv', nickname: 'Bob', profilePictureUrl: '' } },
      ],
    });
    (client as any).handleLiveEvent({
      type: 'battleScore',
      battleId: 'b-mid',
      reason: 'scoreUpdate',
      timestamp: 3_000,
      teams: [
        { hostUserId: '7111111111111111111', score: 250, topGifters: [] },
        { hostUserId: '7222222222222222222', score: 190, topGifters: [] },
      ],
    });
    expect(events).toHaveLength(2);
    expect(events[1]).toMatchObject({
      battleId: 'b-mid',
      self: { username: 'alice', displayName: 'Alice Live', score: 250 },
      opponents: [{ username: 'bob_tv', displayName: 'Bob', score: 190 }],
    });

    // Match HUD displays both display name and @username
    const hud = resolveMatchHudData(
      OverlayLayerSchema.parse({ id: 'm1', kind: 'match_hud', enabled: true }),
      {
        width: 1920,
        height: 1080,
        nowMs: Date.now(),
        match: sampleMatchSnapshot(),
      },
    );
    expect(hud.selfName).toBe('Relay Live · @relay_live');
    expect(hud.oppName).toBe('Rival TV · @rival_tv');

    // Elapsed timer without duration_seconds is shown up to 5 min and hidden beyond 5 min
    const layer = OverlayLayerSchema.parse({ id: 'm1', kind: 'match_hud', enabled: true });
    const nowMs = 1_700_000_000_000;
    const within5Min = {
      ...sampleMatchSnapshot(nowMs),
      ends_at: null,
      duration_seconds: null,
      started_at: new Date(nowMs - 150_000).toISOString(),
    };
    expect(resolveMatchHudData(layer, { width: 1920, height: 1080, nowMs, match: within5Min }).remainingText).toBe('⏱ 02:30');
    const stale11Min = {
      ...within5Min,
      started_at: new Date(nowMs - 711_000).toISOString(),
    };
    expect(resolveMatchHudData(layer, { width: 1920, height: 1080, nowMs, match: stale11Min }).remainingText).toBe('–');

    // MatchStateTracker ignores stale TokTracker zombie battles (> 6 min old on first sight)
    const zombieTracker = new MatchStateTracker({ sourceMode: 'auto' });
    zombieTracker.reset('s1');
    expect(zombieTracker.applyUpdate({ ...stale11Min, streamer_id: 's1', source: 'toktracker' }, undefined, nowMs)).toBe(false);
    expect(zombieTracker.getSnapshot().active).toBe(false);
  });

  it('lets TokTracker override 0-score or partial Webcast immediately and blocks 0-score Webcast regression', () => {
    const tracker = new MatchStateTracker({
      sourceMode: 'auto',
      webcastStaleGraceMs: 30_000,
    });
    tracker.reset('s1');

    // Initial Webcast event with only 2 participants and 0:0 scores
    expect(
      tracker.applyUpdate(
        {
          ...emptyMatchSnapshot('s1', 'webcast'),
          active: true,
          source: 'webcast',
          battle_id: 'b-4p',
          status: 'active',
          mode: '1v1',
          updated_at_ms: 10_000,
          self: { username: 'alice', display_name: 'Alice', score: 0 },
          challenger: { username: 'bob', display_name: 'Bob', score: 0 },
          opponents: [{ username: 'bob', display_name: 'Bob', score: 0 }],
        },
        undefined,
        10_000,
      ),
    ).toBe(true);

    // 2.5 s later, TokTracker delivers all 4 participants and live scores -> must override immediately
    expect(
      tracker.applyUpdate(
        {
          ...emptyMatchSnapshot('s1', 'toktracker'),
          active: true,
          source: 'toktracker',
          battle_id: 'b-4p',
          status: 'active',
          mode: 'team',
          updated_at_ms: 12_500,
          self: { username: 'alice', display_name: 'Alice', score: 420 },
          challenger: { username: 'bob', display_name: 'Bob', score: 150 },
          opponents: [
            { username: 'bob', display_name: 'Bob', score: 150 },
            { username: 'carol', display_name: 'Carol', score: 80 },
            { username: 'dave', display_name: 'Dave', score: 60 },
          ],
          outcome: 'winning',
        },
        undefined,
        12_500,
      ),
    ).toBe(true);
    expect(tracker.getSnapshot().opponents).toHaveLength(3);
    expect(tracker.getSnapshot().self?.score).toBe(420);

    // A 0-score Webcast heartbeat for the same battle must NOT clobber TokTracker back to 0
    expect(
      tracker.applyUpdate(
        {
          ...emptyMatchSnapshot('s1', 'webcast'),
          active: true,
          source: 'webcast',
          battle_id: 'b-4p',
          status: 'active',
          mode: 'team',
          updated_at_ms: 13_000,
          self: { username: 'alice', display_name: 'Alice', score: 0 },
          challenger: { username: 'bob', display_name: 'Bob', score: 0 },
          opponents: [
            { username: 'bob', display_name: 'Bob', score: 0 },
            { username: 'carol', display_name: 'Carol', score: 0 },
            { username: 'dave', display_name: 'Dave', score: 0 },
          ],
        },
        undefined,
        13_000,
      ),
    ).toBe(false);
    expect(tracker.getSnapshot().self?.score).toBe(420);
  });

  it('includes late-joining known hosts and topGifters score fallback in DirectWebcastClient', () => {
    const events: Array<{ self?: { score: number } | null; opponents: Array<{ username: string; score: number }> }> = [];
    const client = new DirectWebcastClient({
      handle: 'alice',
      roomId: 'room-4p',
      logger: pino({ level: 'silent' }),
      onMatchEvent: (evt) => events.push(evt),
    });

    (client as any).handleLiveEvent({
      type: 'chat',
      user: { userId: '4', uniqueId: 'dave', nickname: 'Dave', profilePictureUrl: '' },
      comment: 'hi',
      emotes: [],
      timestamp: 500,
    });
    (client as any).handleLiveEvent({
      type: 'battle',
      battleId: 'b-late',
      status: 'started',
      action: 'open',
      durationSeconds: 300,
      timestamp: 1_000,
      hosts: [
        { user: { userId: '1', uniqueId: 'alice', nickname: 'Alice', profilePictureUrl: '' } },
        { user: { userId: '2', uniqueId: 'bob', nickname: 'Bob', profilePictureUrl: '' } },
        { user: { userId: '3', uniqueId: 'carol', nickname: 'Carol', profilePictureUrl: '' } },
      ],
    });
    (client as any).handleLiveEvent({
      type: 'battleScore',
      battleId: 'b-late',
      reason: 'scoreUpdate',
      timestamp: 2_000,
      teams: [
        {
          hostUserId: '1',
          score: 0,
          topGifters: [{ user: { userId: '99', uniqueId: 'g', nickname: 'G', profilePictureUrl: '' }, score: 333 }],
        },
        { hostUserId: '2', score: 120, topGifters: [] },
        { hostUserId: '3', score: 90, topGifters: [] },
        { hostUserId: '4', score: 50, topGifters: [] },
      ],
    });

    expect(events).toHaveLength(2);
    expect(events[1]?.self?.score).toBe(333);
    expect(events[1]?.opponents).toHaveLength(3);
    expect(events[1]?.opponents.map((o) => o.username)).toEqual(['bob', 'carol', 'dave']);
  });

  it('decodes WebcastLinkMicArmies field 14 (4p FFA & 2v2) and catches early cutShort/cancel aborts', () => {
    const varint = (val: number | bigint): number[] => {
      let n = BigInt(val);
      const out: number[] = [];
      while (n >= 128n) {
        out.push(Number((n & 127n) | 128n));
        n >>= 7n;
      }
      out.push(Number(n));
      return out;
    };
    const fieldVarint = (f: number, val: number | bigint) => [...varint((f << 3) | 0), ...varint(val)];
    const fieldBytes = (f: number, bytes: number[]) => [
      ...varint((f << 3) | 2),
      ...varint(bytes.length),
      ...bytes,
    ];

    const buildTeamEntry = (
      teamId: number,
      teamTotal: number,
      members: Array<{ uid: number; score: number }>,
    ) => [
      ...fieldVarint(1, teamId),
      ...members.flatMap((m) =>
        fieldBytes(2, [...fieldVarint(1, m.uid), ...fieldVarint(2, m.score)]),
      ),
      ...fieldVarint(3, teamTotal),
    ];

    const ffaRawPayload = Uint8Array.from([
      ...fieldVarint(2, 99001n),
      ...fieldVarint(7, 1),
      ...fieldBytes(14, buildTeamEntry(101, 15750, [{ uid: 101, score: 15750 }])),
      ...fieldBytes(14, buildTeamEntry(102, 4419, [{ uid: 102, score: 4419 }])),
      ...fieldBytes(14, buildTeamEntry(103, 18976, [{ uid: 103, score: 18976 }])),
      ...fieldBytes(14, buildTeamEntry(104, 3863, [{ uid: 104, score: 3863 }])),
    ]);

    const events: Array<{
      status: string;
      mode?: string;
      cancelled?: boolean;
      self?: { username: string; displayName: string | null; score: number } | null;
      opponents: Array<{ username: string; displayName: string | null; score: number }>;
    }> = [];
    const client = new DirectWebcastClient({
      handle: 'alice',
      roomId: 'room-raw',
      logger: pino({ level: 'silent' }),
      onMatchEvent: (evt) => events.push(evt),
    });

    (client as any).handleLiveEvent({
      type: 'battle',
      battleId: '99001',
      status: 'started',
      action: 'open',
      durationSeconds: 300,
      timestamp: 1_000,
      hosts: [
        { user: { userId: '101', uniqueId: 'alice', nickname: 'Alice', profilePictureUrl: '' } },
        { user: { userId: '102', uniqueId: 'bob', nickname: 'Bob', profilePictureUrl: '' } },
        { user: { userId: '103', uniqueId: 'carol', nickname: 'Carol', profilePictureUrl: '' } },
        { user: { userId: '104', uniqueId: 'dave', nickname: 'Dave', profilePictureUrl: '' } },
      ],
    });
    (client as any).handleRawMessage({
      method: 'WebcastLinkMicArmies',
      msgId: 'raw-1',
      isHistory: false,
      payload: ffaRawPayload,
    });
    // Subsequent empty battleScore emitted by tiklive for the same msgId must be ignored
    (client as any).handleLiveEvent({
      type: 'battleScore',
      msgId: 'raw-1',
      battleId: '99001',
      reason: 'scoreUpdate',
      timestamp: 2_000,
      teams: [],
    });
    // Early cancellation (cutShort)
    (client as any).handleLiveEvent({
      type: 'battle',
      battleId: '99001',
      status: 'finished',
      action: 'cutShort',
      durationSeconds: 300,
      timestamp: 3_000,
      hosts: [
        { user: { userId: '101', uniqueId: 'alice', nickname: 'Alice', profilePictureUrl: '' }, score: 15750 },
        { user: { userId: '102', uniqueId: 'bob', nickname: 'Bob', profilePictureUrl: '' }, score: 4419 },
      ],
    });

    expect(events).toHaveLength(3);
    expect(events[1]).toMatchObject({
      mode: 'team',
      self: { username: 'alice', score: 15750 },
      opponents: [
        { username: 'bob', score: 4419 },
        { username: 'carol', score: 18976 },
        { username: 'dave', score: 3863 },
      ],
    });
    expect(events[2]).toMatchObject({
      status: 'finished',
      cancelled: true,
    });

    // 2v2 via field 14 groups into 2 teams with combined team scores
    const teamRawPayload = Uint8Array.from([
      ...fieldVarint(2, 99002n),
      ...fieldVarint(7, 1),
      ...fieldBytes(
        14,
        buildTeamEntry(1, 2200, [
          { uid: 101, score: 1500 },
          { uid: 102, score: 700 },
        ]),
      ),
      ...fieldBytes(
        14,
        buildTeamEntry(2, 1800, [
          { uid: 103, score: 1000 },
          { uid: 104, score: 800 },
        ]),
      ),
    ]);
    (client as any).handleLiveEvent({
      type: 'battle',
      battleId: '99002',
      status: 'started',
      action: 'open',
      durationSeconds: 300,
      timestamp: 4_000,
      hosts: [
        { user: { userId: '101', uniqueId: 'alice', nickname: 'Alice', profilePictureUrl: '' } },
        { user: { userId: '102', uniqueId: 'bob', nickname: 'Bob', profilePictureUrl: '' } },
        { user: { userId: '103', uniqueId: 'carol', nickname: 'Carol', profilePictureUrl: '' } },
        { user: { userId: '104', uniqueId: 'dave', nickname: 'Dave', profilePictureUrl: '' } },
      ],
    });
    (client as any).handleRawMessage({
      method: 'WebcastLinkMicArmies',
      msgId: 'raw-2v2',
      isHistory: false,
      payload: teamRawPayload,
    });
    expect(events[4]).toMatchObject({
      mode: '2v2',
      self: { username: 'alice', displayName: 'Alice & Bob', score: 2200 },
      opponents: [{ username: 'carol', displayName: 'Carol & Dave', score: 1800 }],
    });

    // HUD renders ABBRUCH badge on cancelled snapshots and TokTracker CANCELLED result parses cleanly
    const cancelledSnap = parseTokTrackerMatch(
      {
        battle: {
          battle_id: 'b-cancel',
          result: 'CANCELLED',
          self: { username: 'alice', score: 500 },
          opponent: { username: 'bob', score: 200 },
        },
      },
      { streamerId: 's1', selfUsername: 'alice' },
    );
    expect(cancelledSnap).toMatchObject({ active: false, status: 'finished', cancelled: true, outcome: null });
    const hudCancel = resolveMatchHudData(
      OverlayLayerSchema.parse({ id: 'm1', kind: 'match_hud', enabled: true }),
      { width: 1920, height: 1080, nowMs: Date.now(), match: cancelledSnap },
    );
    expect(hudCancel.statusBadge).toBe('ABBRUCH');
  });

  it('displays PK bet cutoff countdown and closed state in Match HUD and templates', () => {
    const nowMs = Date.parse('2026-12-21T19:00:00.000Z');
    const snap = {
      ...sampleMatchSnapshot(nowMs),
      started_at: new Date(nowMs - 75_000).toISOString(),
      ends_at: new Date(nowMs + 225_000).toISOString(),
      duration_seconds: 300,
    };
    const layer = OverlayLayerSchema.parse({ id: 'm-cutoff', kind: 'match_hud', enabled: true });

    expect(computeMatchBetCutoff(snap, 2, nowMs)).toMatchObject({
      closed: false,
      remainingSeconds: 45,
    });
    const openHud = resolveMatchHudData(layer, {
      width: 1920,
      height: 1080,
      nowMs,
      match: snap,
      matchBetCutoffMinutes: 2,
    });
    expect(openHud.betCutoffText).toBe('Wette 00:45');
    expect(openHud.betCutoffClosed).toBe(false);

    const closedHud = resolveMatchHudData(layer, {
      width: 1920,
      height: 1080,
      nowMs: nowMs + 50_000,
      match: snap,
      matchBetCutoffMinutes: 2,
    });
    expect(closedHud.betCutoffText).toBe('Wette zu');
    expect(closedHud.betCutoffClosed).toBe(true);
    expect(closedHud.key).not.toBe(openHud.key);

    const canvas = createCanvas(650, 110);
    const lctx = canvas.getContext('2d');
    expect(() => drawMatchHud(lctx, 650, 110, layer, openHud)).not.toThrow();
    expect(() => drawMatchHud(lctx, 650, 110, layer, closedHud)).not.toThrow();

    expect(
      resolveLayerTemplates('{{match_bet_cutoff}}', layer, {
        width: 1920,
        height: 1080,
        nowMs,
        match: snap,
        matchBetCutoffMinutes: 2,
      }),
    ).toBe('Wette 00:45');
  });

  it('preserves 60:0 scores in DirectWebcastClient when PunishFinish arrives without scores', () => {
    const events: Array<{ status: string; self?: { score: number } | null; opponents: Array<{ score: number }> }> = [];
    const client = new DirectWebcastClient({
      handle: 'supergirl',
      roomId: 'room-sg',
      logger: pino({ level: 'silent' }),
      onMatchEvent: (evt) => events.push(evt),
    });

    (client as any).handleLiveEvent({
      type: 'battle',
      battleId: '777',
      status: 'started',
      action: 'open',
      durationSeconds: 300,
      timestamp: 1_000,
      hosts: [
        { user: { userId: '1', uniqueId: 'supergirl', nickname: 'Supergirl', profilePictureUrl: '' } },
        { user: { userId: '2', uniqueId: 'rival', nickname: 'Rival', profilePictureUrl: '' } },
      ],
    });
    (client as any).handleLiveEvent({
      type: 'battleScore',
      battleId: '777',
      reason: 'scoreUpdate',
      timestamp: 2_000,
      teams: [
        { hostUserId: '1', score: 60, topGifters: [] },
        { hostUserId: '2', score: 0, topGifters: [] },
      ],
    });
    (client as any).handleLiveEvent({
      type: 'battle',
      battleId: '777',
      status: 'punishStarted',
      action: 'open',
      durationSeconds: 300,
      timestamp: 3_000,
      hosts: [
        { user: { userId: '1', uniqueId: 'supergirl', nickname: 'Supergirl', profilePictureUrl: '' } },
        { user: { userId: '2', uniqueId: 'rival', nickname: 'Rival', profilePictureUrl: '' } },
      ],
    });

    expect(events).toHaveLength(3);
    expect(events[2]).toMatchObject({
      status: 'punish',
      self: { score: 60 },
      opponents: [{ score: 0 }],
    });
  });
});
