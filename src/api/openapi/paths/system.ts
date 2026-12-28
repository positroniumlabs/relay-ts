import { type RouteDoc, ref, queryParams, LogQuery, LogExportQuery, AuditQuery, DiagnosticsQuery, schemaOf } from '../helpers.js';
import { OrionOnlineEventSchema } from '../../../core/orion/online-webhook.js';
import { ORION_ONLINE_WEBHOOK_PATH } from '../../routes/orion-webhook.js';



export const systemRoutes: RouteDoc[] = [
  // System
  {
    method: 'get',
    path: '/health',
    tag: 'system',
    summary: 'Health-Check mit Stream-Status',
    public: true,
    response: ref('Health'),
  },
  {
    method: 'post',
    path: ORION_ONLINE_WEBHOOK_PATH,
    tag: 'system',
    summary: 'Signierte Orion Live- und Offline-Ereignisse empfangen',
    public: true,
    status: 204,
    description: 'Erfordert RELAY_ORION_WEBHOOK_SECRET und eine gültige Orion-Signatur über den unveränderten JSON-Body.',
    parameters: [{
      name: 'X-Orion-Signature',
      in: 'header',
      required: true,
      schema: { type: 'string' },
    }],
    body: { anyOf: [schemaOf(OrionOnlineEventSchema), {
      type: 'object',
      required: ['event'],
      properties: { event: { const: 'webhook.test' } },
    }] },
  },
  { method: 'get', path: '/api/status', tag: 'system', summary: 'Vollständiger Stream-Status', response: 'Status' },
  {
    method: 'get',
    path: '/api/metrics',
    tag: 'system',
    summary: 'Metriken als JSON oder Prometheus/OpenMetrics-Text',
    query: [{ name: 'format', in: 'query', required: false, schema: { type: 'string', enum: ['json', 'prometheus'] } }],
  },
  {
    method: 'post',
    path: '/api/webhooks/test',
    tag: 'system',
    summary: 'Test-Webhook an das konfigurierte Ziel senden',
  },
  {
    method: 'get',
    path: '/api/events',
    tag: 'system',
    summary: 'Server-Sent Events (status, streamers, log)',
    responseType: 'text/event-stream',
    response: { type: 'string' },
  },
  {
    method: 'get',
    path: '/api/logs',
    tag: 'system',
    summary: 'Logzeilen lesen, filtern und paginieren',
    query: queryParams(LogQuery),
  },
  {
    method: 'get',
    path: '/api/logs/export',
    tag: 'system',
    summary: 'Gefilterte Logs als .log oder .json herunterladen',
    query: queryParams(LogExportQuery),
    responseType: 'text/plain',
    response: { type: 'string' },
  },
  { method: 'delete', path: '/api/logs', tag: 'system', summary: 'Lokalen Logring leeren', response: 'Ok' },
  {
    method: 'get',
    path: '/api/audit',
    tag: 'system',
    summary: 'Audit-Log der Steueraktionen lesen und filtern',
    query: queryParams(AuditQuery),
  },
  {
    method: 'get',
    path: '/api/system/diagnostics',
    tag: 'system',
    summary: 'Systemdiagnose (Versionen, Ports, Speicher, Fehler)',
    query: queryParams(DiagnosticsQuery),
  },
  { method: 'post', path: '/api/reload', tag: 'system', summary: 'Streamer-YAML neu laden' },
  { method: 'post', path: '/api/online/check', tag: 'system', summary: 'Online-Status sofort prüfen', response: 'Ok' },
  {
    method: 'post',
    path: '/api/system/restart-sink',
    tag: 'system',
    summary: 'YouTube-Sink neu starten',
    response: ref('StatusEnvelope'),
  },
  {
    method: 'post',
    path: '/api/system/refresh',
    tag: 'system',
    summary: 'Quelle sofort neu auflösen',
    response: ref('StatusEnvelope'),
  },
  {
    method: 'get',
    path: '/api/system/backup',
    tag: 'system',
    summary: 'System-Backup (.tar.gz) erstellen und herunterladen',
    responseType: 'application/gzip',
    response: { type: 'string' },
  },
  {
    method: 'post',
    path: '/api/system/restore',
    tag: 'system',
    summary: 'System-Backup (.tar.gz) validieren und wiederherstellen',
    response: {
      type: 'object',
      properties: {
        ok: { type: 'boolean' },
        rollback_file: { type: 'string' },
        entries_count: { type: 'integer' },
      },
      required: ['ok', 'rollback_file', 'entries_count'],
    },
  },
  {
    method: 'get',
    path: '/api/openapi.json',
    tag: 'system',
    summary: 'OpenAPI-Spezifikation dieser API',
    response: { type: 'object' },
  },

];
