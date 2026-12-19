import type { PauseAsset, PausePreviewInput } from './types.js';
import { request, requestResponse } from './http.js';

export const screens = {
  show: (type: 'startup' | 'pause') =>
    request<unknown>(`/api/screens/${type}/start`, { method: 'POST' }),
  stop: () => request<unknown>('/api/screens/stop', { method: 'POST' }),
};

export const pause = {
  start: () => request<unknown>('/api/pause/start', { method: 'POST' }),
  stop: () => request<unknown>('/api/pause/stop', { method: 'POST' }),
  assetUrl: (filename: string): string => `/api/pause/assets/${encodeURIComponent(filename)}`,
  upload: async (file: File): Promise<PauseAsset> => {
    const form = new FormData();
    form.append('file', file);
    const result = await request<{ asset: PauseAsset }>('/api/pause/assets', {
      method: 'POST',
      body: form,
    });
    return result.asset;
  },
  remove: (filename: string) =>
    request<{ ok: true }>(`/api/pause/assets/${encodeURIComponent(filename)}`, {
      method: 'DELETE',
    }),
  preview: async (body: PausePreviewInput, signal?: AbortSignal): Promise<Blob> => {
    const response = await requestResponse('/api/pause/preview.png', {
      method: 'POST',
      body,
      signal,
      accept: '*/*',
    });
    return response.blob();
  },
};
