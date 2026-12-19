import { type RouteDoc, ref } from '../helpers.js';

export const discoveryRoutes: RouteDoc[] = [
  // Discovery
  {
    method: 'get',
    path: '/api/discovery/trending',
    tag: 'discovery',
    summary: 'Trending Live-Streams abrufen',
    parameters: [
      { name: 'region', in: 'query', schema: { type: 'string', example: 'DE' } },
      { name: 'language', in: 'query', schema: { type: 'string', example: 'de' } },
      { name: 'limit', in: 'query', schema: { type: 'integer', example: 30 } },
      { name: 'page', in: 'query', schema: { type: 'integer', example: 0 } },
    ],
    response: ref('DiscoveryResponse'),
  },
  {
    method: 'get',
    path: '/api/discovery/suggest',
    tag: 'discovery',
    summary: 'Profil-Vorschläge für die Suche (Cockpit-Panel)',
    parameters: [
      { name: 'q', in: 'query', required: true, schema: { type: 'string', example: 'gaming' } },
      { name: 'limit', in: 'query', schema: { type: 'integer', example: 8 } },
      { name: 'region', in: 'query', schema: { type: 'string', example: 'DE' } },
    ],
    response: {
      type: 'object',
      required: ['suggestions', 'providers'],
      properties: {
        suggestions: {
          type: 'array',
          items: {
            type: 'object',
            required: ['handle', 'display_name'],
            properties: {
              handle: { type: 'string' },
              display_name: { type: 'string' },
              avatar_url: { type: 'string', nullable: true },
            },
          },
        },
        providers: {
          type: 'array',
          items: { type: 'object' },
        },
      },
    },
  },
  {
    method: 'get',
    path: '/api/discovery/status',
    tag: 'discovery',
    summary: 'Live-Status für bis zu 20 Handles (Batch)',
    parameters: [
      {
        name: 'handles',
        in: 'query',
        required: true,
        schema: { type: 'string', example: 'alpha,bravo' },
      },
    ],
    response: {
      type: 'object',
      required: ['statuses', 'checked_at'],
      properties: {
        statuses: {
          type: 'object',
          additionalProperties: { type: 'string', enum: ['live', 'offline', 'unknown'] },
        },
        checked_at: { type: 'string' },
      },
    },
  },
  {
    method: 'get',
    path: '/api/discovery/following',
    tag: 'discovery',
    summary: 'Gefolgte Live-Streams des aktiven TikTok-Accounts abrufen',
    parameters: [
      { name: 'account_id', in: 'query', schema: { type: 'string', example: 'acc_123' } },
      { name: 'session_id', in: 'query', schema: { type: 'string' } },
      { name: 'limit', in: 'query', schema: { type: 'integer', example: 20 } },
      { name: 'page', in: 'query', schema: { type: 'integer', example: 0 } },
    ],
    response: ref('DiscoveryResponse'),
  },
  {
    method: 'get',
    path: '/api/discovery/accounts',
    tag: 'discovery',
    summary: 'Liste hinterlegter TikTok-Accounts abrufen',
    response: {
      type: 'object',
      required: ['accounts'],
      properties: {
        accounts: {
          type: 'array',
          items: {
            type: 'object',
            required: ['id', 'label', 'active'],
            properties: {
              id: { type: 'string' },
              label: { type: 'string' },
              username: { type: 'string' },
              targetIdc: { type: 'string' },
              active: { type: 'boolean' },
              has_cookie: { type: 'boolean' },
              created_at: { type: 'string' },
              streamer_count: {
                type: 'integer',
                description: 'Anzahl der Streamer mit dieser Session (#95).',
              },
            },
          },
        },
        active: { type: ['object', 'null'] },
      },
    },
  },
  {
    method: 'post',
    path: '/api/discovery/accounts',
    tag: 'discovery',
    summary: 'Neuen TikTok-Account hinzufügen',
    body: {
      type: 'object',
      required: ['label', 'sessionId'],
      properties: {
        label: { type: 'string' },
        sessionId: { type: 'string' },
        targetIdc: { type: 'string' },
        username: { type: 'string' },
      },
    },
    response: {
      type: 'object',
      required: ['ok', 'account'],
      properties: {
        ok: { type: 'boolean' },
        account: { type: 'object' },
      },
    },
  },
  {
    method: 'post',
    path: '/api/discovery/accounts/:id/activate',
    tag: 'discovery',
    summary: 'TikTok-Account aktivieren',
    response: {
      type: 'object',
      required: ['ok', 'account'],
      properties: {
        ok: { type: 'boolean' },
        account: { type: 'object' },
      },
    },
  },
  {
    method: 'delete',
    path: '/api/discovery/accounts/:id',
    tag: 'discovery',
    summary: 'TikTok-Account entfernen (409 bei zugeordneten Streamern, ?reassign=active löst sie)',
    response: {
      type: 'object',
      required: ['ok'],
      properties: {
        ok: { type: 'boolean' },
        reassigned: { type: 'integer' },
      },
    },
  },
  {
    method: 'get',
    path: '/api/automations',
    tag: 'automations',
    summary: 'Liste aller Automatisierungs-Workflows und Logs',
    response: {
      type: 'object',
      required: ['workflows', 'executions'],
      properties: {
        workflows: { type: 'array', items: { type: 'object' } },
        executions: { type: 'array', items: { type: 'object' } },
      },
    },
  },
  {
    method: 'get',
    path: '/api/automations/:id',
    tag: 'automations',
    summary: 'Einzelnen Workflow abrufen',
    parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
    response: {
      type: 'object',
      required: ['workflow'],
      properties: {
        workflow: { type: 'object' },
      },
    },
  },
  {
    method: 'post',
    path: '/api/automations',
    tag: 'automations',
    summary: 'Neuen Workflow anlegen',
    body: {
      type: 'object',
      required: ['name'],
      properties: {
        name: { type: 'string' },
        description: { type: 'string' },
        enabled: { type: 'boolean' },
        nodes: { type: 'array', items: { type: 'object' } },
        connections: { type: 'array', items: { type: 'object' } },
      },
    },
    response: {
      type: 'object',
      required: ['workflow'],
      properties: {
        workflow: { type: 'object' },
      },
    },
  },
  {
    method: 'put',
    path: '/api/automations/:id',
    tag: 'automations',
    summary: 'Workflow aktualisieren',
    parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
    body: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        description: { type: 'string' },
        enabled: { type: 'boolean' },
        nodes: { type: 'array', items: { type: 'object' } },
        connections: { type: 'array', items: { type: 'object' } },
      },
    },
    response: {
      type: 'object',
      required: ['workflow'],
      properties: {
        workflow: { type: 'object' },
      },
    },
  },
  {
    method: 'delete',
    path: '/api/automations/:id',
    tag: 'automations',
    summary: 'Workflow löschen',
    parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
    response: {
      type: 'object',
      required: ['ok'],
      properties: {
        ok: { type: 'boolean' },
      },
    },
  },
  {
    method: 'post',
    path: '/api/automations/:id/duplicate',
    tag: 'automations',
    summary: 'Workflow duplizieren',
    parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
    response: {
      type: 'object',
      required: ['workflow'],
      properties: {
        workflow: { type: 'object' },
      },
    },
  },
  {
    method: 'post',
    path: '/api/automations/:id/execute',
    tag: 'automations',
    summary: 'Workflow manuell oder testweise ausführen',
    parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
    body: {
      type: 'object',
      properties: {
        triggerNodeId: { type: 'string' },
        payload: { type: 'object' },
      },
    },
    response: {
      type: 'object',
      required: ['ok', 'execution', 'status'],
      properties: {
        ok: { type: 'boolean' },
        execution: { type: 'object' },
        status: ref('StatusEnvelope'),
      },
    },
  },
  {
    method: 'post',
    path: '/api/automations/:id/webhook',
    tag: 'automations',
    summary: 'Workflow per Webhook-Trigger auslösen',
    parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
    body: {
      type: 'object',
    },
    response: {
      type: 'object',
      required: ['ok', 'execution'],
      properties: {
        ok: { type: 'boolean' },
        execution: { type: 'object' },
      },
    },
  },
  {
    method: 'get',
    path: '/api/mcp/sse',
    tag: 'mcp',
    summary: 'Model Context Protocol (MCP) Server-Sent Events Transport',
    response: {
      type: 'string',
      description: 'SSE Event Stream',
    },
  },
  {
    method: 'post',
    path: '/api/mcp/message',
    tag: 'mcp',
    summary: 'MCP JSON-RPC Nachricht senden',
    parameters: [{ name: 'sessionId', in: 'query', schema: { type: 'string' } }],
    response: {
      type: 'object',
      properties: {
        ok: { type: 'boolean' },
      },
    },
  },
  {
    method: 'get',
    path: '/api/mcp/tools',
    tag: 'mcp',
    summary: 'Liste aller registrierten MCP/Agent Tools',
    response: {
      type: 'object',
      required: ['tools'],
      properties: {
        tools: { type: 'array', items: { type: 'object' } },
      },
    },
  },
  {
    method: 'post',
    path: '/api/mcp/tools/:name',
    tag: 'mcp',
    summary: 'MCP Tool direkt ausführen',
    parameters: [{ name: 'name', in: 'path', required: true, schema: { type: 'string' } }],
    response: {
      type: 'object',
      required: ['ok', 'result'],
      properties: {
        ok: { type: 'boolean' },
        result: { type: 'object' },
      },
    },
  },
  {
    method: 'get',
    path: '/api/discovery/search',
    tag: 'discovery',
    summary: 'Live-Streams oder Handles suchen',
    parameters: [
      { name: 'q', in: 'query', schema: { type: 'string' } },
      { name: 'limit', in: 'query', schema: { type: 'integer', example: 20 } },
      { name: 'region', in: 'query', schema: { type: 'string' } },
      { name: 'page', in: 'query', schema: { type: 'integer', example: 0 } },
    ],
    response: ref('DiscoveryResponse'),
  },
  {
    method: 'get',
    path: '/api/discovery/preview/:handle',
    tag: 'discovery',
    summary: 'HTTP-FLV Live-Vorschau für einen TikTok-Streamer streamen',
    parameters: [
      {
        name: 'fallback',
        in: 'query',
        schema: { type: 'string', enum: ['1', 'true'] },
        description: 'Antwortet mit 204 statt 404, wenn der Raum offline ist',
      },
    ],
    responseType: 'video/x-flv',
    response: { type: 'string' },
  },
  {
    method: 'get',
    path: '/api/discovery/room/:handle',
    tag: 'discovery',
    summary: 'Live-Details zu einem TikTok-Handle abrufen',
    response: {
      type: 'object',
      properties: {
        hit: { anyOf: [ref('DiscoveryHit'), { type: 'null' }] },
        providers: { type: 'array', items: ref('DiscoveryProviderStatus') },
      },
    },
  },
  {
    method: 'post',
    path: '/api/discovery/add',
    tag: 'discovery',
    summary: 'Streamer aus Discovery deaktiviert hinzufügen',
    body: {
      type: 'object',
      required: ['handle'],
      properties: {
        handle: { type: 'string' },
        name: { type: 'string' },
      },
    },
    response: {
      type: 'object',
      required: ['ok', 'streamer', 'created'],
      properties: {
        ok: { type: 'boolean' },
        streamer: ref('Streamer'),
        created: { type: 'boolean' },
      },
    },
  },
  {
    method: 'post',
    path: '/api/discovery/queue',
    tag: 'discovery',
    summary: 'Streamer prüfen und in Regie-Queue einreihen',
    body: {
      type: 'object',
      required: ['handle'],
      properties: {
        handle: { type: 'string' },
        mode: { type: 'string', enum: ['now', 'next'], default: 'now' },
      },
    },
    response: {
      type: 'object',
      required: ['ok', 'streamer', 'created', 'queue', 'status'],
      properties: {
        ok: { type: 'boolean' },
        streamer: ref('Streamer'),
        created: { type: 'boolean' },
        queue: ref('Queue'),
        status: ref('Status'),
      },
    },
  },
  {
    method: 'post',
    path: '/api/discovery/switch',
    tag: 'discovery',
    summary: 'Streamer prüfen und sofort umschalten',
    body: {
      type: 'object',
      required: ['handle'],
      properties: {
        handle: { type: 'string' },
      },
    },
    response: {
      type: 'object',
      required: ['ok', 'streamer', 'created', 'status'],
      properties: {
        ok: { type: 'boolean' },
        streamer: ref('Streamer'),
        created: { type: 'boolean' },
        status: ref('Status'),
      },
    },
  },

];
