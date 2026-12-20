// Stable dashboard API. Endpoint modules depend on the shared HTTP transport only.
export { ApiError, errorMessage, setUnauthorizedHandler } from './http.js';
import { auth, apiKeys } from './access.js';
export type { AuthApi } from './access.js';
import { streamers, discovery, quickstart } from './sources.js';
export type { StreamersApi } from './sources.js';
import { playlists, queue, playback, countdown } from './playback.js';
export type { PlaylistsApi, QueueApi } from './playback.js';
import { media, recordings } from './media.js';
import { overlays, overlayMedia, overlayAlerts, scenes, chat } from './studio.js';
import { screens, pause } from './screens.js';
import { automations, program } from './automation.js';
import { youtube } from './youtube.js';
import { chatbot } from './chatbot.js';
import { soundboard } from './soundboard.js';
import { status, settings, system, webhooks, logs, audit } from './system.js';
export type { StatusApi, SettingsApi } from './system.js';
import { earnings } from './integrations.js';

export const api = {
  auth,
  status,
  earnings,
  streamers,
  settings,
  media,
  recordings,
  playlists,
  queue,
  logs,
  audit,
  overlays,
  chat,
  system,
  webhooks,
  scenes,
  program,
  quickstart,
  screens,
  pause,
  countdown,
  youtube,
  chatbot,
  discovery,
  playback,
  automations,
  apiKeys,
  soundboard,
  overlayMedia,
  overlayAlerts,
};
