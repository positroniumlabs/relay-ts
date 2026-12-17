import type {
  ApiKeyItem,
  ApiKeyScopeInfo,
  AuditPageResponse,
  AuditQueryParams,
  AuthMe,
  AuthMethods,
  AuthSessionInfo,
  AutoStartTimeWindow,
  BlizzardCharacterSnapshot,
  LoginResult,
  TotpEnableResponse,
  TotpSetupResponse,
  TotpStatus,
  BulkAddInput,
  BulkAddResult,
  ChatAnalyticsSnapshot,
  DiagnosticsSnapshot,
  TikTokAccountPublic,
  TikTokAccountsResponse,
  AutomationsListResponse,
  AutomationWorkflow,
  WorkflowExecutionLog,
  DiscoveryHit,
  DiscoveryProviderStatus,
  DiscoveryResponse,
  DiscoveryStatusResponse,
  DiscoverySuggestResponse,
  EarningsHistoryPoint,
  EarningsPeriod,
  EarningsSnapshot,
  PauseAsset,
  PausePreviewInput,
  PreferredAutoMode,
  ChatlogAnchorMode,
  LogEntry,
  LogPageResponse,
  LogQueryParams,
  LogsResponse,
  MediaChatlogBinding,
  MediaChatlogResponse,
  MediaFile,
  MediaListResponse,
  MediaUploadResult,
  OverlayScene,
  Playlist,
  PlaylistInput,
  PlaylistsResponse,
  PlaybackLoop,
  PlaybackState,
  QueueSnapshot,
  SoundboardState,
  OverlayMediaEntry,
  OverlayMediaLiveState,
  OverlayMediaPatch,
  MediaAlertCreateInput,
  MediaAlertEntry,
  MediaAlertLiveState,
  MediaAlertPatch,
  OverlayLayer,
  OverlayLayerStats,
  SoundEntry,
  SoundKind,
  MusicLoopMode,
  RecordingClipInput,
  RecordingClipResponse,
  RecordingFile,
  RecordingMarker,
  RecordingMarkerCreateInput,
  RecordingMarkersResponse,
  RecordingsListResponse,
  RestoreResponse,
  ScheduleRule,
  ScheduleRuleInput,
  Settings,
  SettingsUpdate,
  ShutdownCountdownSnapshot,
  ShutdownCountdownStartInput,
  StatusPayload,
  Streamer,
  StreamerCreateInput,
  StreamerInput,
  StreamerOverlaysInput,
  StreamersResponse,
  StudioPreviewInput,
  QuickStartInput,
  TelegramLoginRequest,
  TelegramLoginStatus,
  TitlePreview,
  YouTubeBroadcast,
  YouTubeBroadcastInput,
  YouTubeBroadcastList,
  YouTubeBroadcastTransition,
  YouTubeBroadcastUpdate,
  YouTubeLiveChatPage,
  BroadcastMetadataPreview,
  BroadcastTemplateSettings,
  YouTubeAutomationRuntimeState,
  YouTubeAutomationStatus,
  YouTubeAutoStartMode,
  YouTubeAutoStopMode,
  YouTubeStatus,
} from './types';

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH';
  body?: unknown;
  signal?: AbortSignal;
  /** Set to false to handle 401 responses locally (used by auth endpoints). */
  authRedirect?: boolean;
}

let unauthorizedHandler: (() => void) | null = null;

export function setUnauthorizedHandler(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}

function extractMessage(data: unknown, status: number): { code: string; message: string } {
  if (data && typeof data === 'object') {
    const record = data as Record<string, unknown>;
    const error = record['error'];
    if (error && typeof error === 'object') {
      const detail = error as Record<string, unknown>;
      const code = typeof detail['code'] === 'string' ? detail['code'] : 'http_error';
      const message = typeof detail['message'] === 'string' ? detail['message'] : '';
      if (message) return { code, message };
    }
    if (typeof record['message'] === 'string' && record['message']) {
      return { code: 'http_error', message: record['message'] };
    }
  }
  return {
    code: status === 0 ? 'network_error' : 'http_error',
    message:
      status === 0
        ? 'Verbindung zum Server fehlgeschlagen.'
        : `Anfrage fehlgeschlagen (HTTP ${status}).`,
  };
}

async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const method = options.method ?? 'GET';
  const headers: Record<string, string> = { Accept: 'application/json' };
  const isFormData = typeof FormData !== 'undefined' && options.body instanceof FormData;
  if (options.body !== undefined && !isFormData) headers['Content-Type'] = 'application/json';

  let response: Response;
  try {
    response = await fetch(path, {
      method,
      credentials: 'include',
      headers,
      body: options.body === undefined ? undefined : isFormData ? (options.body as BodyInit) : JSON.stringify(options.body),
      signal: options.signal,
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    throw new ApiError(0, 'network_error', 'Verbindung zum Server fehlgeschlagen.');
  }

  const contentType = response.headers.get('content-type') ?? '';
  let data: unknown = null;
  if (response.status !== 204) {
    if (contentType.includes('application/json')) {
      data = await response.json().catch(() => null);
    } else {
      await response.text().catch(() => '');
    }
  }

  if (!response.ok) {
    const { code, message } = extractMessage(data, response.status);
    if (response.status === 401 && options.authRedirect !== false) {
      unauthorizedHandler?.();
    }
    throw new ApiError(response.status, code, message);
  }

  return data as T;
}

function normalizeList<T>(data: unknown, key: string): T[] {
  if (Array.isArray(data)) return data as T[];
  if (data && typeof data === 'object') {
    const value = (data as Record<string, unknown>)[key];
    if (Array.isArray(value)) return value as T[];
  }
  return [];
}

function normalizeLogs(data: unknown): LogEntry[] {
  return normalizeList<LogEntry>(data, 'lines');
}

function unwrapResource<T>(data: unknown, key: string): T {
  if (data && typeof data === 'object' && key in data) {
    return (data as Record<string, unknown>)[key] as T;
  }
  return data as T;
}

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

export interface StatusApi {
  get(): Promise<StatusPayload>;
}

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

export interface SettingsApi {
  get(): Promise<Settings>;
  rtmpIngestStreamKey(): Promise<{ stream_key: string }>;
  update(body: Partial<SettingsUpdate>): Promise<Settings>;
}

export interface PlaylistsApi {
  list(): Promise<Playlist[]>;
  create(body: PlaylistInput): Promise<unknown>;
  update(id: string, body: PlaylistInput): Promise<unknown>;
  remove(id: string): Promise<unknown>;
  play(id: string): Promise<unknown>;
  next(): Promise<unknown>;
  previous(): Promise<unknown>;
  tune(playlistId: string, channel: string): Promise<unknown>;
  stop(): Promise<unknown>;
}

export interface QueueApi {
  get(): Promise<QueueSnapshot>;
  add(channel: string): Promise<{ queue: QueueSnapshot }>;
  remove(id: string): Promise<{ queue: QueueSnapshot }>;
  updateEntry(id: string, durationSeconds: number | null): Promise<{ queue: QueueSnapshot }>;
  duplicate(id: string): Promise<{ queue: QueueSnapshot }>;
  setLoop(loop: boolean): Promise<{ queue: QueueSnapshot }>;
  move(id: string, to: number): Promise<{ queue: QueueSnapshot }>;
  clear(): Promise<{ queue: QueueSnapshot }>;
  play(index?: number): Promise<{ ok: true; status: StatusPayload; queue: QueueSnapshot }>;
  next(): Promise<{ ok: true; status: StatusPayload; queue: QueueSnapshot }>;
  previous(): Promise<{ ok: true; status: StatusPayload; queue: QueueSnapshot }>;
  stop(): Promise<{ ok: true; status: StatusPayload; queue: QueueSnapshot }>;
  now(channel: string): Promise<{ ok: true; status: StatusPayload; queue: QueueSnapshot }>;
  seek(seconds: number): Promise<{ ok: true; status: StatusPayload; queue: QueueSnapshot }>;
}

export const api = {
  auth: {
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
    logout: () =>
      request<{ ok: true }>('/api/auth/logout', { method: 'POST', authRedirect: false }),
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
  } satisfies AuthApi,

  status: {
    get: () => request<StatusPayload>('/api/status'),
  } satisfies StatusApi,

  earnings: {
    get: () => request<EarningsSnapshot | null>('/api/earnings'),
    history: (period: EarningsPeriod, limit = 240) =>
      request<{ period: EarningsPeriod; points: EarningsHistoryPoint[] }>(
        `/api/earnings/history?period=${encodeURIComponent(period)}&limit=${limit}`,
      ),
    setPeriod: (period: EarningsPeriod) =>
      request<{ ok: true; earnings: EarningsSnapshot | null }>('/api/earnings/period', {
        method: 'POST',
        body: { period },
      }),
    refresh: () =>
      request<{ ok: true; earnings: EarningsSnapshot | null }>('/api/earnings/refresh', {
        method: 'POST',
      }),
  },

  blizzard: {
    character: () => request<BlizzardCharacterSnapshot | null>('/api/blizzard/character'),
    refresh: () =>
      request<{ ok: true; blizzard: BlizzardCharacterSnapshot | null }>('/api/blizzard/refresh', {
        method: 'POST',
      }),
  },

  streamers: {
    list: async () => normalizeList<Streamer>(await request<StreamersResponse>('/api/streamers'), 'streamers'),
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
    title: (id: string) =>
      request<TitlePreview>(`/api/streamers/${encodeURIComponent(id)}/title`),
    bulkAdd: (body: BulkAddInput) =>
      request<BulkAddResult>('/api/streamers/bulk', { method: 'POST', body }),
  } satisfies StreamersApi,

  settings: {
    get: () => request<Settings>('/api/settings'),
    rtmpIngestStreamKey: () =>
      request<{ stream_key: string }>('/api/settings/rtmp-ingest/stream-key'),
    update: (body: Partial<SettingsUpdate>) => request<Settings>('/api/settings', { method: 'PUT', body }),
  } satisfies SettingsApi,

  media: {
    list: () => request<MediaListResponse>('/api/media'),
    thumbnailUrl: (filename: string): string =>
      `/api/media/${encodeURIComponent(filename)}/thumbnail`,
    upload: async (
      file: File,
      onProgress?: (percent: number, speedBps?: number) => void,
    ): Promise<MediaUploadResult> => {
      const CHUNK_THRESHOLD = 16 * 1024 * 1024;
      if (file.size < CHUNK_THRESHOLD) {
        return uploadMultipart(file, onProgress);
      }
      return uploadChunked(file, onProgress);
    },
    remove: (filename: string) =>
      request<{ ok: true }>(`/api/media/${encodeURIComponent(filename)}`, {
        method: 'DELETE',
      }),
    getChatlog: (filename: string) =>
      request<MediaChatlogResponse>(`/api/media/${encodeURIComponent(filename)}/chatlog`),
    importChatlog: (
      filename: string,
      file: File,
      options?: {
        enabled?: boolean;
        anchor_mode?: ChatlogAnchorMode;
        anchor_time?: string;
        time_offset_seconds?: number;
      },
    ) => {
      const form = new FormData();
      if (options?.enabled !== undefined) form.append('enabled', String(options.enabled));
      if (options?.anchor_mode) form.append('anchor_mode', options.anchor_mode);
      if (options?.anchor_time) form.append('anchor_time', options.anchor_time);
      if (options?.time_offset_seconds !== undefined) {
        form.append('time_offset_seconds', String(options.time_offset_seconds));
      }
      form.append('file', file);
      return request<{ binding: MediaChatlogBinding; sample_messages: MediaChatlogResponse['sample_messages'] }>(
        `/api/media/${encodeURIComponent(filename)}/chatlog/import`,
        { method: 'POST', body: form },
      );
    },
    updateChatlog: (
      filename: string,
      patch: {
        enabled?: boolean;
        anchor_mode?: ChatlogAnchorMode;
        anchor_time?: string;
        time_offset_seconds?: number;
      },
    ) =>
      request<{ binding: MediaChatlogBinding; sample_messages: MediaChatlogResponse['sample_messages'] }>(
        `/api/media/${encodeURIComponent(filename)}/chatlog`,
        { method: 'PATCH', body: patch },
      ),
    deleteChatlog: (filename: string) =>
      request<{ ok: true; removed: boolean }>(
        `/api/media/${encodeURIComponent(filename)}/chatlog`,
        { method: 'DELETE' },
      ),
  },

  recordings: {
    list: () => request<RecordingsListResponse>('/api/recordings'),
    downloadUrl: (filename: string): string =>
      `/api/recordings/${encodeURIComponent(filename)}`,
    remove: (filename: string) =>
      request<{ ok: true }>(`/api/recordings/${encodeURIComponent(filename)}`, {
        method: 'DELETE',
      }),
    listMarkers: (filename: string) =>
      request<RecordingMarkersResponse>(`/api/recordings/${encodeURIComponent(filename)}/markers`),
    addMarker: (filename: string, input: RecordingMarkerCreateInput = {}) =>
      request<{ ok: true; marker: RecordingMarker }>(
        `/api/recordings/${encodeURIComponent(filename)}/markers`,
        {
          method: 'POST',
          body: input,
        },
      ),
    removeMarker: (filename: string, markerId: string) =>
      request<{ ok: true }>(
        `/api/recordings/${encodeURIComponent(filename)}/markers/${encodeURIComponent(markerId)}`,
        {
          method: 'DELETE',
        },
      ),
    createClip: (filename: string, input: RecordingClipInput) =>
      request<RecordingClipResponse>(`/api/recordings/${encodeURIComponent(filename)}/clip`, {
        method: 'POST',
        body: input,
      }),
  },

  playlists: {
    list: async () =>
      normalizeList<Playlist>(await request<PlaylistsResponse>('/api/playlists'), 'playlists'),
    create: (body: PlaylistInput) =>
      request<unknown>('/api/playlists', { method: 'POST', body }),
    update: (id: string, body: PlaylistInput) =>
      request<unknown>(`/api/playlists/${encodeURIComponent(id)}`, { method: 'PUT', body }),
    remove: (id: string) =>
      request<unknown>(`/api/playlists/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    play: (id: string) =>
      request<unknown>(`/api/playlists/${encodeURIComponent(id)}/play`, { method: 'POST' }),
    next: () => request<unknown>('/api/playlists/next', { method: 'POST' }),
    previous: () => request<unknown>('/api/playlists/previous', { method: 'POST' }),
    tune: (playlistId: string, channel: string) =>
      request<unknown>(
        `/api/playlists/${encodeURIComponent(playlistId)}/tune/${encodeURIComponent(channel)}`,
        { method: 'POST' },
      ),
    stop: () => request<unknown>('/api/playlists/stop', { method: 'POST' }),
  } satisfies PlaylistsApi,

  queue: {
    get: () => request<QueueSnapshot>('/api/queue'),
    add: (channel: string) =>
      request<{ queue: QueueSnapshot }>('/api/queue/entries', {
        method: 'POST',
        body: { channel },
      }),
    remove: (id: string) =>
      request<{ queue: QueueSnapshot }>(`/api/queue/entries/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      }),
    updateEntry: (id: string, durationSeconds: number | null) =>
      request<{ queue: QueueSnapshot }>(`/api/queue/entries/${encodeURIComponent(id)}`, {
        method: 'PUT',
        body: { duration_seconds: durationSeconds },
      }),
    duplicate: (id: string) =>
      request<{ queue: QueueSnapshot }>(
        `/api/queue/entries/${encodeURIComponent(id)}/duplicate`,
        { method: 'POST' },
      ),
    setLoop: (loop: boolean) =>
      request<{ queue: QueueSnapshot }>('/api/queue/loop', {
        method: 'PUT',
        body: { loop },
      }),
    move: (id: string, to: number) =>
      request<{ queue: QueueSnapshot }>('/api/queue/move', { method: 'POST', body: { id, to } }),
    clear: () => request<{ queue: QueueSnapshot }>('/api/queue', { method: 'DELETE' }),
    play: (index = 0) =>
      request<{ ok: true; status: StatusPayload; queue: QueueSnapshot }>('/api/queue/play', {
        method: 'POST',
        body: { index },
      }),
    previous: () =>
      request<{ ok: true; status: StatusPayload; queue: QueueSnapshot }>('/api/queue/previous', {
        method: 'POST',
      }),
    next: () =>
      request<{ ok: true; status: StatusPayload; queue: QueueSnapshot }>('/api/queue/next', {
        method: 'POST',
      }),
    stop: () =>
      request<{ ok: true; status: StatusPayload; queue: QueueSnapshot }>('/api/queue/stop', {
        method: 'POST',
      }),
    now: (channel: string) =>
      request<{ ok: true; status: StatusPayload; queue: QueueSnapshot }>('/api/queue/now', {
        method: 'POST',
        body: { channel },
      }),
    seek: (seconds: number) =>
      request<{ ok: true; status: StatusPayload; queue: QueueSnapshot }>('/api/queue/seek', {
        method: 'POST',
        body: { seconds },
      }),
  } satisfies QueueApi,

  logs: {
    list: async (limit = 300) => normalizeLogs(await request<LogsResponse>(`/api/logs?limit=${limit}`)),
    query: (params: LogQueryParams = {}) => {
      const search = new URLSearchParams();
      if (params.limit !== undefined) search.set('limit', String(params.limit));
      if (params.offset !== undefined) search.set('offset', String(params.offset));
      if (params.level) search.set('level', params.level);
      if (params.q) search.set('q', params.q);
      if (params.streamer) search.set('streamer', params.streamer);
      if (params.since) search.set('since', params.since);
      if (params.until) search.set('until', params.until);
      const qs = search.toString();
      return request<LogPageResponse>(`/api/logs${qs ? `?${qs}` : ''}`);
    },
    exportDownload: async (
      format: 'log' | 'json',
      params: LogQueryParams = {},
    ): Promise<{ blob: Blob; filename: string }> => {
      const search = new URLSearchParams({ format });
      if (params.limit !== undefined) search.set('limit', String(params.limit));
      if (params.offset !== undefined) search.set('offset', String(params.offset));
      if (params.level) search.set('level', params.level);
      if (params.q) search.set('q', params.q);
      if (params.streamer) search.set('streamer', params.streamer);
      if (params.since) search.set('since', params.since);
      if (params.until) search.set('until', params.until);
      let response: Response;
      try {
        response = await fetch(`/api/logs/export?${search.toString()}`, {
          credentials: 'include',
        });
      } catch {
        throw new ApiError(0, 'network_error', 'Verbindung zum Server fehlgeschlagen.');
      }
      if (!response.ok) {
        const data = await response.json().catch(() => null);
        const { code, message } = extractMessage(data, response.status);
        if (response.status === 401) unauthorizedHandler?.();
        throw new ApiError(response.status, code, message);
      }
      const disposition = response.headers.get('content-disposition') ?? '';
      const match = /filename="([^"]+)"/.exec(disposition);
      const filename = match?.[1] ?? `relay-logs.${format}`;
      return { blob: await response.blob(), filename };
    },
    clear: () => request<{ ok: true }>('/api/logs', { method: 'DELETE' }),
  },

  audit: {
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
  },

  overlays: {
    previewUrl: (sample = false): string =>
      `/api/overlays/preview.png${sample ? '?sample=1' : ''}`,
    save: (overlays: StreamerOverlaysInput) =>
      request<Settings>('/api/overlays', { method: 'PUT', body: { overlays } }),
    studioPreview: async (body: StudioPreviewInput, signal?: AbortSignal): Promise<Blob> => {
      let response: Response;
      try {
        response = await fetch('/api/overlays/studio.png', {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json', Accept: 'image/png' },
          body: JSON.stringify(body),
          signal,
        });
      } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') throw error;
        throw new ApiError(0, 'network_error', 'Verbindung zum Server fehlgeschlagen.');
      }
      if (!response.ok) {
        const data = await response.json().catch(() => null);
        const { code, message } = extractMessage(data, response.status);
        if (response.status === 401) unauthorizedHandler?.();
        throw new ApiError(response.status, code, message);
      }
      return response.blob();
    },
    testGiftAlert: (body?: {
      streamer?: string;
      user?: string;
      gift?: string;
      count?: number;
      coins?: number;
    }) =>
      request<{ ok: boolean; event: Record<string, unknown> }>('/api/overlays/gift-alert/test', {
        method: 'POST',
        body: body ?? {},
      }),
    layers: {
      list: () =>
        request<{ layers: OverlayLayer[]; stats: OverlayLayerStats | null }>('/api/overlays/layers'),
      create: (input: Partial<OverlayLayer>) =>
        request<{ layer: OverlayLayer; layers: OverlayLayer[] }>('/api/overlays/layers', {
          method: 'POST',
          body: input,
        }),
      patch: (id: string, patch: Partial<OverlayLayer>) =>
        request<{ layer: OverlayLayer; layers: OverlayLayer[] }>(
          `/api/overlays/layers/${encodeURIComponent(id)}`,
          { method: 'PATCH', body: patch },
        ),
      remove: (id: string) =>
        request<{ ok: boolean; layers: OverlayLayer[] }>(
          `/api/overlays/layers/${encodeURIComponent(id)}`,
          { method: 'DELETE' },
        ),
      reorder: (ids: string[]) =>
        request<{ layers: OverlayLayer[] }>('/api/overlays/layers/reorder', {
          method: 'POST',
          body: { ids },
        }),
      importPack: (layers: unknown[], mode: 'replace' | 'merge' = 'merge') =>
        request<{ layers: OverlayLayer[] }>('/api/overlays/layers/import', {
          method: 'POST',
          body: { layers, mode },
        }),
    },
  },

  chat: {
    analytics: () => request<ChatAnalyticsSnapshot>('/api/chat/analytics'),
    test: (username: string, text: string) =>
      request<{ ok: true; count: number }>('/api/chat/test', {
        method: 'POST',
        body: { username, text },
      }),
  },

  system: {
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
  },

  webhooks: {
    test: () => request<{ ok: true; status: number }>('/api/webhooks/test', { method: 'POST' }),
  },

  scenes: {
    list: () => request<{ scenes: OverlayScene[]; active_scene_id: string | null }>('/api/scenes'),
    create: (body: { name: string }) =>
      request<{ scene: OverlayScene; active_scene_id: string | null }>('/api/scenes', {
        method: 'POST',
        body,
      }),
    update: (id: string, body: { name?: string; capture_current?: boolean }) =>
      request<{ scene: OverlayScene; active_scene_id: string | null }>(
        `/api/scenes/${encodeURIComponent(id)}`,
        { method: 'PUT', body },
      ),
    remove: (id: string) =>
      request<{ ok: true; active_scene_id: string | null }>(
        `/api/scenes/${encodeURIComponent(id)}`,
        { method: 'DELETE' },
      ),
    activate: (id: string) =>
      request<{ ok: true; scene: OverlayScene; status: StatusPayload }>(
        `/api/scenes/${encodeURIComponent(id)}/activate`,
        { method: 'POST' },
      ),
  },

  schedules: {
    list: async () =>
      normalizeList<ScheduleRule>(await request<{ schedules: ScheduleRule[] }>('/api/schedules'), 'schedules'),
    create: async (body: ScheduleRuleInput) =>
      unwrapResource<ScheduleRule>(
        await request<{ schedule: ScheduleRule }>('/api/schedules', { method: 'POST', body }),
        'schedule',
      ),
    update: async (id: string, body: Partial<ScheduleRuleInput>) =>
      unwrapResource<ScheduleRule>(
        await request<{ schedule: ScheduleRule }>(`/api/schedules/${encodeURIComponent(id)}`, {
          method: 'PUT',
          body,
        }),
        'schedule',
      ),
    remove: (id: string) =>
      request<{ ok: true }>(`/api/schedules/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    run: (id: string) =>
      request<{ ok: true; schedule: ScheduleRule; status: StatusPayload }>(
        `/api/schedules/${encodeURIComponent(id)}/run`,
        { method: 'POST' },
      ),
  },

  quickstart: (body: QuickStartInput) =>
    request<unknown>('/api/quickstart', { method: 'POST', body }),

  screens: {
    show: (type: 'startup' | 'pause') =>
      request<unknown>(`/api/screens/${type}/start`, { method: 'POST' }),
    stop: () => request<unknown>('/api/screens/stop', { method: 'POST' }),
  },

  pause: {
    start: () => request<unknown>('/api/pause/start', { method: 'POST' }),    stop: () => request<unknown>('/api/pause/stop', { method: 'POST' }),
    assetUrl: (filename: string): string =>
      `/api/pause/assets/${encodeURIComponent(filename)}`,
    upload: async (file: File): Promise<PauseAsset> => {
      const form = new FormData();
      form.append('file', file);
      let response: Response;
      try {
        response = await fetch('/api/pause/assets', {
          method: 'POST',
          credentials: 'include',
          body: form,
        });
      } catch {
        throw new ApiError(0, 'network_error', 'Verbindung zum Server fehlgeschlagen.');
      }
      const data = await response.json().catch(() => null);
      if (!response.ok) {
        const { code, message } = extractMessage(data, response.status);
        if (response.status === 401) unauthorizedHandler?.();
        throw new ApiError(response.status, code, message);
      }
      return (data as { asset: PauseAsset }).asset;
    },
    remove: (filename: string) =>
      request<{ ok: true }>(`/api/pause/assets/${encodeURIComponent(filename)}`, {
        method: 'DELETE',
      }),
    preview: async (body: PausePreviewInput, signal?: AbortSignal): Promise<Blob> => {
      let response: Response;
      try {
        response = await fetch('/api/pause/preview.png', {
          method: 'POST',
          credentials: 'include',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
          signal,
        });
      } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') throw error;
        throw new ApiError(0, 'network_error', 'Verbindung zum Server fehlgeschlagen.');
      }
      if (!response.ok) {
        const data = await response.json().catch(() => null);
        const { code, message } = extractMessage(data, response.status);
        if (response.status === 401) unauthorizedHandler?.();
        throw new ApiError(response.status, code, message);
      }
      return response.blob();
    },
  },
  countdown: {
    get: () => request<ShutdownCountdownSnapshot>('/api/countdown'),
    start: (input: ShutdownCountdownStartInput) =>
      request<{ ok: true; countdown: ShutdownCountdownSnapshot; status: StatusPayload }>(
        '/api/countdown/start',
        { method: 'POST', body: input },
      ),
    adjust: (deltaSeconds: number) =>
      request<{ ok: true; countdown: ShutdownCountdownSnapshot; status: StatusPayload }>(
        '/api/countdown/adjust',
        { method: 'POST', body: { delta_seconds: deltaSeconds } },
      ),
    cancel: () =>
      request<{ ok: true; countdown: ShutdownCountdownSnapshot; status: StatusPayload }>(
        '/api/countdown/cancel',
        { method: 'POST' },
      ),
    triggerNow: () =>
      request<{ ok: true; countdown: ShutdownCountdownSnapshot; status: StatusPayload }>(
        '/api/countdown/trigger',
        { method: 'POST' },
      ),
  },
  youtube: {
    status: () => request<YouTubeStatus>('/api/youtube/status'),
    automationState: () =>
      request<YouTubeAutomationRuntimeState>('/api/youtube/automation/state'),
    setAutoLiveMode: (mode: PreferredAutoMode) =>
      request<{
        ok: boolean;
        mode: PreferredAutoMode;
        switched_monitor_provider: boolean;
        settings: Settings;
        automation: YouTubeAutomationStatus;
        state: YouTubeAutomationRuntimeState;
      }>('/api/youtube/automation/mode', { method: 'PUT', body: { mode } }),
    recheckAutomation: () =>
      request<YouTubeAutomationRuntimeState>('/api/youtube/automation/recheck', { method: 'POST' }),
    clearCooldown: (streamerId?: string) =>
      request<YouTubeAutomationRuntimeState>('/api/youtube/automation/clear-cooldown', {
        method: 'POST',
        body: streamerId ? { streamer_id: streamerId } : {},
      }),
    syncMetadata: (options?: { upload_thumbnail?: boolean }) =>
      request<{ ok: true; broadcast_id: string | null; title: string | null }>(
        '/api/youtube/automation/sync-metadata',
        { method: 'POST', body: options ?? {} },
      ),
    updateAutomation: (patch: {
      mode: 'off' | 'relay_only' | 'all';
      auto_start?: boolean | YouTubeAutoStartMode;
      auto_stop?: boolean | YouTubeAutoStopMode;
      auto_start_mode?: YouTubeAutoStartMode;
      auto_stop_mode?: YouTubeAutoStopMode;
      auto_start_window_minutes?: number;
      auto_start_delay_seconds?: number;
      auto_stop_delay_seconds?: number;
      auto_stop_idle_minutes?: number;
      auto_transition_retries?: number;
      auto_transition_backoff_seconds?: number;
      auto_start_time_window?: AutoStartTimeWindow;
      auto_stop_on_window_end?: boolean;
      auto_create_broadcast?: boolean;
      auto_update_metadata?: boolean;
      metadata_update_mode?: 'on_streamer_change' | 'always_on_start' | 'off';
      metadata_time_mode?: 'broadcast_start' | 'switch_time';
      metadata_preserve_live_on_reconnect?: boolean;
      metadata_update_cooldown_seconds?: number;
      auto_thumbnail?: boolean;
      auto_thumbnail_on_switch?: boolean;
      metadata_daily_credit_limit?: number;
      default_privacy?: 'public' | 'unlisted' | 'private';
      default_dvr?: boolean;
      broadcast_template?: BroadcastTemplateSettings;
    }) =>
      request<YouTubeAutomationStatus>('/api/youtube/automation', {
        method: 'PUT',
        body: patch,
      }),
    previewMetadata: (body: {
      streamer_id?: string;
      tiktok_title?: string;
      template?: BroadcastTemplateSettings;
    }) =>
      request<BroadcastMetadataPreview>('/api/youtube/metadata/preview', {
        method: 'POST',
        body,
      }),
    previewThumbnailSlate: async (body: {
      streamer_id?: string;
      tiktok_title?: string;
      title?: string;
      badge?: string;
      accent_color?: string;
      template?: BroadcastTemplateSettings;
    }): Promise<Blob> => {
      const response = await fetch('/api/youtube/thumbnail/slate/preview', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!response.ok) {
        throw new Error(`Thumbnail-Vorschau fehlgeschlagen (${response.status})`);
      }
      return response.blob();
    },
    uploadSlateThumbnail: (
      id: string,
      body?: {
        streamer_id?: string;
        tiktok_title?: string;
        title?: string;
        badge?: string;
        accent_color?: string;
        template?: BroadcastTemplateSettings;
      },
    ) =>
      request<{ ok: boolean; thumbnail_url: string | null }>(
        `/api/youtube/broadcasts/${encodeURIComponent(id)}/thumbnail/slate`,
        {
          method: 'POST',
          body: body ?? {},
        },
      ),
    start: () => request<{ url: string }>('/api/youtube/oauth/start'),
    broadcasts: () => request<YouTubeBroadcastList>('/api/youtube/broadcasts'),
    chat: (broadcastId: string, pageToken?: string) => {
      const search = new URLSearchParams({ broadcast_id: broadcastId });
      if (pageToken) search.set('page_token', pageToken);
      return request<YouTubeLiveChatPage>(`/api/youtube/chat?${search.toString()}`);
    },
    createBroadcast: (input: YouTubeBroadcastInput) =>
      request<YouTubeBroadcast>('/api/youtube/broadcasts', { method: 'POST', body: input }),
    updateBroadcast: (id: string, patch: YouTubeBroadcastUpdate) =>
      request<YouTubeBroadcast>(`/api/youtube/broadcasts/${encodeURIComponent(id)}`, {
        method: 'PUT',
        body: patch,
      }),
    publishBroadcast: (id: string) =>
      request<YouTubeBroadcast>(
        `/api/youtube/broadcasts/${encodeURIComponent(id)}/publish`,
        { method: 'POST' },
      ),
    transitionBroadcast: (id: string, status: YouTubeBroadcastTransition) =>
      request<{ ok: true; status: YouTubeBroadcastTransition }>(
        `/api/youtube/broadcasts/${encodeURIComponent(id)}/transition`,
        { method: 'POST', body: { status } },
      ),
    assignBroadcast: (id: string, streamerId: string) =>
      request<{ ok: true; stream_status: string | null }>(
        `/api/youtube/broadcasts/${encodeURIComponent(id)}/assign`,
        { method: 'POST', body: { streamer_id: streamerId } },
      ),
    deleteBroadcast: (id: string) =>
      request<{ ok: true }>(`/api/youtube/broadcasts/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      }),
    uploadThumbnail: (id: string, file: File) => {
      const form = new FormData();
      form.append('file', file, file.name);
      return request<{ ok: boolean; thumbnail_url: string | null }>(
        `/api/youtube/broadcasts/${encodeURIComponent(id)}/thumbnail`,
        {
          method: 'POST',
          body: form,
        },
      );
    },
    disconnect: () =>
      request<YouTubeStatus>('/api/youtube/oauth/disconnect', { method: 'POST' }),
  },
  discovery: {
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
    accounts: () =>
      request<TikTokAccountsResponse>('/api/discovery/accounts'),
    addAccount: (body: { label: string; sessionId: string; targetIdc?: string; username?: string }) =>
      request<{ ok: true; account: TikTokAccountPublic }>('/api/discovery/accounts', {
        method: 'POST',
        body,
      }),
    activateAccount: (id: string) =>
      request<{ ok: true; account: TikTokAccountPublic }>(`/api/discovery/accounts/${encodeURIComponent(id)}/activate`, {
        method: 'POST',
      }),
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
      request<{ ok: true; streamer: Streamer; created: boolean; queue: QueueSnapshot; status: StatusPayload }>(
        '/api/discovery/queue',
        { method: 'POST', body: { handle, mode } },
      ),
    switch: (handle: string) =>
      request<{ ok: true; streamer: Streamer; created: boolean; status: StatusPayload }>(
        '/api/discovery/switch',
        { method: 'POST', body: { handle } },
      ),
  },
  playback: {
    get: () => request<PlaybackState>('/api/playback'),
    play: () => request<{ ok: true; status: StatusPayload }>('/api/playback/play', { method: 'POST' }),
    pause: () => request<{ ok: true; status: StatusPayload }>('/api/playback/pause', { method: 'POST' }),
    resume: () => request<{ ok: true; status: StatusPayload }>('/api/playback/resume', { method: 'POST' }),
    hold: () => request<{ ok: true; status: StatusPayload }>('/api/playback/hold', { method: 'POST' }),
    release: () => request<{ ok: true; status: StatusPayload }>('/api/playback/release', { method: 'POST' }),
    history: () =>
      request<{ history: { channel: string; label: string; played_at: string }[] }>(
        '/api/queue/history',
      ),
    stop: () => request<{ ok: true; status: StatusPayload }>('/api/playback/stop', { method: 'POST' }),
    next: () => request<{ ok: true; status: StatusPayload }>('/api/playback/next', { method: 'POST' }),
    previous: () =>
      request<{ ok: true; status: StatusPayload }>('/api/playback/previous', { method: 'POST' }),
    seek: (seconds: number) =>
      request<{ ok: true; status: StatusPayload }>('/api/playback/seek', {
        method: 'POST',
        body: { seconds },
      }),
    loop: (loop: PlaybackLoop) =>
      request<{ ok: true; queue: QueueSnapshot; state: PlaybackState }>('/api/playback/loop', {
        method: 'POST',
        body: { loop },
      }),
    queueNow: (channel: string) =>
      request<{ ok: true; status: StatusPayload }>('/api/playback/queue-now', {
        method: 'POST',
        body: { channel },
      }),
    enqueue: (channel: string, mode: 'now' | 'next' | 'end' = 'next') =>
      request<{ ok: true; queue: QueueSnapshot; state: PlaybackState }>(
        '/api/playback/enqueue',
        { method: 'POST', body: { channel, mode } },
      ),
    queueFromPlaylist: (playlistId: string, mode: 'replace' | 'append' = 'replace', play = false) =>
      request<{ ok: true; queue: QueueSnapshot; state: PlaybackState; status?: StatusPayload }>(
        '/api/playback/queue-from-playlist',
        { method: 'POST', body: { playlist_id: playlistId, mode, play } },
      ),
  },

  automations: {
    list: () => request<AutomationsListResponse>('/api/automations'),
    get: (id: string) => request<{ workflow: AutomationWorkflow }>(`/api/automations/${encodeURIComponent(id)}`),
    create: (body: Partial<AutomationWorkflow>) =>
      request<{ workflow: AutomationWorkflow }>('/api/automations', {
        method: 'POST',
        body,
      }),
    update: (id: string, body: Partial<AutomationWorkflow>) =>
      request<{ workflow: AutomationWorkflow }>(`/api/automations/${encodeURIComponent(id)}`, {
        method: 'PUT',
        body,
      }),
    remove: (id: string) =>
      request<{ ok: true }>(`/api/automations/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      }),
    duplicate: (id: string) =>
      request<{ workflow: AutomationWorkflow }>(`/api/automations/${encodeURIComponent(id)}/duplicate`, {
        method: 'POST',
      }),
    execute: (id: string, triggerNodeId?: string, payload?: Record<string, unknown>) =>
      request<{ ok: boolean; execution: WorkflowExecutionLog; status: StatusPayload }>(
        `/api/automations/${encodeURIComponent(id)}/execute`,
        {
          method: 'POST',
          body: { triggerNodeId, payload },
        },
      ),
  },

  apiKeys: {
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
  },

  soundboard: {
    get: () => request<SoundboardState>('/api/soundboard'),
    upload: async (
      file: File,
      meta?: { kind?: SoundKind; name?: string; color?: string; hotkey?: string; gain_db?: number },
    ) => {
      const form = new FormData();
      if (meta?.kind) form.append('kind', meta.kind);
      if (meta?.name) form.append('name', meta.name);
      if (meta?.color) form.append('color', meta.color);
      if (meta?.hotkey) form.append('hotkey', meta.hotkey);
      if (meta?.gain_db !== undefined) form.append('gain_db', String(meta.gain_db));
      form.append('file', file);
      return request<{ ok: true; sound: SoundEntry; state: SoundboardState }>('/api/soundboard/sounds', {
        method: 'POST',
        body: form,
      });
    },
    update: (
      id: string,
      patch: Partial<Pick<SoundEntry, 'name' | 'kind' | 'gain_db' | 'color' | 'hotkey'>>,
    ) =>
      request<{ ok: true; sound: SoundEntry; state: SoundboardState }>(
        `/api/soundboard/sounds/${encodeURIComponent(id)}`,
        { method: 'PUT', body: patch },
      ),
    remove: (id: string) =>
      request<{ ok: true; state: SoundboardState }>(
        `/api/soundboard/sounds/${encodeURIComponent(id)}`,
        { method: 'DELETE' },
      ),
    play: (id: string, opts?: { gain_db?: number; target?: SoundKind }) =>
      request<{ ok: true; sound: SoundEntry; state: SoundboardState }>(
        `/api/soundboard/play/${encodeURIComponent(id)}`,
        { method: 'POST', body: opts ?? {} },
      ),
    stop: (scope: 'all' | 'sfx' | 'music' = 'all') =>
      request<{ ok: true; state: SoundboardState }>(`/api/soundboard/stop?scope=${scope}`, {
        method: 'POST',
      }),
    nextMusic: () =>
      request<{ ok: true; sound: SoundEntry | null; state: SoundboardState }>(
        '/api/soundboard/music/next',
        { method: 'POST' },
      ),
    pauseMusic: () =>
      request<{ ok: true; paused: boolean; state: SoundboardState }>(
        '/api/soundboard/music/pause',
        { method: 'POST' },
      ),
    setMusicLoop: (loop: MusicLoopMode) =>
      request<{ ok: true; loop: MusicLoopMode; state: SoundboardState }>(
        '/api/soundboard/music/loop',
        { method: 'POST', body: { loop } },
      ),
    setVolume: (patch: {
      master_gain_db?: number;
      sfx_gain_db?: number;
      music_gain_db?: number;
    }) =>
      request<{ ok: true; state: SoundboardState }>('/api/soundboard/volume', {
        method: 'POST',
        body: patch,
      }),
  },
  overlayMedia: {
    list: () => request<OverlayMediaLiveState>('/api/overlays/media'),
    upload: (file: File, options: { name?: string } = {}) => {
      const form = new FormData();
      form.append('file', file);
      const params = new URLSearchParams();
      if (options.name) params.set('name', options.name);
      const query = params.toString();
      return request<{ entry: OverlayMediaEntry; state: OverlayMediaLiveState }>(
        `/api/overlays/media${query ? `?${query}` : ''}`,
        { method: 'POST', body: form },
      );
    },
    update: (id: string, patch: OverlayMediaPatch) =>
      request<{ entry: OverlayMediaEntry; state: OverlayMediaLiveState }>(
        `/api/overlays/media/${encodeURIComponent(id)}`,
        { method: 'PATCH', body: patch },
      ),
    remove: (id: string, force = false) =>
      request<{ ok: true; state: OverlayMediaLiveState }>(
        `/api/overlays/media/${encodeURIComponent(id)}${force ? '?force=true' : ''}`,
        { method: 'DELETE' },
      ),
    fileUrl: (id: string) => `/api/overlays/media/${encodeURIComponent(id)}/file`,
  },
  overlayAlerts: {
    list: () => request<MediaAlertLiveState>('/api/overlays/alerts'),
    create: (input: MediaAlertCreateInput) =>
      request<{ alert: MediaAlertEntry; state: MediaAlertLiveState }>('/api/overlays/alerts', {
        method: 'POST',
        body: input,
      }),
    update: (id: string, patch: MediaAlertPatch) =>
      request<{ alert: MediaAlertEntry; state: MediaAlertLiveState }>(
        `/api/overlays/alerts/${encodeURIComponent(id)}`,
        { method: 'PATCH', body: patch },
      ),
    remove: (id: string) =>
      request<{ ok: true; state: MediaAlertLiveState }>(
        `/api/overlays/alerts/${encodeURIComponent(id)}`,
        { method: 'DELETE' },
      ),
    trigger: (id: string) =>
      request<{ ok: true; state: MediaAlertLiveState }>(
        `/api/overlays/alerts/${encodeURIComponent(id)}/trigger`,
        { method: 'POST' },
      ),
    stop: () =>
      request<{ ok: true; state: MediaAlertLiveState }>('/api/overlays/alerts/stop', {
        method: 'POST',
      }),
  },
};

interface ChunkInitResponse {
  upload_id: string;
  filename: string;
  chunk_size: number;
  max_bytes: number;
}

function xhrUpload<T>(
  method: 'POST' | 'PUT',
  url: string,
  body: FormData | Blob,
  headers: Record<string, string>,
  onBytes?: (loaded: number) => void,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(method, url);
    xhr.withCredentials = true;
    for (const [key, value] of Object.entries(headers)) {
      xhr.setRequestHeader(key, value);
    }
    if (onBytes) {
      xhr.upload.addEventListener('progress', (event) => {
        if (event.lengthComputable) onBytes(event.loaded);
      });
    }
    xhr.addEventListener('load', () => {
      const data = (() => {
        try {
          return JSON.parse(xhr.responseText || '{}') as unknown;
        } catch {
          return null;
        }
      })();
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(data as T);
        return;
      }
      const { code, message } = extractMessage(data, xhr.status);
      if (xhr.status === 401) unauthorizedHandler?.();
      reject(new ApiError(xhr.status, code, message));
    });
    xhr.addEventListener('error', () => {
      reject(new ApiError(0, 'network_error', 'Verbindung zum Server fehlgeschlagen.'));
    });
    xhr.addEventListener('abort', () => {
      reject(new ApiError(0, 'aborted', 'Upload abgebrochen.'));
    });
    xhr.send(body);
  });
}

function uploadMultipart(
  file: File,
  onProgress?: (percent: number, speedBps?: number) => void,
): Promise<MediaUploadResult> {
  const form = new FormData();
  form.append('file', file);
  const startTime = performance.now();
  return xhrUpload<MediaUploadResult>('POST', '/api/media', form, {}, (loaded) => {
    if (!onProgress || file.size <= 0) return;
    const elapsedSec = Math.max(0.1, (performance.now() - startTime) / 1000);
    onProgress(Math.min(100, Math.round((loaded / file.size) * 100)), loaded / elapsedSec);
  });
}

async function uploadChunked(
  file: File,
  onProgress?: (percent: number, speedBps?: number) => void,
): Promise<MediaUploadResult> {
  const init = await request<ChunkInitResponse>('/api/media/upload/init', {
    method: 'POST',
    body: { filename: file.name, size: file.size },
  });

  const chunkSize = init.chunk_size;
  const totalChunks = Math.ceil(file.size / chunkSize);
  const loadedPerChunk = new Float64Array(totalChunks);
  const startTime = performance.now();

  const reportProgress = (): void => {
    if (!onProgress || file.size <= 0) return;
    let totalLoaded = 0;
    for (let i = 0; i < totalChunks; i += 1) totalLoaded += loadedPerChunk[i]!;
    const percent = Math.min(99, Math.round((totalLoaded / file.size) * 100));
    const elapsedSec = Math.max(0.1, (performance.now() - startTime) / 1000);
    onProgress(percent, totalLoaded / elapsedSec);
  };

  let nextChunkIndex = 0;
  const concurrency = Math.min(4, totalChunks);

  const uploadSingleChunk = async (index: number): Promise<void> => {
    const offset = index * chunkSize;
    const blob = file.slice(offset, Math.min(file.size, offset + chunkSize));
    let attempt = 0;
    while (true) {
      try {
        await xhrUpload(
          'PUT',
          `/api/media/upload/${encodeURIComponent(init.upload_id)}/chunk?offset=${offset}`,
          blob,
          { 'Content-Type': 'application/octet-stream' },
          (loaded) => {
            loadedPerChunk[index] = loaded;
            reportProgress();
          },
        );
        loadedPerChunk[index] = blob.size;
        reportProgress();
        return;
      } catch (error) {
        const retryable = error instanceof ApiError && (error.status === 0 || error.status >= 500);
        if (!retryable || attempt >= 2) throw error;
        attempt += 1;
        loadedPerChunk[index] = 0;
      }
    }
  };

  try {
    const workers = Array.from({ length: concurrency }, async () => {
      while (nextChunkIndex < totalChunks) {
        const index = nextChunkIndex;
        nextChunkIndex += 1;
        await uploadSingleChunk(index);
      }
    });
    await Promise.all(workers);

    const result = await request<MediaUploadResult>(
      `/api/media/upload/${encodeURIComponent(init.upload_id)}/complete`,
      { method: 'POST' },
    );
    onProgress?.(100);
    return result;
  } catch (error) {
    await request(`/api/media/upload/${encodeURIComponent(init.upload_id)}`, {
      method: 'DELETE',
    }).catch(() => undefined);
    throw error;
  }
}

export function errorMessage(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  if (error instanceof Error && error.message) return error.message;
  return 'Ein unbekannter Fehler ist aufgetreten.';
}
