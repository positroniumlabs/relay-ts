import { type RouteDoc } from '../helpers.js';

export const multiviewRoutes: RouteDoc[] = [
  {
    method: 'get',
    path: '/api/multiview',
    tag: 'multiview',
    summary: 'Aktuellen Multi-View-Status, Layout-Geometrie und Slot-Variablen abrufen',
    response: { type: 'object', additionalProperties: true },
  },
  {
    method: 'put',
    path: '/api/multiview/layout',
    tag: 'multiview',
    summary: 'Multi-View-Layout und PiP-/Chat-Modus setzen',
    body: { type: 'object', additionalProperties: true },
    response: { type: 'object', additionalProperties: true },
  },
  {
    method: 'post',
    path: '/api/multiview/slots/:index',
    tag: 'multiview',
    summary: 'Streamer einem Multi-View-Slot zuweisen',
    body: { type: 'object', additionalProperties: true },
    response: { type: 'object', additionalProperties: true },
  },
  {
    method: 'delete',
    path: '/api/multiview/slots/:index',
    tag: 'multiview',
    summary: 'Multi-View-Slot leeren',
    response: { type: 'object', additionalProperties: true },
  },
  {
    method: 'put',
    path: '/api/multiview/slots/:index/audio',
    tag: 'multiview',
    summary: 'Audio-Einstellungen (Mute/Solo/Gain) für einen Slot setzen',
    body: { type: 'object', additionalProperties: true },
    response: { type: 'object', additionalProperties: true },
  },
  {
    method: 'post',
    path: '/api/multiview/swap',
    tag: 'multiview',
    summary: 'Zwei Multi-View-Slots tauschen',
    body: { type: 'object', additionalProperties: true },
    response: { type: 'object', additionalProperties: true },
  },
];
