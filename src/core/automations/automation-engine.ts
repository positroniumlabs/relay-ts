import { randomUUID } from 'node:crypto';
import type { Logger } from 'pino';
import type { AuditLogStore } from '../audit-log.js';
import type { Supervisor } from '../supervisor/supervisor.js';
import type { SceneStore } from '../overlays/scene-store.js';
import type { WebhookDispatcher } from '../notifications/webhooks.js';
import type { TelegramBot } from '../telegram/bot.js';
import type { EventBus, StatusSnapshot } from '../events.js';
import { NotFoundError, ValidationError, toErrorMessage } from '../../utils/errors.js';
import { readJsonFile, writeJsonFile } from '../../utils/fs.js';
import { formatZodError, resolveStreamKey } from '../config/schema.js';
import { resolveRelayIngestKey } from '../youtube/ingest.js';
import type { BroadcastSummary, YouTubeAuthService } from '../youtube/service.js';
import type { YouTubeAutopilot } from '../youtube/autopilot.js';
import type { DirectorAgent } from '../agent/director-agent.js';
import type { SettingsService } from '../store/settings-service.js';
import type { StreamerStore } from '../store/streamer-store.js';
import {
  AutomationWorkflowCreateSchema,
  AutomationWorkflowUpdateSchema,
  type AutomationConnection,
  type AutomationNode,
  type AutomationWorkflow,
  type WorkflowExecutionLog,
} from './types.js';

export interface AutomationEngineDeps {
  filePath: string;
  logger: Logger;
  supervisor: Supervisor;
  bus: EventBus;
  audit?: AuditLogStore;
  scenes?: SceneStore;
  webhooks?: WebhookDispatcher;
  telegramBot?: TelegramBot | null;
  youtube?: YouTubeAuthService;
  autopilot?: YouTubeAutopilot;
  director?: DirectorAgent;
  settingsService?: SettingsService;
  renderThumbnailPng?: (title: string, subtext: string) => Promise<Buffer | null>;
  streamers?: StreamerStore;
}

export class AutomationEngine {
  private readonly filePath: string;
  private readonly logger: Logger;
  private readonly supervisor: Supervisor;
  private readonly bus: EventBus;
  private readonly audit?: AuditLogStore;
  private readonly scenes?: SceneStore;
  private readonly webhooks?: WebhookDispatcher;
  private readonly telegramBot?: TelegramBot | null;
  private readonly youtube?: YouTubeAuthService;
  private readonly autopilot?: YouTubeAutopilot;
  private readonly director?: DirectorAgent;
  private readonly settingsService?: SettingsService;
  private readonly renderThumbnailPng?: (title: string, subtext: string) => Promise<Buffer | null>;
  private readonly streamers?: StreamerStore;

  private workflows: AutomationWorkflow[] = [];
  private executionLogs: WorkflowExecutionLog[] = [];
  private nodeCooldowns = new Map<string, number>(); // `${workflowId}:${nodeId}` -> timestamp
  private lastStreamerOnline = new Map<string, boolean | null>();
  private vitalTriggered = new Map<string, boolean>();
  private lastScheduleRun = new Map<string, string | number>();
  private statusSubscription?: { unsubscribe: () => void };
  private scheduleTimer?: NodeJS.Timeout;

  constructor(deps: AutomationEngineDeps) {
    this.filePath = deps.filePath;
    this.logger = deps.logger.child({ module: 'automations' });
    this.supervisor = deps.supervisor;
    this.bus = deps.bus;
    this.audit = deps.audit;
    this.scenes = deps.scenes;
    this.webhooks = deps.webhooks;
    this.telegramBot = deps.telegramBot;
    this.youtube = deps.youtube;
    this.autopilot = deps.autopilot;
    this.director = deps.director;
    this.settingsService = deps.settingsService;
    this.renderThumbnailPng = deps.renderThumbnailPng;
    this.streamers = deps.streamers;
  }

  async start(): Promise<void> {
    await this.load();
    this.initEventListeners();
    this.logger.info({ count: this.workflows.length }, 'Automation engine started');
  }

  stop(): void {
    if (this.statusSubscription) {
      this.statusSubscription.unsubscribe();
      this.statusSubscription = undefined;
    }
    if (this.scheduleTimer) {
      clearInterval(this.scheduleTimer);
      this.scheduleTimer = undefined;
    }
  }

  listWorkflows(): AutomationWorkflow[] {
    return this.workflows;
  }

  getWorkflow(id: string): AutomationWorkflow {
    const wf = this.workflows.find((w) => w.id === id);
    if (!wf) throw new NotFoundError(`Workflow ${id} nicht gefunden`);
    return wf;
  }

  async createWorkflow(raw: unknown): Promise<AutomationWorkflow> {
    const parsed = AutomationWorkflowCreateSchema.safeParse(raw);
    if (!parsed.success) {
      throw new ValidationError(formatZodError(parsed.error));
    }
    const now = new Date().toISOString();
    const wf: AutomationWorkflow = {
      id: randomUUID(),
      name: parsed.data.name,
      description: parsed.data.description,
      enabled: parsed.data.enabled ?? true,
      nodes: (parsed.data.nodes as AutomationNode[]) ?? [],
      connections: (parsed.data.connections as AutomationConnection[]) ?? [],
      createdAt: now,
      updatedAt: now,
      executionCount: 0,
    };
    this.workflows.push(wf);
    await this.save();
    this.audit?.record({ actor: 'system:automations', source: 'system', action: 'automation.create', target: wf.name, result: 'ok' });
    return wf;
  }

  async updateWorkflow(id: string, raw: unknown): Promise<AutomationWorkflow> {
    const parsed = AutomationWorkflowUpdateSchema.safeParse(raw);
    if (!parsed.success) {
      throw new ValidationError(formatZodError(parsed.error));
    }
    const idx = this.workflows.findIndex((w) => w.id === id);
    if (idx === -1) throw new NotFoundError(`Workflow ${id} nicht gefunden`);

    const current = this.workflows[idx]!;
    const updated: AutomationWorkflow = {
      ...current,
      ...parsed.data,
      nodes: (parsed.data.nodes as AutomationNode[]) ?? current.nodes,
      connections: (parsed.data.connections as AutomationConnection[]) ?? current.connections,
      updatedAt: new Date().toISOString(),
    };
    this.workflows[idx] = updated;
    await this.save();
    this.audit?.record({ actor: 'system:automations', source: 'system', action: 'automation.update', target: updated.name, result: 'ok' });
    return updated;
  }

  async deleteWorkflow(id: string): Promise<void> {
    const idx = this.workflows.findIndex((w) => w.id === id);
    if (idx === -1) throw new NotFoundError(`Workflow ${id} nicht gefunden`);
    const [removed] = this.workflows.splice(idx, 1);
    await this.save();
    this.audit?.record({ actor: 'system:automations', source: 'system', action: 'automation.delete', target: removed?.name, result: 'ok' });
  }

  async duplicateWorkflow(id: string): Promise<AutomationWorkflow> {
    const source = this.getWorkflow(id);
    const now = new Date().toISOString();
    const copy: AutomationWorkflow = {
      id: randomUUID(),
      name: `${source.name} (Kopie)`,
      description: source.description,
      enabled: false,
      nodes: source.nodes.map((n) => ({
        ...n,
        position: { ...n.position },
        parameters: { ...(n.parameters ?? {}) },
      })),
      connections: source.connections.map((c) => ({ ...c, id: randomUUID() })),
      createdAt: now,
      updatedAt: now,
      executionCount: 0,
    };
    this.workflows.push(copy);
    await this.save();
    this.audit?.record({ actor: 'system:automations', source: 'system', action: 'automation.duplicate', target: copy.name, result: 'ok' });
    return copy;
  }

  async executeWorkflow(id: string, triggerNodeId?: string, payload?: Record<string, unknown>): Promise<WorkflowExecutionLog> {
    const wf = this.getWorkflow(id);
    const execId = randomUUID();
    const startedAt = new Date().toISOString();
    const executedNodeIds: string[] = [];

    // Find starting trigger node (or first node)
    let startNode: AutomationNode | undefined;
    if (triggerNodeId) {
      startNode = wf.nodes.find((n) => n.id === triggerNodeId);
    }
    if (!startNode) {
      startNode = wf.nodes.find((n) => n.type.startsWith('trigger_')) ?? wf.nodes[0];
    }

    if (!startNode) {
      const log: WorkflowExecutionLog = {
        id: execId,
        workflowId: id,
        startedAt,
        finishedAt: new Date().toISOString(),
        status: 'failed',
        triggerNodeId: '',
        executedNodeIds: [],
        error: 'Keine ausführbaren Nodes im Workflow vorhanden',
      };
      this.recordLog(log);
      return log;
    }

    this.logger.info({ workflowId: id, name: wf.name, startNode: startNode.name }, 'Executing workflow');

    // Run graph traversal starting from startNode
    try {
      await this.runNodeSequence(wf, startNode, payload ?? {}, executedNodeIds);
      const finishedAt = new Date().toISOString();
      const log: WorkflowExecutionLog = {
        id: execId,
        workflowId: id,
        startedAt,
        finishedAt,
        status: 'success',
        triggerNodeId: startNode.id,
        executedNodeIds,
      };
      wf.lastExecutedAt = finishedAt;
      wf.executionCount = (wf.executionCount ?? 0) + 1;
      wf.lastExecutionStatus = 'success';
      await this.save();
      this.recordLog(log);
      return log;
    } catch (err) {
      const finishedAt = new Date().toISOString();
      const errMsg = toErrorMessage(err);
      this.logger.error({ workflowId: id, error: errMsg }, 'Workflow execution failed');
      const log: WorkflowExecutionLog = {
        id: execId,
        workflowId: id,
        startedAt,
        finishedAt,
        status: 'failed',
        triggerNodeId: startNode.id,
        executedNodeIds,
        error: errMsg,
      };
      wf.lastExecutedAt = finishedAt;
      wf.executionCount = (wf.executionCount ?? 0) + 1;
      wf.lastExecutionStatus = 'failed';
      await this.save();
      this.recordLog(log);
      return log;
    }
  }

  private async runNodeSequence(
    wf: AutomationWorkflow,
    node: AutomationNode,
    context: Record<string, unknown>,
    executedIds: string[],
  ): Promise<void> {
    if (executedIds.includes(node.id)) {
      // Prevent infinite loops in cyclic graphs
      return;
    }
    executedIds.push(node.id);

    // Execute the current node
    const result = await this.executeSingleNode(wf, node, context);
    if (result.shouldHalt) {
      return;
    }

    // Determine outgoing port (e.g. 'out' or 'true' / 'false')
    const activePort = result.outputPort ?? 'out';

    // Find downstream nodes
    const outgoingConns = wf.connections.filter(
      (c) => c.fromNode === node.id && (c.fromOutput === activePort || c.fromOutput === 'out'),
    );

    for (const conn of outgoingConns) {
      const nextNode = wf.nodes.find((n) => n.id === conn.toNode);
      if (nextNode) {
        await this.runNodeSequence(wf, nextNode, { ...context, ...result.outputData }, executedIds);
      }
    }
  }

  private async executeSingleNode(
    wf: AutomationWorkflow,
    node: AutomationNode,
    ctx: Record<string, unknown>,
  ): Promise<{ outputPort?: string; outputData?: Record<string, unknown>; shouldHalt?: boolean }> {
    const params = node.parameters ?? {};

    switch (node.type) {
      case 'trigger_schedule':
      case 'trigger_stream_state':
      case 'trigger_streamer_status':
      case 'trigger_vital_threshold':
      case 'trigger_chat_event':
      case 'trigger_gift':
      case 'trigger_webhook':
      case 'trigger_youtube_broadcast':
        return { outputPort: 'out', outputData: { ...ctx, ...params } };

      case 'flow_cooldown': {
        const seconds = Number(params.seconds ?? 60);
        const key = `${wf.id}:${node.id}`;
        const last = this.nodeCooldowns.get(key) ?? 0;
        const now = Date.now();
        if (now - last < seconds * 1000) {
          this.logger.debug({ node: node.name, key }, 'Cooldown active – halting workflow execution');
          return { shouldHalt: true };
        }
        this.nodeCooldowns.set(key, now);
        return { outputPort: 'out' };
      }

      case 'flow_delay': {
        const ms = Math.min(Math.max(Number(params.seconds ?? 1) * 1000, 100), 30000);
        await new Promise((r) => setTimeout(r, ms));
        return { outputPort: 'out' };
      }

      case 'flow_condition': {
        // Evaluate condition (e.g. state equals 'live', or streamer online)
        const field = String(params.field ?? 'state');
        const operator = String(params.operator ?? 'equals');
        const expected = String(params.value ?? '');

        const status = this.supervisor.buildStatus();
        let actual = '';
        if (field === 'state') actual = status.state;
        else if (field === 'active_streamer') actual = status.active_streamer_id ?? '';
        else if (field === 'sink_running') actual = String(status.sink.running);

        let match = false;
        if (operator === 'equals') match = actual === expected;
        else if (operator === 'not_equals') match = actual !== expected;
        else if (operator === 'contains') match = actual.includes(expected);

        return { outputPort: match ? 'true' : 'false' };
      }

      case 'action_switch_streamer': {
        const streamerId = String(params.streamer_id ?? '');
        if (streamerId) {
          await this.supervisor.start(streamerId);
        }
        return { outputPort: 'out' };
      }

      case 'action_start_playlist': {
        const playlistId = String(params.playlist_id ?? '');
        if (playlistId) {
          await this.supervisor.playPlaylist(playlistId);
        }
        return { outputPort: 'out' };
      }

      case 'action_queue_item': {
        const channel = String(params.channel ?? '');
        const mode = (String(params.mode ?? 'next') as 'now' | 'next' | 'end');
        if (channel) {
          await this.supervisor.queueEnqueue(channel, mode);
        }
        return { outputPort: 'out' };
      }

      case 'action_send_chat': {
        const user = String(params.user ?? 'Automation');
        const text = this.interpolate(String(params.text ?? ''), ctx);
        if (text) {
          this.supervisor.addTestChatMessage(user, text);
        }
        return { outputPort: 'out' };
      }

      case 'action_screen': {
        const screenType = String(params.screen ?? 'pause') as 'startup' | 'pause';
        const action = String(params.action ?? 'start');
        if (action === 'start') {
          await this.supervisor.showScreen(screenType);
        } else {
          await this.supervisor.hideScreen();
        }
        return { outputPort: 'out' };
      }

      case 'action_restart_sink': {
        await this.supervisor.restartSink();
        return { outputPort: 'out' };
      }

      case 'action_youtube_create_broadcast': {
        const summary = await this.createYouTubeBroadcast(params, ctx);
        this.logger.info(
          { broadcast: summary.id, title: summary.title },
          'YouTube-Broadcast über Automation erstellt',
        );
        return {
          outputPort: 'out',
          outputData: {
            broadcast_id: summary.id,
            broadcast_title: summary.title,
            watch_url: summary.watch_url,
          },
        };
      }

      case 'action_youtube_go_live': {
        const id = String(params.broadcast_id ?? ctx.broadcast_id ?? '').trim();
        if (!id) {
          throw new ValidationError(
            'Keine Broadcast-ID: im Node hinterlegen oder eine „Broadcast erstellen"-Node vorschalten.',
          );
        }
        const transition = params.transition === 'complete' ? 'complete' : 'live';
        await this.requireYouTube().transitionBroadcastById(id, transition);
        this.logger.info({ broadcast: id, transition }, 'YouTube-Broadcast über Automation geschaltet');
        return { outputPort: 'out', outputData: { broadcast_id: id, transition } };
      }

      case 'action_youtube_update_broadcast': {
        const id = String(params.broadcast_id ?? ctx.broadcast_id ?? '').trim();
        if (!id) {
          throw new ValidationError('Keine Broadcast-ID für Update hinterlegt.');
        }
        const titleRaw = params.title !== undefined ? this.interpolate(String(params.title), ctx).trim() : '';
        const descRaw =
          params.description !== undefined ? this.interpolate(String(params.description), ctx) : undefined;
        const privacy = params.privacy;
        const privacyValue =
          privacy === 'public' || privacy === 'unlisted' || privacy === 'private' ? privacy : undefined;
        const updated = await this.requireYouTube().updateBroadcastById(id, {
          ...(titleRaw ? { title: titleRaw } : {}),
          ...(descRaw !== undefined ? { description: descRaw } : {}),
          ...(privacyValue ? { privacy: privacyValue } : {}),
        });
        return {
          outputPort: 'out',
          outputData: {
            broadcast_id: updated.id,
            broadcast_title: updated.title,
            watch_url: updated.watch_url,
          },
        };
      }

      case 'action_youtube_set_thumbnail': {
        const id = String(params.broadcast_id ?? ctx.broadcast_id ?? '').trim();
        if (!id) {
          throw new ValidationError('Keine Broadcast-ID für Thumbnail-Upload hinterlegt.');
        }
        const source = String(params.source ?? 'overlay_preview');
        let buffer: Buffer | null;
        if (source === 'pause_slate' && this.renderThumbnailPng) {
          const snap = this.supervisor.buildStatus();
          const title = String(ctx.broadcast_title ?? snap.active_streamer_name ?? 'RELAY LIVE');
          buffer = await this.renderThumbnailPng(title, snap.active_streamer_name ?? 'TikTok Live');
        } else {
          buffer = this.supervisor.overlayPreviewPng(false);
        }
        if (buffer && buffer.length > 0) {
          await this.requireYouTube().setBroadcastThumbnail(id, buffer, 'image/png');
        }
        return { outputPort: 'out', outputData: { broadcast_id: id } };
      }

      case 'action_youtube_autopilot': {
        const action = String(params.action ?? 'evaluate_now');
        if (action === 'evaluate_now') {
          if (this.autopilot) await this.autopilot.evaluateNow({ trigger: 'automation_node' });
        } else if (
          (action === 'off' || action === 'assist' || action === 'autopilot') &&
          this.settingsService
        ) {
          const current = this.settingsService.get().youtube;
          this.settingsService.update({
            youtube: {
              ...current,
              autopilot: {
                ...current.autopilot,
                mode: action,
              },
            },
          });
          this.autopilot?.rescheduleTimer();
          if (action !== 'off') {
            await this.autopilot?.evaluateNow({ trigger: 'automation_mode_change' });
          }
        }
        return { outputPort: 'out' };
      }

      case 'action_ai_generate_metadata': {
        const snap = this.supervisor.buildStatus();
        const streamer = snap.active_streamer_id
          ? this.streamers?.get(snap.active_streamer_id)
          : undefined;
        const customHint = this.interpolate(String(params.topic_hint ?? ''), ctx).trim();
        if (this.director) {
          const meta = await this.director.generateBroadcastMetadata(
            {
              streamerName: snap.active_streamer_name ?? streamer?.name ?? 'TikTok Live',
              streamerHandle: streamer?.tiktok ?? 'tiktok',
              streamTitle: customHint || undefined,
              viewerCount: snap.chat.viewers,
            },
            { useAi: true },
          );
          return {
            outputPort: 'out',
            outputData: {
              broadcast_title: meta.title,
              broadcast_description: meta.description,
              ai_reasoning: meta.reasoning,
              ai_source: meta.source,
            },
          };
        }
        return {
          outputPort: 'out',
          outputData: {
            broadcast_title: customHint || `${snap.active_streamer_name ?? 'TikTok'} – LIVE`,
            broadcast_description: 'Live über RELAY',
            ai_source: 'rule',
          },
        };
      }

      case 'action_overlay_scene': {
        const sceneId = String(params.scene_id ?? '');
        if (sceneId && this.scenes) {
          await this.supervisor.activateScene(sceneId);
        }
        return { outputPort: 'out' };
      }

      case 'action_overlay_media': {
        const mediaId = String(params.media_id ?? '');
        const mode = String(params.mode ?? 'trigger');
        if (mode === 'stop') {
          this.supervisor.stopOverlayMediaTriggers();
          for (const entry of this.supervisor.overlayMediaStore.list()) {
            if (entry.mode === 'pinned' && entry.visible) {
              this.supervisor.overlayMediaStore.update(entry.id, { visible: false });
            }
          }
          this.supervisor.invalidateOverlayMedia();
        } else if (mediaId) {
          if (mode === 'show') {
            this.supervisor.overlayMediaStore.update(mediaId, { mode: 'pinned', visible: true });
            this.supervisor.invalidateOverlayMedia(mediaId);
          } else if (mode === 'hide') {
            this.supervisor.overlayMediaStore.update(mediaId, { visible: false });
            this.supervisor.invalidateOverlayMedia(mediaId);
          } else {
            await this.supervisor.triggerOverlayMedia(mediaId);
          }
        }
        return { outputPort: 'out' };
      }

      case 'action_overlay_layer': {
        const layerId = String(params.layer_id ?? '').trim();
        if (layerId) {
          const patch: Record<string, unknown> = {};
          if (typeof params.enabled === 'boolean') patch.enabled = params.enabled;
          if (typeof params.text === 'string') patch.text = params.text;
          if (typeof params.subtext === 'string') patch.subtext = params.subtext;
          if (typeof params.goal_value === 'number' && Number.isFinite(params.goal_value)) {
            patch.goal_value = params.goal_value;
          }
          if (typeof params.goal_delta === 'number' && Number.isFinite(params.goal_delta)) {
            const current = this.supervisor
              .getOverlayLayers()
              .find((entry) => entry.id === layerId);
            if (current) {
              patch.goal_value = Math.max(0, current.goal_value + params.goal_delta);
            }
          }
          if (Object.keys(patch).length > 0) {
            await this.supervisor.patchOverlayLayer(layerId, patch);
          }
        }
        return { outputPort: 'out' };
      }

      case 'action_telegram': {
        const text = this.interpolate(String(params.text ?? 'Relay Automation Alert'), ctx);
        if (this.telegramBot) {
          this.telegramBot.sendSystemAlert?.(text);
          this.logger.info({ text }, 'Triggered Telegram automation action');
        }
        return { outputPort: 'out' };
      }

      case 'action_webhook': {
        const url = String(params.url ?? '');
        const message = this.interpolate(String(params.message ?? 'Automation event'), ctx);
        if (url) {
          await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ event: 'relay_automation', message, timestamp: new Date().toISOString() }),
          }).catch((err) => {
            this.logger.warn({ url, err: toErrorMessage(err) }, 'Webhook action failed');
          });
        }
        return { outputPort: 'out' };
      }

      default:
        return { outputPort: 'out' };
    }
  }

  /** Throws a clear validation error when YouTube is not connected. */
  private requireYouTube(): YouTubeAuthService {
    if (!this.youtube || !this.youtube.status().connected) {
      throw new ValidationError('YouTube ist nicht verbunden. Bitte zuerst im YouTube-Tab verbinden.');
    }
    return this.youtube;
  }

  /**
   * Broadcasts created through RELAY must use the ingest RELAY is streaming
   * to. With a streamer_id the broadcast binds to that streamer's key,
   * otherwise to the active/preferred ingest (mirrors the API route).
   */
  private resolveIngestKey(streamerId: string): string {
    if (!this.streamers) {
      throw new ValidationError('Automation-Engine hat keinen Zugriff auf die Streamer-Liste.');
    }
    if (streamerId) {
      const streamer = this.streamers.require(streamerId);
      const { key } = resolveStreamKey(streamer);
      if (!key) {
        throw new ValidationError(`Für Streamer "${streamerId}" ist kein YouTube-Key hinterlegt.`);
      }
      return key;
    }
    return resolveRelayIngestKey(
      this.streamers,
      this.supervisor.buildStatus()?.active_streamer_id ?? null,
    );
  }

  private interpolate(template: string, ctx: Record<string, unknown>): string {
    const snap = this.supervisor.buildStatus?.();
    const vars: Record<string, string> = {
      state: snap?.state ?? '',
      streamer_id: snap?.active_streamer_id ?? '',
      streamer_name: snap?.active_streamer_name ?? '',
      'streamer.name': snap?.active_streamer_name ?? '',
      'streamer.id': snap?.active_streamer_id ?? '',
      broadcast_id: String(ctx.broadcast_id ?? ''),
      broadcast_title: String(ctx.broadcast_title ?? ''),
      broadcast_description: String(ctx.broadcast_description ?? ''),
      watch_url: String(ctx.watch_url ?? ''),
      'broadcast.id': String(ctx.broadcast_id ?? ''),
      'broadcast.title': String(ctx.broadcast_title ?? ''),
      'broadcast.watch_url': String(ctx.watch_url ?? ''),
    };
    return template.replace(/\{\{\s*([a-z0-9_.]+)\s*\}\}/gi, (match, key: string) => {
      if (key in vars) return vars[key] ?? '';
      if (key in ctx) return String(ctx[key] ?? '');
      return match;
    });
  }

  private async createYouTubeBroadcast(
    params: Record<string, unknown>,
    ctx: Record<string, unknown> = {},
  ): Promise<BroadcastSummary> {
    const youtube = this.requireYouTube();
    const rawTitle = String(params.title ?? ctx.broadcast_title ?? '').trim();
    const title = this.interpolate(rawTitle, ctx).trim();
    if (!title) {
      throw new ValidationError('„Broadcast erstellen" benötigt einen Titel.');
    }
    const rawDescription =
      params.description !== undefined
        ? String(params.description)
        : typeof ctx.broadcast_description === 'string'
          ? ctx.broadcast_description
          : '';
    const description = this.interpolate(rawDescription, ctx).trim() || undefined;
    const startInMinutes = Math.max(Number(params.start_in_minutes ?? 0) || 0, 0);
    const privacy = params.privacy;
    const privacyValue =
      privacy === 'public' || privacy === 'unlisted' || privacy === 'private' ? privacy : undefined;
    return youtube.createBroadcast(
      {
        title,
        description,
        scheduled_start: new Date(Date.now() + startInMinutes * 60_000).toISOString(),
        privacy: privacyValue,
        enable_dvr: typeof params.enable_dvr === 'boolean' ? params.enable_dvr : undefined,
        enable_auto_start:
          typeof params.enable_auto_start === 'boolean' ? params.enable_auto_start : undefined,
        enable_auto_stop:
          typeof params.enable_auto_stop === 'boolean' ? params.enable_auto_stop : undefined,
      },
      this.resolveIngestKey(String(params.streamer_id ?? '').trim()),
    );
  }

  private initEventListeners(): void {
    let lastState: string | null = null;

    this.statusSubscription = this.bus.observe().subscribe((event) => {
      if (event.type === 'status') {
        const snap = event.data;
        if (lastState && lastState !== snap.state) {
          this.checkStateChangeWorkflows(lastState, snap.state, snap);
        }
        lastState = snap.state;
        this.checkVitalThresholdWorkflows(snap);
        if (snap.active_streamer_id) {
          const prev = this.lastStreamerOnline.get(snap.active_streamer_id);
          if (prev !== undefined && prev !== snap.source.online) {
            this.checkStreamerStatusWorkflows(
              snap.active_streamer_id,
              snap.active_streamer_name ?? snap.active_streamer_id,
              snap.source.online,
            );
          }
          this.lastStreamerOnline.set(snap.active_streamer_id, snap.source.online);
        }
      } else if (event.type === 'gift_alert') {
        this.triggerGiftEvent(event.data);
      } else if (event.type === 'autopilot' && event.data.event) {
        this.triggerYouTubeBroadcastEvent(event.data.event, event.data.broadcast);
      }
    });

    this.scheduleTimer = setInterval(() => {
      this.evaluateScheduleTriggers(new Date());
    }, 30_000);
    this.scheduleTimer.unref?.();
  }

  async triggerWebhook(
    workflowId: string,
    payload?: Record<string, unknown>,
    providedSecret?: string,
  ): Promise<WorkflowExecutionLog> {
    const wf = this.getWorkflow(workflowId);
    if (!wf.enabled) {
      throw new ValidationError('Workflow ist pausiert');
    }
    const webhookNode = wf.nodes.find((n) => n.type === 'trigger_webhook');
    if (!webhookNode) {
      throw new ValidationError('Workflow enthält keinen trigger_webhook-Node');
    }
    const expectedSecret = String(webhookNode.parameters.secret ?? '').trim();
    if (expectedSecret && providedSecret !== expectedSecret) {
      throw new ValidationError('Ungültiges Webhook-Secret');
    }
    return this.executeWorkflow(wf.id, webhookNode.id, payload ?? {});
  }

  triggerChatEvent(event: { user: string; text: string; type?: string }): void {
    const textLower = event.text.toLowerCase();
    for (const wf of this.workflows) {
      if (!wf.enabled) continue;
      for (const node of wf.nodes) {
        if (node.type !== 'trigger_chat_event') continue;
        const keyword = String(node.parameters.keyword ?? '').trim().toLowerCase();
        const userFilter = String(node.parameters.user ?? '').trim().toLowerCase();
        if (keyword && !textLower.includes(keyword)) continue;
        if (userFilter && event.user.toLowerCase() !== userFilter) continue;
        void this.executeWorkflow(wf.id, node.id, { chat: event });
      }
    }
  }

  triggerGiftEvent(event: {
    streamer_username: string;
    user: string;
    gift: string;
    count: number;
    coins: number;
    is_test?: boolean;
  }): void {
    const streamerLower = event.streamer_username.replace(/^@/, '').toLowerCase();
    for (const wf of this.workflows) {
      if (!wf.enabled) continue;
      for (const node of wf.nodes) {
        if (node.type !== 'trigger_gift') continue;
        const minCoins = Number(node.parameters.min_coins ?? 1);
        const streamerFilter = String(node.parameters.streamer ?? '')
          .replace(/^@/, '')
          .trim()
          .toLowerCase();
        const giftFilter = String(node.parameters.gift ?? '').trim().toLowerCase();
        if (!event.is_test && Number.isFinite(minCoins) && event.coins < minCoins) continue;
        if (streamerFilter && streamerLower !== streamerFilter) continue;
        if (giftFilter && !event.gift.toLowerCase().includes(giftFilter)) continue;
        void this.executeWorkflow(wf.id, node.id, { gift: event });
      }
    }
  }

  triggerYouTubeBroadcastEvent(eventName: string, broadcast?: Record<string, unknown>): void {
    for (const wf of this.workflows) {
      if (!wf.enabled) continue;
      for (const node of wf.nodes) {
        if (node.type !== 'trigger_youtube_broadcast') continue;
        const filter = String(node.parameters.event ?? '').trim();
        if (filter && filter !== eventName) continue;
        void this.executeWorkflow(wf.id, node.id, {
          youtube_event: eventName,
          broadcast_id: broadcast?.id ?? '',
          broadcast_title: broadcast?.title ?? '',
          watch_url: broadcast?.watch_url ?? '',
        });
      }
    }
  }

  evaluateScheduleTriggers(now: Date): void {
    for (const wf of this.workflows) {
      if (!wf.enabled) continue;
      for (const node of wf.nodes) {
        if (node.type !== 'trigger_schedule') continue;
        const key = `${wf.id}:${node.id}`;
        const intervalMin = Number(node.parameters.interval_minutes ?? 0);
        if (intervalMin > 0) {
          const lastMs = Number(this.lastScheduleRun.get(key) ?? 0);
          if (now.getTime() - lastMs >= intervalMin * 60_000) {
            this.lastScheduleRun.set(key, now.getTime());
            void this.executeWorkflow(wf.id, node.id, { scheduledAt: now.toISOString() });
          }
          continue;
        }
        const timeStr = String(node.parameters.time ?? '').trim();
        if (/^\d{2}:\d{2}$/.test(timeStr)) {
          const tz = String(node.parameters.timezone ?? 'Europe/Berlin');
          const parts = new Intl.DateTimeFormat('en-CA', {
            timeZone: tz,
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
            hour12: false,
          }).formatToParts(now);
          const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
          const hhmm = `${get('hour')}:${get('minute')}`;
          const slot = `${get('year')}-${get('month')}-${get('day')} ${hhmm}`;
          if (hhmm === timeStr && this.lastScheduleRun.get(key) !== slot) {
            this.lastScheduleRun.set(key, slot);
            void this.executeWorkflow(wf.id, node.id, { scheduledAt: now.toISOString(), slot });
          }
        }
      }
    }
  }

  private checkStreamerStatusWorkflows(streamerId: string, name: string, online: boolean | null): void {
    if (online === null) return;
    for (const wf of this.workflows) {
      if (!wf.enabled) continue;
      for (const node of wf.nodes) {
        if (node.type !== 'trigger_streamer_status') continue;
        const filterId = String(node.parameters.streamer_id ?? '').trim();
        if (filterId && filterId !== streamerId) continue;
        const target = String(node.parameters.target_status ?? 'online');
        if (target === 'online' && !online) continue;
        if (target === 'offline' && online) continue;
        void this.executeWorkflow(wf.id, node.id, { streamer_id: streamerId, streamer_name: name, online });
      }
    }
  }

  private checkVitalThresholdWorkflows(snap: StatusSnapshot): void {
    for (const wf of this.workflows) {
      if (!wf.enabled) continue;
      for (const node of wf.nodes) {
        if (node.type !== 'trigger_vital_threshold') continue;
        const metric = String(node.parameters.metric ?? 'sink_bitrate_kbps');
        const operator = String(node.parameters.operator ?? 'lt');
        const threshold = Number(node.parameters.threshold ?? 0);
        let value: number | null = null;
        if (metric === 'source_bitrate_kbps') value = snap.source.bitrate_kbps;
        else if (metric === 'sink_bitrate_kbps') value = snap.sink.bitrate_kbps;
        else if (metric === 'buffer_seconds') value = snap.relay.buffer_seconds;
        else if (metric === 'watchdog_stalls') value = snap.watchdog.stall_count;
        else if (metric === 'sink_dts_errors') value = snap.sink.dts_errors;

        if (value === null || Number.isNaN(value)) continue;
        let matched = false;
        if (operator === 'lt') matched = value < threshold;
        else if (operator === 'lte') matched = value <= threshold;
        else if (operator === 'gt') matched = value > threshold;
        else if (operator === 'gte') matched = value >= threshold;

        const key = `${wf.id}:${node.id}`;
        const wasTriggered = this.vitalTriggered.get(key) ?? false;
        if (matched && !wasTriggered) {
          this.vitalTriggered.set(key, true);
          void this.executeWorkflow(wf.id, node.id, { metric, value, threshold });
        } else if (!matched && wasTriggered) {
          this.vitalTriggered.set(key, false);
        }
      }
    }
  }

  private checkStateChangeWorkflows(fromState: string, toState: string, snap: StatusSnapshot): void {
    for (const wf of this.workflows) {
      if (!wf.enabled) continue;
      const stateTrigger = wf.nodes.find((n) => n.type === 'trigger_stream_state');
      if (stateTrigger) {
        const targetState = stateTrigger.parameters.target_state;
        if (!targetState || targetState === toState) {
          void this.executeWorkflow(wf.id, stateTrigger.id, { fromState, toState, status: snap });
        }
      }
    }
  }

  private recordLog(log: WorkflowExecutionLog): void {
    this.executionLogs.unshift(log);
    if (this.executionLogs.length > 50) {
      this.executionLogs.pop();
    }
  }

  getExecutionLogs(): WorkflowExecutionLog[] {
    return this.executionLogs;
  }

  private async load(): Promise<void> {
    try {
      const data = readJsonFile<AutomationWorkflow[]>(this.filePath, []);
      if (Array.isArray(data)) {
        this.workflows = data;
      }
    } catch {
      this.workflows = [];
    }
  }

  private async save(): Promise<void> {
    await writeJsonFile(this.filePath, this.workflows);
  }
}
