import { z } from 'zod';
import { isOrionUrl, isRetiredTrackerUrl } from '../orion/client.js';
import type { OverlayLayer } from '../config/schema.js';

export const MatchSourceModeSchema = z.enum(['auto', 'toktracker', 'webcast']);
export type MatchSourceMode = z.infer<typeof MatchSourceModeSchema>;

export const MatchSourceSchema = z.enum(['toktracker', 'webcast']);
export type MatchSource = z.infer<typeof MatchSourceSchema>;

export const MatchStatusSchema = z.enum(['idle', 'active', 'punish', 'finished']);
export type MatchStatus = z.infer<typeof MatchStatusSchema>;

export const MatchModeSchema = z.enum(['1v1', '2v2', 'team', 'unknown']);
export type MatchMode = z.infer<typeof MatchModeSchema>;

export const MatchOutcomeSchema = z.enum(['winning', 'losing', 'tie', 'won', 'lost']);
export type MatchOutcome = z.infer<typeof MatchOutcomeSchema>;

export const MatchParticipantSchema = z.object({
  username: z.string(),
  display_name: z.string().nullable().default(null),
  score: z.number().int().min(0).default(0),
});
export type MatchParticipant = z.infer<typeof MatchParticipantSchema>;

export const MatchSnapshotSchema = z.object({
  active: z.boolean().default(false),
  source: MatchSourceSchema.nullable().default(null),
  streamer_id: z.string().nullable().default(null),
  battle_id: z.string().nullable().default(null),
  status: MatchStatusSchema.default('idle'),
  mode: MatchModeSchema.default('unknown'),
  cancelled: z.boolean().default(false),
  started_at: z.string().nullable().default(null),
  ends_at: z.string().nullable().default(null),
  duration_seconds: z.number().int().min(0).nullable().default(null),
  updated_at: z.string().nullable().default(null),
  updated_at_ms: z.number().int().min(0).default(0),
  self: MatchParticipantSchema.nullable().default(null),
  challenger: MatchParticipantSchema.nullable().default(null),
  opponents: z.array(MatchParticipantSchema).default([]),
  outcome: MatchOutcomeSchema.nullable().default(null),
});
export type MatchSnapshot = z.infer<typeof MatchSnapshotSchema>;

export function emptyMatchSnapshot(
  streamerId: string | null = null,
  source: MatchSource | null = null,
): MatchSnapshot {
  return {
    active: false,
    source,
    streamer_id: streamerId,
    battle_id: null,
    status: 'idle',
    mode: 'unknown',
    cancelled: false,
    started_at: null,
    ends_at: null,
    duration_seconds: null,
    updated_at: null,
    updated_at_ms: 0,
    self: null,
    challenger: null,
    opponents: [],
    outcome: null,
  };
}

export function sampleMatchSnapshot(nowMs = Date.now()): MatchSnapshot {
  const startedAtMs = nowMs - 75_000;
  const endsAtMs = nowMs + 105_000;
  return {
    active: true,
    source: 'toktracker',
    streamer_id: 'sample',
    battle_id: 'sample-battle-1',
    status: 'active',
    mode: '1v1',
    cancelled: false,
    started_at: new Date(startedAtMs).toISOString(),
    ends_at: new Date(endsAtMs).toISOString(),
    duration_seconds: 180,
    updated_at: new Date(nowMs).toISOString(),
    updated_at_ms: nowMs,
    self: {
      username: 'relay_live',
      display_name: 'Relay Live',
      score: 12450,
    },
    challenger: {
      username: 'rival_tv',
      display_name: 'Rival TV',
      score: 9820,
    },
    opponents: [
      {
        username: 'rival_tv',
        display_name: 'Rival TV',
        score: 9820,
      },
    ],
    outcome: 'winning',
  };
}

export const MATCH_TEMPLATE_TOKEN_RE = /\{\{\s*match_[a-z0-9_]+\s*\}\}/i;

/**
 * Zero-overhead guard: returns true only when at least one enabled layer
 * renders a `match_hud`, gates on `visible_when: 'in_match'`, or references
 * a `{{match_*}}` template variable.
 */
export function isMatchOverlayEnabled(layers: readonly OverlayLayer[] | undefined | null): boolean {
  if (!layers || layers.length === 0) return false;
  for (const layer of layers) {
    if (!layer.enabled) continue;
    if (layer.kind === 'match_hud') return true;
    if (layer.visible_when === 'in_match') return true;
    if (
      MATCH_TEMPLATE_TOKEN_RE.test(layer.text) ||
      MATCH_TEMPLATE_TOKEN_RE.test(layer.subtext) ||
      MATCH_TEMPLATE_TOKEN_RE.test(layer.separator)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Resolves the effective match source mode from enabled layers.
 * If multiple `match_hud` layers exist, prefers the highest-z_index one.
 */
export function resolveMatchSourceMode(
  layers: readonly OverlayLayer[] | undefined | null,
  externalSource?: string,
): MatchSourceMode {
  if (!layers || layers.length === 0) return 'auto';
  let best: OverlayLayer | null = null;
  for (const layer of layers) {
    if (!layer.enabled || layer.kind !== 'match_hud') continue;
    if (!best || layer.z_index >= best.z_index) best = layer;
  }
  const mode = best?.match_source_mode ?? 'auto';
  if (mode === 'toktracker' && externalSource !== undefined &&
      (!externalSource.trim() || isOrionUrl(externalSource) || isRetiredTrackerUrl(externalSource))) {
    return 'webcast';
  }
  return mode;
}

export function computeMatchOutcome(
  status: MatchStatus,
  selfScore: number,
  opponentScore: number,
): MatchOutcome | null {
  if (status === 'idle') return null;
  if (status === 'finished' || status === 'punish') {
    if (selfScore > opponentScore) return 'won';
    if (selfScore < opponentScore) return 'lost';
    return 'tie';
  }
  if (selfScore > opponentScore) return 'winning';
  if (selfScore < opponentScore) return 'losing';
  return 'tie';
}

export function resolveMatchStartTimeMs(
  snapshot: Pick<MatchSnapshot, 'started_at' | 'ends_at' | 'duration_seconds'>,
  fallbackNow: number,
): number {
  const parsedStart = snapshot.started_at ? Date.parse(snapshot.started_at) : NaN;
  if (Number.isFinite(parsedStart)) {
    // Reject >30m old timestamps so timezone-skewed feeds fall back to detection time.
    if (parsedStart <= fallbackNow && fallbackNow - parsedStart <= 1_800_000) {
      return parsedStart;
    }
    if (parsedStart > fallbackNow && parsedStart - fallbackNow <= 30_000) {
      return fallbackNow;
    }
  }
  if (snapshot.ends_at && snapshot.duration_seconds && snapshot.duration_seconds > 0) {
    const endsMs = Date.parse(snapshot.ends_at);
    if (Number.isFinite(endsMs)) {
      const derived = endsMs - snapshot.duration_seconds * 1000;
      if (derived <= fallbackNow && fallbackNow - derived <= 1_800_000) {
        return derived;
      }
    }
  }
  return fallbackNow;
}

export interface MatchBetCutoffInfo {
  closed: boolean;
  deadlineMs: number;
  remainingSeconds: number;
}

export function computeMatchBetCutoff(
  snapshot: MatchSnapshot | null | undefined,
  cutoffMinutes: number,
  nowMs = Date.now(),
  fallbackStartMs?: number | null,
): MatchBetCutoffInfo | null {
  if (!snapshot || snapshot.status !== 'active' || cutoffMinutes <= 0) return null;
  const cutoffMs = Math.round(cutoffMinutes * 60_000);
  if (cutoffMs <= 0) return null;
  const startedMs = resolveMatchStartTimeMs(snapshot, fallbackStartMs ?? nowMs);
  const deadlineMs = startedMs + cutoffMs;
  const remainingMs = Math.max(0, deadlineMs - nowMs);
  return {
    closed: remainingMs === 0,
    deadlineMs,
    remainingSeconds: Math.ceil(remainingMs / 1000),
  };
}

export function computeMatchRemainingSeconds(
  snapshot: MatchSnapshot | null | undefined,
  nowMs = Date.now(),
): number | null {
  if (!snapshot) return null;
  if (snapshot.status === 'idle') return null;
  if (snapshot.status === 'finished') return 0;
  if (snapshot.ends_at) {
    const endsMs = Date.parse(snapshot.ends_at);
    if (Number.isFinite(endsMs)) {
      return Math.max(0, Math.ceil((endsMs - nowMs) / 1000));
    }
  }
  if (snapshot.started_at && snapshot.duration_seconds !== null && snapshot.duration_seconds > 0) {
    const startMs = Date.parse(snapshot.started_at);
    if (Number.isFinite(startMs)) {
      return Math.max(0, Math.ceil((startMs + snapshot.duration_seconds * 1000 - nowMs) / 1000));
    }
  }
  return null;
}

export function isMatchVisible(
  snapshot: MatchSnapshot | null | undefined,
  nowMs = Date.now(),
  finishGraceMs = 8_000,
): boolean {
  if (!snapshot) return false;
  if (snapshot.active && (snapshot.status === 'active' || snapshot.status === 'punish')) {
    return true;
  }
  if (snapshot.status === 'finished' && snapshot.updated_at_ms > 0) {
    return nowMs - snapshot.updated_at_ms <= finishGraceMs;
  }
  return false;
}

export function computeMatchSplitPct(
  snapshot: MatchSnapshot | null | undefined,
): { selfPct: number; oppPct: number } {
  const selfScore = Math.max(0, snapshot?.self?.score ?? 0);
  const oppScore = Math.max(0, snapshot?.challenger?.score ?? 0);
  const total = selfScore + oppScore;
  if (total === 0) return { selfPct: 50, oppPct: 50 };
  const selfPct = Math.round((selfScore / total) * 100);
  return { selfPct, oppPct: 100 - selfPct };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function readString(obj: Record<string, unknown>, ...keys: string[]): string | null {
  for (const key of keys) {
    const v = obj[key];
    if (typeof v === 'string' && v.trim()) return v.trim();
    if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  }
  return null;
}

function readNumber(obj: Record<string, unknown>, ...keys: string[]): number | null {
  for (const key of keys) {
    const v = obj[key];
    if (typeof v === 'number' && Number.isFinite(v)) return v;
    if (typeof v === 'string' && v.trim()) {
      const parsed = Number(v);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return null;
}

function readBool(obj: Record<string, unknown>, ...keys: string[]): boolean | null {
  for (const key of keys) {
    const v = obj[key];
    if (typeof v === 'boolean') return v;
  }
  return null;
}

function parseIsoOrMs(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    // Heuristic: values < 1e12 are Unix seconds
    return value < 1_000_000_000_000 ? Math.round(value * 1000) : Math.round(value);
  }
  if (typeof value === 'string' && value.trim()) {
    const num = Number(value);
    if (Number.isFinite(num) && num > 0) {
      return num < 1_000_000_000_000 ? Math.round(num * 1000) : Math.round(num);
    }
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function normalizeHandle(raw: string | null | undefined): string {
  return (raw ?? '').trim().replace(/^@/, '').toLowerCase();
}

function parseParticipant(raw: unknown): MatchParticipant | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  const username =
    readString(rec, 'username', 'uniqueId', 'unique_id', 'handle', 'user') ?? '';
  const displayName = readString(rec, 'display_name', 'displayName', 'nickname', 'nick', 'name');
  const score = Math.max(0, Math.round(readNumber(rec, 'score', 'points', 'coins', 'total') ?? 0));
  if (!username && !displayName) return null;
  return {
    username: username || displayName || 'unknown',
    display_name: displayName ?? null,
    score,
  };
}

function normalizeStatus(raw: string | null, activeFlag: boolean | null): MatchStatus {
  const value = (raw ?? '').toLowerCase();
  if (value === 'punish' || value === 'punishment') return 'punish';
  if (value === 'finished' || value === 'ended' || value === 'end' || value === 'complete') {
    return 'finished';
  }
  if (value === 'active' || value === 'live' || value === 'ongoing' || value === 'running') {
    return 'active';
  }
  if (activeFlag === true) return 'active';
  if (activeFlag === false) return 'idle';
  return 'idle';
}

function normalizeMode(raw: string | null, opponentCount: number): MatchMode {
  const value = (raw ?? '').toLowerCase();
  if (value.includes('2v2')) return '2v2';
  if (value.includes('team')) return 'team';
  if (value.startsWith('1v1v')) return 'team';
  if (value.includes('1v1')) return '1v1';
  if (opponentCount > 1) return 'team';
  if (opponentCount === 1) return '1v1';
  return 'unknown';
}

/**
 * Extracts a normalized MatchSnapshot from a TokTracker Overview/Detail payload
 * without performing any extra HTTP request. Returns `null` if the payload does
 * not contain match/battle fields at all (so callers don't clobber live state).
 */
export function parseTokTrackerMatch(
  payload: unknown,
  opts: { streamerId: string; selfUsername?: string | null; nowMs?: number; activeBattleId?: string | null },
): MatchSnapshot | null {
  const root = asRecord(payload);
  if (!root) return null;
  const nowMs = opts.nowMs ?? Date.now();
  const selfNorm = normalizeHandle(opts.selfUsername);

  const extractConsolidatedParticipants = (
    battle: Record<string, unknown>,
    primaryRow: Record<string, unknown>,
  ): { self: MatchParticipant; opponents: MatchParticipant[]; isFfa: boolean } | null => {
    const rawMode = (readString(battle, 'battle_mode', 'mode') ?? '').toLowerCase();
    const isFfa =
      battle.is_ffa === true ||
      rawMode === '1v1v1' ||
      rawMode === '1v1v1v1' ||
      Array.isArray(battle.participants);

    if (Array.isArray(battle.participants)) {
      const players = battle.participants.map(parseParticipant).filter((p): p is MatchParticipant => p !== null);
      const self = players.find((p) => normalizeHandle(p.username) === selfNorm);
      if (!self) return null;
      return { self, opponents: players.filter((p) => p !== self), isFfa: true };
    }

    if (battle.streamer_a && battle.streamer_b) {
      const players = [battle.streamer_a, battle.streamer_b]
        .map(parseParticipant)
        .filter((p): p is MatchParticipant => p !== null);
      const self = players.find((p) => normalizeHandle(p.username) === selfNorm);
      if (!self) return null;
      return { self, opponents: players.filter((p) => p !== self), isFfa: false };
    }

    if (rawMode === '2v2') {
      const primaryUser = readString(primaryRow, 'username', 'streamer_username') ?? '';
      const primaryDisplay = readString(primaryRow, 'display_name', 'streamer_display_name');
      const teammateUser = readString(battle, 'teammate_username') ?? '';
      const teammateDisplay = readString(battle, 'teammate_display_name');
      const opp1User = readString(battle, 'opponent_username') ?? '';
      const opp1Display = readString(battle, 'opponent_display_name');
      const opp2User = readString(battle, 'opponent2_username') ?? '';
      const opp2Display = readString(battle, 'opponent2_display_name');

      const teamAScore = Math.max(
        0,
        Math.round(readNumber(battle, 'streamer_score') ?? 0),
        Math.round(readNumber(battle, 'teammate_score') ?? 0),
      );
      const teamBScore = Math.max(
        0,
        Math.round(readNumber(battle, 'opponent_score') ?? 0),
        Math.round(readNumber(battle, 'opponent2_score') ?? 0),
      );
      const teamAUsers = [primaryUser, teammateUser].filter(Boolean);
      const teamBUsers = [opp1User, opp2User].filter(Boolean);
      const teamALabel =
        [primaryDisplay || primaryUser, teammateDisplay || teammateUser].filter(Boolean).join(' & ') ||
        'Team A';
      const teamBLabel =
        [opp1Display || opp1User, opp2Display || opp2User].filter(Boolean).join(' & ') || 'Team B';

      const inTeamA = teamAUsers.some((u) => normalizeHandle(u) === selfNorm);
      const inTeamB = teamBUsers.some((u) => normalizeHandle(u) === selfNorm);
      if (!inTeamA && !inTeamB) return null;

      if (inTeamA) {
        return {
          self: {
            username: normalizeHandle(teammateUser) === selfNorm ? teammateUser : primaryUser || selfNorm,
            display_name: teamALabel,
            score: teamAScore,
          },
          opponents: [
            {
              username: opp1User || opp2User || 'opponent',
              display_name: teamBLabel,
              score: teamBScore,
            },
          ],
          isFfa: false,
        };
      }
      return {
        self: {
          username: normalizeHandle(opp2User) === selfNorm ? opp2User : opp1User || selfNorm,
          display_name: teamBLabel,
          score: teamBScore,
        },
        opponents: [
          {
            username: primaryUser || teammateUser || 'opponent',
            display_name: teamALabel,
            score: teamAScore,
          },
        ],
        isFfa: false,
      };
    }

    const candidates = [
      {
        username: readString(primaryRow, 'username', 'streamer_username'),
        display_name: readString(primaryRow, 'display_name', 'streamer_display_name'),
        score: battle.streamer_score,
      },
      ...['opponent', 'opponent2', 'opponent3'].map((prefix) => ({
        username: battle[`${prefix}_username`],
        display_name: battle[`${prefix}_display_name`],
        score: battle[`${prefix}_score`],
      })),
    ];
    const players = candidates.map(parseParticipant).filter((p): p is MatchParticipant => p !== null);
    const self = players.find((p) => normalizeHandle(p.username) === selfNorm);
    if (!self) return null;
    const opponents = players.filter((p) => p !== self);
    return { self, opponents, isFfa };
  };

  // The public battles endpoint consolidates both tracked sides into one row.
  if (Array.isArray(root.live_active_battles)) {
    if (!selfNorm) return null;
    const rows = root.live_active_battles;
    const direct = rows.find((item) => {
      const row = asRecord(item);
      return row && normalizeHandle(readString(row, 'username')) === selfNorm;
    });
    for (const raw of direct ? [direct] : rows) {
      const row = asRecord(raw);
      const battle = asRecord(row?.battle);
      if (!row || !battle) continue;
      const extracted = extractConsolidatedParticipants(battle, row);
      if (!extracted) continue;
      return parseTokTrackerMatch(
        {
          battle: {
            ...battle,
            active: true,
            mode: battle.battle_mode,
            is_ffa: extracted.isFfa,
            self: extracted.self,
            opponents: extracted.opponents,
          },
        },
        opts,
      );
    }

    // If the currently active battle just moved from live_active_battles to finished battles,
    // emit its final result so overlays show the outcome and PK bets settle accurately.
    if (opts.activeBattleId && Array.isArray(root.battles)) {
      const finishedRow = root.battles
        .map(asRecord)
        .find(
          (b) =>
            b &&
            readString(b, 'battle_id') === opts.activeBattleId &&
            (readString(b, 'result') ?? '').toUpperCase() !== 'ONGOING' &&
            Boolean(extractConsolidatedParticipants(b, b)),
        );
      if (finishedRow) {
        const extracted = extractConsolidatedParticipants(finishedRow, finishedRow);
        if (extracted) {
          return parseTokTrackerMatch(
            {
              battle: {
                ...finishedRow,
                status: 'finished',
                active: false,
                mode: finishedRow.battle_mode,
                is_ffa: extracted.isFfa,
                self: extracted.self,
                opponents: extracted.opponents,
              },
            },
            opts,
          );
        }
      }
    }

    return emptyMatchSnapshot(opts.streamerId, 'toktracker');
  }

  const liveObj = asRecord(root.live);
  const roomObj = asRecord(root.room);
  const candidates: Array<unknown> = [
    root.active_match,
    root.active_battle,
    root.current_match,
    root.match,
    root.battle,
    root.pk,
    liveObj?.match,
    liveObj?.battle,
    roomObj?.match,
    roomObj?.battle,
  ];

  const found = candidates.find((c) => c !== undefined);
  if (found === undefined) return null;
  if (found === null) {
    return emptyMatchSnapshot(opts.streamerId, 'toktracker');
  }

  const m = asRecord(found);
  if (!m) {
    if (found === false) return emptyMatchSnapshot(opts.streamerId, 'toktracker');
    return null;
  }

  const activeFlag = readBool(m, 'active', 'is_active', 'isActive', 'in_match');
  const rawResultStr = (readString(m, 'result', 'status', 'state', 'phase') ?? '').toLowerCase();
  const cancelled =
    rawResultStr === 'cancelled' ||
    rawResultStr === 'canceled' ||
    rawResultStr === 'aborted' ||
    rawResultStr === 'cut_short' ||
    rawResultStr === 'cutshort';
  const status = cancelled
    ? 'finished'
    : normalizeStatus(readString(m, 'status', 'state', 'phase'), activeFlag);
  const battleId = readString(m, 'battle_id', 'battleId', 'match_id', 'matchId', 'id');

  // Parse participants from self/opponent(s) or participants[] array
  let self = parseParticipant(m.self ?? m.host ?? m.streamer);
  let opponents: MatchParticipant[] = [];

  const oppList = m.opponents ?? m.challengers;
  if (Array.isArray(oppList)) {
    opponents = oppList.map(parseParticipant).filter((p): p is MatchParticipant => p !== null);
  } else {
    const singleOpp = parseParticipant(m.opponent ?? m.challenger ?? m.rival ?? m.guest);
    if (singleOpp) opponents = [singleOpp];
  }

  const participantsRaw = m.participants ?? m.players ?? m.anchors;
  if (Array.isArray(participantsRaw) && (!self || opponents.length === 0)) {
    const parsed = participantsRaw
      .map(parseParticipant)
      .filter((p): p is MatchParticipant => p !== null);
    if (!self && selfNorm) {
      self = parsed.find((p) => normalizeHandle(p.username) === selfNorm) ?? null;
    }
    if (!self && parsed.length > 0) {
      self = parsed[0] ?? null;
    }
    if (opponents.length === 0 && parsed.length > 1) {
      opponents = parsed.filter((p) => p !== self);
    }
  }

  // Fallback scores directly on match object
  const selfScoreFallback = readNumber(m, 'self_score', 'selfScore', 'host_score', 'score');
  const oppScoreFallback = readNumber(m, 'opponent_score', 'opponentScore', 'rival_score');
  if (!self && (selfScoreFallback !== null || opts.selfUsername)) {
    self = {
      username: opts.selfUsername ?? opts.streamerId,
      display_name: opts.selfUsername ?? opts.streamerId,
      score: Math.max(0, Math.round(selfScoreFallback ?? 0)),
    };
  }
  const oppNameFallback = readString(m, 'opponent_name', 'opponent_username', 'rival_name');
  if (opponents.length === 0 && (oppScoreFallback !== null || oppNameFallback)) {
    opponents = [
      {
        username: oppNameFallback ?? 'opponent',
        display_name: oppNameFallback ?? null,
        score: Math.max(0, Math.round(oppScoreFallback ?? 0)),
      },
    ];
  }

  const challenger = opponents[0] ?? null;
  const startedMs = parseIsoOrMs(m.started_at ?? m.startedAt ?? m.start_time ?? m.startTime);
  const endsMs = parseIsoOrMs(m.ends_at ?? m.endsAt ?? m.end_time ?? m.endTime);
  const durationSeconds = (() => {
    const d = readNumber(m, 'duration_seconds', 'durationSeconds', 'duration');
    if (d !== null && d >= 0) return Math.round(d);
    if (startedMs !== null && endsMs !== null && endsMs >= startedMs) {
      return Math.round((endsMs - startedMs) / 1000);
    }
    return null;
  })();
  const updatedMs =
    parseIsoOrMs(m.updated_at ?? m.updatedAt ?? m.update_time ?? m.timestamp) ?? nowMs;

  const active = !cancelled && (status === 'active' || status === 'punish');
  const rawModeStr = (readString(m, 'mode', 'type', 'battle_type', 'battle_mode') ?? '').toLowerCase();
  const isFfa = m.is_ffa === true || rawModeStr === '1v1v1' || rawModeStr === '1v1v1v1';
  const compareOppScore = isFfa
    ? opponents.reduce((best, p) => Math.max(best, p.score), 0)
    : opponents.reduce((sum, p) => sum + p.score, 0);
  const mode = normalizeMode(rawModeStr || null, opponents.length);

  return {
    active,
    source: 'toktracker',
    streamer_id: opts.streamerId,
    battle_id: battleId,
    status,
    mode,
    cancelled,
    started_at: startedMs !== null ? new Date(startedMs).toISOString() : null,
    ends_at: endsMs !== null ? new Date(endsMs).toISOString() : null,
    duration_seconds: durationSeconds,
    updated_at: new Date(updatedMs).toISOString(),
    updated_at_ms: updatedMs,
    self,
    challenger,
    opponents,
    outcome: cancelled ? null : computeMatchOutcome(status, self?.score ?? 0, compareOppScore),
  };
}

export interface MatchEpochToken {
  streamerId: string | null;
  epoch: number;
}

export interface MatchStateTrackerOptions {
  sourceMode?: MatchSourceMode;
  webcastStaleGraceMs?: number;
  finishGraceMs?: number;
  onChange?: (snapshot: MatchSnapshot) => void;
}

/**
 * Single Source of Truth for the active TikTok Match / PK Battle state.
 * Protects against race conditions via:
 * - Session epoch tokens (discards stale async TokTracker responses after streamer switch/stop)
 * - `(streamerId, battleId)` identity & `updated_at_ms` monotonicity guards
 * - Deterministic source priority (`auto` | `toktracker` | `webcast`) with stale grace window
 */
export class MatchStateTracker {
  private epoch = 0;
  private streamerId: string | null = null;
  private sourceMode: MatchSourceMode;
  private readonly webcastStaleGraceMs: number;
  private readonly finishGraceMs: number;
  private readonly onChange?: (snapshot: MatchSnapshot) => void;
  private current: MatchSnapshot = emptyMatchSnapshot(null);
  private lastWebcastMs = 0;
  private lastScoreKey = '';
  private lastScoreChangeMs = 0;

  constructor(options: MatchStateTrackerOptions = {}) {
    this.sourceMode = options.sourceMode ?? 'auto';
    this.webcastStaleGraceMs = options.webcastStaleGraceMs ?? 30_000;
    this.finishGraceMs = options.finishGraceMs ?? 8_000;
    this.onChange = options.onChange;
  }

  getSourceMode(): MatchSourceMode {
    return this.sourceMode;
  }

  setSourceMode(mode: MatchSourceMode): void {
    this.sourceMode = mode;
  }

  getSnapshot(): MatchSnapshot {
    return {
      ...this.current,
      self: this.current.self ? { ...this.current.self } : null,
      challenger: this.current.challenger ? { ...this.current.challenger } : null,
      opponents: this.current.opponents.map((o) => ({ ...o })),
    };
  }

  beginRequest(): MatchEpochToken {
    return { streamerId: this.streamerId, epoch: this.epoch };
  }

  reset(streamerId: string | null): void {
    this.epoch += 1;
    this.streamerId = streamerId;
    this.lastWebcastMs = 0;
    this.lastScoreKey = '';
    this.lastScoreChangeMs = 0;
    this.current = emptyMatchSnapshot(streamerId);
    this.onChange?.(this.getSnapshot());
  }

  applyUpdate(
    incoming: MatchSnapshot,
    token?: MatchEpochToken,
    nowMs = Date.now(),
  ): boolean {
    // 1. Epoch & streamer guard
    if (token) {
      if (token.epoch !== this.epoch || token.streamerId !== this.streamerId) {
        return false;
      }
    }
    if (incoming.streamer_id !== null && incoming.streamer_id !== this.streamerId) {
      return false;
    }

    // 2. Source mode filtering
    if (incoming.source === 'toktracker' && this.sourceMode === 'webcast') {
      return false;
    }
    if (incoming.source === 'webcast' && this.sourceMode === 'toktracker') {
      return false;
    }

    // 3. Auto priority: prefer fresh webcast over TokTracker within stale grace window,
    //    unless TokTracker already has more participants or non-zero scores while Webcast is stuck at 0.
    const currentScoreTotal =
      (this.current.self?.score ?? 0) +
      this.current.opponents.reduce((sum, opp) => sum + opp.score, 0);
    const incomingScoreTotal =
      (incoming.self?.score ?? 0) + incoming.opponents.reduce((sum, opp) => sum + opp.score, 0);
    const tokTrackerCancelsCurrent =
      incoming.source === 'toktracker' &&
      Boolean(incoming.cancelled) &&
      Boolean(incoming.battle_id) &&
      incoming.battle_id === this.current.battle_id;
    const tokTrackerHasRicherState =
      incoming.source === 'toktracker' &&
      incoming.active &&
      (incoming.opponents.length > this.current.opponents.length ||
        (currentScoreTotal === 0 && incomingScoreTotal > 0));
    if (
      this.sourceMode === 'auto' &&
      incoming.source === 'toktracker' &&
      this.current.source === 'webcast' &&
      this.current.active &&
      !tokTrackerHasRicherState &&
      !tokTrackerCancelsCurrent &&
      nowMs - this.lastWebcastMs < this.webcastStaleGraceMs
    ) {
      return false;
    }

    // 3b. Expire stale TokTracker zombie battles (e.g. missed FINISH event > 6 min old)
    if (
      incoming.source === 'toktracker' &&
      incoming.active &&
      !incoming.ends_at &&
      !incoming.duration_seconds &&
      incoming.started_at
    ) {
      const startedMs = Date.parse(incoming.started_at);
      if (Number.isFinite(startedMs) && nowMs - startedMs > 360_000) {
        const incomingScoreKey = `${incoming.battle_id ?? ''}|${incoming.self?.score ?? 0}|${incoming.opponents.map((o) => o.score).join(',')}`;
        const sameBattle =
          Boolean(this.current.battle_id) && this.current.battle_id === incoming.battle_id;
        const staleFirstSight = !sameBattle;
        const staleUnchanged =
          sameBattle &&
          incomingScoreKey === this.lastScoreKey &&
          nowMs - this.lastScoreChangeMs > 45_000;
        if (staleFirstSight || staleUnchanged) {
          if (!sameBattle && !this.current.active) {
            return false;
          }
          const expired = emptyMatchSnapshot(this.streamerId, 'toktracker');
          this.current = expired;
          this.lastScoreKey = '';
          this.lastScoreChangeMs = 0;
          this.onChange?.(this.getSnapshot());
          return true;
        }
      }
    }

    // 4. Identity & monotonicity guard for the same battleId
    const incomingTs = incoming.updated_at_ms > 0 ? incoming.updated_at_ms : nowMs;
    if (
      this.current.battle_id &&
      incoming.battle_id &&
      this.current.battle_id === incoming.battle_id
    ) {
      // Never let a 0-score or fewer-participant active Webcast heartbeat clobber a richer TokTracker snapshot
      if (
        incoming.source === 'webcast' &&
        this.current.source === 'toktracker' &&
        this.current.active &&
        incoming.status === 'active' &&
        ((incomingScoreTotal === 0 && currentScoreTotal > 0) ||
          incoming.opponents.length < this.current.opponents.length)
      ) {
        return false;
      }
      if (incoming.source === this.current.source) {
        if (incomingTs < this.current.updated_at_ms) {
          return false;
        }
        // Never regress scores within the exact same battle & timestamp window
        const curSelf = this.current.self?.score ?? 0;
        const newSelf = incoming.self?.score ?? 0;
        const curOpp = this.current.opponents.reduce((s, p) => s + p.score, 0);
        const newOpp = incoming.opponents.reduce((s, p) => s + p.score, 0);
        if (
          incoming.status === this.current.status &&
          incomingTs === this.current.updated_at_ms &&
          newSelf <= curSelf && newOpp <= curOpp
        ) {
          return false;
        }
      }
    }

    // Preserve known non-numeric usernames if a score-only event for the same battle
    // arrives with numeric IDs or missing handles.
    const sameBattle =
      Boolean(this.current.battle_id) &&
      Boolean(incoming.battle_id) &&
      this.current.battle_id === incoming.battle_id;
    const preserveScoresOnEnd =
      sameBattle &&
      !incoming.cancelled &&
      (incoming.status === 'punish' || incoming.status === 'finished') &&
      incomingScoreTotal === 0 &&
      currentScoreTotal > 0;
    const isNumericOnly = (val: string | null | undefined) => /^\d+$/.test((val ?? '').trim());
    const baseSelf =
      sameBattle &&
      incoming.self &&
      isNumericOnly(incoming.self.username) &&
      this.current.self &&
      !isNumericOnly(this.current.self.username)
        ? {
            ...incoming.self,
            username: this.current.self.username,
            display_name: incoming.self.display_name ?? this.current.self.display_name,
          }
        : (incoming.self ?? (preserveScoresOnEnd ? this.current.self : null));
    const mergedSelf =
      preserveScoresOnEnd && baseSelf && this.current.self
        ? { ...baseSelf, score: this.current.self.score }
        : baseSelf;
    const rawOpponents =
      preserveScoresOnEnd && incoming.opponents.length === 0
        ? this.current.opponents
        : incoming.opponents;
    const mergedOpponents = rawOpponents.map((opp, idx) => {
      const prevOpp = sameBattle
        ? (this.current.opponents.find(
            (p) => normalizeHandle(p.username) && normalizeHandle(p.username) === normalizeHandle(opp.username),
          ) ?? this.current.opponents[idx])
        : undefined;
      let nextOpp = opp;
      if (prevOpp && isNumericOnly(opp.username) && !isNumericOnly(prevOpp.username)) {
        nextOpp = {
          ...nextOpp,
          username: prevOpp.username,
          display_name: opp.display_name ?? prevOpp.display_name,
        };
      }
      if (preserveScoresOnEnd && prevOpp) {
        nextOpp = { ...nextOpp, score: prevOpp.score };
      }
      return nextOpp;
    });
    const recomputedOutcome = preserveScoresOnEnd
      ? computeMatchOutcome(
          incoming.status,
          mergedSelf?.score ?? 0,
          mergedOpponents.reduce((sum, opp) => sum + opp.score, 0),
        )
      : incoming.outcome;

    // Avoid redundant emissions when nothing meaningful changed
    const normalized: MatchSnapshot = {
      ...incoming,
      outcome: recomputedOutcome,
      self: mergedSelf,
      opponents: mergedOpponents,
      challenger: mergedOpponents[0] ?? null,
      streamer_id: this.streamerId,
      updated_at_ms: incomingTs,
      updated_at: incoming.updated_at ?? new Date(incomingTs).toISOString(),
    };

    const opponentsEqual =
      this.current.opponents.length === normalized.opponents.length &&
      this.current.opponents.every((opp, idx) => {
        const nextOpp = normalized.opponents[idx];
        return (
          Boolean(nextOpp) &&
          opp.username === nextOpp!.username &&
          opp.display_name === nextOpp!.display_name &&
          opp.score === nextOpp!.score
        );
      });

    const changed =
      this.current.active !== normalized.active ||
      this.current.source !== normalized.source ||
      this.current.battle_id !== normalized.battle_id ||
      this.current.status !== normalized.status ||
      this.current.mode !== normalized.mode ||
      Boolean(this.current.cancelled) !== Boolean(normalized.cancelled) ||
      this.current.outcome !== normalized.outcome ||
      this.current.started_at !== normalized.started_at ||
      this.current.ends_at !== normalized.ends_at ||
      this.current.duration_seconds !== normalized.duration_seconds ||
      (this.current.self?.score ?? -1) !== (normalized.self?.score ?? -1) ||
      (this.current.self?.username ?? '') !== (normalized.self?.username ?? '') ||
      (this.current.self?.display_name ?? '') !== (normalized.self?.display_name ?? '') ||
      (this.current.challenger?.score ?? -1) !== (normalized.challenger?.score ?? -1) ||
      (this.current.challenger?.username ?? '') !== (normalized.challenger?.username ?? '') ||
      !opponentsEqual;

    const scoreKey = `${normalized.battle_id ?? ''}|${normalized.self?.score ?? 0}|${normalized.opponents.map((o) => o.score).join(',')}`;
    if (scoreKey !== this.lastScoreKey) {
      this.lastScoreKey = scoreKey;
      this.lastScoreChangeMs = nowMs;
    }

    this.current = normalized;
    if (normalized.source === 'webcast') {
      this.lastWebcastMs = nowMs;
    }

    if (changed) {
      this.onChange?.(this.getSnapshot());
    }
    return changed;
  }

  isVisible(nowMs = Date.now()): boolean {
    return isMatchVisible(this.current, nowMs, this.finishGraceMs);
  }
}
