import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { AgentToolRegistry, AgentToolContext } from './tool-registry.js';
import { listMediaFiles } from '../media/media-files.js';
import { VERSION } from '../../version.js';

export function createRelayMcpServer(
  registry: AgentToolRegistry,
  ctx: AgentToolContext,
  getSettings?: () => { enabled: boolean; allow_destructive: boolean; server_name: string },
): McpServer {
  const settings = getSettings?.() ?? {
    enabled: false,
    allow_destructive: false,
    server_name: 'relay-mcp-server',
  };

  const server = new McpServer({
    name: settings.server_name || 'relay-mcp-server',
    version: VERSION,
  });

  // Resources
  server.resource(
    'relay-status',
    'relay://status',
    { description: 'Aktueller System- und Live-Stream-Status von RELAY' },
    async () => ({
      contents: [
        {
          uri: 'relay://status',
          mimeType: 'application/json',
          text: JSON.stringify(ctx.supervisor.buildStatus(), null, 2),
        },
      ],
    }),
  );

  server.resource(
    'relay-queue',
    'relay://queue',
    { description: 'Inhalt der aktuellen Regie-Warteschlange' },
    async () => ({
      contents: [
        {
          uri: 'relay://queue',
          mimeType: 'application/json',
          text: JSON.stringify(ctx.supervisor.buildQueueSnapshot(), null, 2),
        },
      ],
    }),
  );

  server.resource(
    'relay-streamers',
    'relay://streamers',
    { description: 'Konfigurierte TikTok-Streamer inklusive Live-Status und Priorität' },
    async () => ({
      contents: [
        {
          uri: 'relay://streamers',
          mimeType: 'application/json',
          text: JSON.stringify(ctx.supervisor.streamersView(), null, 2),
        },
      ],
    }),
  );

  server.resource(
    'relay-playlists',
    'relay://playlists',
    { description: 'Konfigurierte Playlists und Rotationslisten' },
    async () => ({
      contents: [
        {
          uri: 'relay://playlists',
          mimeType: 'application/json',
          text: JSON.stringify(ctx.supervisor.playlistsView(), null, 2),
        },
      ],
    }),
  );

  server.resource(
    'relay-scenes',
    'relay://scenes',
    { description: 'Gespeicherte Overlay-Szenen in RELAY' },
    async () => ({
      contents: [
        {
          uri: 'relay://scenes',
          mimeType: 'application/json',
          text: JSON.stringify(ctx.scenes?.list() ?? [], null, 2),
        },
      ],
    }),
  );

  server.resource(
    'relay-media',
    'relay://media',
    { description: 'Lokale Medien-Dateien unter data/media/' },
    async () => ({
      contents: [
        {
          uri: 'relay://media',
          mimeType: 'application/json',
          text: JSON.stringify(listMediaFiles(ctx.dataDir ?? 'data'), null, 2),
        },
      ],
    }),
  );

  server.resource(
    'relay-automations',
    'relay://automations',
    { description: 'Alle n8n-Style Automations-Workflows und Execution-Logs' },
    async () => ({
      contents: [
        {
          uri: 'relay://automations',
          mimeType: 'application/json',
          text: JSON.stringify(
            ctx.automations
              ? {
                  workflows: ctx.automations.listWorkflows(),
                  executions: ctx.automations.getExecutionLogs(),
                }
              : { workflows: [], executions: [] },
            null,
            2,
          ),
        },
      ],
    }),
  );

  // Register all tools from registry into McpServer
  for (const tool of registry.list()) {
    const rawSchema = tool.schema instanceof z.ZodObject ? tool.schema.shape : {};
    server.tool(
      tool.name,
      tool.description,
      rawSchema,
      async (params: Record<string, unknown>) => {
        try {
          const currentSettings = getSettings?.();
          if (currentSettings && !currentSettings.enabled) {
            throw new Error('MCP Server ist deaktiviert');
          }
          if (tool.destructive && currentSettings && !currentSettings.allow_destructive) {
            throw new Error(`Tool ${tool.name} ist destruktiv und derzeit in RELAY deaktiviert`);
          }
          const res = await registry.execute(tool.name, params, ctx, 'mcp');
          return {
            content: [
              {
                type: 'text',
                text: JSON.stringify(res, null, 2),
              },
            ],
          };
        } catch (err: unknown) {
          const message = err instanceof Error ? err.message : String(err);
          return {
            content: [
              {
                type: 'text',
                text: `Fehler bei ${tool.name}: ${message}`,
              },
            ],
            isError: true,
          };
        }
      },
    );
  }

  // Pre-configured Prompts
  server.prompt(
    'regie-briefing',
    'Erstellt ein kompaktes Regie-Briefing über den aktuellen Stream und Queue-Stand',
    async () => {
      const status = ctx.supervisor.buildStatus();
      const queue = ctx.supervisor.buildQueueSnapshot();
      return {
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: `Bitte gib mir ein Regie-Briefing zu RELAY:\n- Status: ${status.state}\n- Aktiver Streamer: ${status.active_streamer_name || status.active_streamer_id || 'keiner'}\n- Bitrate: ${status.sink.bitrate_kbps || 0} kbps, FPS: ${status.sink.fps || 0}\n- Queue: ${queue.entries.length} Einträge (Wiedergabe: ${queue.playing ? 'aktiv' : 'inaktiv'})\n- Empfehlung für nächste Regie-Schritte?`,
            },
          },
        ],
      };
    },
  );

  server.prompt(
    'automation-builder',
    'Hilft beim Entwerfen und Anlegen eines RELAY-Automations-Workflows über relay_automations_create',
    {
      goal: z.string().optional().describe('Gewünschtes Automations-Ziel (z. B. Failover oder Chat-Begrüßung)'),
    },
    async ({ goal }) => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: `Entwirf einen RELAY-Automations-Workflow für folgendes Ziel: ${goal || 'Stream-Failover mit Pausenscreen und Benachrichtigung'}.\nVerfügbare Trigger: trigger_stream_state, trigger_schedule, trigger_webhook.\nVerfügbare Flow-Nodes: flow_condition (true/false Outputs), flow_cooldown, flow_delay.\nVerfügbare Actions: action_switch_streamer, action_start_playlist, action_queue_item, action_screen, action_overlay_scene, action_send_chat, action_restart_sink, action_telegram, action_webhook, action_youtube_create_broadcast, action_youtube_go_live.\nPrüfe zuerst relay://streamers, relay://playlists und relay://scenes und lege den Workflow anschließend über relay_automations_create an.`,
          },
        },
      ],
    }),
  );

  return server;
}
