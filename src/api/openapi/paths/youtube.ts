import { type RouteDoc } from '../helpers.js';


export const youtubeRoutes: RouteDoc[] = [
  // YouTube
  { method: 'get', path: '/api/youtube/status', tag: 'youtube', summary: 'YouTube-Verbindungsstatus' },
  {
    method: 'get',
    path: '/api/youtube/automation/state',
    tag: 'youtube',
    summary: 'Laufzeitstatus, aktive Delays/Cooldowns und Historie der AutoLive-Automatik',
  },
  {
    method: 'post',
    path: '/api/youtube/automation/recheck',
    tag: 'youtube',
    summary: 'Bevorzugte Streamer für AutoLive sofort neu prüfen & ggf. übernehmen',
  },
  {
    method: 'post',
    path: '/api/youtube/automation/clear-cooldown',
    tag: 'youtube',
    summary: '5-Minuten-Nachstart-Sperre (Cooldown) für bevorzugte Streamer aufheben',
    body: {
      type: 'object',
      properties: { streamer_id: { type: 'string' } },
    },
  },
  {
    method: 'put',
    path: '/api/youtube/automation/mode',
    tag: 'youtube',
    summary: 'AutoLive-Modus atomar setzen (off, assist, semi, full)',
    body: {
      type: 'object',
      required: ['mode'],
      properties: {
        mode: { type: 'string', enum: ['off', 'assist', 'semi', 'full'] },
      },
    },
  },
  {
    method: 'post',
    path: '/api/youtube/automation/sync-metadata',
    tag: 'youtube',
    summary: 'Titel, Beschreibung und optionales Slate-Thumbnail sofort an aktiven YouTube-Broadcast senden',
    body: {
      type: 'object',
      properties: { upload_thumbnail: { type: 'boolean' } },
    },
  },
];
