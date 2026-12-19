import type {
  AutoStartTimeWindow,
  PreferredAutoMode,
  Settings,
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
} from './types.js';
import { request, requestResponse, ApiError } from './http.js';

export const youtube = {
  status: () => request<YouTubeStatus>('/api/youtube/status'),
  automationState: () => request<YouTubeAutomationRuntimeState>('/api/youtube/automation/state'),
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
    try {
      const response = await requestResponse('/api/youtube/thumbnail/slate/preview', {
        method: 'POST',
        body,
        accept: '*/*',
        authRedirect: false,
      });
      return response.blob();
    } catch (error) {
      if (error instanceof ApiError && error.status > 0) {
        throw new Error(`Thumbnail-Vorschau fehlgeschlagen (${error.status})`);
      }
      throw error;
    }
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
    request<YouTubeBroadcast>(`/api/youtube/broadcasts/${encodeURIComponent(id)}/publish`, {
      method: 'POST',
    }),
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
  disconnect: () => request<YouTubeStatus>('/api/youtube/oauth/disconnect', { method: 'POST' }),
};
