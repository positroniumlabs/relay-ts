import { randomUUID } from 'node:crypto';
import type { Logger } from 'pino';
import type { AuditLogStore } from '../audit-log.js';
import type { EventBus, StatusSnapshot } from '../events.js';
import type { StreamerStore } from '../store/streamer-store.js';
import type { Supervisor } from '../supervisor/supervisor.js';
import type { YouTubeAutopilotSettings } from '../config/schema.js';
import type { ScheduleRuleView } from '../scheduler/scheduler.js';
import type { TelegramBot } from '../telegram/bot.js';
import type { DirectorAgent } from '../agent/director-agent.js';
import type { BroadcastSummary, YouTubeAuthService } from './service.js';
import { resolveRelayIngestKey } from './ingest.js';
import { readJsonFile, writeJsonFile } from '../../utils/fs.js';
import { NotFoundError, ValidationError, toErrorMessage } from '../../utils/errors.js';

export type AutopilotMode = 'off' | 'assist' | 'autopilot';

export type AutopilotPhase =
  | 'idle'
  | 'planning'
  | 'ready'
  | 'preflight'
  | 'live'
  | 'rotating'
  | 'error';

export type AutopilotProposalKind =
  | 'create_broadcast'
  | 'go_live'
  | 'update_metadata'
  | 'rotate_broadcast'
  | 'complete_broadcast'
  | 'fallback_playlist';

export interface AutopilotProposal {
  id: string;
  kind: AutopilotProposalKind;
  title: string;
  description?: string;
  privacy?: 'public' | 'unlisted' | 'private';
  scheduled_start?: string;
  broadcast_id?: string | null;
  streamer_id?: string | null;
  playlist_id?: string;
  reason: string;
  source: 'rule' | 'ai';
  created_at: string;
  status: 'pending' | 'approved' | 'rejected' | 'executed';
}

export interface AutopilotDecision {
  id: string;
  at: string;
  kind: string;
  summary: string;
  detail?: string;
  source: 'rule' | 'ai';
  status: 'executed' | 'proposed' | 'skipped' | 'failed';
  broadcast_id?: string | null;
}

export interface AutopilotDryRunResult {
  mode: AutopilotMode;
  phase: AutopilotPhase;
  planned_action: string;
  detail: string;
  active_broadcast_id: string | null;
  upcoming_broadcast_id: string | null;
  metadata_preview?: { title: string; description: string; source: 'ai' | 'rule' };
}

export interface AutopilotStatus {
  mode: AutopilotMode;
  phase: AutopilotPhase;
  youtube_connected: boolean;
  ai: {
    enabled: boolean;
    configured: boolean;
    provider: string;
    model: string;
  };
  active_broadcast: BroadcastSummary | null;
  upcoming_broadcast: BroadcastSummary | null;
  next_action: string | null;
  rotation_due_at: string | null;
  last_evaluated_at: string | null;
  last_error: string | null;
  pending_proposals: AutopilotProposal[];
  decisions: AutopilotDecision[];
  settings: YouTubeAutopilotSettings;
}

interface PersistedAutopilotState {
  version: 1;
  proposals: AutopilotProposal[];
  decisions: AutopilotDecision[];
  last_synced_streamer_id: string | null;
  part_number: number;
}

export interface YouTubeAutopilotDeps {
  filePath: string;
  logger: Logger;
  supervisor: Supervisor;
  bus: EventBus;
  youtube: YouTubeAuthService;
  streamers: StreamerStore;
  director: DirectorAgent;
  getSettings: () => YouTubeAutopilotSettings;
  listSchedules?: () => ScheduleRuleView[];
  renderThumbnailPng?: (title: string, subtext: string) => Promise<Buffer | null>;
  telegramBot?: TelegramBot | null;
  audit?: AuditLogStore;
  now?: () => number;
}

const CREATE_COOLDOWN_MS = 180_000;
const ROTATE_COOLDOWN_MS = 300_000;
const MAX_PROPOSALS = 30;
const MAX_DECISIONS = 50;

export class YouTubeAutopilot {
  private readonly logger: Logger;
  private readonly now: () => number;

  private proposals: AutopilotProposal[] = [];
  private decisions: AutopilotDecision[] = [];
  private lastSyncedStreamerId: string | null = null;
  private partNumber = 1;

  private phase: AutopilotPhase = 'idle';
  private activeBroadcast: BroadcastSummary | null = null;
  private upcomingBroadcast: BroadcastSummary | null = null;
  private nextAction: string | null = null;
  private rotationDueAt: string | null = null;
  private lastEvaluatedAt: string | null = null;
  private lastError: string | null = null;

  private idleSinceMs: number | null = null;
  private pausedSinceMs: number | null = null;
  private lastCreateAt = 0;
  private lastRotateAt = 0;

  private timer?: NodeJS.Timeout;
  private busSub?: { unsubscribe: () => void };
  private evalChain: Promise<void> = Promise.resolve();
  private lastKnownState: string | null = null;
  private lastKnownStreamerId: string | null = null;

  constructor(private readonly deps: YouTubeAutopilotDeps) {
    this.logger = deps.logger.child({ module: 'yt-autopilot' });
    this.now = deps.now ?? Date.now;
  }

  start(): void {
    this.load();
    this.busSub = this.deps.bus.observe().subscribe((event) => {
      if (event.type !== 'status') return;
      const snap = event.data;
      this.trackStateTimers(snap);
      const mode = this.deps.getSettings().mode;
      if (mode === 'off') {
        this.lastKnownState = snap.state;
        this.lastKnownStreamerId = snap.active_streamer_id;
        return;
      }
      const stateChanged = this.lastKnownState !== null && this.lastKnownState !== snap.state;
      const streamerChanged =
        this.lastKnownStreamerId !== null &&
        this.lastKnownStreamerId !== snap.active_streamer_id;
      this.lastKnownState = snap.state;
      this.lastKnownStreamerId = snap.active_streamer_id;

      if (stateChanged || streamerChanged) {
        void this.evaluateNow({ trigger: stateChanged ? 'state_change' : 'streamer_change' });
      }
    });

    const intervalMs = Math.max(15, this.deps.getSettings().poll_interval_seconds) * 1000;
    this.timer = setInterval(() => {
      if (this.deps.getSettings().mode !== 'off') {
        void this.evaluateNow({ trigger: 'poll' });
      }
    }, intervalMs);
    this.timer.unref?.();
    this.logger.info({ mode: this.deps.getSettings().mode }, 'YouTube Autopilot gestartet');
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
    if (this.busSub) {
      this.busSub.unsubscribe();
      this.busSub = undefined;
    }
  }

  rescheduleTimer(): void {
    if (!this.timer) return;
    clearInterval(this.timer);
    const intervalMs = Math.max(15, this.deps.getSettings().poll_interval_seconds) * 1000;
    this.timer = setInterval(() => {
      if (this.deps.getSettings().mode !== 'off') {
        void this.evaluateNow({ trigger: 'poll' });
      }
    }, intervalMs);
    this.timer.unref?.();
  }

  status(): AutopilotStatus {
    const settings = this.deps.getSettings();
    const ytConnected = this.deps.youtube.status().connected;
    return {
      mode: settings.mode,
      phase: settings.mode === 'off' ? 'idle' : this.phase,
      youtube_connected: ytConnected,
      ai: this.deps.director.status(),
      active_broadcast: this.activeBroadcast,
      upcoming_broadcast: this.upcomingBroadcast,
      next_action: this.nextAction,
      rotation_due_at: this.rotationDueAt,
      last_evaluated_at: this.lastEvaluatedAt,
      last_error: this.lastError,
      pending_proposals: this.proposals.filter((p) => p.status === 'pending'),
      decisions: this.decisions.slice(0, 25),
      settings,
    };
  }

  async onStreamStarted(): Promise<void> {
    if (this.deps.getSettings().mode === 'off') return;
    await this.evaluateNow({ trigger: 'stream_started' });
  }

  async onStreamStopped(): Promise<void> {
    if (this.deps.getSettings().mode === 'off') return;
    if (this.idleSinceMs === null) this.idleSinceMs = this.now();
    await this.evaluateNow({ trigger: 'stream_stopped' });
  }

  async evaluateNow(options: { trigger?: string } = {}): Promise<AutopilotStatus> {
    const task = this.evalChain.then(() => this.runEvaluation(options.trigger ?? 'manual'));
    this.evalChain = task.catch(() => undefined);
    await task;
    return this.status();
  }

  async dryRun(): Promise<AutopilotDryRunResult> {
    const settings = this.deps.getSettings();
    const snap = this.deps.supervisor.buildStatus();
    const ytConnected = this.deps.youtube.status().connected;
    if (!ytConnected) {
      return {
        mode: settings.mode,
        phase: 'idle',
        planned_action: 'none',
        detail: 'YouTube-Konto ist nicht verbunden.',
        active_broadcast_id: null,
        upcoming_broadcast_id: null,
      };
    }

    const context = await this.inspectIngestBroadcasts(snap);
    const meta = await this.buildMetadataForStatus(snap, this.partNumber);
    const plan = this.computePlannedStep(settings, snap, context);

    return {
      mode: settings.mode,
      phase: plan.phase,
      planned_action: plan.action,
      detail: plan.detail,
      active_broadcast_id: context.active?.id ?? null,
      upcoming_broadcast_id: context.upcoming?.id ?? null,
      metadata_preview: {
        title: meta.title,
        description: meta.description,
        source: meta.source,
      },
    };
  }

  async approveProposal(id: string): Promise<AutopilotStatus> {
    const proposal = this.proposals.find((p) => p.id === id);
    if (!proposal) throw new NotFoundError(`Autopilot-Vorschlag "${id}" nicht gefunden`);
    if (proposal.status !== 'pending') {
      throw new ValidationError('Dieser Vorschlag wurde bereits bearbeitet.');
    }

    try {
      const broadcastId = await this.executeProposal(proposal);
      proposal.status = 'executed';
      this.recordDecision({
        kind: proposal.kind,
        summary: `Freigegeben & ausgeführt: ${proposal.title}`,
        detail: proposal.reason,
        source: proposal.source,
        status: 'executed',
        broadcast_id: broadcastId ?? proposal.broadcast_id ?? null,
      });
      this.deps.audit?.record({
        actor: 'autopilot:assist',
        source: proposal.source === 'ai' ? 'agent' : 'autopilot',
        action: `autopilot.approve.${proposal.kind}`,
        target: broadcastId ?? proposal.title,
        result: 'ok',
      });
    } catch (error) {
      const msg = toErrorMessage(error);
      this.lastError = msg;
      this.recordDecision({
        kind: proposal.kind,
        summary: `Freigabe fehlgeschlagen: ${proposal.title}`,
        detail: msg,
        source: proposal.source,
        status: 'failed',
        broadcast_id: proposal.broadcast_id ?? null,
      });
      throw error;
    } finally {
      await this.save();
      this.emitState(proposal.kind);
    }
    return this.status();
  }

  async rejectProposal(id: string): Promise<AutopilotStatus> {
    const proposal = this.proposals.find((p) => p.id === id);
    if (!proposal) throw new NotFoundError(`Autopilot-Vorschlag "${id}" nicht gefunden`);
    if (proposal.status !== 'pending') {
      throw new ValidationError('Dieser Vorschlag wurde bereits bearbeitet.');
    }
    proposal.status = 'rejected';
    this.recordDecision({
      kind: proposal.kind,
      summary: `Vorschlag verworfen: ${proposal.title}`,
      detail: proposal.reason,
      source: proposal.source,
      status: 'skipped',
      broadcast_id: proposal.broadcast_id ?? null,
    });
    await this.save();
    this.emitState('proposal_rejected');
    return this.status();
  }

  private trackStateTimers(snap: StatusSnapshot): void {
    const now = this.now();
    if (snap.state === 'idle') {
      if (this.idleSinceMs === null) this.idleSinceMs = now;
      this.pausedSinceMs = null;
    } else if (snap.state === 'paused') {
      this.idleSinceMs = null;
      if (this.pausedSinceMs === null) this.pausedSinceMs = now;
    } else {
      this.idleSinceMs = null;
      this.pausedSinceMs = null;
    }
  }

  private async runEvaluation(trigger: string): Promise<void> {
    const settings = this.deps.getSettings();
    this.lastEvaluatedAt = new Date(this.now()).toISOString();

    if (settings.mode === 'off') {
      this.phase = 'idle';
      this.nextAction = null;
      return;
    }

    if (!this.deps.youtube.status().connected) {
      this.phase = 'idle';
      this.nextAction = 'YouTube-Konto verbinden, um Autopilot zu aktivieren.';
      return;
    }

    const snap = this.deps.supervisor.buildStatus();
    this.trackStateTimers(snap);

    try {
      const ctx = await this.inspectIngestBroadcasts(snap);
      this.activeBroadcast = ctx.active;
      this.upcomingBroadcast = ctx.upcoming;
      this.lastError = null;

      if (ctx.active?.actual_start && settings.rotation_hours > 0) {
        const startMs = Date.parse(ctx.active.actual_start);
        if (Number.isFinite(startMs)) {
          this.rotationDueAt = new Date(
            startMs + settings.rotation_hours * 3_600_000,
          ).toISOString();
        }
      } else {
        this.rotationDueAt = null;
      }

      const plan = this.computePlannedStep(settings, snap, ctx);
      this.phase = plan.phase;
      this.nextAction = plan.detail;

      if (plan.action === 'none') {
        return;
      }

      await this.dispatchPlan(
        settings,
        snap,
        ctx,
        {
          action: plan.action,
          detail: plan.detail,
          scheduledStart: plan.scheduledStart,
        },
        trigger,
      );
    } catch (error) {
      const msg = toErrorMessage(error);
      this.phase = 'error';
      this.lastError = msg;
      this.logger.warn({ err: msg, trigger }, 'YouTube Autopilot Evaluation fehlgeschlagen');
      this.recordDecision({
        kind: 'evaluation_error',
        summary: 'Autopilot-Zyklus fehlgeschlagen',
        detail: msg,
        source: 'rule',
        status: 'failed',
      });
      await this.save();
      this.emitState('evaluation_error');
    }
  }

  private async inspectIngestBroadcasts(snap: StatusSnapshot): Promise<{
    streamKey: string;
    streamId: string | null;
    active: BroadcastSummary | null;
    upcoming: BroadcastSummary | null;
    dueSchedule: { ruleName: string; scheduledStart: string } | null;
  }> {
    let streamKey: string;
    try {
      streamKey = resolveRelayIngestKey(this.deps.streamers, snap.active_streamer_id);
    } catch {
      streamKey = '';
    }

    const [streamId, list] = await Promise.all([
      streamKey ? this.deps.youtube.resolveStreamIdForKey(streamKey).catch(() => null) : Promise.resolve(null),
      this.deps.youtube.broadcasts(),
    ]);

    const matchesIngest = (item: BroadcastSummary) =>
      streamId ? item.bound_stream_id === streamId : item.relay_managed;

    const active =
      list.items.find(
        (item) => matchesIngest(item) && (item.status === 'live' || item.status === 'testing'),
      ) ?? null;

    const upcoming =
      list.items
        .filter(
          (item) => matchesIngest(item) && (item.status === 'created' || item.status === 'ready'),
        )
        .sort((a, b) => {
          const left = Date.parse(a.scheduled_start ?? '') || Number.MAX_SAFE_INTEGER;
          const right = Date.parse(b.scheduled_start ?? '') || Number.MAX_SAFE_INTEGER;
          return left - right;
        })[0] ?? null;

    const dueSchedule = this.findDueSchedule(this.deps.getSettings().lead_minutes);
    return { streamKey, streamId, active, upcoming, dueSchedule };
  }

  private findDueSchedule(
    leadMinutes: number,
  ): { ruleName: string; scheduledStart: string } | null {
    const rules = this.deps.listSchedules?.() ?? [];
    const now = this.now();
    const horizonMs = leadMinutes * 60_000;
    for (const rule of rules) {
      if (!rule.enabled || rule.action === 'stop' || !rule.next_run_at) continue;
      const runMs = Date.parse(rule.next_run_at);
      if (Number.isFinite(runMs) && runMs >= now - 60_000 && runMs - now <= horizonMs) {
        return { ruleName: rule.name, scheduledStart: rule.next_run_at };
      }
    }
    return null;
  }

  private computePlannedStep(
    settings: YouTubeAutopilotSettings,
    snap: StatusSnapshot,
    ctx: {
      streamKey: string;
      streamId: string | null;
      active: BroadcastSummary | null;
      upcoming: BroadcastSummary | null;
      dueSchedule: { ruleName: string; scheduledStart: string } | null;
    },
  ): {
    phase: AutopilotPhase;
    action: AutopilotProposalKind | 'none';
    detail: string;
    scheduledStart?: string;
  } {
    const now = this.now();
    const isStreamActive = ['starting', 'live', 'reconnecting', 'paused'].includes(snap.state);

    // 1. Offline / Idle -> Complete active managed broadcast or trigger playlist fallback
    if (snap.state === 'idle') {
      if (ctx.active && ctx.active.relay_managed && settings.auto_complete_on_stop) {
        const idleSince = this.idleSinceMs ?? now;
        const graceMs = settings.offline_grace_minutes * 60_000;
        if (now - idleSince >= graceMs) {
          return {
            phase: 'live',
            action: 'complete_broadcast',
            detail: `Stream ist seit ≥${settings.offline_grace_minutes} Min. idle – Broadcast „${ctx.active.title}“ abschließen.`,
          };
        }
        const remainingMin = Math.max(1, Math.ceil((graceMs - (now - idleSince)) / 60_000));
        return {
          phase: 'live',
          action: 'none',
          detail: `Grace-Time vor Abschluss läuft noch (~${remainingMin} Min.).`,
        };
      }

      if (!ctx.active && !ctx.upcoming && ctx.dueSchedule && ctx.streamKey) {
        if (now - this.lastCreateAt >= CREATE_COOLDOWN_MS) {
          return {
            phase: 'planning',
            action: 'create_broadcast',
            scheduledStart: ctx.dueSchedule.scheduledStart,
            detail: `Zeitplan „${ctx.dueSchedule.ruleName}“ startet bald – Broadcast vorab anlegen.`,
          };
        }
      }

      if (ctx.upcoming) {
        return {
          phase: 'ready',
          action: 'none',
          detail: `Broadcast „${ctx.upcoming.title}“ ist vorbereitet und wartet auf Streamstart.`,
        };
      }

      return {
        phase: 'idle',
        action: 'none',
        detail: 'Bereit – wartet auf Streamstart oder anstehenden Zeitplan.',
      };
    }

    // 2. Paused fallback check
    if (
      snap.state === 'paused' &&
      settings.fallback_action === 'playlist' &&
      settings.fallback_playlist_id &&
      !snap.active_playlist
    ) {
      const pausedSince = this.pausedSinceMs ?? now;
      if (now - pausedSince >= settings.offline_grace_minutes * 60_000) {
        return {
          phase: 'live',
          action: 'fallback_playlist',
          detail: `Pause überschreitet ${settings.offline_grace_minutes} Min. – Backup-Playlist starten.`,
        };
      }
    }

    // 3. Active broadcast management (Rotation & Streamer switch metadata)
    if (ctx.active) {
      if (
        settings.rotation_hours > 0 &&
        ctx.active.actual_start &&
        now - this.lastRotateAt >= ROTATE_COOLDOWN_MS
      ) {
        const elapsedHours = (now - Date.parse(ctx.active.actual_start)) / 3_600_000;
        if (Number.isFinite(elapsedHours) && elapsedHours >= settings.rotation_hours) {
          return {
            phase: 'rotating',
            action: 'rotate_broadcast',
            detail: `Laufzeit-Rotation nach ${elapsedHours.toFixed(1)} h (Limit ${settings.rotation_hours} h).`,
          };
        }
      }

      const streamerChanged =
        Boolean(snap.active_streamer_id) &&
        snap.active_streamer_id !== this.lastSyncedStreamerId;

      if (streamerChanged && ctx.active.relay_managed) {
        if (
          settings.strategy === 'per_streamer' &&
          this.lastSyncedStreamerId !== null &&
          now - this.lastRotateAt >= ROTATE_COOLDOWN_MS
        ) {
          return {
            phase: 'rotating',
            action: 'rotate_broadcast',
            detail: `Streamer-Wechsel auf ${snap.active_streamer_name ?? snap.active_streamer_id} – neuen Broadcast starten.`,
          };
        }
        if (settings.strategy === 'continuous_show' && settings.update_metadata_on_switch) {
          return {
            phase: 'live',
            action: 'update_metadata',
            detail: `Titel/Beschreibung für ${snap.active_streamer_name ?? snap.active_streamer_id} aktualisieren.`,
          };
        }
      }

      return {
        phase: 'live',
        action: 'none',
        detail: `Broadcast „${ctx.active.title}“ ist aktiv (${ctx.active.status}).`,
      };
    }

    // 4. Stream running, upcoming broadcast ready -> go live
    if (isStreamActive && ctx.upcoming) {
      if (snap.sink.running) {
        return {
          phase: 'preflight',
          action: 'go_live',
          detail: `Sink aktiv – vorbereiteten Broadcast „${ctx.upcoming.title}“ live schalten.`,
        };
      }
      return {
        phase: 'preflight',
        action: 'none',
        detail: `Warte auf aktiven YouTube-Sink für „${ctx.upcoming.title}“.`,
      };
    }

    // 5. Stream running, no broadcast yet -> create broadcast
    if (isStreamActive && ctx.streamKey && now - this.lastCreateAt >= CREATE_COOLDOWN_MS) {
      return {
        phase: 'planning',
        action: 'create_broadcast',
        scheduledStart: new Date(now).toISOString(),
        detail: 'Kein Broadcast vorhanden – neuen YouTube-Broadcast automatisch anlegen.',
      };
    }

    return {
      phase: isStreamActive ? 'preflight' : 'idle',
      action: 'none',
      detail: 'Warte auf Cooldown oder Ingest-Konfiguration.',
    };
  }

  private async dispatchPlan(
    settings: YouTubeAutopilotSettings,
    snap: StatusSnapshot,
    ctx: {
      streamKey: string;
      active: BroadcastSummary | null;
      upcoming: BroadcastSummary | null;
    },
    plan: {
      action: AutopilotProposalKind;
      detail: string;
      scheduledStart?: string;
    },
    trigger: string,
  ): Promise<void> {
    if (plan.action === 'create_broadcast') {
      const meta = await this.buildMetadataForStatus(snap, this.partNumber);
      const scheduledStart = plan.scheduledStart ?? new Date(this.now()).toISOString();
      if (settings.mode === 'assist') {
        await this.enqueueProposal({
          kind: 'create_broadcast',
          title: meta.title,
          description: meta.description,
          privacy: settings.privacy,
          scheduled_start: scheduledStart,
          streamer_id: snap.active_streamer_id,
          reason: `${plan.detail} (${meta.reasoning})`,
          source: meta.source,
        });
        return;
      }

      this.lastCreateAt = this.now();
      const created = await this.deps.youtube.createBroadcast(
        {
          title: meta.title,
          description: meta.description,
          scheduled_start: scheduledStart,
          privacy: settings.privacy,
          enable_dvr: settings.enable_dvr,
        },
        ctx.streamKey,
      );
      this.lastSyncedStreamerId = snap.active_streamer_id;
      await this.tryUploadAutoThumbnail(created.id, meta.title, snap.active_streamer_name ?? '');
      if (snap.sink.running) {
        await this.tryTransitionLiveWithRetry(created.id);
      }
      this.recordDecision({
        kind: 'create_broadcast',
        summary: `Broadcast angelegt: ${created.title}`,
        detail: `${meta.reasoning} (Trigger: ${trigger})`,
        source: meta.source,
        status: 'executed',
        broadcast_id: created.id,
      });
      this.notifyTelegram(`🤖 <b>YT AUTOPILOT</b>\nBroadcast angelegt: <b>${escapeHtml(created.title)}</b>`);
      this.deps.audit?.record({
        actor: 'autopilot:auto',
        source: meta.source === 'ai' ? 'agent' : 'autopilot',
        action: 'autopilot.create_broadcast',
        target: created.id,
        result: 'ok',
      });
      await this.save();
      this.emitState('broadcast_created', created);
      return;
    }

    if (plan.action === 'go_live' && ctx.upcoming) {
      if (settings.mode === 'assist') {
        await this.enqueueProposal({
          kind: 'go_live',
          title: ctx.upcoming.title,
          broadcast_id: ctx.upcoming.id,
          streamer_id: snap.active_streamer_id,
          reason: plan.detail,
          source: 'rule',
        });
        return;
      }
      await this.tryTransitionLiveWithRetry(ctx.upcoming.id);
      this.lastSyncedStreamerId = snap.active_streamer_id;
      this.recordDecision({
        kind: 'go_live',
        summary: `Broadcast live geschaltet: ${ctx.upcoming.title}`,
        detail: plan.detail,
        source: 'rule',
        status: 'executed',
        broadcast_id: ctx.upcoming.id,
      });
      this.notifyTelegram(`🔴 <b>YT AUTOPILOT LIVE</b>\n${escapeHtml(ctx.upcoming.title)}`);
      this.deps.audit?.record({
        actor: 'autopilot:auto',
        source: 'autopilot',
        action: 'autopilot.go_live',
        target: ctx.upcoming.id,
        result: 'ok',
      });
      await this.save();
      this.emitState('went_live', ctx.upcoming);
      return;
    }

    if (plan.action === 'update_metadata' && ctx.active) {
      const meta = await this.buildMetadataForStatus(snap, this.partNumber);
      if (settings.mode === 'assist') {
        await this.enqueueProposal({
          kind: 'update_metadata',
          title: meta.title,
          description: meta.description,
          broadcast_id: ctx.active.id,
          streamer_id: snap.active_streamer_id,
          reason: `${plan.detail} (${meta.reasoning})`,
          source: meta.source,
        });
        return;
      }
      const updated = await this.deps.youtube.updateBroadcastById(ctx.active.id, {
        title: meta.title,
        description: meta.description,
      });
      this.lastSyncedStreamerId = snap.active_streamer_id;
      this.recordDecision({
        kind: 'update_metadata',
        summary: `Metadaten aktualisiert: ${updated.title}`,
        detail: meta.reasoning,
        source: meta.source,
        status: 'executed',
        broadcast_id: updated.id,
      });
      this.deps.audit?.record({
        actor: 'autopilot:auto',
        source: meta.source === 'ai' ? 'agent' : 'autopilot',
        action: 'autopilot.update_metadata',
        target: updated.id,
        result: 'ok',
      });
      await this.save();
      this.emitState('metadata_updated', updated);
      return;
    }

    if (plan.action === 'rotate_broadcast' && ctx.active) {
      const nextPart = this.partNumber + 1;
      const meta = await this.buildMetadataForStatus(snap, nextPart);
      if (settings.mode === 'assist') {
        await this.enqueueProposal({
          kind: 'rotate_broadcast',
          title: meta.title,
          description: meta.description,
          privacy: settings.privacy,
          broadcast_id: ctx.active.id,
          streamer_id: snap.active_streamer_id,
          reason: `${plan.detail} (${meta.reasoning})`,
          source: meta.source,
        });
        return;
      }
      await this.performRotation(ctx.active.id, ctx.streamKey, meta, settings, snap);
      return;
    }

    if (plan.action === 'complete_broadcast' && ctx.active) {
      if (settings.mode === 'assist') {
        await this.enqueueProposal({
          kind: 'complete_broadcast',
          title: ctx.active.title,
          broadcast_id: ctx.active.id,
          reason: plan.detail,
          source: 'rule',
        });
        return;
      }
      await this.deps.youtube.transitionBroadcastById(ctx.active.id, 'complete');
      this.lastSyncedStreamerId = null;
      this.partNumber = 1;
      this.recordDecision({
        kind: 'complete_broadcast',
        summary: `Broadcast beendet: ${ctx.active.title}`,
        detail: plan.detail,
        source: 'rule',
        status: 'executed',
        broadcast_id: ctx.active.id,
      });
      this.notifyTelegram(`⚫ <b>YT AUTOPILOT BEENDET</b>\n${escapeHtml(ctx.active.title)}`);
      this.deps.audit?.record({
        actor: 'autopilot:auto',
        source: 'autopilot',
        action: 'autopilot.complete_broadcast',
        target: ctx.active.id,
        result: 'ok',
      });
      await this.save();
      this.emitState('completed', ctx.active);
      return;
    }

    if (plan.action === 'fallback_playlist') {
      if (settings.mode === 'assist') {
        await this.enqueueProposal({
          kind: 'fallback_playlist',
          title: `Backup-Playlist (${settings.fallback_playlist_id})`,
          playlist_id: settings.fallback_playlist_id,
          reason: plan.detail,
          source: 'rule',
        });
        return;
      }
      await this.deps.supervisor.playPlaylist(settings.fallback_playlist_id);
      this.recordDecision({
        kind: 'fallback_playlist',
        summary: `Backup-Playlist gestartet: ${settings.fallback_playlist_id}`,
        detail: plan.detail,
        source: 'rule',
        status: 'executed',
      });
      await this.save();
      this.emitState('fallback_playlist');
    }
  }

  private async executeProposal(proposal: AutopilotProposal): Promise<string | null> {
    const settings = this.deps.getSettings();
    const snap = this.deps.supervisor.buildStatus();
    const streamKey = resolveRelayIngestKey(
      this.deps.streamers,
      proposal.streamer_id ?? snap.active_streamer_id,
    );

    switch (proposal.kind) {
      case 'create_broadcast': {
        this.lastCreateAt = this.now();
        const created = await this.deps.youtube.createBroadcast(
          {
            title: proposal.title,
            description: proposal.description,
            scheduled_start: proposal.scheduled_start ?? new Date(this.now()).toISOString(),
            privacy: proposal.privacy ?? settings.privacy,
            enable_dvr: settings.enable_dvr,
          },
          streamKey,
        );
        this.lastSyncedStreamerId = snap.active_streamer_id;
        await this.tryUploadAutoThumbnail(created.id, created.title, snap.active_streamer_name ?? '');
        if (snap.sink.running) {
          await this.tryTransitionLiveWithRetry(created.id);
        }
        return created.id;
      }
      case 'go_live': {
        if (!proposal.broadcast_id) throw new ValidationError('Broadcast-ID fehlt');
        await this.tryTransitionLiveWithRetry(proposal.broadcast_id);
        this.lastSyncedStreamerId = snap.active_streamer_id;
        return proposal.broadcast_id;
      }
      case 'update_metadata': {
        if (!proposal.broadcast_id) throw new ValidationError('Broadcast-ID fehlt');
        const updated = await this.deps.youtube.updateBroadcastById(proposal.broadcast_id, {
          title: proposal.title,
          description: proposal.description,
        });
        this.lastSyncedStreamerId = snap.active_streamer_id;
        return updated.id;
      }
      case 'rotate_broadcast': {
        if (!proposal.broadcast_id) throw new ValidationError('Broadcast-ID fehlt');
        const created = await this.performRotation(
          proposal.broadcast_id,
          streamKey,
          {
            title: proposal.title,
            description: proposal.description ?? '',
            reasoning: proposal.reason,
            source: proposal.source,
          },
          settings,
          snap,
        );
        return created.id;
      }
      case 'complete_broadcast': {
        if (!proposal.broadcast_id) throw new ValidationError('Broadcast-ID fehlt');
        await this.deps.youtube.transitionBroadcastById(proposal.broadcast_id, 'complete');
        this.lastSyncedStreamerId = null;
        this.partNumber = 1;
        return proposal.broadcast_id;
      }
      case 'fallback_playlist': {
        if (!proposal.playlist_id) throw new ValidationError('Playlist-ID fehlt');
        await this.deps.supervisor.playPlaylist(proposal.playlist_id);
        return null;
      }
    }
  }

  private async performRotation(
    oldBroadcastId: string,
    streamKey: string,
    meta: { title: string; description: string; reasoning: string; source: 'ai' | 'rule' },
    settings: YouTubeAutopilotSettings,
    snap: StatusSnapshot,
  ): Promise<BroadcastSummary> {
    this.lastRotateAt = this.now();
    this.lastCreateAt = this.now();
    await this.deps.youtube.transitionBroadcastById(oldBroadcastId, 'complete').catch((error) => {
      this.logger.warn(
        { err: toErrorMessage(error), broadcast: oldBroadcastId },
        'Alter Broadcast konnte vor Rotation nicht beendet werden',
      );
    });
    const created = await this.deps.youtube.createBroadcast(
      {
        title: meta.title,
        description: meta.description,
        scheduled_start: new Date(this.now()).toISOString(),
        privacy: settings.privacy,
        enable_dvr: settings.enable_dvr,
      },
      streamKey,
    );
    this.partNumber += 1;
    this.lastSyncedStreamerId = snap.active_streamer_id;
    await this.tryUploadAutoThumbnail(created.id, created.title, snap.active_streamer_name ?? '');
    if (snap.sink.running) {
      await this.tryTransitionLiveWithRetry(created.id);
    }
    this.recordDecision({
      kind: 'rotate_broadcast',
      summary: `Broadcast rotiert: ${created.title}`,
      detail: `Vorheriger Broadcast ${oldBroadcastId} abgeschlossen. ${meta.reasoning}`,
      source: meta.source,
      status: 'executed',
      broadcast_id: created.id,
    });
    this.notifyTelegram(`🔁 <b>YT AUTOPILOT ROTATION</b>\nNeuer Live-Stream: <b>${escapeHtml(created.title)}</b>`);
    this.deps.audit?.record({
      actor: 'autopilot:auto',
      source: meta.source === 'ai' ? 'agent' : 'autopilot',
      action: 'autopilot.rotate_broadcast',
      target: created.id,
      result: 'ok',
    });
    await this.save();
    this.emitState('rotated', created);
    return created;
  }

  private async buildMetadataForStatus(
    snap: StatusSnapshot,
    partNumber: number,
  ): Promise<{ title: string; description: string; reasoning: string; source: 'ai' | 'rule' }> {
    const streamer = snap.active_streamer_id
      ? this.deps.streamers.get(snap.active_streamer_id)
      : undefined;
    const preferred =
      streamer ??
      this.deps.streamers
        .list()
        .filter((s) => s.enabled)
        .sort((a, b) => a.priority - b.priority)[0];

    return this.deps.director.generateBroadcastMetadata({
      streamerName: snap.active_streamer_name ?? preferred?.name ?? 'TikTok Live',
      streamerHandle: preferred?.tiktok ?? 'tiktok',
      partNumber,
      viewerCount: snap.chat.viewers,
      now: new Date(this.now()),
    });
  }

  private async tryTransitionLiveWithRetry(broadcastId: string): Promise<void> {
    const delays = [0, 2000];
    let lastErr: unknown;
    for (const delay of delays) {
      if (delay > 0) {
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
      try {
        await this.deps.youtube.transitionBroadcastById(broadcastId, 'live');
        return;
      } catch (error) {
        lastErr = error;
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
  }

  private async tryUploadAutoThumbnail(
    broadcastId: string,
    title: string,
    streamerName: string,
  ): Promise<void> {
    const mode = this.deps.getSettings().auto_thumbnail;
    if (mode === 'off') return;
    try {
      let buffer: Buffer | null = null;
      if (mode === 'overlay_preview') {
        buffer = this.deps.supervisor.overlayPreviewPng(false);
      } else if (mode === 'pause_slate' && this.deps.renderThumbnailPng) {
        buffer = await this.deps.renderThumbnailPng(
          title,
          streamerName ? `${streamerName} · LIVE auf RELAY` : 'LIVE auf RELAY',
        );
      }
      if (buffer && buffer.length > 0) {
        await this.deps.youtube.setBroadcastThumbnail(broadcastId, buffer, 'image/png');
      }
    } catch (error) {
      this.logger.warn(
        { err: toErrorMessage(error), broadcast: broadcastId },
        'Auto-Thumbnail konnte nicht hochgeladen werden',
      );
    }
  }

  private async enqueueProposal(
    input: Omit<AutopilotProposal, 'id' | 'created_at' | 'status'>,
  ): Promise<void> {
    const duplicate = this.proposals.find(
      (p) =>
        p.status === 'pending' &&
        p.kind === input.kind &&
        (p.broadcast_id ?? null) === (input.broadcast_id ?? null) &&
        p.title === input.title,
    );
    if (duplicate) return;

    const proposal: AutopilotProposal = {
      ...input,
      id: randomUUID(),
      created_at: new Date(this.now()).toISOString(),
      status: 'pending',
    };
    this.proposals.unshift(proposal);
    if (this.proposals.length > MAX_PROPOSALS) {
      this.proposals = this.proposals.slice(0, MAX_PROPOSALS);
    }
    this.recordDecision({
      kind: proposal.kind,
      summary: `Vorschlag (Assist): ${proposal.title}`,
      detail: proposal.reason,
      source: proposal.source,
      status: 'proposed',
      broadcast_id: proposal.broadcast_id ?? null,
    });
    this.notifyTelegram(
      `🧠 <b>YT AUTOPILOT VORSCHLAG</b>\n<b>${escapeHtml(proposal.title)}</b>\n${escapeHtml(proposal.reason)}\n<i>Im YouTube-Tab freigeben oder verwerfen.</i>`,
    );
    await this.save();
    this.emitState('proposal_created');
  }

  private recordDecision(entry: Omit<AutopilotDecision, 'id' | 'at'>): void {
    this.decisions.unshift({
      ...entry,
      id: randomUUID(),
      at: new Date(this.now()).toISOString(),
    });
    if (this.decisions.length > MAX_DECISIONS) {
      this.decisions = this.decisions.slice(0, MAX_DECISIONS);
    }
  }

  private notifyTelegram(htmlText: string): void {
    this.deps.telegramBot?.sendSystemAlert(htmlText);
  }

  private emitState(eventName?: string, broadcast?: BroadcastSummary): void {
    this.deps.bus.emit({
      type: 'autopilot',
      data: {
        mode: this.deps.getSettings().mode,
        phase: this.phase,
        active_broadcast_id: this.activeBroadcast?.id ?? null,
        pending_proposals: this.proposals.filter((p) => p.status === 'pending').length,
        event: eventName,
        ...(broadcast ? { broadcast: broadcast as unknown as Record<string, unknown> } : {}),
      },
    });
  }

  private load(): void {
    try {
      const data = readJsonFile<Partial<PersistedAutopilotState>>(this.deps.filePath, {});
      if (Array.isArray(data.proposals)) {
        this.proposals = data.proposals.slice(0, MAX_PROPOSALS);
      }
      if (Array.isArray(data.decisions)) {
        this.decisions = data.decisions.slice(0, MAX_DECISIONS);
      }
      if (typeof data.last_synced_streamer_id === 'string') {
        this.lastSyncedStreamerId = data.last_synced_streamer_id;
      }
      if (typeof data.part_number === 'number' && Number.isFinite(data.part_number)) {
        this.partNumber = Math.max(1, Math.floor(data.part_number));
      }
    } catch {
      this.proposals = [];
      this.decisions = [];
    }
  }

  private async save(): Promise<void> {
    const payload: PersistedAutopilotState = {
      version: 1,
      proposals: this.proposals,
      decisions: this.decisions,
      last_synced_streamer_id: this.lastSyncedStreamerId,
      part_number: this.partNumber,
    };
    await writeJsonFile(this.deps.filePath, payload);
  }
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}
