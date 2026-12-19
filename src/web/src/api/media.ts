import type {
  ChatlogAnchorMode,
  MediaChatlogBinding,
  MediaChatlogResponse,
  MediaListResponse,
  MediaUploadResult,
  RecordingClipInput,
  RecordingClipResponse,
  RecordingMarker,
  RecordingMarkerCreateInput,
  RecordingMarkersResponse,
  RecordingsListResponse,
} from './types.js';
import { request } from './http.js';
import { uploadChunked, uploadMultipart } from './media-upload.js';

export const media = {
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
    return request<{
      binding: MediaChatlogBinding;
      sample_messages: MediaChatlogResponse['sample_messages'];
    }>(`/api/media/${encodeURIComponent(filename)}/chatlog/import`, { method: 'POST', body: form });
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
    request<{
      binding: MediaChatlogBinding;
      sample_messages: MediaChatlogResponse['sample_messages'];
    }>(`/api/media/${encodeURIComponent(filename)}/chatlog`, { method: 'PATCH', body: patch }),
  deleteChatlog: (filename: string) =>
    request<{ ok: true; removed: boolean }>(`/api/media/${encodeURIComponent(filename)}/chatlog`, {
      method: 'DELETE',
    }),
};

export const recordings = {
  list: () => request<RecordingsListResponse>('/api/recordings'),
  downloadUrl: (filename: string): string => `/api/recordings/${encodeURIComponent(filename)}`,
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
};
