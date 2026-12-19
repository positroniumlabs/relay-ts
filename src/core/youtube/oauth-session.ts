import type { Logger } from 'pino';
import { AppError, toErrorMessage } from '../../utils/errors.js';
import type { YouTubeAuthRecord, YouTubeAuthStore } from './auth-store.js';
import { fetchChannelInfo } from './client.js';
import {
  buildAuthorizationUrl,
  createPkcePair,
  createState,
  exchangeCode,
  isRevokedGrant,
  refreshAccessToken,
  revokeToken,
  type OAuthCredentials,
  type TokenResponse,
} from './oauth.js';
import type { CallbackResult } from './service-types.js';

const PENDING_TTL_MS = 10 * 60 * 1000;
const MAX_PENDING = 10;
const REFRESH_MARGIN_MS = 60 * 1000;

interface PendingAuthorization {
  verifier: string;
  createdAt: number;
  redirectUri?: string;
}

export interface YouTubeOAuthSessionDeps {
  config: OAuthCredentials;
  store: YouTubeAuthStore;
  logger: Logger;
  now: () => number;
  onReconnectRequired?: () => void;
  onDisconnect?: () => void;
}

/**
 * Single-account YouTube OAuth PKCE authorization, token refresh (with deduplication),
 * and disconnect/revocation handling.
 */
export class YouTubeOAuthSession {
  private readonly pending = new Map<string, PendingAuthorization>();
  private refreshPromise: Promise<string> | null = null;

  constructor(private readonly deps: YouTubeOAuthSessionDeps) {}

  get configured(): boolean {
    const { clientId, clientSecret } = this.deps.config;
    return Boolean(clientId && clientSecret);
  }

  begin(redirectUriOverride?: string): { url: string } {
    if (!this.configured) {
      throw new AppError(
        'youtube_not_configured',
        'Google-Client-ID oder Client-Secret fehlen in der Konfiguration.',
        409,
      );
    }
    this.cleanupPending();
    if (this.pending.size >= MAX_PENDING) {
      const oldest = [...this.pending.entries()].sort((a, b) => a[1].createdAt - b[1].createdAt)[0];
      if (oldest) this.pending.delete(oldest[0]);
    }
    const configured = this.deps.config.redirectUri;
    const isLocalDefault = /^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/i.test(configured);
    const redirectUri = redirectUriOverride && isLocalDefault ? redirectUriOverride : configured;
    const state = createState();
    const { verifier, challenge } = createPkcePair();
    this.pending.set(state, { verifier, createdAt: this.deps.now(), redirectUri } as {
      verifier: string;
      createdAt: number;
      redirectUri?: string;
    });
    return {
      url: buildAuthorizationUrl({ ...this.deps.config, redirectUri }, state, challenge),
    };
  }

  async complete(params: {
    code?: string;
    state?: string;
    error?: string;
  }): Promise<CallbackResult> {
    if (!this.configured) return { ok: false, reason: 'not_configured' };
    const state = params.state ?? '';
    const authorization = state ? this.pending.get(state) : undefined;
    if (!authorization) return { ok: false, reason: 'state_invalid' };
    // Single use, even when the exchange fails.
    this.pending.delete(state);

    if (params.error) {
      this.deps.logger.warn({ oauth_error: params.error }, 'YouTube-Autorisierung abgebrochen');
      return { ok: false, reason: params.error === 'access_denied' ? 'cancelled' : 'exchange_failed' };
    }
    if (this.deps.now() - authorization.createdAt > PENDING_TTL_MS) {
      return { ok: false, reason: 'state_invalid' };
    }
    if (!params.code) return { ok: false, reason: 'exchange_failed' };

    let tokens: TokenResponse;
    try {
      const redirectUri =
        (authorization as { redirectUri?: string }).redirectUri ?? this.deps.config.redirectUri;
      tokens = await exchangeCode(
        { ...this.deps.config, redirectUri },
        params.code,
        authorization.verifier,
      );
    } catch (error) {
      this.deps.logger.warn({ err: toErrorMessage(error) }, 'YouTube-Token-Austausch fehlgeschlagen');
      return { ok: false, reason: 'exchange_failed' };
    }
    if (!tokens.refresh_token) {
      this.deps.logger.warn('Google hat keinen Refresh-Token geliefert');
      return { ok: false, reason: 'exchange_failed' };
    }

    const account = { channel_id: '', channel_title: '' };
    try {
      const channel = await fetchChannelInfo(tokens.access_token);
      if (channel) {
        account.channel_id = channel.id;
        account.channel_title = channel.title;
      }
    } catch (error) {
      // A missing channel does not invalidate the grant; the dashboard just
      // shows the connection without a channel name.
      this.deps.logger.warn(
        { err: toErrorMessage(error) },
        'YouTube-Kanal konnte nicht gelesen werden',
      );
    }

    const timestamp = new Date(this.deps.now()).toISOString();
    const record: YouTubeAuthRecord = {
      version: 1,
      account,
      tokens: {
        access_token: tokens.access_token,
        refresh_token: tokens.refresh_token,
        scope: tokens.scope ?? '',
        token_type: tokens.token_type ?? 'Bearer',
        expiry_date: this.deps.now() + tokens.expires_in * 1000,
      },
      connected_at: timestamp,
      updated_at: timestamp,
    };
    this.deps.store.write(record);
    this.deps.onDisconnect?.();
    this.deps.logger.info(
      { channel: account.channel_title || account.channel_id || 'unbekannt' },
      'YouTube-Konto verbunden',
    );
    return { ok: true };
  }

  dispose(): void {
    this.pending.clear();
  }

  async disconnect(): Promise<void> {
    this.dispose();
    const record = this.deps.store.read();
    if (record) {
      const revoked = await revokeToken(record.tokens.refresh_token || record.tokens.access_token);
      if (!revoked) {
        this.deps.logger.warn('YouTube-Token konnte nicht widerrufen werden');
      }
    }
    this.deps.store.clear();
    this.refreshPromise = null;
    this.deps.onDisconnect?.();
    
    
    
    
    
    
    this.deps.logger.info('YouTube-Konto getrennt');
  }

  /** Returns a valid access token, refreshing it when it is about to expire. */
  async accessToken(): Promise<string> {
    const record = this.deps.store.read();
    if (!record) {
      throw new AppError('youtube_not_connected', 'Es ist kein YouTube-Konto verbunden.', 409);
    }
    if (record.tokens.expiry_date - REFRESH_MARGIN_MS > this.deps.now()) {
      return record.tokens.access_token;
    }
    if (!this.refreshPromise) {
      this.refreshPromise = this.refresh(record).finally(() => {
        this.refreshPromise = null;
      });
    }
    return this.refreshPromise;
  }

  /**
   * Lists scheduled, live and completed broadcasts of the connected channel.
   * Responses are cached briefly because every call costs API quota.
   */

  private async refresh(record: YouTubeAuthRecord): Promise<string> {
    if (!this.configured) {
      throw new AppError(
        'youtube_not_configured',
        'Google-Client-ID oder Client-Secret fehlen in der Konfiguration.',
        409,
      );
    }
    try {
      const tokens = await refreshAccessToken(
        this.deps.config,
        record.tokens.refresh_token,
      );
      const updated: YouTubeAuthRecord = {
        ...record,
        tokens: {
          ...record.tokens,
          access_token: tokens.access_token,
          refresh_token: tokens.refresh_token ?? record.tokens.refresh_token,
          scope: tokens.scope ?? record.tokens.scope,
          token_type: tokens.token_type ?? record.tokens.token_type,
          expiry_date: this.deps.now() + tokens.expires_in * 1000,
        },
        updated_at: new Date(this.deps.now()).toISOString(),
      };
      this.deps.store.write(updated);
      return updated.tokens.access_token;
    } catch (error) {
      if (isRevokedGrant(error)) {
        this.deps.store.clear();
        this.deps.logger.warn('YouTube-Verbindung ist abgelaufen; erneutes Verbinden nötig');
        this.deps.onReconnectRequired?.();
        throw new AppError(
          'youtube_reconnect_required',
          'Die YouTube-Verbindung ist abgelaufen. Bitte das Konto erneut verbinden.',
          409,
        );
      }
      throw error;
    }
  }

  private cleanupPending(): void {
    const cutoff = this.deps.now() - PENDING_TTL_MS;
    for (const [state, entry] of this.pending) {
      if (entry.createdAt < cutoff) this.pending.delete(state);
    }
  }
}
