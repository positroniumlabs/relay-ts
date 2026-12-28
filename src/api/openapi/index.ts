import { VERSION } from '../../version.js';
import { components } from './components.js';
import { body, errorResponse, jsonResponse, pathParameters, type Operation, type RouteDoc } from './helpers.js';
import { authRoutes } from './paths/auth.js';
import { countdownRoutes } from './paths/countdown.js';
import { discoveryRoutes } from './paths/discovery.js';
import { playbackRoutes } from './paths/playback.js';
import { mediaRoutes } from './paths/media.js';
import { multiviewRoutes } from './paths/multiview.js';
import { overlayRoutes } from './paths/overlays.js';
import { programRoutes } from './paths/program.js';
import { streamerRoutes } from './paths/streamers.js';
import { systemRoutes } from './paths/system.js';
import { youtubeRoutes } from './paths/youtube.js';
import { chatbotRoutes } from './paths/chatbot.js';

const routes: RouteDoc[] = [
  ...authRoutes,
  ...systemRoutes,
  ...streamerRoutes,
  ...overlayRoutes,
  ...mediaRoutes,
  ...playbackRoutes,
  ...discoveryRoutes,
  ...youtubeRoutes,
  ...chatbotRoutes,
  ...countdownRoutes,
  ...programRoutes,
  ...multiviewRoutes,
];

const paths: Record<string, Record<string, Operation>> = {};
for (const route of routes) {
  const manualParameters = route.parameters ?? [];
  const manualNames = new Set(manualParameters.map((parameter) => parameter.name));
  const operation: Operation = {
    tags: [route.tag],
    summary: route.summary,
    ...(route.description ? { description: route.description } : {}),
    ...(route.public ? { security: [] } : {}),
    parameters: [
      ...pathParameters(route.path).filter((parameter) => !manualNames.has(parameter.name)),
      ...manualParameters,
      ...(route.query ?? []),
    ],
    ...(route.body
      ? {
          requestBody: body(route.body, route.bodyContentType),
        }
      : {}),
    responses: {
      [route.status ?? 200]: route.responseType
        ? {
            description: route.responseDescription ?? 'OK',
            content: {
              [route.responseType]: {
                schema: route.response ?? { type: 'string' },
              },
            },
          }
        : route.response
          ? jsonResponse(route.response, route.responseDescription)
          : {
              description: route.responseDescription ?? 'OK',
            },
      ...(route.public ? {} : { 401: errorResponse('Nicht authentifiziert') }),
      ...(route.body ? { 400: errorResponse('Ungültige Anfrage') } : {}),
    },
  };
  paths[route.path] ??= {};
  paths[route.path][route.method] = operation;
}


export const openApiDocument = {
  openapi: '3.1.0',
  info: {
    title: 'RELAY Restreamer API',
    version: VERSION,
    description:
      'HTTP-API des RELAY-Restreamers. Authentifizierung per Session-Cookie, ' +
      'Bearer-API-Token oder Basic Auth. Secrets werden in Antworten durch *_set-Flags ersetzt.',
  },
  servers: [{ url: '/', description: 'Aktuelle Instanz' }],
  tags: [
    { name: 'auth', description: 'Anmeldung und Sitzungen' },
    { name: 'system', description: 'Status, Logs, Metriken und Systemaktionen' },
    { name: 'streamers', description: 'Streamer-Verwaltung und Steuerung' },
    { name: 'playlists', description: 'Playlist-Verwaltung und Steuerung' },
    { name: 'settings', description: 'Globale Einstellungen' },
    { name: 'overlays', description: 'Overlays, Szenen, Vorschauen und Chat-Test' },
    { name: 'schedules', description: 'Zeitplan-Automatik' },
    { name: 'screens', description: 'Pause-/Startbildschirme und Assets' },
    { name: 'earnings', description: 'Einnahmen und Verlauf' },
    { name: 'media', description: 'Lokale Videos' },
    { name: 'discovery', description: 'Stream Discovery und Suche' },
    { name: 'preview', description: 'Live-Vorschau' },
    { name: 'youtube', description: 'YouTube-Verbindung und Broadcasts' },
    { name: 'chatbot', description: 'YouTube-Chatbot (InnerTube, Punkte, Spiele und Overlay-Chatfenster)' },
  ],
  security: [{ cookieAuth: [] }, { bearerAuth: [] }, { basicAuth: [] }],
  paths,
  components,
};

