import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import * as Layer from 'effect/Layer';
import * as Socket from 'effect/socket/Socket';
import * as Stream from 'effect/Stream';
import type { Logger } from 'pino';
import { decodeLiveEvent, LiveConnection, TikTokWeb, type LiveEvent } from 'tiklive/core';
import type { ChatMessage } from '../../overlays/chat-service.js';
import type { WebcastMatchEvent } from './live-room-client.js';
import {
  decodeRawLinkMicArmies,
  decodeRawLinkMicBattleRef,
  type DecodedArmiesTeam,
} from './proto-battle.js';

export interface DirectWebcastClientOptions {
  handle: string;
  roomId: string;
  logger: Logger;
  /** Optional Netscape cookie header (for 18+ rooms), sent directly to TikTok. */
  cookieHeader?: string | null;
  onConnected?: (roomId: string) => void;
  onChatHistory?: (msg: ChatMessage) => void;
  onChatMessage?: (msg: ChatMessage) => void;
  onGift?: (gift: { username: string; giftName: string; coins: number; count: number }) => void;
  onViewerUpdate?: (viewers: number) => void;
  onMatchEvent?: (event: WebcastMatchEvent) => void;
  onStreamEnd?: () => void;
  onDisconnected?: (reason?: string) => void;
  onError?: (error: Error) => void;
}

function mergeCookieHeaders(baseCookie: string, sessionCookie: string): string {
  const extras = sessionCookie
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part.length > 0 && !/^ttwid=/i.test(part));
  if (extras.length === 0) return baseCookie;
  return baseCookie ? `${baseCookie}; ${extras.join('; ')}` : extras.join('; ');
}

function buildConnectionLayer(cookieHeader?: string | null): ReturnType<typeof LiveConnection.layer> {
  const cleanCookie = cookieHeader?.trim();
  if (!cleanCookie || typeof TikTokWeb?.layer !== 'function') {
    return LiveConnection.layer();
  }
  const wsLayer = Layer.succeed(Socket.WebSocketConstructor)((url, wsOptions) => {
    const clientOpts =
      wsOptions && typeof wsOptions === 'object' && !Array.isArray(wsOptions)
        ? (wsOptions as Socket.WebSocketClientOptions)
        : undefined;
    const baseHeaders = clientOpts?.headers ?? {};
    const existingCookie =
      typeof baseHeaders.Cookie === 'string'
        ? baseHeaders.Cookie
        : typeof baseHeaders.cookie === 'string'
          ? baseHeaders.cookie
          : '';
    const mergedCookie = mergeCookieHeaders(existingCookie, cleanCookie);
    const mergedOptions: Socket.WebSocketClientOptions = {
      ...clientOpts,
      headers: {
        ...baseHeaders,
        Cookie: mergedCookie,
      },
    };
    // Node 22+ native WebSocket accepts `{ headers }` at runtime even though DOM lib types list protocols.
    return new globalThis.WebSocket(url, mergedOptions as unknown as string | string[]) as unknown as Socket.WebSocketLike;
  });
  return Layer.mergeAll(TikTokWeb.layer(), wsLayer) as ReturnType<typeof LiveConnection.layer>;
}

/**
 * Direct sign-server-free TikTok Live WebSocket client backed by `tiklive/core`
 * (Option C: primary Webcast transport without EulerStream).
 */
export class DirectWebcastClient {
  private readonly options: DirectWebcastClientOptions;
  private fiber?: Fiber.Fiber<void, never>;
  private stopped = false;
  private readonly knownUsers = new Map<string, { username: string; displayName: string | null }>();
  private readonly rawHandledScoreIds = new Set<string>();
  private readonly seenRawMsgIds = new Set<string>();
  private readonly battleCache = new Map<
    string,
    {
      status: 'active' | 'punish' | 'finished';
      durationSeconds: number | null;
      startedAtMs: number | null;
      hosts: Array<{ userId: string; username: string; displayName: string | null }>;
      teamGroups?: Array<string[]>;
      scores: Map<string, number>;
    }
  >();

  constructor(options: DirectWebcastClientOptions) {
    this.options = options;
  }

  start(): void {
    if (this.stopped || this.fiber) return;

    if (typeof globalThis.WebSocket !== 'function') {
      const err = new Error('Direkter TikTok-WebSocket benötigt Node.js >= 22 (globales WebSocket)');
      this.options.onError?.(err);
      this.options.onDisconnected?.(err.message);
      return;
    }

    let endedWithError = false;
    const stream = LiveConnection.connect(this.options.handle, {
      roomId: this.options.roomId,
      includeRaw: true,
      reconnect: false,
    }).pipe(
      Stream.tap((evt) =>
        Effect.sync(() => {
          if (this.stopped) return;
          if (evt._tag === 'Connected') {
            if (evt.room?.owner) {
              this.rememberUser(
                evt.room.owner.userId,
                evt.room.owner.uniqueId,
                evt.room.owner.nickname,
              );
            }
            this.options.onConnected?.(evt.roomId || this.options.roomId);
          } else if (evt._tag === 'Raw') {
            this.handleRawMessage(evt.message);
          } else if (evt._tag === 'Event') {
            this.handleLiveEvent(evt.event);
          } else if (evt._tag === 'Disconnected') {
            if (evt.reason === 'streamEnd') {
              this.options.onStreamEnd?.();
            } else {
              this.options.onDisconnected?.(evt.detail ?? evt.reason);
            }
          }
        }),
      ),
      Stream.runDrain,
      Effect.catch((err: unknown) =>
        Effect.sync(() => {
          if (this.stopped) return;
          endedWithError = true;
          const error =
            err instanceof Error
              ? err
              : new Error(typeof err === 'string' ? err : JSON.stringify(err));
          this.options.onError?.(error);
          this.options.onDisconnected?.(error.message);
        }),
      ),
      Effect.ensuring(
        Effect.sync(() => {
          this.fiber = undefined;
          if (!this.stopped && !endedWithError) {
            this.options.onDisconnected?.();
          }
        }),
      ),
      Effect.provide(buildConnectionLayer(this.options.cookieHeader)),
    );

    this.fiber = Effect.runFork(stream);
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    const active = this.fiber;
    this.fiber = undefined;
    if (active) {
      void Effect.runPromise(Fiber.interrupt(active)).catch((err: unknown) => {
        this.options.logger.debug(
          { handle: this.options.handle, err },
          'Direkt-WebSocket-Unterbrechung fehlgeschlagen',
        );
      });
    }
  }

  private handleLiveEvent(event: LiveEvent, history = false): void {
    if (event.type === 'chat') {
      const text = event.comment.trim();
      if (!text) return;
      const username = event.user.uniqueId || event.user.nickname || 'Gast';
      const displayName = event.user.nickname || username;
      this.rememberUser(event.user.userId, event.user.uniqueId, event.user.nickname);
      const id = event.msgId || `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const timestamp =
        Number.isFinite(event.timestamp) && event.timestamp > 0
          ? new Date(event.timestamp)
          : undefined;
      const deliver = history ? this.options.onChatHistory : this.options.onChatMessage;
      deliver?.({
        id,
        username,
        displayName,
        text,
        receivedAt: new Date(),
        timestamp,
      });
      return;
    }

    if (event.type === 'viewers') {
      const viewerCount = Number(event.viewerCount);
      if (Number.isFinite(viewerCount) && viewerCount >= 0) {
        this.options.onViewerUpdate?.(viewerCount);
      }
      return;
    }

    if (event.type === 'gift') {
      const username = event.user.nickname || event.user.uniqueId || 'Supporter';
      const giftName = event.giftName || 'Geschenk';
      const coins = Number(event.diamondCount || 1);
      const count = Number(event.repeatCount || 1);
      this.rememberUser(event.user.userId, event.user.uniqueId, event.user.nickname);
      this.options.onGift?.({ username, giftName, coins, count });
      return;
    }

    if (event.type === 'battle' && this.options.onMatchEvent) {
      this.handleBattleEvent(event);
      return;
    }

    if (event.type === 'battleScore' && this.options.onMatchEvent) {
      if (event.msgId && this.rawHandledScoreIds.has(event.msgId)) {
        this.rawHandledScoreIds.delete(event.msgId);
        return;
      }
      if (event.teams.length === 0) return;
      this.handleBattleScoreEvent(event);
    }
  }

  private rememberBounded(set: Set<string>, id: string): void {
    set.add(id);
    if (set.size > 1000) {
      const oldest = set.values().next().value;
      if (oldest !== undefined) set.delete(oldest);
    }
  }

  private handleRawMessage(raw: {
    method: string;
    msgId: string;
    isHistory: boolean;
    payload: Uint8Array;
  }): void {
    if (raw.isHistory) {
      if (raw.method !== 'WebcastChatMessage' || !this.options.onChatHistory) return;
      let event: LiveEvent | undefined;
      try {
        event = decodeLiveEvent(raw);
      } catch {
        return;
      }
      if (event?.type === 'chat') this.handleLiveEvent(event, true);
      return;
    }
    if (!this.options.onMatchEvent) return;
    if (raw.msgId) {
      if (this.seenRawMsgIds.has(raw.msgId)) return;
      this.rememberBounded(this.seenRawMsgIds, raw.msgId);
    }

    if (raw.method === 'WebcastLinkMicArmies') {
      const decoded = decodeRawLinkMicArmies(raw.payload);
      if (!decoded || !decoded.hasTeamArmies || decoded.teams.length === 0) return;
      if (raw.msgId) {
        this.rememberBounded(this.rawHandledScoreIds, raw.msgId);
      }
      this.applyDecodedArmies(
        decoded.battleId,
        decoded.reason,
        decoded.timestamp,
        decoded.teams,
        decoded.is2v2,
      );
      return;
    }

    if (raw.method === 'WebcastLinkMicBattlePunishFinish') {
      const ref = decodeRawLinkMicBattleRef(raw.payload);
      if (!ref) return;
      const cached = this.battleCache.get(ref.battleId);
      if (!cached || cached.status === 'finished') return;
      cached.status = 'finished';
      const selfNorm = this.normalizeSelfHandle();
      const hosts = cached.hosts.map((h) => ({ ...h, score: cached.scores.get(h.userId) ?? 0 }));
      const selfEntry =
        hosts.find((h) => h.username.replace(/^@+/, '').toLowerCase() === selfNorm) ??
        hosts[0] ??
        null;
      const opponents = hosts
        .filter((h) => h !== selfEntry)
        .map(({ username, displayName, score }) => ({ username, displayName, score }));
      this.options.onMatchEvent({
        kind: 'punish_finish',
        battleId: ref.battleId,
        status: 'finished',
        durationSeconds: cached.durationSeconds,
        startedAtMs: cached.startedAtMs,
        updatedAtMs: Math.min(Date.now(), ref.timestamp),
        self: selfEntry
          ? { username: selfEntry.username, displayName: selfEntry.displayName, score: selfEntry.score }
          : null,
        opponents,
      });
    }
  }

  private rememberUser(userId: string, uniqueId: string, nickname: string): void {
    const id = userId.trim();
    const cleanHandle = uniqueId.trim().replace(/^@+/, '');
    if (!id || !cleanHandle) return;
    if (!this.knownUsers.has(id) && this.knownUsers.size >= 500) {
      const oldest = this.knownUsers.keys().next().value;
      if (oldest) this.knownUsers.delete(oldest);
    }
    this.knownUsers.set(id, {
      username: cleanHandle,
      displayName: nickname.trim() || null,
    });
  }

  private normalizeSelfHandle(): string {
    return this.options.handle.trim().replace(/^@+/, '').toLowerCase();
  }

  private handleBattleEvent(event: Extract<LiveEvent, { type: 'battle' }>): void {
    const battleId = event.battleId.trim();
    if (!battleId) return;
    const prev = this.battleCache.get(battleId);
    const isCancelAction =
      event.action === 'cutShort' ||
      event.action === 'cancel' ||
      event.action === 'leaveLinkMic';
    const isCancelled =
      isCancelAction &&
      (event.action === 'cutShort' || Boolean(prev && prev.status !== 'finished'));
    const isFinished =
      event.status === 'finished' ||
      event.status === 'punishFinished' ||
      event.action === 'finish' ||
      isCancelled;
    const isPunish = event.status === 'punishStarted';
    const isStarted = event.status === 'started' || event.action === 'open';
    if (!isFinished && !isPunish && !isStarted) return;

    const status: 'active' | 'punish' | 'finished' = isFinished
      ? 'finished'
      : isPunish
        ? 'punish'
        : 'active';
    const hosts = event.hosts.map((h) => {
      this.rememberUser(h.user.userId, h.user.uniqueId, h.user.nickname);
      const known = this.knownUsers.get(h.user.userId);
      const username =
        h.user.uniqueId.trim().replace(/^@+/, '') ||
        known?.username ||
        h.user.nickname.trim() ||
        '';
      return {
        userId: h.user.userId,
        username,
        displayName: h.user.nickname.trim() || known?.displayName || null,
        score: typeof h.score === 'number' && Number.isFinite(h.score) ? Math.max(0, Math.round(h.score)) : 0,
      };
    }).filter((h) => Boolean(h.username));

    const durationSeconds =
      Number.isFinite(event.durationSeconds) && event.durationSeconds > 0
        ? Math.round(event.durationSeconds)
        : (prev?.durationSeconds ?? null);
    const startedAtMs =
      typeof event.startedAt === 'number' && Number.isFinite(event.startedAt) && event.startedAt > 0
        ? (event.startedAt < 1_000_000_000_000 ? Math.round(event.startedAt * 1000) : Math.round(event.startedAt))
        : (prev?.startedAtMs ?? null);

    const cachedScores = new Map(prev?.scores);
    for (const h of hosts) {
      if (h.score > 0 || !cachedScores.has(h.userId)) {
        cachedScores.set(h.userId, Math.max(h.score, cachedScores.get(h.userId) ?? 0));
      }
    }

    if (hosts.length > 0 || !prev) {
      this.battleCache.set(battleId, {
        status,
        durationSeconds,
        startedAtMs,
        hosts: (hosts.length > 0 ? hosts : prev?.hosts ?? []).map(({ userId, username, displayName }) => ({
          userId,
          username,
          displayName,
        })),
        teamGroups: prev?.teamGroups,
        scores: cachedScores,
      });
      if (this.battleCache.size > 16) {
        const oldest = this.battleCache.keys().next().value;
        if (oldest) this.battleCache.delete(oldest);
      }
    } else if (prev) {
      prev.status = status;
    }

    const incomingScoreTotal = hosts.reduce((sum, h) => sum + h.score, 0);
    const shouldRestoreCachedScores =
      !isCancelled && (isFinished || isPunish) && incomingScoreTotal === 0 && cachedScores.size > 0;
    const effectiveHosts =
      hosts.length > 0
        ? hosts.map((h) => ({
            ...h,
            score: shouldRestoreCachedScores ? (cachedScores.get(h.userId) ?? h.score) : h.score,
          }))
        : (prev?.hosts ?? []).map((h) => ({
            ...h,
            score: shouldRestoreCachedScores ? (cachedScores.get(h.userId) ?? 0) : 0,
          }));

    if (!isFinished && effectiveHosts.length < 2) return;

    const selfNorm = this.normalizeSelfHandle();
    const teamGroups = prev?.teamGroups;
    if (teamGroups && teamGroups.length === 2 && effectiveHosts.length >= 3) {
      const byId = new Map(effectiveHosts.map((h) => [h.userId, h]));
      const g0 = teamGroups[0]!.map((id) => byId.get(id)).filter((h): h is NonNullable<typeof h> => Boolean(h));
      const g1 = teamGroups[1]!.map((id) => byId.get(id)).filter((h): h is NonNullable<typeof h> => Boolean(h));
      const g0HasSelf = g0.some((h) => h.username.replace(/^@+/, '').toLowerCase() === selfNorm);
      const myGroup = g0HasSelf ? g0 : g1;
      const oppGroup = g0HasSelf ? g1 : g0;
      const selfMember =
        myGroup.find((h) => h.username.replace(/^@+/, '').toLowerCase() === selfNorm) ?? myGroup[0];
      const oppMember = oppGroup[0];
      if (selfMember && oppMember) {
        const now = Date.now();
        const rawTs =
          Number.isFinite(event.timestamp) && event.timestamp > 0 ? Math.round(event.timestamp) : now;
        this.options.onMatchEvent?.({
          kind: isFinished ? 'punish_finish' : 'battle',
          battleId,
          status,
          mode: '2v2',
          ...(isCancelled ? { cancelled: true } : {}),
          durationSeconds,
          startedAtMs,
          updatedAtMs: Math.min(now, rawTs),
          self: {
            username: selfMember.username,
            displayName: myGroup.map((h) => h.displayName || h.username).join(' & '),
            score: Math.max(...myGroup.map((h) => h.score), 0),
          },
          opponents: [
            {
              username: oppMember.username,
              displayName: oppGroup.map((h) => h.displayName || h.username).join(' & '),
              score: Math.max(...oppGroup.map((h) => h.score), 0),
            },
          ],
        });
        return;
      }
    }

    const selfEntry =
      effectiveHosts.find((h) => h.username.replace(/^@+/, '').toLowerCase() === selfNorm) ??
      effectiveHosts[0] ??
      null;
    const opponents = effectiveHosts
      .filter((h) => h !== selfEntry)
      .map(({ username, displayName, score }) => ({ username, displayName, score }));

    const now = Date.now();
    const rawTs =
      Number.isFinite(event.timestamp) && event.timestamp > 0 ? Math.round(event.timestamp) : now;
    this.options.onMatchEvent?.({
      kind: isFinished ? 'punish_finish' : 'battle',
      battleId,
      status,
      mode: opponents.length > 1 ? 'team' : opponents.length === 1 ? '1v1' : undefined,
      ...(isCancelled ? { cancelled: true } : {}),
      durationSeconds,
      startedAtMs,
      updatedAtMs: Math.min(now, rawTs),
      self: selfEntry
        ? { username: selfEntry.username, displayName: selfEntry.displayName, score: selfEntry.score }
        : null,
      opponents,
    });
  }

  private handleBattleScoreEvent(event: Extract<LiveEvent, { type: 'battleScore' }>): void {
    const battleId = event.battleId.trim();
    if (!battleId || event.teams.length === 0) return;

    const teams: DecodedArmiesTeam[] = event.teams.map((team) => {
      const directScore = Number.isFinite(team.score) ? Math.max(0, Math.round(team.score)) : 0;
      const gifterScore =
        directScore > 0
          ? directScore
          : team.topGifters.reduce(
              (sum, g) => sum + (Number.isFinite(g.score) && g.score > 0 ? Math.round(g.score) : 0),
              0,
            );
      return {
        teamId: team.hostUserId,
        teamScore: gifterScore,
        members: [{ hostUserId: team.hostUserId, score: gifterScore }],
      };
    });

    const rawTs =
      Number.isFinite(event.timestamp) && event.timestamp > 0 ? Math.round(event.timestamp) : Date.now();
    this.applyDecodedArmies(battleId, event.reason, rawTs, teams, false);
  }

  private applyDecodedArmies(
    battleId: string,
    reason: 'scoreUpdate' | 'battleEnd' | 'other',
    timestamp: number,
    teams: DecodedArmiesTeam[],
    is2v2: boolean,
  ): void {
    if (!battleId || teams.length === 0) return;
    const cached = this.battleCache.get(battleId);
    const status: 'active' | 'punish' | 'finished' =
      reason === 'battleEnd' ? 'finished' : (cached?.status ?? 'active');
    if (cached) {
      cached.status = status;
      for (const team of teams) {
        for (const m of team.members) {
          const score = m.score > 0 ? m.score : team.teamScore;
          if (score > 0 || !cached.scores.has(m.hostUserId)) {
            cached.scores.set(m.hostUserId, Math.max(score, cached.scores.get(m.hostUserId) ?? 0));
          }
        }
      }
    }

    const hostById = new Map((cached?.hosts ?? []).map((h) => [h.userId, h]));
    const resolveHost = (userId: string) => {
      const existing = hostById.get(userId);
      if (existing) return existing;
      const known = this.knownUsers.get(userId);
      if (!known?.username) return null;
      const added = { userId, username: known.username, displayName: known.displayName };
      if (cached) cached.hosts.push(added);
      hostById.set(userId, added);
      return added;
    };

    const selfNorm = this.normalizeSelfHandle();
    const now = Date.now();

    if (is2v2 && teams.length === 2) {
      const resolvedTeams = teams.map((team) => {
        const resolvedMembers = team.members
          .map((m) => resolveHost(m.hostUserId))
          .filter((h): h is NonNullable<typeof h> => Boolean(h));
        return { team, members: resolvedMembers };
      });
      if (resolvedTeams.every((t) => t.members.length > 0)) {
        if (cached) {
          cached.teamGroups = resolvedTeams.map((t) => t.members.map((m) => m.userId));
        }
        const t0HasSelf = resolvedTeams[0]!.members.some(
          (m) => m.username.replace(/^@+/, '').toLowerCase() === selfNorm,
        );
        const myTeam = t0HasSelf ? resolvedTeams[0]! : resolvedTeams[1]!;
        const oppTeam = t0HasSelf ? resolvedTeams[1]! : resolvedTeams[0]!;
        const selfMember =
          myTeam.members.find((m) => m.username.replace(/^@+/, '').toLowerCase() === selfNorm) ??
          myTeam.members[0]!;
        const oppMember = oppTeam.members[0]!;
        this.options.onMatchEvent?.({
          kind: 'armies',
          battleId,
          status,
          mode: '2v2',
          durationSeconds: cached?.durationSeconds ?? null,
          startedAtMs: cached?.startedAtMs ?? null,
          updatedAtMs: Math.min(now, timestamp),
          self: {
            username: selfMember.username,
            displayName: myTeam.members.map((m) => m.displayName || m.username).join(' & '),
            score: myTeam.team.teamScore,
          },
          opponents: [
            {
              username: oppMember.username,
              displayName: oppTeam.members.map((m) => m.displayName || m.username).join(' & '),
              score: oppTeam.team.teamScore,
            },
          ],
        });
        return;
      }
    }

    const scoreById = new Map<string, number>();
    const orderedMemberIds: string[] = [];
    for (const team of teams) {
      for (const m of team.members) {
        scoreById.set(m.hostUserId, m.score > 0 ? m.score : team.teamScore);
        orderedMemberIds.push(m.hostUserId);
      }
    }

    const participants: Array<{ username: string; displayName: string | null; score: number }> = [];
    if (cached?.hosts.length) {
      const seenIds = new Set<string>();
      for (const h of cached.hosts) {
        seenIds.add(h.userId);
        participants.push({
          username: h.username,
          displayName: h.displayName,
          score: scoreById.get(h.userId) ?? 0,
        });
      }
      for (const userId of orderedMemberIds) {
        if (seenIds.has(userId)) continue;
        const added = resolveHost(userId);
        if (!added) continue;
        seenIds.add(userId);
        participants.push({
          username: added.username,
          displayName: added.displayName,
          score: scoreById.get(userId) ?? 0,
        });
      }
    } else {
      for (const userId of orderedMemberIds) {
        const host = this.knownUsers.get(userId);
        // Never emit raw numeric TikTok user IDs when usernames are not yet known.
        if (!host?.username) return;
        participants.push({
          username: host.username,
          displayName: host.displayName ?? null,
          score: scoreById.get(userId) ?? 0,
        });
      }
    }

    if (participants.length === 0) return;

    const selfEntry =
      participants.find((p) => p.username.replace(/^@+/, '').toLowerCase() === selfNorm) ??
      participants[0] ??
      null;
    const opponents = participants.filter((p) => p !== selfEntry);

    this.options.onMatchEvent?.({
      kind: 'armies',
      battleId,
      status,
      mode: opponents.length > 1 ? 'team' : opponents.length === 1 ? '1v1' : undefined,
      durationSeconds: cached?.durationSeconds ?? null,
      startedAtMs: cached?.startedAtMs ?? null,
      updatedAtMs: Math.min(now, timestamp),
      self: selfEntry,
      opponents,
    });
  }
}
