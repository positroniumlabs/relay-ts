import type {
  AuditPageResponse,
  AuditQueryParams,
  DiagnosticsSnapshot,
  LogEntry,
  LogPageResponse,
  LogQueryParams,
  LogsResponse,
  RestoreResponse,
  Settings,
  SettingsUpdate,
  StatusPayload,
} from './types.js';
import { request, requestResponse, normalizeList } from './http.js';

export interface StatusApi {
  get(): Promise<StatusPayload>;
}

export const status = {
  get: () => request<StatusPayload>('/api/status'),
} satisfies StatusApi;

export interface SettingsApi {
  get(): Promise<Settings>;
  rtmpIngestStreamKey(): Promise<{ stream_key: string }>;
  update(body: Partial<SettingsUpdate>): Promise<Settings>;
}

export const settings = {
  get: () => request<Settings>('/api/settings'),
  rtmpIngestStreamKey: () =>
    request<{ stream_key: string }>('/api/settings/rtmp-ingest/stream-key'),
  update: (body: Partial<SettingsUpdate>) =>
    request<Settings>('/api/settings', { method: 'PUT', body }),
} satisfies SettingsApi;

export const system = {
  diagnostics: (refresh = false) =>
    request<DiagnosticsSnapshot>(`/api/system/diagnostics${refresh ? '?refresh=1' : ''}`),
  restartSink: () => request<unknown>('/api/system/restart-sink', { method: 'POST' }),
  refreshSource: () => request<unknown>('/api/system/refresh', { method: 'POST' }),
  reload: () => request<{ ok: true; changed: boolean }>('/api/reload', { method: 'POST' }),
  checkOnline: () => request<{ ok: true }>('/api/online/check', { method: 'POST' }),
  backupDownloadUrl: () => '/api/system/backup',
  restore: (file: File) => {
    const form = new FormData();
    form.append('file', file, file.name);
    return request<RestoreResponse>('/api/system/restore', {
      method: 'POST',
      body: form,
    });
  },
};

export const webhooks = {
  test: () => request<{ ok: true; status: number }>('/api/webhooks/test', { method: 'POST' }),
};

function logQuery(params: LogQueryParams, format?: 'log' | 'json'): string {
  const search = new URLSearchParams(format ? { format } : {});
  if (params.limit !== undefined) search.set('limit', String(params.limit));
  if (params.offset !== undefined) search.set('offset', String(params.offset));
  if (params.level) search.set('level', params.level);
  if (params.q) search.set('q', params.q);
  if (params.streamer) search.set('streamer', params.streamer);
  if (params.since) search.set('since', params.since);
  if (params.until) search.set('until', params.until);
  return search.toString();
}

export const logs = {
  list: async (limit = 300) =>
    normalizeList<LogEntry>(await request<LogsResponse>(`/api/logs?limit=${limit}`), 'lines'),
  query: (params: LogQueryParams = {}) => {
    const qs = logQuery(params);
    return request<LogPageResponse>(`/api/logs${qs ? `?${qs}` : ''}`);
  },
  exportDownload: async (
    format: 'log' | 'json',
    params: LogQueryParams = {},
  ): Promise<{ blob: Blob; filename: string }> => {
    const response = await requestResponse(`/api/logs/export?${logQuery(params, format)}`, {
      accept: '*/*',
    });
    const disposition = response.headers.get('content-disposition') ?? '';
    const match = /filename="([^"]+)"/.exec(disposition);
    const filename = match?.[1] ?? `relay-logs.${format}`;
    return { blob: await response.blob(), filename };
  },
  clear: () => request<{ ok: true }>('/api/logs', { method: 'DELETE' }),
};

export const audit = {
  query: (params: AuditQueryParams = {}) => {
    const search = new URLSearchParams();
    if (params.actor) search.set('actor', params.actor);
    if (params.action) search.set('action', params.action);
    if (params.source) search.set('source', params.source);
    if (params.q) search.set('q', params.q);
    if (params.limit !== undefined) search.set('limit', String(params.limit));
    if (params.offset !== undefined) search.set('offset', String(params.offset));
    const qs = search.toString();
    return request<AuditPageResponse>(`/api/audit${qs ? `?${qs}` : ''}`);
  },
};
