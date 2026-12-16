import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import * as Layer from 'effect/Layer';
import * as Socket from 'effect/socket/Socket';
import * as Stream from 'effect/Stream';
import type { Logger } from 'pino';
import { LiveConnection, TikTokWeb, type LiveEvent } from 'tiklive/core';
import type { ChatMessage } from '../../overlays/chat-service.js';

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
      this.options.onGift?.({ username, giftName, coins, count });
    }
  }
}
