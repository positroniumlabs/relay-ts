import type {
  Playlist,
  PlaylistInput,
  PlaylistsResponse,
  PlaybackLoop,
  PlaybackState,
  QueueSnapshot,
  ShutdownCountdownSnapshot,
  ShutdownCountdownStartInput,
  StatusPayload,
} from './types.js';
import { request, normalizeList } from './http.js';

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

export const playlists = {
  list: async () =>
    normalizeList<Playlist>(await request<PlaylistsResponse>('/api/playlists'), 'playlists'),
  create: (body: PlaylistInput) => request<unknown>('/api/playlists', { method: 'POST', body }),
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
} satisfies PlaylistsApi;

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

export const queue = {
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
    request<{ queue: QueueSnapshot }>(`/api/queue/entries/${encodeURIComponent(id)}/duplicate`, {
      method: 'POST',
    }),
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
} satisfies QueueApi;

export const playback = {
  get: () => request<PlaybackState>('/api/playback'),
  play: () =>
    request<{ ok: true; status: StatusPayload }>('/api/playback/play', { method: 'POST' }),
  pause: () =>
    request<{ ok: true; status: StatusPayload }>('/api/playback/pause', { method: 'POST' }),
  resume: () =>
    request<{ ok: true; status: StatusPayload }>('/api/playback/resume', { method: 'POST' }),
  hold: () =>
    request<{ ok: true; status: StatusPayload }>('/api/playback/hold', { method: 'POST' }),
  release: () =>
    request<{ ok: true; status: StatusPayload }>('/api/playback/release', { method: 'POST' }),
  history: () =>
    request<{ history: { channel: string; label: string; played_at: string }[] }>(
      '/api/queue/history',
    ),
  stop: () =>
    request<{ ok: true; status: StatusPayload }>('/api/playback/stop', { method: 'POST' }),
  next: () =>
    request<{ ok: true; status: StatusPayload }>('/api/playback/next', { method: 'POST' }),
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
    request<{ ok: true; queue: QueueSnapshot; state: PlaybackState }>('/api/playback/enqueue', {
      method: 'POST',
      body: { channel, mode },
    }),
  queueFromPlaylist: (playlistId: string, mode: 'replace' | 'append' = 'replace', play = false) =>
    request<{ ok: true; queue: QueueSnapshot; state: PlaybackState; status?: StatusPayload }>(
      '/api/playback/queue-from-playlist',
      { method: 'POST', body: { playlist_id: playlistId, mode, play } },
    ),
};

export const countdown = {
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
};
