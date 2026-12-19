import { type RouteDoc } from '../helpers.js';

export const programRoutes: RouteDoc[] = [
  {
    method: 'get',
    path: '/api/program',
    tag: 'program',
    summary: 'Aktuellen TV-Programmplan, Konflikte, Lücken und EPG-Variablen abrufen',
    response: { type: 'object', additionalProperties: true },
  },
  {
    method: 'post',
    path: '/api/program/slots',
    tag: 'program',
    summary: 'Neuen Programm-Slot anlegen',
    status: 201,
    body: { type: 'object', additionalProperties: true },
    response: { type: 'object', additionalProperties: true },
  },
  {
    method: 'put',
    path: '/api/program/slots/:id',
    tag: 'program',
    summary: 'Programm-Slot aktualisieren',
    body: { type: 'object', additionalProperties: true },
    response: { type: 'object', additionalProperties: true },
  },
  {
    method: 'delete',
    path: '/api/program/slots/:id',
    tag: 'program',
    summary: 'Programm-Slot löschen',
    status: 204,
    responseDescription: 'Gelöscht',
  },
  {
    method: 'put',
    path: '/api/program/filler',
    tag: 'program',
    summary: 'Pausenüberbrücker-/Filler-Konfiguration aktualisieren',
    body: { type: 'object', additionalProperties: true },
    response: { type: 'object', additionalProperties: true },
  },
  {
    method: 'put',
    path: '/api/program/automation',
    tag: 'program',
    summary: 'Automatische Wiedergabesteuerung des Programm-Planers umschalten',
    body: {
      type: 'object',
      required: ['auto_enabled'],
      properties: { auto_enabled: { type: 'boolean' } },
    },
    response: { type: 'object', additionalProperties: true },
  },
];
