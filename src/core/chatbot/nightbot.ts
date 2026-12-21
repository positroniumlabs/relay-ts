import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import type { Logger } from 'pino';
import { AppError, toErrorMessage } from '../../utils/errors.js';
import { writeJsonFile } from '../../utils/fs.js';
import type { ChatbotNightbotConfig } from './types.js';

export const NIGHTBOT_SCOPE = 'channel_send';
export const NIGHTBOT_MIN_SEND_INTERVAL_MS = 5_000;
export const NIGHTBOT_MAX_MESSAGE_LENGTH = 400;

const NIGHTBOT_AUTH_ENDPOINT = 'https://api.nightbot.tv/oauth2/authorize';
const NIGHTBOT_TOKEN_ENDPOINT = 'https://api.nightbot.tv/oauth2/token';
const NIGHTBOT_ME_ENDPOINT = 'https://api.nightbot.tv/1/me';
const NIGHTBOT_SEND_ENDPOINT = 'https://api.nightbot.tv/1/channel/send';

const PENDING_TTL_MS = 10 * 60 * 1000;
const MAX_PENDING = 10;
const REFRESH_MARGIN_MS = 60 * 1000;
const REQUEST_TIMEOUT_MS = 15_000;

export interface NightbotAccount {
  id: string;
  name: string;
  display_name: string;
  provider: string;
  provider_id: string;
}

export interface NightbotTokens {
  access_token: string;
  refresh_token: string;
  scope: string;
  token_type: string;
  /** Epoch milliseconds (0 for manual tokens without expiry). */
  expiry_date: number;
}

export interface NightbotAuthRecord {
  version: 1;
  source: 'oauth' | 'manual';
  account: NightbotAccount;
  tokens: NightbotTokens;
  connected_at: string;
  updated_at: string;
}

export interface NightbotStatus {
  oauth_configured: boolean;
  connected: boolean;
  source: 'oauth' | 'manual' | null;
  account: NightbotAccount | null;
  expires_at: string | null;
  needs_reconnect: boolean;
}

export type NightbotOAuthCallbackResult =
  | { ok: true }
  | { ok: false; reason: 'not_configured' | 'state_invalid' | 'cancelled' | 'exchange_failed' };

export class NightbotApiError extends AppError {
  readonly retryAfterMs: number | null;
  readonly nightbotMessage: string;

  constructor(
    statusCode: number,
    nightbotMessage: string,
    retryAfterMs: number | null = null,
    code = 'nightbot_api_error',
  ) {
    super(code, nightbotMessage, statusCode);
    this.name = 'NightbotApiError';
    this.nightbotMessage = nightbotMessage;
    this.retryAfterMs = retryAfterMs;
  }
}

interface PendingAuthorization {
  createdAt: number;
  redirectUri: string;
}

interface NightbotTokenResponse {
  access_token?: string;
  refresh_token?: string;
  token_type?: string;
  expires_in?: number;
  scope?: string;
  error?: string;
  error_description?: string;
  message?: string;
}

interface NightbotMeResponse {
  authorization?: {
    scopes?: string[];
  };
  user?: {
    _id?: string;
    name?: string;
    displayName?: string;
    provider?: string;
    providerId?: string;
  };
  message?: string;
}

/**
 * Persists Nightbot OAuth/manual tokens (`0600`) inside `data/`.
 * Never returned by API routes or logged.
 */
export class NightbotAuthStore {
  constructor(
    private readonly file: string,
    private readonly logger: Logger,
  ) {}

  read(): NightbotAuthRecord | null {
    if (!existsSync(this.file)) return null;
    try {
      const raw = JSON.parse(readFileSync(this.file, 'utf8')) as unknown;
      return this.validate(raw);
    } catch {
      this.logger.warn({ file: this.file }, 'Nightbot-Token-Datei ist unlesbar');
      return null;
    }
  }

  write(record: NightbotAuthRecord): void {
    writeJsonFile(this.file, record);
  }

  clear(): boolean {
    if (!existsSync(this.file)) return false;
    try {
      rmSync(this.file, { force: true });
      return true;
    } catch {
      return false;
    }
  }

  private validate(raw: unknown): NightbotAuthRecord | null {
    if (!raw || typeof raw !== 'object') return null;
    const value = raw as Partial<NightbotAuthRecord>;
    const tokens = value.tokens;
    if (!tokens || typeof tokens !== 'object') return null;
    if (typeof tokens.access_token !== 'string' || !tokens.access_token) return null;
    const source = value.source === 'manual' ? 'manual' : 'oauth';
    if (source === 'oauth' && (typeof tokens.refresh_token !== 'string' || !tokens.refresh_token)) {
      return null;
    }
    const expiryDate =
      typeof tokens.expiry_date === 'number' && Number.isFinite(tokens.expiry_date)
        ? tokens.expiry_date
        : 0;
    const account = value.account ?? ({} as Partial<NightbotAccount>);
    return {
      version: 1,
      source,
      account: {
        id: typeof account.id === 'string' ? account.id : '',
        name: typeof account.name === 'string' ? account.name : '',
        display_name: typeof account.display_name === 'string' ? account.display_name : '',
        provider: typeof account.provider === 'string' ? account.provider : '',
        provider_id: typeof account.provider_id === 'string' ? account.provider_id : '',
      },
      tokens: {
        access_token: tokens.access_token,
        refresh_token: typeof tokens.refresh_token === 'string' ? tokens.refresh_token : '',
        scope: typeof tokens.scope === 'string' ? tokens.scope : '',
        token_type: typeof tokens.token_type === 'string' ? tokens.token_type : 'Bearer',
        expiry_date: expiryDate,
      },
      connected_at: typeof value.connected_at === 'string' ? value.connected_at : '',
      updated_at: typeof value.updated_at === 'string' ? value.updated_at : '',
    };
  }
}

export interface NightbotClientOptions {
  store: NightbotAuthStore;
  logger: Logger;
  getConfig: () => ChatbotNightbotConfig;
  defaultRedirectUri?: string;
  now?: () => number;
  fetchImpl?: typeof fetch;
}

/**
 * Handles Nightbot OAuth 2.0 authorization, automatic token refresh,
 * manual token fallback, and `POST /1/channel/send` message dispatch.
 */
export class NightbotClient {
  private readonly store: NightbotAuthStore;
  private readonly logger: Logger;
  private readonly getConfig: () => ChatbotNightbotConfig;
  private readonly defaultRedirectUri: string;
  private readonly now: () => number;
  private readonly fetchImpl: typeof fetch;
  private readonly pending = new Map<string, PendingAuthorization>();

  private refreshPromise: Promise<string> | null = null;
  private needsReconnect = false;

  constructor(options: NightbotClientOptions) {
    this.store = options.store;
    this.logger = options.logger;
    this.getConfig = options.getConfig;
    this.defaultRedirectUri =
      options.defaultRedirectUri ?? 'http://localhost:3000/api/chatbot/nightbot/oauth/callback';
    this.now = options.now ?? (() => Date.now());
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  private oauthConfigured(): boolean {
    const cfg = this.getConfig();
    return Boolean(cfg.clientId && cfg.clientSecret);
  }

  private resolveRedirectUri(redirectUriOverride?: string): string {
    const configured = this.getConfig().redirectUri.trim();
    if (configured) return configured;
    if (redirectUriOverride) return redirectUriOverride;
    return this.defaultRedirectUri;
  }

  status(): NightbotStatus {
    const record = this.store.read();
    return {
      oauth_configured: this.oauthConfigured(),
      connected: Boolean(record),
      source: record?.source ?? null,
      account: record ? { ...record.account } : null,
      expires_at:
        record && record.tokens.expiry_date > 0
          ? new Date(record.tokens.expiry_date).toISOString()
          : null,
      needs_reconnect: !record && this.needsReconnect,
    };
  }

  beginOAuth(redirectUriOverride?: string): { url: string } {
    const cfg = this.getConfig();
    if (!cfg.clientId || !cfg.clientSecret) {
      throw new AppError(
        'nightbot_not_configured',
        'Nightbot Client-ID oder Client-Secret fehlen in den Chatbot-Einstellungen.',
        409,
      );
    }
    this.cleanupPending();
    if (this.pending.size >= MAX_PENDING) {
      const oldest = [...this.pending.entries()].sort((a, b) => a[1].createdAt - b[1].createdAt)[0];
      if (oldest) this.pending.delete(oldest[0]);
    }
    const redirectUri = this.resolveRedirectUri(redirectUriOverride);
    const state = randomBytes(32).toString('base64url');
    this.pending.set(state, { createdAt: this.now(), redirectUri });

    const url = new URL(NIGHTBOT_AUTH_ENDPOINT);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('client_id', cfg.clientId);
    url.searchParams.set('redirect_uri', redirectUri);
    url.searchParams.set('scope', NIGHTBOT_SCOPE);
    url.searchParams.set('state', state);
    return { url: url.toString() };
  }

  async completeOAuth(params: {
    code?: string;
    state?: string;
    error?: string;
  }): Promise<NightbotOAuthCallbackResult> {
    if (!this.oauthConfigured()) return { ok: false, reason: 'not_configured' };
    const state = params.state ?? '';
    const authorization = state ? this.pending.get(state) : undefined;
    if (!authorization) return { ok: false, reason: 'state_invalid' };
    this.pending.delete(state);

    if (params.error) {
      this.logger.warn({ oauth_error: params.error }, 'Nightbot-Autorisierung abgebrochen');
      return {
        ok: false,
        reason: params.error === 'access_denied' ? 'cancelled' : 'exchange_failed',
      };
    }
    if (this.now() - authorization.createdAt > PENDING_TTL_MS) {
      return { ok: false, reason: 'state_invalid' };
    }
    if (!params.code) return { ok: false, reason: 'exchange_failed' };

    const cfg = this.getConfig();
    let tokens: NightbotTokenResponse;
    try {
      tokens = await this.requestToken({
        grant_type: 'authorization_code',
        code: params.code,
        redirect_uri: authorization.redirectUri,
        client_id: cfg.clientId,
        client_secret: cfg.clientSecret,
      });
    } catch (error) {
      this.logger.warn({ err: toErrorMessage(error) }, 'Nightbot-Token-Austausch fehlgeschlagen');
      return { ok: false, reason: 'exchange_failed' };
    }

    if (!tokens.access_token || !tokens.refresh_token) {
      this.logger.warn('Nightbot hat kein vollständiges Token-Paar geliefert');
      return { ok: false, reason: 'exchange_failed' };
    }

    const account = await this.fetchAccountBestEffort(tokens.access_token);
    const expiresInSec =
      typeof tokens.expires_in === 'number' && Number.isFinite(tokens.expires_in) && tokens.expires_in > 0
        ? tokens.expires_in
        : 30 * 24 * 3600;
    const timestamp = new Date(this.now()).toISOString();
    this.store.write({
      version: 1,
      source: 'oauth',
      account,
      tokens: {
        access_token: tokens.access_token,
        refresh_token: tokens.refresh_token,
        scope: tokens.scope ?? NIGHTBOT_SCOPE,
        token_type: tokens.token_type ?? 'Bearer',
        expiry_date: this.now() + expiresInSec * 1000,
      },
      connected_at: timestamp,
      updated_at: timestamp,
    });
    this.needsReconnect = false;
    this.logger.info(
      { account: account.display_name || account.name || 'unbekannt', provider: account.provider || 'nightbot' },
      'Nightbot-Konto verbunden',
    );
    return { ok: true };
  }

  async setManualToken(rawToken: string): Promise<NightbotStatus> {
    const token = rawToken.trim().replace(/^Bearer\s+/i, '').trim();
    if (!token) {
      throw new AppError('validation_failed', 'Bitte einen gültigen Nightbot Access-Token angeben.', 400);
    }

    const me = await this.fetchMe(token);
    const scopes = me.authorization?.scopes;
    if (Array.isArray(scopes) && !scopes.includes(NIGHTBOT_SCOPE)) {
      throw new AppError(
        'nightbot_missing_scope',
        'Dem Nightbot-Token fehlt der benötigte Scope "channel_send".',
        400,
      );
    }

    const account = extractAccount(me);
    const timestamp = new Date(this.now()).toISOString();
    this.store.write({
      version: 1,
      source: 'manual',
      account,
      tokens: {
        access_token: token,
        refresh_token: '',
        scope: Array.isArray(scopes) ? scopes.join(' ') : NIGHTBOT_SCOPE,
        token_type: 'Bearer',
        expiry_date: 0,
      },
      connected_at: timestamp,
      updated_at: timestamp,
    });
    this.needsReconnect = false;
    this.logger.info(
      { account: account.display_name || account.name || 'manual' },
      'Nightbot-Token gespeichert',
    );
    return this.status();
  }

  disconnect(): NightbotStatus {
    this.pending.clear();
    this.refreshPromise = null;
    this.needsReconnect = false;
    this.store.clear();
    this.logger.info('Nightbot-Verbindung getrennt');
    return this.status();
  }

  async accessToken(forceRefresh = false): Promise<string> {
    const record = this.store.read();
    if (!record) {
      throw new AppError(
        'nightbot_not_connected',
        'Es ist kein Nightbot-Konto verbunden.',
        409,
      );
    }
    if (
      record.source === 'manual' ||
      (!forceRefresh &&
        record.tokens.expiry_date > 0 &&
        record.tokens.expiry_date - REFRESH_MARGIN_MS > this.now())
    ) {
      return record.tokens.access_token;
    }
    if (!record.tokens.refresh_token) {
      return record.tokens.access_token;
    }
    if (!this.refreshPromise) {
      this.refreshPromise = this.refresh(record).finally(() => {
        this.refreshPromise = null;
      });
    }
    return this.refreshPromise;
  }

  async sendMessage(text: string, chatId?: string): Promise<void> {
    const cleaned = text.replace(/\s+/g, ' ').trim();
    if (!cleaned) return;
    const message =
      Array.from(cleaned).length > NIGHTBOT_MAX_MESSAGE_LENGTH
        ? `${Array.from(cleaned).slice(0, NIGHTBOT_MAX_MESSAGE_LENGTH - 1).join('')}…`
        : cleaned;

    let token = await this.accessToken(false);
    let response = await this.postChannelSend(token, message, chatId);

    if (response.status === 401) {
      const record = this.store.read();
      if (record?.source === 'oauth' && record.tokens.refresh_token) {
        token = await this.accessToken(true);
        response = await this.postChannelSend(token, message, chatId);
      }
    }

    if (!response.ok) {
      const body = (await response.json().catch(() => null)) as { message?: string } | null;
      const retryAfterSec = Number(response.headers.get('retry-after') ?? '');
      const retryAfterMs =
        Number.isFinite(retryAfterSec) && retryAfterSec > 0
          ? retryAfterSec * 1000
          : response.status === 429
            ? NIGHTBOT_MIN_SEND_INTERVAL_MS
            : null;
      const reason = body?.message?.trim() || `Nightbot HTTP ${response.status}`;
      if (response.status === 401) {
        this.needsReconnect = true;
      }
      throw new NightbotApiError(
        response.status,
        reason,
        retryAfterMs,
        response.status === 429 ? 'nightbot_rate_limited' : 'nightbot_send_failed',
      );
    }
  }

  private async postChannelSend(
    accessToken: string,
    message: string,
    chatId?: string,
  ): Promise<Response> {
    const payload: Record<string, string> = { message };
    const trimmedChatId = chatId?.trim();
    if (trimmedChatId) payload.chatId = trimmedChatId;

    try {
      return await this.fetchImpl(NIGHTBOT_SEND_ENDPOINT, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${accessToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      throw new NightbotApiError(502, 'Nightbot API ist nicht erreichbar.', null, 'nightbot_network_error');
    }
  }

  private async refresh(record: NightbotAuthRecord): Promise<string> {
    const cfg = this.getConfig();
    if (!cfg.clientId || !cfg.clientSecret) {
      throw new AppError(
        'nightbot_not_configured',
        'Nightbot Client-ID oder Client-Secret fehlen für den Token-Refresh.',
        409,
      );
    }
    try {
      const tokens = await this.requestToken({
        grant_type: 'refresh_token',
        refresh_token: record.tokens.refresh_token,
        client_id: cfg.clientId,
        client_secret: cfg.clientSecret,
      });
      if (!tokens.access_token) {
        throw new NightbotApiError(502, 'Nightbot lieferte keinen Access-Token.');
      }
      const expiresInSec =
        typeof tokens.expires_in === 'number' && Number.isFinite(tokens.expires_in) && tokens.expires_in > 0
          ? tokens.expires_in
          : 30 * 24 * 3600;
      const updated: NightbotAuthRecord = {
        ...record,
        tokens: {
          ...record.tokens,
          access_token: tokens.access_token,
          refresh_token: tokens.refresh_token ?? record.tokens.refresh_token,
          scope: tokens.scope ?? record.tokens.scope,
          token_type: tokens.token_type ?? record.tokens.token_type,
          expiry_date: this.now() + expiresInSec * 1000,
        },
        updated_at: new Date(this.now()).toISOString(),
      };
      this.store.write(updated);
      this.needsReconnect = false;
      return updated.tokens.access_token;
    } catch (error) {
      if (
        error instanceof NightbotApiError &&
        (error.statusCode === 400 || error.statusCode === 401)
      ) {
        this.store.clear();
        this.needsReconnect = true;
        this.logger.warn('Nightbot-Refresh fehlgeschlagen; erneutes Verbinden nötig');
        throw new AppError(
          'nightbot_reconnect_required',
          'Die Nightbot-Verbindung ist abgelaufen. Bitte das Konto erneut verbinden.',
          409,
        );
      }
      throw error;
    }
  }

  private async requestToken(body: Record<string, string>): Promise<NightbotTokenResponse> {
    let response: Response;
    try {
      response = await this.fetchImpl(NIGHTBOT_TOKEN_ENDPOINT, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(body),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      throw new NightbotApiError(502, 'Nightbot OAuth-Server ist nicht erreichbar.');
    }
    const data = (await response.json().catch(() => null)) as NightbotTokenResponse | null;
    if (!response.ok || !data?.access_token) {
      const msg = data?.error_description || data?.message || data?.error || `HTTP ${response.status}`;
      throw new NightbotApiError(response.status, `Nightbot OAuth fehlgeschlagen (${msg}).`);
    }
    return data;
  }

  private async fetchMe(accessToken: string): Promise<NightbotMeResponse> {
    let response: Response;
    try {
      response = await this.fetchImpl(NIGHTBOT_ME_ENDPOINT, {
        method: 'GET',
        headers: { authorization: `Bearer ${accessToken}` },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      throw new NightbotApiError(502, 'Nightbot API (/1/me) ist nicht erreichbar.');
    }
    const data = (await response.json().catch(() => null)) as NightbotMeResponse | null;
    if (!response.ok || !data) {
      throw new NightbotApiError(
        response.status,
        data?.message || `Nightbot Token-Prüfung fehlgeschlagen (HTTP ${response.status}).`,
      );
    }
    return data;
  }

  private async fetchAccountBestEffort(accessToken: string): Promise<NightbotAccount> {
    try {
      return extractAccount(await this.fetchMe(accessToken));
    } catch (error) {
      this.logger.warn({ err: toErrorMessage(error) }, 'Nightbot-Profil (/1/me) konnte nicht gelesen werden');
      return { id: '', name: '', display_name: '', provider: '', provider_id: '' };
    }
  }

  private cleanupPending(): void {
    const cutoff = this.now() - PENDING_TTL_MS;
    for (const [state, entry] of this.pending) {
      if (entry.createdAt < cutoff) this.pending.delete(state);
    }
  }
}

function extractAccount(me: NightbotMeResponse): NightbotAccount {
  const user = me.user ?? {};
  return {
    id: typeof user._id === 'string' ? user._id : '',
    name: typeof user.name === 'string' ? user.name : '',
    display_name: typeof user.displayName === 'string' ? user.displayName : '',
    provider: typeof user.provider === 'string' ? user.provider : '',
    provider_id: typeof user.providerId === 'string' ? user.providerId : '',
  };
}
