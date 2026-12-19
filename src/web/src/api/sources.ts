import type {
  QuickStartInput,
  BulkAddInput,
  BulkAddResult,
  TikTokAccountPublic,
  TikTokAccountsResponse,
  DiscoveryHit,
  DiscoveryProviderStatus,
  DiscoveryResponse,
  DiscoveryStatusResponse,
  DiscoverySuggestResponse,
  QueueSnapshot,
  StatusPayload,
  Streamer,
  StreamerCreateInput,
  StreamerInput,
  StreamersResponse,
  TitlePreview,
} from './types.js';
import { request, normalizeList, unwrapResource } from './http.js';

export const quickstart = (body: QuickStartInput) =>
  request<unknown>('/api/quickstart', { method: 'POST', body });

export interface StreamersApi {
  list(): Promise<Streamer[]>;
  get(id: string): Promise<Streamer>;
  create(body: StreamerCreateInput): Promise<Streamer>;
  update(id: string, body: StreamerInput): Promise<Streamer>;
  remove(id: string): Promise<void>;
  start(id: string): Promise<unknown>;
  stop(id: string): Promise<unknown>;
  switchTo(id: string): Promise<unknown>;
  title(id: string): Promise<TitlePreview>;
  bulkAdd(body: BulkAddInput): Promise<BulkAddResult>;
}

export const streamers = {
  list: async () =>
    normalizeList<Streamer>(await request<StreamersResponse>('/api/streamers'), 'streamers'),
  get: async (id: string) =>
    unwrapResource<Streamer>(
      await request<unknown>(`/api/streamers/${encodeURIComponent(id)}`),
      'streamer',
    ),
  create: async (body: StreamerCreateInput) =>
    unwrapResource<Streamer>(
      await request<unknown>('/api/streamers', { method: 'POST', body }),
      'streamer',
    ),
  update: async (id: string, body: Partial<StreamerInput>) =>
    unwrapResource<Streamer>(
      await request<unknown>(`/api/streamers/${encodeURIComponent(id)}`, { method: 'PUT', body }),
      'streamer',
    ),
  remove: async (id: string) => {
    await request<unknown>(`/api/streamers/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },
  start: (id: string) =>
    request<unknown>(`/api/streamers/${encodeURIComponent(id)}/start`, { method: 'POST' }),
  stop: (id: string) =>
    request<unknown>(`/api/streamers/${encodeURIComponent(id)}/stop`, { method: 'POST' }),
  switchTo: (id: string) =>
    request<unknown>(`/api/streamers/${encodeURIComponent(id)}/switch`, { method: 'POST' }),
  title: (id: string) => request<TitlePreview>(`/api/streamers/${encodeURIComponent(id)}/title`),
  bulkAdd: (body: BulkAddInput) =>
    request<BulkAddResult>('/api/streamers/bulk', { method: 'POST', body }),
} satisfies StreamersApi;

export const discovery = {
  trending: (opts?: { region?: string; language?: string; limit?: number; page?: number }) => {
    const search = new URLSearchParams();
    if (opts?.region) search.set('region', opts.region);
    if (opts?.language) search.set('language', opts.language);
    if (opts?.limit) search.set('limit', String(opts.limit));
    if (opts?.page !== undefined) search.set('page', String(opts.page));
    const qs = search.toString();
    return request<DiscoveryResponse>(`/api/discovery/trending${qs ? `?${qs}` : ''}`);
  },
  following: (opts?: {
    limit?: number;
    page?: number;
    account_id?: string;
    accountId?: string;
    session_id?: string;
    sessionId?: string;
  }) => {
    const search = new URLSearchParams();
    const accountId = opts?.account_id ?? opts?.accountId;
    const sessionId = opts?.session_id ?? opts?.sessionId;
    if (accountId) search.set('account_id', accountId);
    if (sessionId) search.set('session_id', sessionId);
    if (opts?.limit) search.set('limit', String(opts.limit));
    if (opts?.page !== undefined) search.set('page', String(opts.page));
    const qs = search.toString();
    return request<DiscoveryResponse>(`/api/discovery/following${qs ? `?${qs}` : ''}`);
  },
  accounts: () => request<TikTokAccountsResponse>('/api/discovery/accounts'),
  addAccount: (body: { label: string; sessionId: string; targetIdc?: string; username?: string }) =>
    request<{ ok: true; account: TikTokAccountPublic }>('/api/discovery/accounts', {
      method: 'POST',
      body,
    }),
  activateAccount: (id: string) =>
    request<{ ok: true; account: TikTokAccountPublic }>(
      `/api/discovery/accounts/${encodeURIComponent(id)}/activate`,
      {
        method: 'POST',
      },
    ),
  removeAccount: (id: string, options?: { reassign?: boolean }) =>
    request<{ ok: true; reassigned?: number }>(
      `/api/discovery/accounts/${encodeURIComponent(id)}${
        options?.reassign ? '?reassign=active' : ''
      }`,
      { method: 'DELETE' },
    ),
  search: (q: string, opts?: { limit?: number; region?: string; page?: number }) => {
    const search = new URLSearchParams({ q });
    if (opts?.limit) search.set('limit', String(opts.limit));
    if (opts?.region) search.set('region', opts.region);
    if (opts?.page !== undefined) search.set('page', String(opts.page));
    return request<DiscoveryResponse>(`/api/discovery/search?${search.toString()}`);
  },
  room: (handle: string) =>
    request<{ hit: DiscoveryHit | null; providers: DiscoveryProviderStatus[] }>(
      `/api/discovery/room/${encodeURIComponent(handle)}`,
    ),
  suggest: (q: string, opts?: { limit?: number; region?: string }) => {
    const search = new URLSearchParams({ q });
    if (opts?.limit) search.set('limit', String(opts.limit));
    if (opts?.region) search.set('region', opts.region);
    return request<DiscoverySuggestResponse>(`/api/discovery/suggest?${search.toString()}`);
  },
  status: (handles: string[]) =>
    request<DiscoveryStatusResponse>(
      `/api/discovery/status?handles=${encodeURIComponent(handles.join(','))}`,
    ),
  add: (handle: string, name?: string) =>
    request<{ ok: true; streamer: Streamer; created: boolean }>('/api/discovery/add', {
      method: 'POST',
      body: { handle, name },
    }),
  queue: (handle: string, mode: 'now' | 'next' | 'end' = 'now') =>
    request<{
      ok: true;
      streamer: Streamer;
      created: boolean;
      queue: QueueSnapshot;
      status: StatusPayload;
    }>('/api/discovery/queue', { method: 'POST', body: { handle, mode } }),
  switch: (handle: string) =>
    request<{ ok: true; streamer: Streamer; created: boolean; status: StatusPayload }>(
      '/api/discovery/switch',
      { method: 'POST', body: { handle } },
    ),
};
