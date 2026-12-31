import type { RouteDoc } from '../helpers.js';

export const chatbotRoutes: RouteDoc[] = [
  {
    method: 'get',
    path: '/shop',
    tag: 'chatbot',
    summary: 'Öffentlichen Punkte-Shop als HTML anzeigen',
    public: true,
    responseType: 'text/html',
    response: { type: 'string' },
  },
  {
    method: 'get',
    path: '/api/chatbot/status',
    tag: 'chatbot',
    summary: 'Chatbot-Status, Quota, Heist-State und aktuelle Einstellungen abrufen',
  },
  {
    method: 'post',
    path: '/api/chatbot/start',
    tag: 'chatbot',
    summary: 'YouTube-Chatbot (InnerTube-Reader) starten',
    body: {
      type: 'object',
      properties: {
        video_id: { type: 'string' },
      },
    },
  },
  {
    method: 'post',
    path: '/api/chatbot/stop',
    tag: 'chatbot',
    summary: 'YouTube-Chatbot stoppen',
  },
  {
    method: 'put',
    path: '/api/chatbot/settings',
    tag: 'chatbot',
    summary: 'Chatbot-Einstellungen speichern und anwenden',
    body: {
      type: 'object',
    },
  },
  {
    method: 'get',
    path: '/api/chatbot/leaderboard',
    tag: 'chatbot',
    summary: 'Punkte-Leaderboard abrufen',
    query: [
      { name: 'limit', in: 'query', required: false, schema: { type: 'integer' } },
      { name: 'q', in: 'query', required: false, schema: { type: 'string' } },
    ],
  },
  {
    method: 'patch',
    path: '/api/chatbot/users/:channelId',
    tag: 'chatbot',
    summary: 'Punktestand eines Zuschauers setzen oder anpassen',
    body: {
      type: 'object',
      properties: {
        display_name: { type: 'string' },
        points: { type: 'integer' },
        delta: { type: 'integer' },
      },
    },
  },
  {
    method: 'get',
    path: '/api/chatbot/users/:channelId/history',
    tag: 'chatbot',
    summary: 'Letzte Punktebuchungen eines Zuschauers abrufen',
  },
  {
    method: 'post',
    path: '/api/chatbot/wishes/:id',
    tag: 'chatbot',
    summary: 'Streamer-Wunsch annehmen oder mit Punkteerstattung ablehnen',
    body: {
      type: 'object',
      properties: { decision: { type: 'string', enum: ['accept', 'reject'] } },
      required: ['decision'],
    },
  },
  {
    method: 'post',
    path: '/api/chatbot/longbets',
    tag: 'chatbot',
    summary: 'Langzeitwette erstellen, sperren, auflösen oder abbrechen',
    body: { type: 'object', required: ['action'], properties: {
      action: { type: 'string', enum: ['create', 'lock', 'resolve', 'cancel'] },
      id: { type: 'integer' }, option: { type: 'integer' }, question: { type: 'string' },
      options: { type: 'array', items: { type: 'string' } }, closes_at: { type: 'integer' },
      min: { type: 'integer' }, max: { type: 'integer' },
    } },
  },
  {
    method: 'post',
    path: '/api/chatbot/poll',
    tag: 'chatbot',
    summary: 'Live-Abstimmung mit gespeicherter Frage und drei Antworten starten',
  },
  {
    method: 'post',
    path: '/api/chatbot/silvester/prost',
    tag: 'chatbot',
    summary: 'Silvester-Prost-Runde mit Live-Raum-Zuschauerbonus starten',
    body: {
      type: 'object',
      properties: {
        title: { type: 'string', maxLength: 60 },
        seconds: { type: 'integer', minimum: 15, maximum: 300 },
        bonus: { type: 'integer', minimum: 1, maximum: 100_000 },
      },
    },
  },
  {
    method: 'post',
    path: '/api/chatbot/silvester/tipp/start',
    tag: 'chatbot',
    summary: 'Silvester-Live-Raum-Tippspiel (TikTok-Zuschauer oder Gifts) starten',
    body: {
      type: 'object',
      properties: {
        metric: { type: 'string', enum: ['viewers', 'gifts'] },
        mode: { type: 'string', enum: ['duration', 'midnight'] },
        seconds: { type: 'integer', minimum: 30, maximum: 3600 },
        prize: { type: 'integer', minimum: 1, maximum: 1_000_000 },
      },
    },
  },
  {
    method: 'post',
    path: '/api/chatbot/silvester/tipp/stop',
    tag: 'chatbot',
    summary: 'Laufendes Silvester-Live-Raum-Tippspiel auswerten oder abbrechen',
    body: {
      type: 'object',
      properties: {
        resolve: { type: 'boolean' },
      },
    },
  },
  {
    method: 'post',
    path: '/api/chatbot/quiz',
    tag: 'chatbot',
    summary: 'Quiz mit privater Vorgabe der richtigen Antwort starten',
    body: {
      type: 'object',
      properties: {
        seconds: { type: 'integer', minimum: 5, maximum: 300 },
        prize: { type: 'integer', minimum: 0, maximum: 1_000_000 },
        fastest_bonus: { type: 'integer', minimum: 0, maximum: 1_000_000 },
        answer: { type: 'string', enum: ['A', 'B', 'C'] },
        question: { type: 'string', maxLength: 100 },
        choices: { type: 'array', minItems: 3, maxItems: 3, items: { type: 'string', maxLength: 40 } },
      },
      required: ['seconds', 'prize', 'answer', 'question', 'choices'],
    },
  },
  {
    method: 'get',
    path: '/api/chatbot/logs',
    tag: 'chatbot',
    summary: 'Letzte Chatbot-Aktivitäten und Ausgaben abrufen',
    query: [{ name: 'limit', in: 'query', required: false, schema: { type: 'integer' } }],
  },
  {
    method: 'post',
    path: '/api/chatbot/test-toast',
    tag: 'chatbot',
    summary: 'Test-Nachricht im Chatbot-Overlay-Chatfenster anzeigen',
    body: {
      type: 'object',
      properties: {
        text: { type: 'string' },
      },
    },
  },
  {
    method: 'get',
    path: '/api/chatbot/nightbot/oauth/start',
    tag: 'chatbot',
    summary: 'Nightbot OAuth2-Autorisierung starten',
  },
  {
    method: 'get',
    path: '/api/chatbot/nightbot/oauth/callback',
    tag: 'chatbot',
    summary: 'Nightbot OAuth2-Callback (vom Browser nach Autorisierung aufgerufen)',
    public: true,
    status: 302,
    responseDescription: 'Weiterleitung zum Dashboard',
    query: [
      { name: 'code', in: 'query', required: false, schema: { type: 'string' } },
      { name: 'state', in: 'query', required: false, schema: { type: 'string' } },
      { name: 'error', in: 'query', required: false, schema: { type: 'string' } },
    ],
  },
  {
    method: 'post',
    path: '/api/chatbot/nightbot/token',
    tag: 'chatbot',
    summary: 'Manuellen Nightbot Access-Token speichern und prüfen',
    body: {
      type: 'object',
      properties: {
        access_token: { type: 'string' },
      },
      required: ['access_token'],
    },
  },
  {
    method: 'post',
    path: '/api/chatbot/nightbot/disconnect',
    tag: 'chatbot',
    summary: 'Nightbot-Verbindung trennen',
  },
  {
    method: 'post',
    path: '/api/chatbot/nightbot/test',
    tag: 'chatbot',
    summary: 'Testnachricht über Nightbot an den Live-Chat senden',
    body: {
      type: 'object',
      properties: {
        text: { type: 'string' },
      },
    },
  },
];
