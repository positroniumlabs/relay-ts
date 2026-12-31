import type {
  ChatAnalyticsSnapshot,
  OverlayScene,
  OverlayMediaEntry,
  OverlayMediaLiveState,
  OverlayMediaPatch,
  MediaAlertCreateInput,
  MediaAlertEntry,
  MediaAlertLiveState,
  MediaAlertPatch,
  OverlayLayer,
  OverlayLayerStats,
  Settings,
  StatusPayload,
  StreamerOverlaysInput,
  StudioPreviewInput,
} from './types.js';
import { request, requestResponse } from './http.js';

export const overlays = {
  previewUrl: (sample = false): string => `/api/overlays/preview.png${sample ? '?sample=1' : ''}`,
  save: (overlays: StreamerOverlaysInput) =>
    request<Settings>('/api/overlays', { method: 'PUT', body: { overlays } }),
  studioPreview: async (body: StudioPreviewInput, signal?: AbortSignal): Promise<Blob> => {
    const response = await requestResponse('/api/overlays/studio.png', {
      method: 'POST',
      body,
      signal,
      accept: 'image/png',
    });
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
  triggerSilvesterBurst: (body?: {
    kind?: 'firework' | 'mega_salvo' | 'champagne' | 'confetti';
    label?: string;
    color?: string;
    count?: number;
  }) =>
    request<{ ok: boolean; burst: Record<string, unknown> }>('/api/overlays/silvester/burst', {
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
};

export const overlayMedia = {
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
};

export const overlayAlerts = {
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
};

export const scenes = {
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
    request<{ ok: true; active_scene_id: string | null }>(`/api/scenes/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  activate: (id: string) =>
    request<{ ok: true; scene: OverlayScene; status: StatusPayload }>(
      `/api/scenes/${encodeURIComponent(id)}/activate`,
      { method: 'POST' },
    ),
};

export const chat = {
  analytics: () => request<ChatAnalyticsSnapshot>('/api/chat/analytics'),
  test: (username: string, text: string) =>
    request<{ ok: true; count: number }>('/api/chat/test', {
      method: 'POST',
      body: { username, text },
    }),
};
