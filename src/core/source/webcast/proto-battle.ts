/**
 * Lightweight protobuf wire-format decoder for TikTok live battle frames
 * not (yet) unpacked by `tiklive/core`, notably `WebcastLinkMicArmies`
 * field 14 (`teamArmies`, used by 1v1v1 / 1v1v1v1 / 2v2 matches) and
 * `WebcastLinkMicBattlePunishFinish`.
 */

const WireType = {
  Varint: 0,
  Fixed64: 1,
  LengthDelimited: 2,
  Fixed32: 5,
} as const;

type FieldValue = bigint | Uint8Array;

export class RawProtoReader {
  private readonly fields = new Map<number, FieldValue[]>();

  private constructor() {}

  static decode(buffer: Uint8Array): RawProtoReader | null {
    const reader = new RawProtoReader();
    let pos = 0;

    const readVarint = (): bigint => {
      let result = 0n;
      let shift = 0n;
      while (pos < buffer.length) {
        const byte = buffer[pos++]!;
        result |= BigInt(byte & 127) << shift;
        if ((byte & 128) === 0) return result;
        shift += 7n;
        if (shift > 70n) throw new Error('varint overflow');
      }
      throw new Error('truncated varint');
    };

    try {
      while (pos < buffer.length) {
        const tag = Number(readVarint());
        const field = tag >>> 3;
        const wire = tag & 7;
        if (field <= 0) return null;

        let value: FieldValue;
        switch (wire) {
          case WireType.Varint:
            value = readVarint();
            break;
          case WireType.Fixed64:
            if (pos + 8 > buffer.length) return null;
            pos += 8;
            value = 0n;
            break;
          case WireType.Fixed32:
            if (pos + 4 > buffer.length) return null;
            pos += 4;
            value = 0n;
            break;
          case WireType.LengthDelimited: {
            const len = Number(readVarint());
            if (!Number.isSafeInteger(len) || len < 0 || pos + len > buffer.length) {
              return null;
            }
            value = buffer.subarray(pos, pos + len);
            pos += len;
            break;
          }
          default:
            return null;
        }

        const list = reader.fields.get(field);
        if (list) list.push(value);
        else reader.fields.set(field, [value]);
      }
      return pos === buffer.length ? reader : null;
    } catch {
      return null;
    }
  }

  num(field: number): number {
    const list = this.fields.get(field);
    const v = list?.[list.length - 1];
    return typeof v === 'bigint' ? Number(BigInt.asIntN(64, v)) : 0;
  }

  id(field: number): string {
    const list = this.fields.get(field);
    const v = list?.[list.length - 1];
    return typeof v === 'bigint' ? BigInt.asIntN(64, v).toString() : '';
  }

  msg(field: number): RawProtoReader | null {
    const list = this.fields.get(field);
    const v = list?.[list.length - 1];
    return v instanceof Uint8Array ? RawProtoReader.decode(v) : null;
  }

  msgs(field: number): RawProtoReader[] {
    const out: RawProtoReader[] = [];
    for (const v of this.fields.get(field) ?? []) {
      if (v instanceof Uint8Array) {
        const sub = RawProtoReader.decode(v);
        if (sub) out.push(sub);
      }
    }
    return out;
  }
}

export interface DecodedArmiesTeam {
  teamId: string;
  teamScore: number;
  members: Array<{ hostUserId: string; score: number }>;
}

export interface DecodedRawArmies {
  battleId: string;
  reason: 'scoreUpdate' | 'battleEnd' | 'other';
  timestamp: number;
  hasTeamArmies: boolean;
  is2v2: boolean;
  teams: DecodedArmiesTeam[];
}

function normalizeProtoTimestamp(createTime: number, fallbackNow: number): number {
  if (!Number.isFinite(createTime) || createTime <= 0) return fallbackNow;
  return createTime < 1_000_000_000_000 ? Math.round(createTime * 1000) : Math.round(createTime);
}

/**
 * Decodes `WebcastLinkMicArmies` directly from raw protobuf bytes, extracting
 * both field 3 (`armies`, 1v1) and field 14 (`teamArmies`, 1v1v1/1v1v1v1/2v2).
 */
export function decodeRawLinkMicArmies(
  payload: Uint8Array,
  nowMs = Date.now(),
): DecodedRawArmies | null {
  const root = RawProtoReader.decode(payload);
  if (!root) return null;

  const battleId = root.id(2);
  if (!battleId) return null;

  const common = root.msg(1);
  const timestamp = normalizeProtoTimestamp(common?.num(4) ?? 0, nowMs);
  const reasonNum = root.num(7);
  const reason: DecodedRawArmies['reason'] =
    reasonNum === 1 ? 'scoreUpdate' : reasonNum === 2 ? 'battleEnd' : 'other';

  const teamArmiesEntries = root.msgs(14);
  if (teamArmiesEntries.length > 0) {
    const teams: DecodedArmiesTeam[] = [];
    for (const entry of teamArmiesEntries) {
      const teamId = entry.id(1);
      const rawTeamTotal = Math.max(0, entry.num(3));
      const gifterSum = entry
        .msgs(4)
        .reduce((sum, army) => sum + Math.max(0, army.num(2)), 0);
      const teamScore = rawTeamTotal > 0 ? rawTeamTotal : gifterSum;

      const members = entry
        .msgs(2)
        .map((tu) => ({
          hostUserId: tu.id(1),
          score: Math.max(0, tu.num(2)),
        }))
        .filter((m) => Boolean(m.hostUserId));

      if (members.length === 0 && teamId) {
        members.push({ hostUserId: teamId, score: teamScore });
      } else if (members.length === 1 && members[0]!.score === 0 && teamScore > 0) {
        members[0]!.score = teamScore;
      }

      if (members.length > 0) {
        teams.push({ teamId, teamScore, members });
      }
    }

    const is2v2 = teams.length === 2 && teams.some((t) => t.members.length >= 2);
    return {
      battleId,
      reason,
      timestamp,
      hasTeamArmies: true,
      is2v2,
      teams,
    };
  }

  // Legacy field 3 (`map<int64, BattleUserArmies>`)
  const mapTeams: DecodedArmiesTeam[] = [];
  for (const mapEntry of root.msgs(3)) {
    const hostUserId = mapEntry.id(1);
    const armies = mapEntry.msg(2);
    if (!hostUserId || !armies) continue;
    const directScore = Math.max(0, armies.num(2));
    const gifterSum = armies
      .msgs(1)
      .reduce((sum, army) => sum + Math.max(0, army.num(2)), 0);
    const score = directScore > 0 ? directScore : gifterSum;
    mapTeams.push({
      teamId: hostUserId,
      teamScore: score,
      members: [{ hostUserId, score }],
    });
  }

  return {
    battleId,
    reason,
    timestamp,
    hasTeamArmies: false,
    is2v2: false,
    teams: mapTeams,
  };
}

/** Extracts `battleId` and timestamp from simple battle lifecycle frames (e.g. PunishFinish). */
export function decodeRawLinkMicBattleRef(
  payload: Uint8Array,
  nowMs = Date.now(),
): { battleId: string; timestamp: number } | null {
  const root = RawProtoReader.decode(payload);
  if (!root) return null;
  const battleId = root.id(2);
  if (!battleId) return null;
  const common = root.msg(1);
  return {
    battleId,
    timestamp: normalizeProtoTimestamp(common?.num(4) ?? 0, nowMs),
  };
}
