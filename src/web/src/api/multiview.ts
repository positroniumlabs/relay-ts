import type {
  MultiViewLayout,
  MultiViewSlotAudio,
  MultiViewSlotState,
  MultiViewState,
  PipCorner,
} from './types.js';
import { request } from './http.js';

export interface MultiViewResponse extends MultiViewState {
  rects?: Array<{ index: number; x: number; y: number; w: number; h: number }>;
  variables?: Record<string, string>;
}

export const multiview = {
  get: () => request<MultiViewResponse>('/api/multiview'),
  setLayout: (body: {
    layout: MultiViewLayout;
    pipCorner?: PipCorner;
    chatSource?: 'primary' | 'all';
  }) => request<MultiViewResponse>('/api/multiview/layout', { method: 'PUT', body }),
  assignSlot: (index: number, streamerId: string, label?: string) =>
    request<MultiViewSlotState>(`/api/multiview/slots/${index}`, {
      method: 'POST',
      body: label ? { kind: 'streamer', streamerId, label } : { kind: 'streamer', streamerId },
    }),
  assignFileSlot: (index: number, file: string, loop = true, label?: string) =>
    request<MultiViewSlotState>(`/api/multiview/slots/${index}`, {
      method: 'POST',
      body: label ? { kind: 'file', file, loop, label } : { kind: 'file', file, loop },
    }),
  clearSlot: (index: number) =>
    request<MultiViewSlotState>(`/api/multiview/slots/${index}`, { method: 'DELETE' }),
  updateAudio: (index: number, patch: Partial<MultiViewSlotAudio>) =>
    request<MultiViewSlotState>(`/api/multiview/slots/${index}/audio`, {
      method: 'PUT',
      body: patch,
    }),
  swap: (a: number, b: number) =>
    request<MultiViewState>('/api/multiview/swap', { method: 'POST', body: { a, b } }),
};
