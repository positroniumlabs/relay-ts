import { type RouteDoc, ref, queryParams, LogQuery, LogExportQuery, AuditQuery, DiagnosticsQuery } from '../helpers.js';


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
