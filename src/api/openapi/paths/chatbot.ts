import type { RouteDoc } from '../helpers.js';

export const chatbotRoutes: RouteDoc[] = [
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
];
