import type { LongBet } from '../../shared/longbets.js';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { createCanvas, type Canvas, type Image, type SKRSContext2D } from '@napi-rs/canvas';
import type { Logger } from 'pino';
import { OverlayLayerSchema, type Settings } from '../config/schema.js';
import type { GiftAlertEvent } from '../earnings/gift-feed.js';
import type { ChatbotLeaderboardEntry, ChatbotToastInput } from '../chatbot/types.js';
import type { StreamState } from '../events.js';
import { setOverlayPerfStats } from '../metrics.js';
import type { ChatMessage } from './chat-service.js';
import {
  SAMPLE_MESSAGES,
  type ChatEarningsCard,
  type ChatPanelSpec,
  type ChatQueueInput,
} from './chat-engine.js';
import { registerFonts } from './canvas-utils.js';
import { drawBoxedText } from './studio-preview.js';
import {
  decodeOverlayMediaFrames,
  type DecodedOverlayAnimation,
} from './media-decoder.js';
import type { OverlayMediaStore } from './media-store.js';
import type {
  MediaAlertEntry,
  OverlayMediaAsset,
  OverlayMediaTriggerState,
} from './media-types.js';
import type { ShutdownCountdownSnapshot } from '../supervisor/shutdown-countdown.js';
import type { MultiViewState } from '../multiview/schema.js';
import type { MatchSnapshot } from '../earnings/match.js';
import {
  BUILTIN_LOGO_MEDIA_ID,
  drawChatbotLayer,
  MultiLayerRenderer,
  type LayerChatMetrics,
  type LayerEarningsMetrics,
  type LayerLastGiftInfo,
  type LayerMediaFrame,
  type LayerMediaPlaybackInfo,
  type LayerRenderContext,
  type LayerRenderStats,
  type LayerSilvesterBarometer,
  type LayerStreamTelemetry,
  type VideoRect,
} from './layer-renderer.js';
import { GiftAlertQueue, resolveEffectiveGiftAlertConfig } from './gift-alert-renderer.js';
import type { SilvesterBurstEvent } from './silvester-renderer.js';
import { resolveMinVideoZIndex } from './video-layer.js';
import type {
  OverlayWorkerInboundMessage,
  OverlayWorkerInitData,
} from './overlay-worker.js';
import type { PauseSituation } from './pause-screen.js';

const DEFAULT_CHATBOT_PANEL = OverlayLayerSchema.parse({
  id: 'chatbot-fallback',
  kind: 'chatbot',
  chat_max_lines: 4,
  style: {
    bg_color: '#0d1119@0.94',
    border_color: '#3b82f6@0.48',
    border_width: 1,
    border_radius: 3,
    accent_color: '#3b82f6',
    text_color: '#f8fafc',
    subtext_color: '#a7b9d1',
    font_size: 16,
    subtext_size: 12,
    padding: 12,
  },
});

export interface UnifiedOverlayEngineOptions {
  settings: Settings;
  overlays: Settings['overlays'];
  logger: Logger;
  mediaStore?: OverlayMediaStore;
  ffmpegBin?: string;
  ffprobeBin?: string;
  logoImage?: Image;
  logoPath?: string;
  /** Runs Skia RGBA rendering in a dedicated worker_thread with SharedArrayBuffer. */
  worker?: boolean;
  onMediaStateChange?: () => void;
  onUnderlayFrame?: (rgba: Buffer | null) => void;
  getVideoRect?: () => VideoRect | null;
  getTelemetry?: () => LayerStreamTelemetry;
}

interface ActiveAlertTrigger {
  alert: MediaAlertEntry;
  asset: OverlayMediaAsset;
  startedAtMs: number;
  endsAtMs: number;
}

function formatCountdown(remainingSeconds: number): string {
  const clamped = Math.max(0, Math.floor(remainingSeconds));
  const hours = Math.floor(clamped / 3600);
  const mins = Math.floor((clamped % 3600) / 60);
  const secs = clamped % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return hours > 0 ? `Noch ${hours}:${pad(mins)}:${pad(secs)}` : `Noch ${pad(mins)}:${pad(secs)}`;
}

/**
 * Single persistent Skia RGBA overlay engine (#55 / v2).
 *
 * Splits the active layer stack at the lowest enabled `video` layer's `z_index`:
 * - Underlay layers (`z < minVideoZ`) are pushed to `CompositorEngine` via `onUnderlayFrame`.
 * - Overlay layers (`z >= minVideoZ`) + media countdown + timed Media-Alerts stream at
 *   full output resolution on `fd 3` (`pipe:3`), without restarting `YouTubeSink`.
 */
export class UnifiedOverlayEngine {
  private settings: Settings;
  private overlays: Settings['overlays'];
  private readonly logger: Logger;
  private readonly mediaStore?: OverlayMediaStore;
  private readonly ffmpegBin: string;
  private readonly ffprobeBin?: string;
  private readonly logoPath?: string;
  private readonly workerEnabled: boolean;
  private readonly onMediaStateChange?: () => void;
  private readonly onUnderlayFrame?: (rgba: Buffer | null) => void;
  private readonly getVideoRect?: () => VideoRect | null;
  private readonly getTelemetry?: () => LayerStreamTelemetry;
  private lastTrackedVideoRectKey = '';

  private width: number;
  private height: number;
  private fps: number;
  private canvas: Canvas;
  private ctx: SKRSContext2D;
  private underlayCanvas?: Canvas;
  private underlayCtx?: SKRSContext2D;
  private hadUnderlay = false;
  private lastUnderlayActiveCount = -1;
  private logoImage?: Image;

  private streamer: { name: string; tiktok: string; status: string } | null = null;
  private messages: ChatMessage[] = [];
  private earningsCard: ChatEarningsCard | null = null;
  private earningsSnapshot: LayerEarningsMetrics | null = null;
  private earningsText = '';
  private queue: ChatQueueInput | null = null;
  private viewers: number | null = null;
  private music: { name: string; paused: boolean } | null = null;
  private soundboardSfx: string | null = null;
  private chatMetrics: LayerChatMetrics | null = null;
  private lastGift: LayerLastGiftInfo | null = null;
  private mediaInfo: LayerMediaPlaybackInfo | null = null;
  private mediaCountdownEndMs: number | null = null;
  private shutdownCountdown: ShutdownCountdownSnapshot | null = null;
  private match: MatchSnapshot | null = null;
  private matchDetected: { battleId: string; atMs: number } | null = null;
  private multiview: MultiViewState | null = null;
  private streamState: StreamState = 'idle';
  private pauseSituation: PauseSituation | null = null;
  private mediaPlaying = false;
  private sessionStartedAtMs: number | null = null;
  private title = '';
  private readonly layerRenderer = new MultiLayerRenderer();
  private lastLayerStats: LayerRenderStats = { activeLayers: 0, renderedLayers: 0, cachedLayers: 0 };
  private lastRenderDurationMs = 0;

  private readonly decodedCache = new Map<string, { key: string; data: DecodedOverlayAnimation }>();
  private readonly decodingInFlight = new Set<string>();
  private activeTrigger: ActiveAlertTrigger | null = null;
  private triggerQueue: Array<{ alert: MediaAlertEntry; asset: OverlayMediaAsset }> = [];
  private readonly giftAlerts = new GiftAlertQueue();
  private readonly giftIconCache = new Map<string, Image | null>();
  private readonly giftIconInFlight = new Set<string>();
  private chatbotMessages: Array<{ toast: ChatbotToastInput; receivedAtMs: number }> = [];
  private silvesterBursts: SilvesterBurstEvent[] = [];
  private silvesterBarometer: LayerSilvesterBarometer | null = null;
  private longBets: LongBet[] = [];
  private chatbotLeaderboard: ChatbotLeaderboardEntry[] = [];

  private outputStream?: NodeJS.WritableStream;
  private timer?: NodeJS.Timeout;
  private tickOriginMs = 0;
  private tickCount = 0;
  private blocked = false;
  private stopped = false;
  private dirty = true;
  private cachedFrame?: Buffer;
  private lastSecondBucket = -1;

  private worker?: Worker;
  private workerSab?: SharedArrayBuffer;
  private workerCtrl?: Int32Array;
  private workerCtrlSab?: SharedArrayBuffer;
  private workerSlotViews: Buffer[] = [];
  private workerLastVideoRectKey = '';
  private workerLastTelemetryKey = '';
  private workerLastTelemetryCheckAt = 0;
  private workerRequestSeq = 0;
  private readonly pendingWorkerRequests = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (err: Error) => void }
  >();

  constructor(options: UnifiedOverlayEngineOptions) {
    this.settings = options.settings;
    this.overlays = options.overlays;
    this.logger = options.logger;
    this.mediaStore = options.mediaStore;
    this.ffmpegBin = options.ffmpegBin ?? 'ffmpeg';
    this.ffprobeBin = options.ffprobeBin;
    this.logoImage = options.logoImage;
    this.logoPath = options.logoPath;
    this.workerEnabled = options.worker ?? !process.env.VITEST;
    this.onMediaStateChange = options.onMediaStateChange;
    this.onUnderlayFrame = options.onUnderlayFrame;
    this.getVideoRect = options.getVideoRect;
    this.getTelemetry = options.getTelemetry;

    registerFonts();
    const [w, h] = this.settings.video.resolution.split('x').map(Number) as [number, number];
    this.width = w || 1920;
    this.height = h || 1080;
    this.fps = Math.max(5, Math.min(30, this.overlays.chat.render_fps || 15));
    this.canvas = createCanvas(this.width, this.height);
    this.ctx = this.canvas.getContext('2d');
  }

  get panel(): ChatPanelSpec {
    return {
      width: this.width,
      height: this.height,
      x: 0,
      y: 0,
      fps: this.fps,
      fd: 3,
    };
  }

  updateConfig(settings: Settings, overlays: Settings['overlays']): void {
    const resolutionChanged = this.settings.video.resolution !== settings.video.resolution;
    this.settings = settings;
    this.overlays = overlays;
    this.fps = Math.max(5, Math.min(30, overlays.chat.render_fps || 15));
    if (resolutionChanged) {
      const [w, h] = settings.video.resolution.split('x').map(Number) as [number, number];
      this.width = w || 1920;
      this.height = h || 1080;
      this.canvas = createCanvas(this.width, this.height);
      this.ctx = this.canvas.getContext('2d');
      this.underlayCanvas = undefined;
      this.underlayCtx = undefined;
      this.hadUnderlay = false;
      this.cachedFrame = undefined;
      this.lastTrackedVideoRectKey = '';
      this.layerRenderer.clear();
    }
    if (!resolveEffectiveGiftAlertConfig(overlays)) {
      this.giftAlerts.clear();
    }
    this.dirty = true;
    if (this.worker) {
      if (resolutionChanged) {
        const buffers = this.allocateWorkerBuffers();
        this.postWorker({
          type: 'setBuffer',
          sab: buffers.sab,
          ctrl: buffers.ctrlSab,
          width: this.width,
          height: this.height,
        });
      }
      this.postWorker({ type: 'updateConfig', settings, overlays });
    }
  }

  setLogoImage(image?: Image): void {
    this.logoImage = image;
    this.dirty = true;
  }

  setStreamer(streamer: { name: string; tiktok: string; status: string } | null): void {
    this.streamer = streamer;
    this.dirty = true;
    this.postWorker({ type: 'setStreamer', streamer });
  }

  setMessages(messages: ChatMessage[]): void {
    this.messages = [...messages];
    this.dirty = true;
    this.postWorker({ type: 'setMessages', messages: this.messages });
  }

  addMessage(message: ChatMessage): void {
    this.messages.push(message);
    if (this.messages.length > 100) this.messages.shift();
    this.dirty = true;
    this.postWorker({ type: 'addMessage', message });
  }

  addLocalMessage(username: string, text: string): ChatMessage[] {
    const clean = username.replace(/^@/, '').trim() || 'Tester';
    const message: ChatMessage = {
      id: `local-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      username: clean,
      displayName: clean,
      text,
      receivedAt: new Date(),
      timestamp: new Date(),
    };
    this.addMessage(message);
    return [...this.messages];
  }

  previewPng(sample = false): Buffer {
    if (sample && this.messages.length === 0) {
      const prevMessages = this.messages;
      this.messages = [...SAMPLE_MESSAGES];
      this.dirty = true;
      this.renderFrame();
      this.messages = prevMessages;
      this.dirty = true;
      return this.canvas.toBuffer('image/png');
    }
    this.dirty = true;
    this.renderFrame();
    return this.canvas.toBuffer('image/png');
  }

  setEarningsCard(card: ChatEarningsCard | null): void {
    this.earningsCard = card;
    this.dirty = true;
    this.postWorker({ type: 'setEarningsCard', card });
  }

  setEarningsSnapshot(snapshot: LayerEarningsMetrics | null): void {
    this.earningsSnapshot = snapshot;
    this.dirty = true;
    this.postWorker({ type: 'setEarningsSnapshot', snapshot });
  }

  setEarningsText(text: string): void {
    this.earningsText = text;
    this.dirty = true;
    this.postWorker({ type: 'setEarningsText', text });
  }

  setQueue(queue: ChatQueueInput | null): void {
    this.queue = queue;
    this.dirty = true;
    this.postWorker({ type: 'setQueue', queue });
  }

  setViewers(count: number | null): void {
    this.viewers = count;
    this.dirty = true;
    this.postWorker({ type: 'setViewers', count });
  }

  setMusic(music: { name: string; paused: boolean } | null): void {
    this.music = music;
    this.dirty = true;
    this.postWorker({ type: 'setMusic', music });
  }

  setSoundboardSfx(sfx: string | null): void {
    if (sfx === this.soundboardSfx) return;
    this.soundboardSfx = sfx;
    this.dirty = true;
    this.postWorker({ type: 'setSoundboardSfx', sfx });
  }

  setChatMetrics(metrics: LayerChatMetrics | null): void {
    this.chatMetrics = metrics;
    this.dirty = true;
    this.postWorker({ type: 'setChatMetrics', metrics });
  }

  setLastGift(gift: LayerLastGiftInfo | null): void {
    this.lastGift = gift;
    this.dirty = true;
    this.postWorker({ type: 'setLastGift', gift });
  }

  setMediaPlaybackInfo(info: LayerMediaPlaybackInfo | null): void {
    this.mediaInfo = info;
    this.dirty = true;
    this.postWorker({ type: 'setMediaPlaybackInfo', info });
  }

  setStreamContext(next: {
    streamState?: StreamState;
    pauseSituation?: PauseSituation | null;
    mediaPlaying?: boolean;
    sessionStartedAtMs?: number | null;
    title?: string;
  }): void {
    let changed = false;
    if (next.streamState !== undefined && next.streamState !== this.streamState) {
      this.streamState = next.streamState;
      changed = true;
    }
    if (next.pauseSituation !== undefined && next.pauseSituation !== this.pauseSituation) {
      this.pauseSituation = next.pauseSituation;
      changed = true;
    }
    if (next.mediaPlaying !== undefined && next.mediaPlaying !== this.mediaPlaying) {
      this.mediaPlaying = next.mediaPlaying;
      changed = true;
    }
    if (next.sessionStartedAtMs !== undefined && next.sessionStartedAtMs !== this.sessionStartedAtMs) {
      this.sessionStartedAtMs = next.sessionStartedAtMs;
      changed = true;
    }
    if (next.title !== undefined && next.title !== this.title) {
      this.title = next.title;
      changed = true;
    }
    if (changed) {
      this.dirty = true;
      this.postWorker({ type: 'setStreamContext', next });
    }
  }

  markDirty(): void {
    this.dirty = true;
  }

  setMediaCountdownEndMs(endMs: number | null): void {
    this.mediaCountdownEndMs = endMs;
    this.dirty = true;
  }

  getLayerStats(): LayerRenderStats & { lastRenderMs: number } {
    return { ...this.lastLayerStats, lastRenderMs: this.lastRenderDurationMs };
  }

  private buildLayerContext(nowMs: number, videoRect?: VideoRect | null): LayerRenderContext {
    const countdownRemaining =
      this.mediaCountdownEndMs !== null
        ? Math.max(0, (this.mediaCountdownEndMs - nowMs) / 1000)
        : null;
    const effectiveMediaInfo =
      this.mediaInfo || countdownRemaining !== null
        ? {
            file: this.mediaInfo?.file ?? null,
            durationSeconds: this.mediaInfo?.durationSeconds ?? null,
            remainingSeconds: countdownRemaining ?? this.mediaInfo?.remainingSeconds ?? null,
          }
        : null;
    return {
      width: this.width,
      height: this.height,
      nowMs,
      streamState: this.streamState,
      pauseSituation: this.pauseSituation,
      mediaPlaying: this.mediaPlaying,
      sessionStartedAtMs: this.sessionStartedAtMs,
      streamer: this.streamer,
      title: this.title,
      viewers: this.viewers,
      earningsCard: this.earningsCard,
      earnings: this.earningsSnapshot,
      chat: this.chatMetrics,
      lastGift: this.lastGift,
      queue: this.queue,
      music: this.music,
      soundboardSfx: this.soundboardSfx,
      mediaInfo: effectiveMediaInfo,
      telemetry: this.getTelemetry?.() ?? null,
      shutdownCountdown: this.shutdownCountdown,
      match: this.match,
      matchBetCutoffMinutes:
        this.settings.chatbot.enabled && this.settings.chatbot.restream.wette
          ? this.settings.chatbot.restream.bet_cutoff_minutes
          : 0,
      matchDetectedAtMs:
        this.match?.battle_id && this.matchDetected?.battleId === this.match.battle_id
          ? this.matchDetected.atMs
          : null,
      multiview: this.multiview,
      videoRect: videoRect ?? this.getVideoRect?.() ?? null,
      chatMessages: this.messages,
      chatbotMessages: this.chatbotMessages
        .map((entry) => entry.toast)
        .filter((toast) => this.settings.chatbot.output_mode !== 'chat' || toast.forceOverlay || toast.command === 'test')
        .map((toast) => {
          if (toast.live?.deadlineMs === undefined) return toast;
          const seconds = Math.max(0, Math.ceil((toast.live.deadlineMs - nowMs) / 1000));
          return { ...toast, text: `${seconds} s · ${toast.text}` };
        }),
      chatbotOverlayEnabled: this.settings.chatbot.output_mode !== 'chat',
      longBets: this.longBets,
      chatbotLeaderboard: this.chatbotLeaderboard,
      chatbotCurrencyName: this.settings.chatbot.currency_name,
      activeGiftAlert: this.giftAlerts.getActive(),
      silvesterBursts: this.silvesterBursts.filter((b) => nowMs - b.triggeredAtMs <= 12_000),
      silvesterBarometer: this.silvesterBarometer,
      resolveGiftIcon: (url) => this.giftIconCache.get(url) ?? null,
      resolveRemoteImage: (url) => {
        if (!url) return null;
        const cached = this.giftIconCache.get(url);
        if (cached !== undefined) return cached;
        void this.ensureGiftIcon(url);
        return null;
      },
      resolveMediaFrame: (mediaId, width, _height, ts) => this.resolveProMediaFrame(mediaId, width, ts),
    };
  }

  private resolveProMediaFrame(mediaId: string, targetW: number, nowMs: number): LayerMediaFrame | null {
    if (mediaId === BUILTIN_LOGO_MEDIA_ID) {
      if (!this.logoImage) return null;
      return {
        image: this.logoImage,
        key: `builtin:${BUILTIN_LOGO_MEDIA_ID}`,
      };
    }
    const asset = this.mediaStore?.get(mediaId);
    if (!asset) return null;
    const renderWidth = Math.max(24, Math.min(1920, Math.round(targetW)));
    const decoded = this.getOrQueueDecode(asset, renderWidth);
    if (!decoded || decoded.frames.length === 0) return null;

    let frameIdx = 0;
    if (decoded.frames.length > 1) {
      const total = Math.max(1, decoded.totalDurationMs);
      const cyclePos = Math.max(0, nowMs) % total;
      let acc = 0;
      for (let i = 0; i < decoded.frames.length; i += 1) {
        acc += decoded.frames[i]!.delayMs;
        if (cyclePos < acc) {
          frameIdx = i;
          break;
        }
      }
    }
    const frame = decoded.frames[frameIdx]!;
    return {
      image: frame.canvas,
      key: `${asset.filename}:${renderWidth}:${frameIdx}`,
    };
  }

  setMediaCountdown(durationSeconds: number | null, offsetSeconds = 0): void {
    if (durationSeconds !== null && Number.isFinite(durationSeconds) && durationSeconds > 0) {
      const remaining = Math.max(0, durationSeconds - Math.max(0, offsetSeconds));
      this.mediaCountdownEndMs = Date.now() + remaining * 1000;
    } else {
      this.mediaCountdownEndMs = null;
    }
    this.dirty = true;
    this.postWorker({ type: 'setMediaCountdown', endMs: this.mediaCountdownEndMs });
  }

  setShutdownCountdown(snapshot: ShutdownCountdownSnapshot | null): void {
    this.shutdownCountdown = snapshot ? { ...snapshot } : null;
    this.dirty = true;
    this.postWorker({ type: 'setShutdownCountdown', snapshot: this.shutdownCountdown });
  }

  setMatch(snapshot: MatchSnapshot | null): void {
    this.match = snapshot ? { ...snapshot } : null;
    const battleId = this.match?.battle_id;
    if (!battleId) {
      this.matchDetected = null;
    } else if (this.matchDetected?.battleId !== battleId) {
      this.matchDetected = { battleId, atMs: Date.now() };
    }
    this.dirty = true;
    this.postWorker({ type: 'setMatch', snapshot: this.match });
  }

  setMultiView(state: MultiViewState | null): void {
    this.multiview = state ? { ...state, slots: state.slots.map((s) => ({ ...s, audio: { ...s.audio } })) } : null;
    this.dirty = true;
    this.postWorker({ type: 'setMultiView', state: this.multiview });
  }

  invalidateMedia(assetId?: string): void {
    if (assetId) {
      const latest = this.mediaStore?.get(assetId);
      for (const [key] of this.decodedCache.entries()) {
        if (key === assetId || key.startsWith(`${assetId}:`)) {
          this.decodedCache.delete(key);
        }
      }
      if (this.activeTrigger?.asset.id === assetId) {
        if (latest) {
          this.activeTrigger.asset = latest;
        } else {
          this.activeTrigger = null;
        }
      }
      if (!latest) {
        this.triggerQueue = this.triggerQueue.filter((item) => item.asset.id !== assetId);
      }
    } else {
      this.decodedCache.clear();
    }
    this.dirty = true;
    this.postWorker({
      type: 'invalidateMedia',
      id: assetId,
      entries: this.mediaStore?.list(),
    });
  }

  async triggerAlert(alert: MediaAlertEntry, asset: OverlayMediaAsset): Promise<OverlayMediaTriggerState> {
    if (this.worker) {
      const requestId = ++this.workerRequestSeq;
      const result = await new Promise<OverlayMediaTriggerState>((resolve, reject) => {
        this.pendingWorkerRequests.set(requestId, {
          resolve: (val) => resolve(val as OverlayMediaTriggerState),
          reject,
        });
        this.postWorker({ type: 'triggerAlert', requestId, alert, asset });
      });
      const now = Date.now();
      const durationMs = Math.max(250, alert.duration_ms || 4000);
      if (!this.activeTrigger || this.activeTrigger.endsAtMs <= now) {
        this.activeTrigger = { alert, asset, startedAtMs: now, endsAtMs: now + durationMs };
      } else if (this.triggerQueue.length < 16) {
        this.triggerQueue.push({ alert, asset });
      }
      return result;
    }
    const targetWidth = Math.max(24, Math.min(1920, Math.round((this.width * alert.width_pct) / 100)));
    await this.ensureDecoded(asset, targetWidth);
    const now = Date.now();
    const durationMs = Math.max(250, alert.duration_ms || 4000);
    if (!this.activeTrigger) {
      this.activeTrigger = {
        alert,
        asset,
        startedAtMs: now,
        endsAtMs: now + durationMs,
      };
      this.dirty = true;
      this.onMediaStateChange?.();
      return {
        id: alert.id,
        name: alert.name,
        asset_id: asset.id,
        started_at: new Date(now).toISOString(),
        ends_at: new Date(now + durationMs).toISOString(),
      };
    }
    if (this.triggerQueue.length < 16) {
      this.triggerQueue.push({ alert, asset });
    }
    this.onMediaStateChange?.();
    return {
      id: alert.id,
      name: alert.name,
      asset_id: asset.id,
      started_at: new Date(this.activeTrigger.endsAtMs).toISOString(),
      ends_at: new Date(this.activeTrigger.endsAtMs + durationMs).toISOString(),
    };
  }

  stopTriggers(): void {
    this.activeTrigger = null;
    this.triggerQueue = [];
    this.giftAlerts.clear();
    this.dirty = true;
    this.postWorker({ type: 'stopTriggers' });
    this.onMediaStateChange?.();
  }

  triggerGiftAlert(event: GiftAlertEvent, nowMs = Date.now()): boolean {
    this.lastGift = {
      user: event.user,
      displayName: event.display_name,
      gift: event.gift,
      count: Math.max(1, event.combo_count || event.count || 1),
      coins: event.coins,
    };
    const cfg = resolveEffectiveGiftAlertConfig(this.overlays);
    if (!cfg) {
      this.dirty = true;
      this.postWorker({ type: 'setLastGift', gift: this.lastGift });
      return false;
    }
    if (event.gift_icon_url) {
      void this.ensureGiftIcon(event.gift_icon_url);
    }
    if (this.worker) {
      const requestId = ++this.workerRequestSeq;
      this.postWorker({ type: 'triggerGiftAlert', requestId, event, nowMs });
      this.postWorker({ type: 'setLastGift', gift: this.lastGift });
    }
    const accepted = this.giftAlerts.enqueue(event, cfg, nowMs);
    if (accepted) this.dirty = true;
    return accepted;
  }

  triggerChatbotToast(toast: ChatbotToastInput, nowMs = Date.now()): void {
    const durationMs = toast.durationMs === 0 ? 0 : Math.max(1000, Math.min(60_000, toast.durationMs || 6000));
    const normalized: ChatbotToastInput = { ...toast, durationMs };
    if (this.worker) {
      this.postWorker({ type: 'triggerChatbotToast', toast: normalized, nowMs });
    }
    const index = this.chatbotMessages.findIndex((entry) => entry.toast.id === toast.id);
    if (index >= 0) this.chatbotMessages.splice(index, 1);
    if (!toast.dismiss) {
      const entry = { toast: normalized, receivedAtMs: nowMs };
      if (toast.live) this.chatbotMessages.push(entry);
      else {
        const firstLive = this.chatbotMessages.findIndex((message) => message.toast.live);
        const ordinaryCount = firstLive < 0 ? this.chatbotMessages.length : firstLive;
        this.chatbotMessages.splice(ordinaryCount, 0, entry);
        if (ordinaryCount >= 4) this.chatbotMessages.shift();
      }
    }
    if (index >= 0 || !toast.dismiss) this.dirty = true;
  }

  setLongBets(entries: readonly LongBet[]): void {
    this.longBets = entries.map((entry) => ({ ...entry }));
    this.dirty = true;
    this.postWorker({ type: 'setLongBets', entries: this.longBets });
  }
  setChatbotLeaderboard(entries: readonly ChatbotLeaderboardEntry[]): void {
    this.chatbotLeaderboard = entries.map((entry) => ({ ...entry }));
    this.dirty = true;
    this.postWorker({ type: 'setChatbotLeaderboard', entries: this.chatbotLeaderboard });
  }

  triggerSilvesterBurst(burst: SilvesterBurstEvent): void {
    const now = burst.triggeredAtMs || Date.now();
    const normalized: SilvesterBurstEvent = { ...burst, triggeredAtMs: now };
    this.silvesterBursts = this.silvesterBursts
      .filter((b) => now - b.triggeredAtMs <= 12_000)
      .slice(-23);
    this.silvesterBursts.push(normalized);
    this.dirty = true;
    this.postWorker({ type: 'triggerSilvesterBurst', burst: normalized });
  }

  setSilvesterBarometer(barometer: LayerSilvesterBarometer | null): void {
    this.silvesterBarometer = barometer ? { ...barometer } : null;
    this.dirty = true;
    this.postWorker({ type: 'setSilvesterBarometer', barometer: this.silvesterBarometer });
  }

  private advanceChatbotToast(nowMs: number): void {
    if (this.chatbotMessages.length === 0) return;
    const before = this.chatbotMessages.length;
    this.chatbotMessages = this.chatbotMessages.filter(
      ({ toast, receivedAtMs }) => toast.durationMs === 0 || receivedAtMs + toast.durationMs > nowMs,
    );
    if (this.chatbotMessages.length !== before) {
      this.dirty = true;
    }
  }

  private async ensureGiftIcon(url: string): Promise<void> {
    if (this.giftIconCache.has(url) || this.giftIconInFlight.has(url)) return;
    this.giftIconInFlight.add(url);
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(4000) });
      if (!res.ok) {
        this.cacheGiftIcon(url, null);
        return;
      }
      const buf = Buffer.from(await res.arrayBuffer());
      const { loadImage } = await import('@napi-rs/canvas');
      const img = await loadImage(buf);
      this.cacheGiftIcon(url, img);
      this.dirty = true;
    } catch {
      this.cacheGiftIcon(url, null);
    } finally {
      this.giftIconInFlight.delete(url);
    }
  }

  private cacheGiftIcon(url: string, img: Image | null): void {
    if (this.giftIconCache.size >= 64) {
      const oldest = this.giftIconCache.keys().next().value;
      if (oldest) this.giftIconCache.delete(oldest);
    }
    this.giftIconCache.set(url, img);
  }

  getActiveTriggerState(): { active: OverlayMediaTriggerState | null; queuedCount: number } {
    this.advanceTriggerState(Date.now());
    return {
      active: this.activeTrigger
        ? {
            id: this.activeTrigger.alert.id,
            name: this.activeTrigger.alert.name,
            asset_id: this.activeTrigger.asset.id,
            started_at: new Date(this.activeTrigger.startedAtMs).toISOString(),
            ends_at: new Date(this.activeTrigger.endsAtMs).toISOString(),
          }
        : null,
      queuedCount: this.triggerQueue.length,
    };
  }

  private async ensureDecoded(asset: OverlayMediaAsset, targetWidth: number): Promise<DecodedOverlayAnimation | null> {
    if (!this.mediaStore) return null;
    const width = Math.max(24, Math.min(1920, Math.round(targetWidth)));
    const cacheId = `${asset.id}:${width}`;
    const cacheKey = `${asset.filename}:${width}`;
    const existing = this.decodedCache.get(cacheId);
    if (existing && existing.key === cacheKey) {
      return existing.data;
    }
    if (this.decodingInFlight.has(cacheKey)) {
      return existing?.data ?? null;
    }
    this.decodingInFlight.add(cacheKey);
    try {
      const decoded = await decodeOverlayMediaFrames({
        filePath: this.mediaStore.assetPath(asset),
        extension: `.${asset.filename.split('.').pop() ?? 'png'}`,
        animated: asset.animated,
        targetWidth: width,
        sourceWidth: asset.width,
        sourceHeight: asset.height,
        frameCount: asset.frame_count,
        ffmpegBin: this.ffmpegBin,
        ffprobeBin: this.ffprobeBin,
      });
      // Replace older widths for the same asset and bound total decoded cache entries.
      for (const existingKey of this.decodedCache.keys()) {
        if (existingKey.startsWith(`${asset.id}:`) && existingKey !== cacheId) {
          this.decodedCache.delete(existingKey);
        }
      }
      if (!this.decodedCache.has(cacheId) && this.decodedCache.size >= 8) {
        const oldestKey = this.decodedCache.keys().next().value;
        if (oldestKey) this.decodedCache.delete(oldestKey);
      }
      this.decodedCache.set(cacheId, { key: cacheKey, data: decoded });
      this.dirty = true;
      return decoded;
    } catch (error) {
      this.logger.warn({ error, id: asset.id }, 'Overlay-Medium konnte nicht dekodiert werden');
      return null;
    } finally {
      this.decodingInFlight.delete(cacheKey);
    }
  }

  private getOrQueueDecode(asset: OverlayMediaAsset, targetWidth: number): DecodedOverlayAnimation | null {
    const width = Math.max(24, Math.min(1920, Math.round(targetWidth)));
    const cacheId = `${asset.id}:${width}`;
    const cacheKey = `${asset.filename}:${width}`;
    const existing = this.decodedCache.get(cacheId);
    if (existing && existing.key === cacheKey) {
      return existing.data;
    }
    void this.ensureDecoded(asset, width);
    return existing?.data ?? null;
  }

  private drawAlertItem(
    alert: MediaAlertEntry,
    asset: OverlayMediaAsset,
    nowMs: number,
    startedAtMs: number,
    alphaMultiplier = 1,
  ): void {
    const targetWidth = Math.max(24, Math.min(1920, Math.round((this.width * alert.width_pct) / 100)));
    const decoded = this.getOrQueueDecode(asset, targetWidth);
    if (!decoded || decoded.frames.length === 0) return;

    let frame = decoded.frames[0]!;
    if (decoded.frames.length > 1) {
      const elapsed = Math.max(0, nowMs - startedAtMs);
      const total = Math.max(1, decoded.totalDurationMs);
      const cyclePos = elapsed % total;
      let acc = 0;
      for (const candidate of decoded.frames) {
        acc += candidate.delayMs;
        if (cyclePos < acc) {
          frame = candidate;
          break;
        }
      }
    }

    const x = Math.round((this.width * alert.position_x) / 100 - decoded.width / 2);
    const y = Math.round((this.height * alert.position_y) / 100 - decoded.height / 2);
    this.ctx.save();
    this.ctx.globalAlpha = Math.max(0, Math.min(1, alert.opacity * alphaMultiplier));
    this.ctx.drawImage(frame.canvas, x, y, decoded.width, decoded.height);
    this.ctx.restore();
  }

  private advanceTriggerState(nowMs: number): void {
    if (!this.activeTrigger) return;
    if (nowMs < this.activeTrigger.endsAtMs) return;
    const next = this.triggerQueue.shift();
    if (next) {
      const durationMs = Math.max(250, next.alert.duration_ms || 4000);
      this.activeTrigger = {
        alert: next.alert,
        asset: next.asset,
        startedAtMs: nowMs,
        endsAtMs: nowMs + durationMs,
      };
    } else {
      this.activeTrigger = null;
    }
    this.dirty = true;
    this.onMediaStateChange?.();
  }

  private hasContinuousAnimation(layerCtx: LayerRenderContext): boolean {
    if (this.activeTrigger) return true;
    if (this.giftAlerts.isActive()) return true;
    if (
      (this.overlays.layers ?? []).some(
        (layer) =>
          layer.enabled &&
          layer.kind === 'media' &&
          Boolean(layer.media_id) &&
          this.mediaStore?.get(layer.media_id)?.animated,
      )
    ) {
      return true;
    }
    return this.layerRenderer.hasContinuousLayer(this.overlays.layers ?? [], layerCtx);
  }

  renderFrame(nowMs = Date.now()): Buffer {
    this.advanceTriggerState(nowMs);
    this.advanceChatbotToast(nowMs);
    const effectiveGiftCfg = resolveEffectiveGiftAlertConfig(this.overlays);
    if (effectiveGiftCfg && this.giftAlerts.advance(nowMs, effectiveGiftCfg)) {
      this.dirty = true;
    }
    const secondBucket = Math.floor(nowMs / 1000);
    const layers = this.overlays.layers ?? [];
    const liveVideoRect = this.getVideoRect?.() ?? null;
    const videoRectKey = liveVideoRect ? JSON.stringify(liveVideoRect) : '';
    if (videoRectKey !== this.lastTrackedVideoRectKey) {
      this.lastTrackedVideoRectKey = videoRectKey;
      this.dirty = true;
    }
    const layerCtx = this.buildLayerContext(nowMs, liveVideoRect);

    const timeSensitiveVisible =
      this.mediaCountdownEndMs !== null ||
      layerCtx.chatbotMessages?.some((toast) => toast.live?.deadlineMs !== undefined) ||
      this.layerRenderer.hasTimeSensitiveLayer(layers, layerCtx);

    if (secondBucket !== this.lastSecondBucket && timeSensitiveVisible) {
      this.lastSecondBucket = secondBucket;
      this.dirty = true;
    }
    if (this.hasContinuousAnimation(layerCtx)) {
      this.dirty = true;
    }

    if (!this.dirty && this.cachedFrame) {
      return this.cachedFrame;
    }

    const renderStartedAt = performance.now();
    const minVideoZ = resolveMinVideoZIndex(layers);
    const hasUnderlayLayers = layers.some(
      (layer) => layer.enabled && layer.kind !== 'video' && layer.z_index < minVideoZ,
    );

    if (hasUnderlayLayers) {
      if (!this.underlayCanvas || this.underlayCanvas.width !== this.width || this.underlayCanvas.height !== this.height) {
        this.underlayCanvas = createCanvas(this.width, this.height);
        this.underlayCtx = this.underlayCanvas.getContext('2d');
      }
      this.underlayCtx!.clearRect(0, 0, this.width, this.height);
      const underlayStats = this.layerRenderer.render(
        this.underlayCtx!,
        layers,
        layerCtx,
        { zFilter: (layer) => layer.z_index < minVideoZ },
      );
      if (underlayStats.activeLayers > 0) {
        if (
          !this.hadUnderlay ||
          underlayStats.renderedLayers > 0 ||
          underlayStats.activeLayers !== this.lastUnderlayActiveCount
        ) {
          this.onUnderlayFrame?.(this.underlayCanvas.data());
        }
        this.hadUnderlay = true;
        this.lastUnderlayActiveCount = underlayStats.activeLayers;
      } else if (this.hadUnderlay) {
        this.onUnderlayFrame?.(null);
        this.hadUnderlay = false;
        this.lastUnderlayActiveCount = 0;
      }
    } else if (this.hadUnderlay) {
      this.onUnderlayFrame?.(null);
      this.hadUnderlay = false;
      this.lastUnderlayActiveCount = 0;
    }

    const ctx = this.ctx;
    ctx.clearRect(0, 0, this.width, this.height);

    // Local media remaining-time countdown
    if (this.mediaCountdownEndMs !== null) {
      const remaining = Math.max(0, (this.mediaCountdownEndMs - nowMs) / 1000);
      drawBoxedText(ctx, formatCountdown(remaining), 'bottom-right', {
        width: this.width,
        height: this.height,
        fontSize: 28,
        fontColor: 'white',
        boxColor: 'black@0.55',
        showBox: true,
        margin: 28,
        alignTop: false,
      });
    }

    // Main Overlay pass (all non-video layers with z_index >= minVideoZ)
    this.lastLayerStats =
      layers.length > 0
        ? this.layerRenderer.render(ctx, layers, layerCtx, {
            zFilter: (layer) => layer.z_index >= minVideoZ,
          })
        : { activeLayers: 0, renderedLayers: 0, cachedLayers: 0 };

    // Active timed Media-Alert popup (always on top)
    if (this.activeTrigger) {
      const { alert, asset, startedAtMs, endsAtMs } = this.activeTrigger;
      const fadeMs = Math.max(0, alert.fade_ms || 0);
      let fadeAlpha = 1;
      if (fadeMs > 0) {
        const elapsed = nowMs - startedAtMs;
        const left = endsAtMs - nowMs;
        if (elapsed < fadeMs) fadeAlpha = Math.min(fadeAlpha, elapsed / fadeMs);
        if (left < fadeMs) fadeAlpha = Math.min(fadeAlpha, left / fadeMs);
      }
      this.drawAlertItem(alert, asset, nowMs, startedAtMs, Math.max(0, Math.min(1, fadeAlpha)));
    }

    // Fallback bottom-right chatbot window when no explicit `chatbot` Pro layer is configured.
    const hasChatbotLayer = layers.some((layer) => layer.kind === 'chatbot');
    const chatbotMessages = layerCtx.chatbotMessages ?? [];
    if (!hasChatbotLayer && (
      (this.settings.chatbot.enabled && layerCtx.chatbotOverlayEnabled) || chatbotMessages.length > 0
    )) {
      const width = Math.min(Math.round(this.width * 0.46), 520);
      const height = Math.round(this.height * 0.25);
      const margin = Math.round(this.height * 0.03);
      ctx.save();
      ctx.translate(this.width - width - margin, this.height - height - margin);
      drawChatbotLayer(ctx, width, height, DEFAULT_CHATBOT_PANEL, chatbotMessages, '');
      ctx.restore();
    }

    this.cachedFrame = this.canvas.data();
    this.lastRenderDurationMs = performance.now() - renderStartedAt;
    setOverlayPerfStats({
      ...this.lastLayerStats,
      lastRenderMs: this.lastRenderDurationMs,
    });
    this.dirty = false;
    return this.cachedFrame;
  }

  private allocateWorkerBuffers(): { sab: SharedArrayBuffer; ctrlSab: SharedArrayBuffer } {
    const frameBytes = this.width * this.height * 4;
    const sab = new SharedArrayBuffer(frameBytes * 3);
    const ctrlSab = new SharedArrayBuffer(16);
    const ctrl = new Int32Array(ctrlSab);
    Atomics.store(ctrl, 0, -1);
    this.workerSab = sab;
    this.workerCtrlSab = ctrlSab;
    this.workerCtrl = ctrl;
    this.workerSlotViews = [
      Buffer.from(sab, 0, frameBytes),
      Buffer.from(sab, frameBytes, frameBytes),
      Buffer.from(sab, frameBytes * 2, frameBytes),
    ];
    return { sab, ctrlSab };
  }

  private postWorker(msg: OverlayWorkerInboundMessage): void {
    this.worker?.postMessage(msg);
  }

  private resolveWorkerTarget(): { url: URL; execArgv?: string[] } | null {
    const jsUrl = new URL('./overlay-worker.js', import.meta.url);
    if (existsSync(fileURLToPath(jsUrl))) {
      return { url: jsUrl };
    }
    const tsUrl = new URL('./overlay-worker.ts', import.meta.url);
    if (existsSync(fileURLToPath(tsUrl))) {
      return { url: tsUrl, execArgv: ['--import', 'tsx'] };
    }
    return null;
  }

  private startWorker(): void {
    if (!this.workerEnabled || this.worker || this.stopped) return;
    const target = this.resolveWorkerTarget();
    if (!target) return;
    try {
      const { sab, ctrlSab } = this.allocateWorkerBuffers();
      const videoRect = this.getVideoRect?.() ?? null;
      const telemetry = this.getTelemetry?.() ?? null;
      this.workerLastVideoRectKey = videoRect ? JSON.stringify(videoRect) : '';
      this.workerLastTelemetryKey = telemetry ? JSON.stringify(telemetry) : '';
      this.workerLastTelemetryCheckAt = Date.now();

      this.advanceChatbotToast(Date.now());
      const workerData: OverlayWorkerInitData = {
        sab,
        ctrl: ctrlSab,
        width: this.width,
        height: this.height,
        settings: this.settings,
        overlays: this.overlays,
        logoPath: this.logoPath,
        mediaDir: this.mediaStore?.directory,
        mediaEntries: this.mediaStore?.list(),
        ffmpegBin: this.ffmpegBin,
        ffprobeBin: this.ffprobeBin,
        initialState: {
          streamer: this.streamer,
          messages: this.messages,
          chatbotMessages: this.chatbotMessages,
          longBets: this.longBets,
          chatbotLeaderboard: this.chatbotLeaderboard,
          earningsCard: this.earningsCard,
          earningsSnapshot: this.earningsSnapshot,
          earningsText: this.earningsText,
          queue: this.queue,
          viewers: this.viewers,
          music: this.music,
          soundboardSfx: this.soundboardSfx,
          chatMetrics: this.chatMetrics,
          lastGift: this.lastGift,
          mediaInfo: this.mediaInfo,
          mediaCountdownEndMs: this.mediaCountdownEndMs,
          shutdownCountdown: this.shutdownCountdown,
          match: this.match,
          multiview: this.multiview,
          silvesterBarometer: this.silvesterBarometer,
          streamContext: {
            streamState: this.streamState,
            pauseSituation: this.pauseSituation,
            mediaPlaying: this.mediaPlaying,
            sessionStartedAtMs: this.sessionStartedAtMs,
            title: this.title,
          },
          videoRect,
          telemetry,
        },
      };

      const worker = new Worker(target.url, {
        workerData,
        ...(target.execArgv ? { execArgv: target.execArgv } : {}),
      });
      worker.unref();
      worker.on('message', (msg: Record<string, unknown>) => {
        if (this.worker !== worker) return;
        const type = msg.type;
        if (type === 'perf' && msg.stats && typeof msg.stats === 'object') {
          const stats = msg.stats as LayerRenderStats & { lastRenderMs: number };
          this.lastLayerStats = {
            activeLayers: stats.activeLayers,
            renderedLayers: stats.renderedLayers,
            cachedLayers: stats.cachedLayers,
          };
          this.lastRenderDurationMs = stats.lastRenderMs;
          setOverlayPerfStats(stats);
        } else if (type === 'underlayFrame') {
          const raw = msg.frame;
          if (raw === null) {
            this.onUnderlayFrame?.(null);
          } else if (raw instanceof Uint8Array || Buffer.isBuffer(raw)) {
            this.onUnderlayFrame?.(Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength));
          }
        } else if (type === 'mediaStateChange') {
          this.onMediaStateChange?.();
        } else if (type === 'triggerResult' && typeof msg.requestId === 'number') {
          const pending = this.pendingWorkerRequests.get(msg.requestId);
          if (pending) {
            this.pendingWorkerRequests.delete(msg.requestId);
            pending.resolve(msg.result);
          }
        } else if (type === 'triggerError' && typeof msg.requestId === 'number') {
          const pending = this.pendingWorkerRequests.get(msg.requestId);
          if (pending) {
            this.pendingWorkerRequests.delete(msg.requestId);
            pending.reject(new Error(String(msg.message ?? 'Overlay-Trigger fehlgeschlagen')));
          }
        }
      });
      worker.on('error', (error) => {
        this.logger.warn({ err: error.message }, 'Overlay-Worker-Fehler – Fallback auf Main-Thread');
        if (this.worker === worker) {
          this.cleanupWorkerState();
        }
      });
      worker.on('exit', (code) => {
        if (this.worker === worker) {
          if (code !== 0 && !this.stopped) {
            this.logger.warn({ code }, 'Overlay-Worker unerwartet beendet – Fallback auf Main-Thread');
          }
          this.cleanupWorkerState();
        }
      });
      this.worker = worker;
    } catch (error) {
      this.logger.warn(
        { err: error instanceof Error ? error.message : String(error) },
        'Overlay-Worker konnte nicht gestartet werden – nutze Main-Thread',
      );
      this.cleanupWorkerState();
    }
  }

  private cleanupWorkerState(): void {
    this.worker = undefined;
    this.workerSab = undefined;
    this.workerCtrl = undefined;
    this.workerCtrlSab = undefined;
    this.workerSlotViews = [];
    for (const pending of this.pendingWorkerRequests.values()) {
      pending.reject(new Error('Overlay-Worker gestoppt'));
    }
    this.pendingWorkerRequests.clear();
  }

  private stopWorker(): void {
    const worker = this.worker;
    if (!worker) return;
    this.cleanupWorkerState();
    try {
      worker.postMessage({ type: 'stop' } satisfies OverlayWorkerInboundMessage);
    } catch {
      // ignore postMessage failure during shutdown
    }
    const forceTimer = setTimeout(() => {
      void worker.terminate();
    }, 300);
    forceTimer.unref?.();
    worker.once('exit', () => clearTimeout(forceTimer));
  }

  private syncRuntimeStateToWorker(): void {
    if (!this.worker) return;
    let videoRectUpdate: VideoRect | null | undefined;
    let telemetryUpdate: LayerStreamTelemetry | null | undefined;
    if (this.getVideoRect) {
      const rect = this.getVideoRect();
      const key = rect ? JSON.stringify(rect) : '';
      if (key !== this.workerLastVideoRectKey) {
        this.workerLastVideoRectKey = key;
        videoRectUpdate = rect;
      }
    }
    const now = Date.now();
    if (this.getTelemetry && now - this.workerLastTelemetryCheckAt >= 500) {
      this.workerLastTelemetryCheckAt = now;
      const telemetry = this.getTelemetry();
      const key = JSON.stringify(telemetry);
      if (key !== this.workerLastTelemetryKey) {
        this.workerLastTelemetryKey = key;
        telemetryUpdate = telemetry;
      }
    }
    if (videoRectUpdate !== undefined || telemetryUpdate !== undefined) {
      this.postWorker({
        type: 'runtimeState',
        ...(videoRectUpdate !== undefined ? { videoRect: videoRectUpdate } : {}),
        ...(telemetryUpdate !== undefined ? { telemetry: telemetryUpdate } : {}),
      });
    }
  }

  attach(stream: NodeJS.WritableStream | null): void {
    if (!stream) return;
    if (this.outputStream === stream) return;
    this.detach();
    this.stopped = false;
    this.outputStream = stream;
    this.dirty = true;
    this.tickOriginMs = performance.now();
    this.tickCount = 0;
    const guarded = stream as NodeJS.WritableStream & {
      destroyed?: boolean;
      writable?: boolean;
      on?: (event: string, listener: (error: Error) => void) => void;
      once?: (event: string, listener: () => void) => void;
    };
    guarded.on?.('error', (error) => {
      if (this.outputStream !== stream) return;
      this.logger.warn(
        { err: error.message },
        'Overlay-Pipe getrennt – UnifiedOverlayEngine gestoppt',
      );
      this.outputStream = undefined;
      this.blocked = false;
      if (this.timer) clearTimeout(this.timer);
      this.timer = undefined;
    });
    guarded.once?.('close', () => {
      if (this.outputStream !== stream) return;
      this.outputStream = undefined;
      this.blocked = false;
      if (this.timer) clearTimeout(this.timer);
      this.timer = undefined;
    });
    if (guarded.destroyed) return;
    this.startWorker();
    this.pump();
  }

  private pump(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    const stream = this.outputStream;
    if (!stream || this.stopped || this.blocked) return;
    const writable = stream as NodeJS.WritableStream & {
      destroyed?: boolean;
      writableEnded?: boolean;
    };
    if (writable.destroyed || writable.writableEnded) {
      this.detach();
      return;
    }

    this.syncRuntimeStateToWorker();

    const frameIntervalMs = 1000 / (this.fps * 1.05);
    const now = performance.now();
    const nextDue = this.tickOriginMs + this.tickCount * frameIntervalMs;
    if (now - nextDue > 30_000) {
      this.tickOriginMs = now;
      this.tickCount = 0;
    }

    let emitted = 0;
    while (emitted < 5) {
      const targetAt = this.tickOriginMs + this.tickCount * frameIntervalMs;
      if (targetAt > performance.now()) break;
      try {
        const ctrl = this.workerCtrl;
        const workerSlot = ctrl ? Atomics.load(ctrl, 0) : -1;
        let ok: boolean;
        if (ctrl && workerSlot >= 0 && workerSlot < this.workerSlotViews.length) {
          const slotView = this.workerSlotViews[workerSlot]!;
          Atomics.add(ctrl, 1 + workerSlot, 1);
          let released = false;
          const release = () => {
            if (released) return;
            released = true;
            Atomics.sub(ctrl, 1 + workerSlot, 1);
          };
          this.tickCount += 1;
          emitted += 1;
          try {
            ok = stream.write(slotView, release);
          } catch (err) {
            release();
            throw err;
          }
        } else {
          const frame = ctrl && this.cachedFrame ? this.cachedFrame : this.renderFrame(Date.now());
          this.tickCount += 1;
          emitted += 1;
          ok = stream.write(frame);
        }
        if (!ok) {
          this.blocked = true;
          stream.once('drain', () => {
            if (this.outputStream !== stream) return;
            this.blocked = false;
            this.pump();
          });
          return;
        }
      } catch (error) {
        this.logger.warn({ error }, 'UnifiedOverlayEngine Frame-Fehler');
        break;
      }
    }

    const delayMs = Math.max(
      1,
      Math.round(this.tickOriginMs + this.tickCount * frameIntervalMs - performance.now()),
    );
    this.timer = setTimeout(() => this.pump(), delayMs);
    this.timer.unref?.();
  }

  detach(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    const stream = this.outputStream;
    this.outputStream = undefined;
    this.blocked = false;
    if (stream) {
      try {
        stream.end();
      } catch {
        // stream already closed
      }
    }
  }

  stop(): void {
    this.stopped = true;
    this.detach();
    this.stopWorker();
    this.decodedCache.clear();
    this.layerRenderer.clear();
  }
}
