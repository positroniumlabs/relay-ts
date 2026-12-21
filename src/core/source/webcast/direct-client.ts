import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import * as Layer from 'effect/Layer';
import * as Socket from 'effect/socket/Socket';
import * as Stream from 'effect/Stream';
import type { Logger } from 'pino';
import { LiveConnection, TikTokWeb, type LiveEvent } from 'tiklive/core';
import type { ChatMessage } from '../../overlays/chat-service.js';
import type { WebcastMatchEvent } from './live-room-client.js';

export interface DirectWebcastClientOptions {
  handle: string;
  roomId: string;
  logger: Logger;
  /** Optional Netscape cookie header (for 18+ rooms), sent directly to TikTok. */
  cookieHeader?: string | null;
  onConnected?: (roomId: string) => void;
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
  private readonly battleCache = new Map<
    string,
    {
      status: 'active' | 'punish' | 'finished';
      durationSeconds: number | null;
      startedAtMs: number | null;
      hosts: Array<{ userId: string; username: string; displayName: string | null }>;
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
      reconnect: false,
    }).pipe(
      Stream.tap((evt) =>
        Effect.sync(() => {
          if (this.stopped) return;
          if (evt._tag === 'Connected') {
            this.options.onConnected?.(evt.roomId || this.options.roomId);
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

  private handleLiveEvent(event: LiveEvent): void {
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
      this.options.onChatMessage?.({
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
      this.handleBattleScoreEvent(event);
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
    const isFinished =
      event.status === 'finished' ||
      event.status === 'punishFinished' ||
      event.action === 'finish' ||
      event.action === 'cutShort';
    const isPunish = event.status === 'punishStarted';
    const isStarted = event.status === 'started' || event.action === 'open';
    if (!isFinished && !isPunish && !isStarted) return;

    const status: 'active' | 'punish' | 'finished' = isFinished
      ? 'finished'
      : isPunish
        ? 'punish'
        : 'active';
    const battleId = event.battleId.trim();
    if (!battleId) return;

    const prev = this.battleCache.get(battleId);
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
      });
      if (this.battleCache.size > 16) {
        const oldest = this.battleCache.keys().next().value;
        if (oldest) this.battleCache.delete(oldest);
      }
    } else if (prev) {
      prev.status = status;
    }

    const effectiveHosts =
      hosts.length > 0
        ? hosts
        : (prev?.hosts ?? []).map((h) => ({ ...h, score: 0 }));

    if (!isFinished && effectiveHosts.length < 2) return;

    const selfNorm = this.normalizeSelfHandle();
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
    if (!battleId) return;
    const cached = this.battleCache.get(battleId);
    const status: 'active' | 'punish' | 'finished' =
      event.reason === 'battleEnd' ? 'finished' : (cached?.status ?? 'active');
    if (cached) cached.status = status;

    const hostById = new Map((cached?.hosts ?? []).map((h) => [h.userId, h]));
    const scoreById = new Map<string, number>();
    for (const team of event.teams) {
      const directScore = Number.isFinite(team.score) ? Math.max(0, Math.round(team.score)) : 0;
      const gifterScore =
        directScore > 0
          ? directScore
          : team.topGifters.reduce(
              (sum, g) => sum + (Number.isFinite(g.score) && g.score > 0 ? Math.round(g.score) : 0),
              0,
            );
      scoreById.set(team.hostUserId, gifterScore);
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
      // Include late-joining hosts present in event.teams if their handle is already known.
      for (const team of event.teams) {
        if (seenIds.has(team.hostUserId)) continue;
        const known = this.knownUsers.get(team.hostUserId);
        if (!known?.username) continue;
        seenIds.add(team.hostUserId);
        cached.hosts.push({
          userId: team.hostUserId,
          username: known.username,
          displayName: known.displayName,
        });
        participants.push({
          username: known.username,
          displayName: known.displayName,
          score: scoreById.get(team.hostUserId) ?? 0,
        });
      }
    } else {
      for (const team of event.teams) {
        const host = hostById.get(team.hostUserId) ?? this.knownUsers.get(team.hostUserId);
        // Never emit raw numeric TikTok user IDs when usernames are not yet known
        // (e.g. joining mid-battle before a BattleEvent or TokTracker payload arrives).
        if (!host?.username) return;
        participants.push({
          username: host.username,
          displayName: host.displayName ?? null,
          score: scoreById.get(team.hostUserId) ?? 0,
        });
      }
    }

    const selfNorm = this.normalizeSelfHandle();
    const selfEntry =
      participants.find((p) => p.username.replace(/^@+/, '').toLowerCase() === selfNorm) ??
      participants[0] ??
      null;
    const opponents = participants.filter((p) => p !== selfEntry);

    const now = Date.now();
    const rawTs =
      Number.isFinite(event.timestamp) && event.timestamp > 0 ? Math.round(event.timestamp) : now;
    this.options.onMatchEvent?.({
      kind: 'armies',
      battleId,
      status,
      durationSeconds: cached?.durationSeconds ?? null,
      startedAtMs: cached?.startedAtMs ?? null,
      updatedAtMs: Math.min(now, rawTs),
      self: selfEntry,
      opponents,
    });
  }
}
