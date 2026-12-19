import type {
  ApiKeyItem,
  ApiKeyScopeInfo,
  AuthMe,
  AuthMethods,
  AuthSessionInfo,
  LoginResult,
  TotpEnableResponse,
  TotpSetupResponse,
  TotpStatus,
  TelegramLoginRequest,
  TelegramLoginStatus,
} from './types.js';
import { request } from './http.js';

export interface AuthApi {
  me(): Promise<AuthMe>;
  methods(): Promise<AuthMethods>;
  login(password: string, totpCode?: string): Promise<LoginResult>;
  telegramRequest(): Promise<TelegramLoginRequest>;
  telegramCheck(token: string): Promise<TelegramLoginStatus>;
  telegramWebApp(initData: string): Promise<{ ok: boolean; user?: string }>;
  logout(): Promise<{ ok: true }>;
  sessions(): Promise<{ sessions: AuthSessionInfo[] }>;
  revokeSession(id: string): Promise<{ ok: true }>;
  revokeAllSessions(): Promise<{ ok: true; removed: number }>;
  totpStatus(): Promise<TotpStatus>;
  totpSetup(): Promise<TotpSetupResponse>;
  totpEnable(code: string): Promise<TotpEnableResponse>;
  totpDisable(password: string): Promise<{ ok: true; status: TotpStatus }>;
}

export const auth = {
  me: () => request<AuthMe>('/api/auth/me', { authRedirect: false }),
  methods: () => request<AuthMethods>('/api/auth/methods', { authRedirect: false }),
  login: (password: string, totpCode?: string) =>
    request<LoginResult>('/api/auth/login', {
      method: 'POST',
      body: totpCode ? { password, totp_code: totpCode } : { password },
      authRedirect: false,
    }),
  telegramRequest: () =>
    request<TelegramLoginRequest>('/api/auth/telegram/request', {
      method: 'POST',
      authRedirect: false,
    }),
  telegramCheck: (token: string) =>
    request<TelegramLoginStatus>('/api/auth/telegram/check', {
      method: 'POST',
      body: { token },
      authRedirect: false,
    }),
  telegramWebApp: (initData: string) =>
    request<{ ok: boolean; user?: string }>('/api/auth/telegram/webapp', {
      method: 'POST',
      body: { init_data: initData },
      authRedirect: false,
    }),
  logout: () => request<{ ok: true }>('/api/auth/logout', { method: 'POST', authRedirect: false }),
  sessions: () => request<{ sessions: AuthSessionInfo[] }>('/api/auth/sessions'),
  revokeSession: (id: string) =>
    request<{ ok: true }>(`/api/auth/sessions/${encodeURIComponent(id)}/revoke`, {
      method: 'POST',
    }),
  revokeAllSessions: () =>
    request<{ ok: true; removed: number }>('/api/auth/sessions/revoke-all', {
      method: 'POST',
    }),
  totpStatus: () => request<TotpStatus>('/api/auth/totp'),
  totpSetup: () => request<TotpSetupResponse>('/api/auth/totp/setup', { method: 'POST' }),
  totpEnable: (code: string) =>
    request<TotpEnableResponse>('/api/auth/totp/enable', {
      method: 'POST',
      body: { code },
    }),
  totpDisable: (password: string) =>
    request<{ ok: true; status: TotpStatus }>('/api/auth/totp/disable', {
      method: 'POST',
      body: { password },
    }),
} satisfies AuthApi;

export const apiKeys = {
  list: () => request<{ keys: ApiKeyItem[] }>('/api/api-keys'),
  scopes: () => request<{ scopes: ApiKeyScopeInfo[] }>('/api/api-keys/scopes'),
  create: (body: { name: string; scopes?: string[]; expires_in_days?: number | null }) =>
    request<{ key: string; record: ApiKeyItem }>('/api/api-keys', {
      method: 'POST',
      body,
    }),
  revoke: (id: string) =>
    request<{ success: true }>(`/api/api-keys/${encodeURIComponent(id)}/revoke`, {
      method: 'POST',
    }),
  delete: (id: string) =>
    request<{ success: true }>(`/api/api-keys/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
};
