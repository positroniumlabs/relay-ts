import type { Logger } from 'pino';
import { TikTokLiveConnection } from 'tiktok-live-connector';
import type { SourceCookieMode } from '../../config/schema.js';
import type { ChatMessage } from '../../overlays/chat-service.js';
import type { TikTokRoomCache } from '../live-cache.js';
import { fetchTikTokRoomPayload, readCookieHeader, readCookieSession } from '../resolver.js';
import { DirectWebcastClient } from './direct-client.js';

export interface WebcastLiveRoomStats {
  roomId: string | null;
  isLive: boolean;
  viewers: number | null;
  title: string | null;
}

export type WebcastMatchEventKind = 'battle' | 'armies' | 'punish_finish';

export interface WebcastMatchEvent {
  kind: WebcastMatchEventKind;
  battleId: string | null;
  status: 'active' | 'punish' | 'finished';
  durationSeconds: number | null;
  startedAtMs: number | null;
  updatedAtMs: number;
  self: { username: string; displayName: string | null; score: number } | null;
  opponents: Array<{ username: string; displayName: string | null; score: number }>;
}

function asRec(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function extractBattleParticipants(
  raw: Record<string, unknown>,
  selfHandle: string,
): {
  self: { username: string; displayName: string | null; score: number } | null;
  opponents: Array<{ username: string; displayName: string | null; score: number }>;
} {
  const normSelf = selfHandle.trim().replace(/^@/, '').toLowerCase();
  const scoresByKey = new Map<string, number>();

  const armiesRaw = raw.armies ?? raw.battleArmies ?? raw.teamArmies;
  if (Array.isArray(armiesRaw)) {
    for (const entry of armiesRaw) {
      const a = asRec(entry);
      if (!a) continue;
      const id = String(a.userId ?? a.hostUserId ?? a.anchorId ?? a.teamId ?? '').trim();
      const score = Number(a.score ?? a.totalDiamondCount ?? a.battleScore ?? 0);
      if (id && Number.isFinite(score) && score >= 0) {
        scoresByKey.set(id, Math.round(score));
      }
    }
  } else if (armiesRaw && typeof armiesRaw === 'object') {
    for (const [key, entry] of Object.entries(armiesRaw as Record<string, unknown>)) {
      const a = asRec(entry);
      const score = Number(a?.score ?? a?.totalDiamondCount ?? a?.battleScore ?? 0);
      if (Number.isFinite(score) && score >= 0) {
        scoresByKey.set(key, Math.round(score));
      }
    }
  }

  const parsed: Array<{ id: string; username: string; displayName: string | null; score: number }> = [];
  const anchorsRaw = raw.anchorsInfo ?? raw.anchorInfo ?? raw.battleUsers;
  if (Array.isArray(anchorsRaw)) {
    for (const entry of anchorsRaw) {
      const info = asRec(entry);
      const user = asRec(info?.user) ?? info;
      if (!user) continue;
      const id = String(info?.userId ?? user.userId ?? user.id ?? '').trim();
      const username = String(user.uniqueId ?? user.displayId ?? user.username ?? id).trim();
      if (!username) continue;
      const displayName =
        typeof user.nickname === 'string' && user.nickname.trim() ? user.nickname.trim() : null;
      const score = scoresByKey.get(id) ?? scoresByKey.get(username) ?? 0;
      parsed.push({ id, username, displayName, score });
    }
  }

  if (parsed.length === 0 && scoresByKey.size > 0) {
    for (const [id, score] of scoresByKey.entries()) {
      parsed.push({ id, username: id, displayName: null, score });
    }
  }

  const self =
    parsed.find((p) => p.username.replace(/^@/, '').toLowerCase() === normSelf) ??
    parsed[0] ??
    null;
  const opponents = parsed
    .filter((p) => p !== self)
    .map(({ username, displayName, score }) => ({ username, displayName, score }));
  const selfOut = self
    ? { username: self.username, displayName: self.displayName, score: self.score }
    : null;
  return { self: selfOut, opponents };
}

export function parseWebcastMatchEvent(
  kind: WebcastMatchEventKind,
  raw: unknown,
  selfHandle: string,
  nowMs = Date.now(),
): WebcastMatchEvent | null {
  const data = asRec(raw);
  if (!data) return null;
  const battleIdRaw = data.battleId ?? data.battle_id ?? asRec(data.battleSettings)?.battleId;
  const battleId = battleIdRaw !== undefined && battleIdRaw !== null && String(battleIdRaw).trim()
    ? String(battleIdRaw).trim()
    : null;
  const settings = asRec(data.battleSettings);
  const durationRaw = Number(settings?.duration ?? data.duration ?? 0);
  const durationSeconds = Number.isFinite(durationRaw) && durationRaw > 0 ? Math.round(durationRaw) : null;
  const startRaw = Number(settings?.startTimeMs ?? data.startTimeMs ?? data.startTime ?? 0);
  const startedAtMs = Number.isFinite(startRaw) && startRaw > 0
    ? (startRaw < 1_000_000_000_000 ? Math.round(startRaw * 1000) : Math.round(startRaw))
    : null;
  const updateRaw = Number(data.updateBattleScoreTime ?? data.timestamp ?? 0);
  const updatedAtMs = Number.isFinite(updateRaw) && updateRaw > 0
    ? (updateRaw < 1_000_000_000_000 ? Math.round(updateRaw * 1000) : Math.round(updateRaw))
    : nowMs;

  const action = Number(data.action ?? 0);
  let status: 'active' | 'punish' | 'finished' = 'active';
  if (kind === 'punish_finish' || action === 4 || action === 5) {
    status = 'finished';
  } else if (action === 2) {
    status = 'punish';
  }

  const { self, opponents } = extractBattleParticipants(data, selfHandle);
  return {
    kind,
    battleId,
    status,
    durationSeconds,
    startedAtMs,
    updatedAtMs,
    self,
    opponents,
  };
}

export interface WebcastLiveRoomOptions {
  handle: string;
  logger: Logger;
  cookiesFile?: string;
  cookieMode?: SourceCookieMode;
  roomCache?: TikTokRoomCache;
  onChatMessage?: (msg: ChatMessage) => void;
  onGift?: (gift: { username: string; giftName: string; coins: number; count: number }) => void;
  onViewerUpdate?: (viewers: number) => void;
  onRoomStats?: (stats: WebcastLiveRoomStats) => void;
  /** Zero-overhead opt-in for #119 battle/match WebSocket events. */
  enableMatchEvents?: boolean;
  onMatchEvent?: (event: WebcastMatchEvent) => void;
}

type LiveConnectionInstance = InstanceType<typeof TikTokLiveConnection> & {
  removeAllListeners: () => void;
  on: (event: string, listener: (...args: unknown[]) => void) => void;
  disconnect: () => Promise<void>;
  connect: (roomId?: string) => Promise<{ roomId?: string }>;
};

export class WebcastLiveRoomClient {
  /** Consecutive not-live polls required before the room is reported offline. */
  private static readonly OFFLINE_POLL_THRESHOLD = 3;
  /** A webcast socket with an event inside this window is considered live. */
  private static readonly WEBCAST_EVENT_GRACE_MS = 120_000;
  private static readonly RATE_LIMIT_COOLDOWN_MS = 10 * 60 * 1000;
  private static readonly DAILY_RATE_LIMIT_COOLDOWN_MS = 30 * 60 * 1000;
  private static readonly BASE_WS_BACKOFF_MS = 30_000;
  private static readonly MAX_WS_BACKOFF_MS = 5 * 60 * 1000;
  /** Shared across streamer switches so EulerStream daily quota cooldown isn't bypassed. */
  private static sharedDailyRateLimitUntil = 0;

  static resetRateLimitCooldown(): void {
    WebcastLiveRoomClient.sharedDailyRateLimitUntil = 0;
  }

  private readonly handle: string;
  private readonly logger: Logger;
  private readonly cookiesFile?: string;
  private readonly cookieMode: SourceCookieMode;
  private readonly roomCache?: TikTokRoomCache;
  private running = false;
  private pollTimer?: NodeJS.Timeout;
  private reconnectTimer?: NodeJS.Timeout;
  private roomId: string | null = null;
  private liveConnection?: LiveConnectionInstance;
  private directConnection?: DirectWebcastClient;
  private isLive = false;
  private roomAgeRestricted = false;
  private directCookieFallback = false;
  private cookieFallbackLogged = false;
  private currentViewers: number | null = null;
  private currentTitle: string | null = null;
  private notLivePolls = 0;
  private lastWebcastEventAt: number | null = null;
  private authWsDisabled = false;
  private lastWsErrorLogAt = 0;
  private lastDirectErrorLogAt = 0;
  private ageWarningLogged = false;
  private sharedCooldownLogged = false;
  private wsCooldownUntil = 0;
  private consecutiveWsFailures = 0;
  private directCooldownUntil = 0;
  private consecutiveDirectFailures = 0;

  private onChatMessage?: (msg: ChatMessage) => void;
  private onGift?: (gift: { username: string; giftName: string; coins: number; count: number }) => void;
  private onViewerUpdate?: (viewers: number) => void;
  private onRoomStats?: (stats: WebcastLiveRoomStats) => void;
  private readonly enableMatchEvents: boolean;
  private readonly onMatchEvent?: (event: WebcastMatchEvent) => void;

  constructor(options: WebcastLiveRoomOptions) {
    this.handle = options.handle.replace(/^@+/, '');
    this.logger = options.logger;
    this.cookiesFile = options.cookiesFile;
    this.cookieMode = options.cookieMode ?? 'fallback';
    this.roomCache = options.roomCache;
    this.onChatMessage = options.onChatMessage;
    this.onGift = options.onGift;
    this.onViewerUpdate = options.onViewerUpdate;
    this.onRoomStats = options.onRoomStats;
    this.enableMatchEvents = Boolean(options.enableMatchEvents && options.onMatchEvent);
    this.onMatchEvent = options.onMatchEvent;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.notLivePolls = 0;
    this.lastWebcastEventAt = null;
    this.authWsDisabled = false;
    this.roomAgeRestricted = false;
    this.directCookieFallback = false;
    this.cookieFallbackLogged = false;
    this.ageWarningLogged = false;
    this.sharedCooldownLogged = false;
    this.wsCooldownUntil = 0;
    this.consecutiveWsFailures = 0;
    this.directCooldownUntil = 0;
    this.consecutiveDirectFailures = 0;
    void this.pollRoomInfo();
    // Poll room info every 15 seconds to update viewer counts / title / live status reliably
    this.pollTimer = setInterval(() => void this.pollRoomInfo(), 15_000);
  }

  stop(): void {
    this.running = false;
    if (this.pollTimer) clearInterval(this.pollTimer);
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.pollTimer = undefined;
    this.reconnectTimer = undefined;
    this.disconnectAllConnections();
  }

  private hasActiveSocket(): boolean {
    return Boolean(this.liveConnection || this.directConnection);
  }

  private disconnectLiveConnection(): void {
    if (this.liveConnection) {
      try {
        this.liveConnection.removeAllListeners();
        void this.liveConnection.disconnect();
      } catch {
        // Best-effort cleanup
      }
      this.liveConnection = undefined;
    }
  }

  private disconnectDirectConnection(): void {
    if (this.directConnection) {
      try {
        this.directConnection.stop();
      } catch {
        // Best-effort cleanup
      }
      this.directConnection = undefined;
    }
  }

  private disconnectAllConnections(): void {
    this.disconnectLiveConnection();
    this.disconnectDirectConnection();
  }

  /**
   * Polls api-live/user/room to get current room status, viewer count and roomId.
   * On live room discovery, connects the real-time WebSocket connection.
   */
  private async pollRoomInfo(): Promise<void> {
    if (!this.running) return;
    try {
      const availableCookie = this.cookiesFile ? readCookieHeader(this.cookiesFile) : null;
      const useCookieInitially =
        this.cookieMode === 'always' ||
        (this.cookieMode === 'fallback' && this.roomAgeRestricted && Boolean(availableCookie));
      let result = await fetchTikTokRoomPayload({
        handle: this.handle,
        cookie: useCookieInitially ? availableCookie : null,
        timeoutMs: 6_000,
        roomCache: this.roomCache,
        cachedRoomId: this.roomId,
      });

      if (
        this.cookieMode === 'fallback' &&
        !useCookieInitially &&
        availableCookie &&
        (!result.ok || !result.payload || this.payloadAgeRestricted(result.payload))
      ) {
        this.logCookieFallback('Room-Info-Poll benötigt Session-Cookie');
        result = await fetchTikTokRoomPayload({
          handle: this.handle,
          cookie: availableCookie,
          timeoutMs: 6_000,
          roomCache: this.roomCache,
          cachedRoomId: this.roomId,
        });
      }

      if (!result.ok || !result.payload || typeof result.payload !== 'object') return;
      const json = result.payload as Record<string, unknown>;
      const data = json.data as Record<string, unknown> | undefined;
      if (!data) return;

      const user = data.user as Record<string, unknown> | undefined;
      const liveRoom = data.liveRoom as Record<string, unknown> | undefined;

      const status = Number(user?.status ?? liveRoom?.status ?? 0);
      const isLive = status === 2;

      // A single not-live result from the unauthenticated poll must not zero
      // the viewer count while the webcast socket still delivers events.
      // Report offline only after consecutive failures, or when the socket is
      // silent. The authoritative offline signal remains the streamEnd event.
      if (isLive) {
        this.notLivePolls = 0;
        this.isLive = true;
      } else if (!this.confirmOfflinePoll()) {
        return;
      }
      const roomIsLive = this.isLive;

      const liveRoomStats = liveRoom?.liveRoomStats as Record<string, unknown> | undefined;
      const rawViewers = roomIsLive
        ? (liveRoom?.userCount ??
          liveRoom?.user_count ??
          liveRoom?.aliveUserCount ??
          liveRoomStats?.userCount ??
          liveRoomStats?.user_count)
        : 0;

      const viewers = !roomIsLive
        ? 0
        : typeof rawViewers === 'number'
          ? rawViewers
          : typeof rawViewers === 'string'
            ? parseInt(rawViewers, 10) || 0
            : null;

      // The unauthenticated poll may return 0 while the webcast socket is
      // already delivering accurate counts; keep the socket authoritative.
      const socketFresh =
        this.hasActiveSocket() &&
        this.lastWebcastEventAt !== null &&
        Date.now() - this.lastWebcastEventAt < WebcastLiveRoomClient.WEBCAST_EVENT_GRACE_MS;
      if (!socketFresh && viewers !== null && viewers >= 0) {
        this.currentViewers = viewers;
        this.onViewerUpdate?.(viewers);
      }

      const title = typeof liveRoom?.title === 'string' ? liveRoom.title.trim() : null;
      if (title) this.currentTitle = title;

      const roomId = user?.roomId ? String(user.roomId) : liveRoom?.roomId ? String(liveRoom.roomId) : null;
      if (roomId) {
        this.roomId = roomId;
        if (roomIsLive) this.roomCache?.rememberRoomId(this.handle, roomId);
      }

      const ageRestricted = Boolean(
        liveRoom?.ageRestricted ?? liveRoom?.age_restricted ?? data?.ageRestricted ?? data?.age_restricted,
      );
      this.roomAgeRestricted = ageRestricted;
      const hasCookieSession = Boolean(this.cookiesFile && readCookieSession(this.cookiesFile));
      if (ageRestricted && !this.ageWarningLogged && !hasCookieSession) {
        this.ageWarningLogged = true;
        this.logger.warn(
          { handle: this.handle, roomId: this.roomId },
          'TikTok 18+-Live-Raum erkannt – ohne TikTok-Session-Cookie kann Webcast-Chat blockiert sein (Konto unter Einstellungen → TikTok-Konten anmelden oder CHAT_API_URL nutzen)',
        );
      }

      this.onRoomStats?.({
        roomId: this.roomId,
        isLive: this.isLive,
        viewers: this.currentViewers,
        title: this.currentTitle,
      });

      // If live and WebSocket not yet connected, initiate connection
      if (roomIsLive && !this.hasActiveSocket() && this.running) {
        this.connectWebSocket(this.roomId);
      } else if (!roomIsLive && this.hasActiveSocket()) {
        this.disconnectAllConnections();
      }
    } catch (err) {
      this.logger.debug({ handle: this.handle, err }, 'Live-Room Info Poll fehlgeschlagen');
    }
  }

  /**
   * Decide whether a not-live poll should be reported. False while the
   * webcast socket has delivered an event recently or the consecutive
   * not-live count is below the threshold; the caller keeps its state.
   */
  private confirmOfflinePoll(): boolean {
    if (
      this.hasActiveSocket() &&
      this.lastWebcastEventAt !== null &&
      Date.now() - this.lastWebcastEventAt < WebcastLiveRoomClient.WEBCAST_EVENT_GRACE_MS
    ) {
      this.notLivePolls = 0;
      return false;
    }
    this.notLivePolls += 1;
    const confirmed = this.notLivePolls >= WebcastLiveRoomClient.OFFLINE_POLL_THRESHOLD;
    if (confirmed) this.isLive = false;
    return confirmed;
  }

  private effectiveCooldownUntil(): number {
    return Math.max(this.wsCooldownUntil, WebcastLiveRoomClient.sharedDailyRateLimitUntil);
  }

  private emitViewerUpdate(viewerCount: number): void {
    this.lastWebcastEventAt = Date.now();
    this.currentViewers = viewerCount;
    this.onViewerUpdate?.(viewerCount);
    this.onRoomStats?.({
      roomId: this.roomId,
      isLive: this.isLive,
      viewers: viewerCount,
      title: this.currentTitle,
    });
  }

  private handleStreamEnded(): void {
    this.logger.info({ handle: this.handle }, 'TikTok Live Stream beendet (streamEnd)');
    this.isLive = false;
    this.notLivePolls = 0;
    this.lastWebcastEventAt = null;
    this.roomCache?.invalidateHandle(this.handle);
    this.onRoomStats?.({
      roomId: this.roomId,
      isLive: false,
      viewers: 0,
      title: this.currentTitle,
    });
    this.disconnectAllConnections();
  }

  private scheduleReconnect(delayMs = 5000): void {
    if (!this.running || !this.isLive || this.reconnectTimer || this.hasActiveSocket()) return;
    const now = Date.now();
    const canDirect = Boolean(this.roomId) && now >= this.directCooldownUntil;
    const canEuler = now >= this.effectiveCooldownUntil();
    if (!canDirect && !canEuler) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      if (this.running && this.isLive && !this.hasActiveSocket()) {
        this.connectWebSocket(this.roomId);
      }
    }, delayMs);
  }

  private payloadAgeRestricted(payload: unknown): boolean {
    if (!payload || typeof payload !== 'object') return false;
    const data = (payload as Record<string, unknown>).data as Record<string, unknown> | undefined;
    if (!data) return false;
    const liveRoom = data.liveRoom as Record<string, unknown> | undefined;
    return Boolean(
      liveRoom?.ageRestricted ?? liveRoom?.age_restricted ?? data.ageRestricted ?? data.age_restricted,
    );
  }

  private logCookieFallback(reason: string): void {
    if (this.cookieFallbackLogged) return;
    this.cookieFallbackLogged = true;
    this.logger.info(
      { handle: this.handle, roomId: this.roomId, reason },
      'Anonymer Webcast-Zugriff reicht nicht aus – nutze TikTok-Session als Fallback',
    );
  }

  private shouldUseCookieForWs(): boolean {
    if (this.cookieMode === 'always') return true;
    if (this.cookieMode === 'never') return false;
    return this.roomAgeRestricted || this.directCookieFallback;
  }

  private tryConnectDirect(roomId: string | null): boolean {
    if (!this.running || this.hasActiveSocket()) return false;
    const targetRoomId = roomId ?? this.roomId;
    if (!targetRoomId) return false;
    const now = Date.now();
    if (now < this.directCooldownUntil) return false;

    const availableCookie = this.cookiesFile ? readCookieHeader(this.cookiesFile) : null;
    const useCookie = this.shouldUseCookieForWs() && Boolean(availableCookie);
    if (useCookie && this.cookieMode === 'fallback') {
      this.logCookieFallback('tiklive Direkt-WebSocket (18+/Auth)');
    }
    const cookieHeader = useCookie ? availableCookie : null;
    let failedThisAttempt = false;

    const client = new DirectWebcastClient({
      handle: this.handle,
      roomId: targetRoomId,
      cookieHeader,
      logger: this.logger,
      onConnected: (connectedRoomId) => {
        if (this.directConnection !== client || !this.running) return;
        this.roomId = connectedRoomId;
        this.roomCache?.rememberRoomId(this.handle, connectedRoomId);
        this.consecutiveDirectFailures = 0;
        this.directCooldownUntil = 0;
        this.logger.info(
          { handle: this.handle, roomId: connectedRoomId, authenticated: Boolean(cookieHeader) },
          'TikTok Live Room verbunden (tiklive Direkt-WebSocket)',
        );
      },
      onChatMessage: (msg) => {
        if (!this.running || this.directConnection !== client) return;
        this.lastWebcastEventAt = Date.now();
        this.onChatMessage?.(msg);
      },
      onViewerUpdate: (viewerCount) => {
        if (!this.running || this.directConnection !== client) return;
        this.emitViewerUpdate(viewerCount);
      },
      onGift: (gift) => {
        if (!this.running || this.directConnection !== client || !this.onGift) return;
        this.lastWebcastEventAt = Date.now();
        this.onGift(gift);
      },
      onStreamEnd: () => {
        if (this.directConnection !== client) return;
        this.handleStreamEnded();
      },
      onError: (err) => {
        if (this.directConnection !== client) return;
        failedThisAttempt = true;
        const canRetryWithCookie =
          this.cookieMode === 'fallback' &&
          !useCookie &&
          Boolean(availableCookie) &&
          /age|18\+|login|auth|401|403|forbidden|restricted/i.test(err.message);
        if (canRetryWithCookie) {
          this.directCookieFallback = true;
          this.directCooldownUntil = 0;
          this.logCookieFallback('tiklive Direkt-WebSocket abgelehnt');
          return;
        }
        const errNow = Date.now();
        this.consecutiveDirectFailures += 1;
        const backoffMs = Math.min(
          WebcastLiveRoomClient.MAX_WS_BACKOFF_MS,
          WebcastLiveRoomClient.BASE_WS_BACKOFF_MS * 2 ** (this.consecutiveDirectFailures - 1),
        );
        this.directCooldownUntil = errNow + backoffMs;
        if (errNow - this.lastDirectErrorLogAt > 120_000) {
          this.lastDirectErrorLogAt = errNow;
          this.logger.warn(
            {
              handle: this.handle,
              err: err.message,
              retryAfterSeconds: Math.round(backoffMs / 1000),
            },
            'tiklive Direkt-WebSocket fehlgeschlagen – versuche Fallback',
          );
        }
      },
      onDisconnected: (reason) => {
        if (this.directConnection !== client) return;
        this.directConnection = undefined;
        this.logger.debug({ handle: this.handle, reason }, 'tiklive Direkt-WebSocket getrennt');
        this.scheduleReconnect(failedThisAttempt ? 500 : 5000);
      },
    });

    this.directConnection = client;
    client.start();
    return true;
  }

  private connectWebSocket(roomId: string | null): void {
    if (!this.running || this.hasActiveSocket()) return;
    if (this.tryConnectDirect(roomId)) return;
    this.connectLegacyEulerWebSocket(roomId);
  }

  /**
   * @deprecated Legacy EulerStream WebSocket fallback (`tiktok-live-connector`).
   * Only used when `tiklive` direct connection has no `roomId` or fails (e.g. strict 18+ rooms).
   */
  private connectLegacyEulerWebSocket(roomId: string | null): void {
    if (!this.running || this.hasActiveSocket()) return;
    const now = Date.now();
    const cooldownUntil = this.effectiveCooldownUntil();
    if (now < cooldownUntil) {
      if (cooldownUntil === WebcastLiveRoomClient.sharedDailyRateLimitUntil && !this.sharedCooldownLogged) {
        this.sharedCooldownLogged = true;
        this.logger.warn(
          {
            handle: this.handle,
            cooldownMinutes: Math.max(1, Math.round((cooldownUntil - now) / 60_000)),
          },
          'Veralteter EulerStream-Fallback pausiert – Tageslimit noch im Cooldown',
        );
      }
      return;
    }

    try {
      const cookieSession = this.cookiesFile ? readCookieSession(this.cookiesFile) : null;
      const whitelistHost = process.env.WHITELIST_AUTHENTICATED_SESSION_ID_HOST?.trim();
      const useAuth =
        !this.authWsDisabled &&
        this.shouldUseCookieForWs() &&
        Boolean(whitelistHost && cookieSession?.sessionId && cookieSession?.ttTargetIdc);

      const conn = useAuth && cookieSession?.ttTargetIdc
        ? (new TikTokLiveConnection(this.handle, {
            processInitialData: true,
            authenticateWs: true,
            session: {
              cookie: {
                type: 'cookie',
                value: {
                  sessionId: cookieSession.sessionId,
                  ttTargetIdc: cookieSession.ttTargetIdc,
                },
              },
            },
          }) as unknown as LiveConnectionInstance)
        : (new TikTokLiveConnection(this.handle, {
            processInitialData: true,
          }) as unknown as LiveConnectionInstance);

      this.liveConnection = conn;

      conn.on('chat', (raw: unknown) => {
        if (!this.running) return;
        this.lastWebcastEventAt = Date.now();
        const data = raw as Record<string, unknown>;
        const userObj = data.user as Record<string, unknown> | undefined;
        const username = String(userObj?.uniqueId || userObj?.displayId || userObj?.nickname || 'Gast');
        const displayName = String(userObj?.nickname || username);
        const text = String(data.content || data.comment || '');
        if (!text) return;

        const common = data.common as Record<string, unknown> | undefined;
        const msgId = String(common?.msgId || `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`);
        const rawCreateTime = Number(common?.createTime);
        const timestamp =
          Number.isFinite(rawCreateTime) && rawCreateTime > 0
            ? new Date(rawCreateTime < 1e12 ? rawCreateTime * 1000 : rawCreateTime)
            : undefined;

        this.onChatMessage?.({
          id: msgId,
          username,
          displayName,
          text,
          receivedAt: new Date(),
          timestamp,
        });
      });

      conn.on('roomUser', (raw: unknown) => {
        if (!this.running) return;
        const data = raw as Record<string, unknown>;
        // `total` is the active viewer count; `totalUser` is cumulative.
        // Newer connector versions expose it as viewerCount (often absent).
        const rawCount = data.viewerCount ?? data.total;
        if (rawCount === undefined || rawCount === null) return;
        const viewerCount = Number(rawCount);
        if (Number.isFinite(viewerCount) && viewerCount >= 0) {
          this.emitViewerUpdate(viewerCount);
        }
      });

      conn.on('gift', (raw: unknown) => {
        if (!this.running || !this.onGift) return;
        this.lastWebcastEventAt = Date.now();
        const data = raw as Record<string, unknown>;
        const userObj = data.user as Record<string, unknown> | undefined;
        const username = String(userObj?.nickname || userObj?.uniqueId || 'Supporter');
        const giftName = String(data.giftName || (data.gift as Record<string, unknown>)?.name || 'Geschenk');
        const coins = Number(data.diamondCount || (data.gift as Record<string, unknown>)?.diamond_count || 1);
        const count = Number(data.repeatCount || data.comboCount || 1);
        this.onGift({ username, giftName, coins, count });
      });

      if (this.enableMatchEvents && this.onMatchEvent) {
        const emitMatch = (kind: WebcastMatchEventKind, raw: unknown) => {
          if (!this.running || !this.onMatchEvent) return;
          this.lastWebcastEventAt = Date.now();
          const parsed = parseWebcastMatchEvent(kind, raw, this.handle);
          if (parsed) this.onMatchEvent(parsed);
        };
        conn.on('linkMicBattle', (raw: unknown) => emitMatch('battle', raw));
        conn.on('linkMicArmies', (raw: unknown) => emitMatch('armies', raw));
        conn.on('linkMicBattlePunishFinish', (raw: unknown) => emitMatch('punish_finish', raw));
      }

      conn.on('streamEnd', () => {
        this.handleStreamEnded();
      });

      conn.on('disconnected', () => {
        this.logger.debug({ handle: this.handle }, 'TikTok Live WebSocket getrennt');
        this.disconnectLiveConnection();
        this.scheduleReconnect(5000);
      });

      conn.on('error', (err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.debug({ handle: this.handle, err: msg }, 'TikTok Live WebSocket Fehler');
      });

      // Connect asynchronously
      void (roomId ? conn.connect(roomId) : conn.connect())
        .then((state) => {
          if (!this.running) {
            void conn.disconnect();
            return;
          }
          if (state?.roomId) {
            this.roomId = String(state.roomId);
            this.roomCache?.rememberRoomId(this.handle, this.roomId);
          }
          this.wsCooldownUntil = 0;
          this.consecutiveWsFailures = 0;
          this.logger.info({ handle: this.handle, roomId: this.roomId }, 'TikTok Live Room verbunden (WebSocket)');
        })
        .catch((err) => {
          const message = err instanceof Error ? err.message : String(err);
          const now = Date.now();
          const isRateLimit = /rate.?limit|429|Too many connections/i.test(message);
          const isAuthHandshakeFailure =
            useAuth &&
            !this.authWsDisabled &&
            /authenticate_websocket|AuthenticatedWS|InvalidRequestError|illegal secret key/i.test(message);

          if (isRateLimit) {
            const isDaily = /rate_limit_account_day|rate_limit_daily|daily/i.test(message);
            const cooldownMs = isDaily
              ? WebcastLiveRoomClient.DAILY_RATE_LIMIT_COOLDOWN_MS
              : WebcastLiveRoomClient.RATE_LIMIT_COOLDOWN_MS;
            this.wsCooldownUntil = now + cooldownMs;
            if (isDaily) {
              WebcastLiveRoomClient.sharedDailyRateLimitUntil = Math.max(
                WebcastLiveRoomClient.sharedDailyRateLimitUntil,
                this.wsCooldownUntil,
              );
            }
          } else if (!isAuthHandshakeFailure) {
            this.consecutiveWsFailures += 1;
            const backoffMs = Math.min(
              WebcastLiveRoomClient.MAX_WS_BACKOFF_MS,
              WebcastLiveRoomClient.BASE_WS_BACKOFF_MS * 2 ** (this.consecutiveWsFailures - 1),
            );
            this.wsCooldownUntil = now + backoffMs;
          }

          if (now - this.lastWsErrorLogAt > 120_000) {
            this.lastWsErrorLogAt = now;
            this.logger.warn(
              {
                handle: this.handle,
                err: message,
                ...(this.wsCooldownUntil > now
                  ? {
                      ...(isRateLimit
                        ? { cooldownMinutes: Math.round((this.wsCooldownUntil - now) / 60_000) }
                        : { retryAfterSeconds: Math.round((this.wsCooldownUntil - now) / 1000) }),
                    }
                  : {}),
              },
              'TikTok Live WebSocket Verbindungsaufbau fehlgeschlagen',
            );
          } else {
            this.logger.debug(
              { handle: this.handle, err: message },
              'TikTok Live WebSocket Verbindungsaufbau fehlgeschlagen (nutze Polling-Fallback)',
            );
          }
          if (isAuthHandshakeFailure) {
            this.authWsDisabled = true;
            this.disconnectLiveConnection();
            if (this.running && this.isLive && !this.reconnectTimer) {
              this.reconnectTimer = setTimeout(() => {
                this.reconnectTimer = undefined;
                if (this.running && this.isLive && !this.hasActiveSocket()) {
                  this.connectLegacyEulerWebSocket(this.roomId);
                }
              }, 1000);
            }
            return;
          }
          this.disconnectLiveConnection();
          this.scheduleReconnect(5000);
        });
    } catch (err) {
      this.logger.debug({ handle: this.handle, err }, 'Fehler beim Initialisieren der TikTok Live Verbindung');
      this.disconnectLiveConnection();
    }
  }
}
