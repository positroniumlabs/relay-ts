import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { createCanvas, loadImage, type Canvas, type Image, type SKRSContext2D } from '@napi-rs/canvas';
import type { Logger } from 'pino';
import { VERSION } from '../../version.js';
import type { Settings } from '../config/schema.js';
import type { GiftAlertEvent } from '../earnings/gift-feed.js';
import type { StreamState } from '../events.js';
import { setOverlayPerfStats } from '../metrics.js';
import type { ChatMessage } from './chat-service.js';
import {
  ChatOverlayEngine,
  SAMPLE_MESSAGES,
  type ChatEarningsCard,
  type ChatPanelSpec,
  type ChatQueueInput,
} from './chat-engine.js';
import {
  formatClockText,
  isBroadcastCanvasMode,
  overlayFontFamily,
  parseColor,
  registerFonts,
  rgba,
} from './canvas-utils.js';
import { drawBoxedText } from './studio-preview.js';
import { createCrtCache, drawCrtOverlay, type CrtRenderCache } from './crt-renderer.js';
import {
  decodeOverlayMediaFrames,
  type DecodedOverlayAnimation,
} from './media-decoder.js';
import type { OverlayMediaStore } from './media-store.js';
import type { OverlayMediaEntry, OverlayMediaTriggerState } from './media-types.js';
import {
  BUILTIN_LOGO_MEDIA_ID,
  MultiLayerRenderer,
  type LayerChatMetrics,
  type LayerEarningsMetrics,
  type LayerLastGiftInfo,
  type LayerMediaFrame,
  type LayerMediaPlaybackInfo,
  type LayerRenderContext,
  type LayerRenderStats,
  type LayerStreamTelemetry,
  type VideoRect,
} from './layer-renderer.js';
import {
  drawGiftAlertCard,
  GiftAlertQueue,
  resolveEffectiveGiftAlertConfig,
} from './gift-alert-renderer.js';
import type {
  OverlayWorkerInboundMessage,
  OverlayWorkerInitData,
} from './overlay-worker.js';
import type { PauseSituation } from './pause-screen.js';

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
  getVideoRect?: () => VideoRect | null;
  getTelemetry?: () => LayerStreamTelemetry;
}

interface ActiveTrigger {
  entry: OverlayMediaEntry;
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
 * Single persistent Skia RGBA overlay engine (#55).
 *
 * Renders all overlay layers (pinned media, chat/broadcast panel, clock,
 * free text, earnings, version, media countdown, logo and timed GIF/image
 * alerts) at full output resolution on `fd 3` (0:0) so any overlay edit,
 * scene switch or media trigger applies live without restarting YouTubeSink.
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
  private readonly getVideoRect?: () => VideoRect | null;
  private readonly getTelemetry?: () => LayerStreamTelemetry;
  private lastTrackedVideoRectKey = '';

  private width: number;
  private height: number;
  private fps: number;
  private canvas: Canvas;
  private ctx: SKRSContext2D;
  private chatEngine?: ChatOverlayEngine;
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
  private activeTrigger: ActiveTrigger | null = null;
  private triggerQueue: OverlayMediaEntry[] = [];
  private readonly giftAlerts = new GiftAlertQueue();
  private readonly giftIconCache = new Map<string, Image | null>();
  private readonly giftIconInFlight = new Set<string>();
  private crtCache?: CrtRenderCache;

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
    this.getVideoRect = options.getVideoRect;
    this.getTelemetry = options.getTelemetry;

    registerFonts();
    const [w, h] = this.settings.video.resolution.split('x').map(Number) as [number, number];
    this.width = w || 1920;
    this.height = h || 1080;
    this.fps = Math.max(5, Math.min(30, this.overlays.chat.render_fps || 15));
    this.canvas = createCanvas(this.width, this.height);
    this.ctx = this.canvas.getContext('2d');
    this.rebuildChatSubEngine();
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

  private rebuildChatSubEngine(): void {
    this.chatEngine?.stop();
    if (!this.overlays.chat.enabled || this.overlays.chat.engine !== 'canvas') {
      this.chatEngine = undefined;
      return;
    }
    const sub = new ChatOverlayEngine({
      settings: this.settings,
      overlays: this.overlays,
      logger: this.logger,
    });
    if (this.streamer) sub.setStreamer(this.streamer);
    if (this.messages.length > 0) sub.setMessages(this.messages);
    if (this.earningsCard !== undefined) sub.setEarningsCard(this.earningsCard);
    if (this.earningsText) sub.setEarningsText(this.earningsText);
    if (this.queue !== null) sub.setQueue(this.queue);
    if (this.viewers !== null) sub.setViewers(this.viewers);
    if (this.music !== null) sub.setMusic(this.music);
    this.chatEngine = sub;
  }

  updateConfig(settings: Settings, overlays: Settings['overlays']): void {
    const prevChat = this.overlays.chat;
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
      this.cachedFrame = undefined;
      this.crtCache = undefined;
      this.lastTrackedVideoRectKey = '';
      this.layerRenderer.clear();
    }
    const chatLayoutChanged =
      prevChat.enabled !== overlays.chat.enabled ||
      prevChat.engine !== overlays.chat.engine ||
      prevChat.layout_mode !== overlays.chat.layout_mode ||
      prevChat.position !== overlays.chat.position ||
      prevChat.style !== overlays.chat.style ||
      prevChat.queue_enabled !== overlays.chat.queue_enabled ||
      prevChat.queue_position !== overlays.chat.queue_position ||
      resolutionChanged;

    if (chatLayoutChanged || !this.chatEngine) {
      this.rebuildChatSubEngine();
    } else {
      this.chatEngine.updateConfig(settings, overlays);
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
    this.chatEngine?.setStreamer(streamer);
    this.dirty = true;
    this.postWorker({ type: 'setStreamer', streamer });
  }

  setMessages(messages: ChatMessage[]): void {
    this.messages = [...messages];
    this.chatEngine?.setMessages(messages);
    this.dirty = true;
    this.postWorker({ type: 'setMessages', messages: this.messages });
  }

  addMessage(message: ChatMessage): void {
    this.messages.push(message);
    if (this.messages.length > 100) this.messages.shift();
    this.chatEngine?.setMessages(this.messages);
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
    if (this.chatEngine) return this.chatEngine.previewPng(sample);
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
    this.chatEngine?.setEarningsCard(card);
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
    this.chatEngine?.setEarningsText(text);
    this.dirty = true;
    this.postWorker({ type: 'setEarningsText', text });
  }

  setQueue(queue: ChatQueueInput | null): void {
    this.queue = queue;
    this.chatEngine?.setQueue(queue);
    this.dirty = true;
    this.postWorker({ type: 'setQueue', queue });
  }

  setViewers(count: number | null): void {
    this.viewers = count;
    this.chatEngine?.setViewers(count);
    this.dirty = true;
    this.postWorker({ type: 'setViewers', count });
  }

  setMusic(music: { name: string; paused: boolean } | null): void {
    this.music = music;
    this.chatEngine?.setMusic(music);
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

  /** Used by the worker thread to mark a frame dirty after external telemetry/rect updates. */
  markDirty(): void {
    this.dirty = true;
  }

  /** Used by the worker thread to mirror exact countdown timestamps. */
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
      videoRect: videoRect ?? this.getVideoRect?.() ?? null,
      videoLayout: this.settings.video.layout,
      chatMessages: this.messages,
      activeGiftAlert: this.giftAlerts.getActive(),
      resolveGiftIcon: (url) => this.giftIconCache.get(url) ?? null,
      pinnedMedia: (this.mediaStore?.list() ?? [])
        .filter((entry) => entry.mode === 'pinned' && entry.visible)
        .map((entry) => ({
          id: entry.id,
          layerId: entry.layer_id ?? null,
          xPct: entry.position_x,
          yPct: entry.position_y,
          renderWidth: entry.render_width,
          opacity: entry.opacity,
          width: entry.width,
          height: entry.height,
          animated: entry.animated,
          zIndex: entry.z_index,
        })),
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
    const entry = this.mediaStore?.get(mediaId);
    if (!entry) return null;
    const renderWidth = Math.max(24, Math.min(1920, Math.round(targetW)));
    const decoded = this.getOrQueueDecode(entry, renderWidth);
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
      key: `${entry.filename}:${renderWidth}:${frameIdx}`,
    };
  }

  setMediaCountdown(durationSeconds: number | null, offsetSeconds = 0): void {
    if (durationSeconds !== null && durationSeconds > 0) {
      const remaining = Math.max(0, durationSeconds - Math.max(0, offsetSeconds));
      this.mediaCountdownEndMs = Date.now() + remaining * 1000;
    } else {
      this.mediaCountdownEndMs = null;
    }
    this.dirty = true;
    this.postWorker({ type: 'setMediaCountdown', endMs: this.mediaCountdownEndMs });
  }

  invalidateMedia(id?: string): void {
    if (id) {
      const latest = this.mediaStore?.get(id);
      const keepKey = latest ? `${latest.filename}:${latest.render_width}` : null;
      for (const [key, cached] of this.decodedCache.entries()) {
        if ((key === id || key.startsWith(`${id}:`)) && (!keepKey || cached.key !== keepKey)) {
          this.decodedCache.delete(key);
        }
      }
      if (this.activeTrigger?.entry.id === id) {
        if (latest) {
          this.activeTrigger.entry = latest;
        } else {
          this.activeTrigger = null;
        }
      }
      if (!latest) {
        this.triggerQueue = this.triggerQueue.filter((item) => item.id !== id);
      }
    } else {
      this.decodedCache.clear();
    }
    this.dirty = true;
    this.postWorker({
      type: 'invalidateMedia',
      id,
      entries: this.mediaStore?.list(),
    });
  }

  async triggerMedia(entry: OverlayMediaEntry): Promise<OverlayMediaTriggerState> {
    if (this.worker) {
      const requestId = ++this.workerRequestSeq;
      const result = await new Promise<OverlayMediaTriggerState>((resolve, reject) => {
        this.pendingWorkerRequests.set(requestId, {
          resolve: (val) => resolve(val as OverlayMediaTriggerState),
          reject,
        });
        this.postWorker({ type: 'triggerMedia', requestId, entry });
      });
      const now = Date.now();
      const durationMs = Math.max(250, entry.duration_ms || 4000);
      if (!this.activeTrigger || this.activeTrigger.endsAtMs <= now) {
        this.activeTrigger = { entry, startedAtMs: now, endsAtMs: now + durationMs };
      } else if (this.triggerQueue.length < 16) {
        this.triggerQueue.push(entry);
      }
      return result;
    }
    await this.ensureDecoded(entry);
    const now = Date.now();
    const durationMs = Math.max(250, entry.duration_ms || 4000);
    if (!this.activeTrigger) {
      this.activeTrigger = {
        entry,
        startedAtMs: now,
        endsAtMs: now + durationMs,
      };
      this.dirty = true;
      this.onMediaStateChange?.();
      return {
        id: entry.id,
        name: entry.name,
        started_at: new Date(now).toISOString(),
        ends_at: new Date(now + durationMs).toISOString(),
      };
    }
    if (this.triggerQueue.length < 16) {
      this.triggerQueue.push(entry);
    }
    this.onMediaStateChange?.();
    return {
      id: entry.id,
      name: entry.name,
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
    this.dirty = true;
    const cfg = resolveEffectiveGiftAlertConfig(this.overlays);
    if (!cfg) return false;
    const accepted = this.giftAlerts.enqueue(event, cfg, nowMs);
    if (!accepted) return false;
    if (cfg.show_icon && event.gift_icon_url && !this.worker) {
      void this.ensureGiftIconLoaded(event.gift_icon_url);
    }
    if (this.worker) {
      this.postWorker({
        type: 'triggerGiftAlert',
        requestId: ++this.workerRequestSeq,
        event,
        nowMs,
      });
    }
    this.dirty = true;
    return true;
  }

  private async ensureGiftIconLoaded(url: string): Promise<void> {
    if (this.giftIconCache.has(url) || this.giftIconInFlight.has(url)) return;
    if (!/^https?:\/\//i.test(url)) return;
    this.giftIconInFlight.add(url);
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(4000) });
      if (!res.ok) {
        this.cacheGiftIcon(url, null);
        return;
      }
      const buf = Buffer.from(await res.arrayBuffer());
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
            id: this.activeTrigger.entry.id,
            name: this.activeTrigger.entry.name,
            started_at: new Date(this.activeTrigger.startedAtMs).toISOString(),
            ends_at: new Date(this.activeTrigger.endsAtMs).toISOString(),
          }
        : null,
      queuedCount: this.triggerQueue.length,
    };
  }

  private async ensureDecoded(entry: OverlayMediaEntry, widthOverride?: number): Promise<DecodedOverlayAnimation | null> {
    if (!this.mediaStore) return null;
    const targetWidth = widthOverride ?? entry.render_width;
    const cacheId = `${entry.id}:${targetWidth}`;
    const cacheKey = `${entry.filename}:${targetWidth}`;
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
        filePath: this.mediaStore.assetPath(entry),
        extension: `.${entry.filename.split('.').pop() ?? 'png'}`,
        animated: entry.animated,
        targetWidth,
        sourceWidth: entry.width,
        sourceHeight: entry.height,
        ffmpegBin: this.ffmpegBin,
        ffprobeBin: this.ffprobeBin,
      });
      this.decodedCache.set(cacheId, { key: cacheKey, data: decoded });
      this.dirty = true;
      return decoded;
    } catch (error) {
      this.logger.warn({ error, id: entry.id }, 'Overlay-Medium konnte nicht dekodiert werden');
      return null;
    } finally {
      this.decodingInFlight.delete(cacheKey);
    }
  }

  private getOrQueueDecode(entry: OverlayMediaEntry, widthOverride?: number): DecodedOverlayAnimation | null {
    const targetWidth = widthOverride ?? entry.render_width;
    const cacheId = `${entry.id}:${targetWidth}`;
    const cacheKey = `${entry.filename}:${targetWidth}`;
    const existing = this.decodedCache.get(cacheId);
    if (existing && existing.key === cacheKey) {
      return existing.data;
    }
    void this.ensureDecoded(entry, targetWidth);
    return existing?.data ?? null;
  }

  private drawMediaItem(
    entry: OverlayMediaEntry,
    nowMs: number,
    startedAtMs: number,
    alphaMultiplier = 1,
  ): void {
    const decoded = this.getOrQueueDecode(entry);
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

    const x = Math.round((this.width * entry.position_x) / 100 - decoded.width / 2);
    const y = Math.round((this.height * entry.position_y) / 100 - decoded.height / 2);
    this.ctx.save();
    this.ctx.globalAlpha = Math.max(0, Math.min(1, entry.opacity * alphaMultiplier));
    this.ctx.drawImage(frame.canvas, x, y, decoded.width, decoded.height);
    this.ctx.restore();
  }

  private advanceTriggerState(nowMs: number): void {
    if (!this.activeTrigger) return;
    if (nowMs < this.activeTrigger.endsAtMs) return;
    const next = this.triggerQueue.shift();
    if (next) {
      const durationMs = Math.max(250, next.duration_ms || 4000);
      this.activeTrigger = {
        entry: next,
        startedAtMs: nowMs,
        endsAtMs: nowMs + durationMs,
      };
    } else {
      this.activeTrigger = null;
    }
    this.dirty = true;
    this.onMediaStateChange?.();
  }

  private hasContinuousAnimation(
    pinnedEntries: OverlayMediaEntry[],
    layerCtx: LayerRenderContext,
  ): boolean {
    if (this.overlays.crt?.enabled && this.overlays.crt.grain > 0) return true;
    if (this.activeTrigger) return true;
    if (this.giftAlerts.isActive()) return true;
    if (pinnedEntries.some((entry) => entry.animated)) return true;
    if (
      (this.overlays.layers ?? []).some(
        (layer) =>
          layer.enabled &&
          layer.kind === 'media' &&
          (layer.media_id
            ? this.mediaStore?.get(layer.media_id)?.animated
            : (layerCtx.pinnedMedia ?? []).some((item) => item.animated)),
      )
    ) {
      return true;
    }
    if (this.layerRenderer.hasContinuousLayer(this.overlays.layers ?? [], layerCtx)) return true;
    const text = this.overlays.text;
    if (!isBroadcastCanvasMode(this.settings) && text.enabled && text.marquee && text.text.trim()) {
      return true;
    }
    return false;
  }

  renderFrame(nowMs = Date.now()): Buffer {
    this.advanceTriggerState(nowMs);
    const effectiveGiftCfg = resolveEffectiveGiftAlertConfig(this.overlays);
    if (effectiveGiftCfg && this.giftAlerts.advance(nowMs, effectiveGiftCfg)) {
      this.dirty = true;
    }
    const secondBucket = Math.floor(nowMs / 1000);
    const layers = this.overlays.layers ?? [];
    const hasUnifiedMediaLayer = layers.some((l) => l.kind === 'media' && !l.media_id);
    const proMediaIds = new Set(
      layers.filter((l) => l.enabled && l.kind === 'media' && l.media_id).map((l) => l.media_id),
    );
    const pinnedEntries = hasUnifiedMediaLayer
      ? []
      : (this.mediaStore?.list() ?? [])
          .filter((entry) => entry.mode === 'pinned' && entry.visible && !proMediaIds.has(entry.id))
          .sort((a, b) => a.z_index - b.z_index);
    const layerCtx = this.buildLayerContext(nowMs);

    const timeSensitiveVisible =
      this.overlays.clock.enabled ||
      this.overlays.crt?.enabled ||
      this.mediaCountdownEndMs !== null ||
      (this.overlays.chat.enabled && this.overlays.chat.layout_mode !== 'standard') ||
      this.layerRenderer.hasTimeSensitiveLayer(layers, layerCtx);

    if (secondBucket !== this.lastSecondBucket && timeSensitiveVisible) {
      this.lastSecondBucket = secondBucket;
      this.dirty = true;
    }
    if (this.hasContinuousAnimation(pinnedEntries, layerCtx)) {
      this.dirty = true;
    }

    if (!this.dirty && this.cachedFrame) {
      return this.cachedFrame;
    }

    const renderStartedAt = performance.now();
    const ctx = this.ctx;
    ctx.clearRect(0, 0, this.width, this.height);

    // Z0: CRT scanlines, vignette, grain & NVG OSD over video feed
    const crt = this.overlays.crt;
    if (crt?.enabled) {
      const cacheKey = `${this.width}x${this.height}:${crt.scanlines}:${crt.vignette}:${crt.grain}`;
      if (!this.crtCache || this.crtCache.key !== cacheKey) {
        this.crtCache = createCrtCache(this.width, this.height, crt);
      }
      drawCrtOverlay(ctx, this.width, this.height, crt, { nowMs, cache: this.crtCache });
    }

    // Z1: Pinned media overlays (underneath UI panels or ordered by z_index)
    for (const entry of pinnedEntries) {
      this.drawMediaItem(entry, nowMs, 0, 1);
    }

    // Z2: Chat / Broadcast / Queue / Earnings panel
    if (this.chatEngine && this.overlays.chat.enabled) {
      const panel = this.chatEngine.panel;
      const panelCanvas = this.chatEngine.previewCanvas(false);
      ctx.drawImage(panelCanvas, panel.x, panel.y);
    }

    // Z3: Classic Skia text overlays (replaces ffmpeg drawtext)
    const unifiedCanvas = isBroadcastCanvasMode(this.settings);
    const clock = this.overlays.clock;
    if (!unifiedCanvas && clock.enabled) {
      drawBoxedText(ctx, formatClockText(clock.format, new Date(nowMs)), clock.position, {
        width: this.width,
        height: this.height,
        fontSize: clock.font_size,
        fontColor: clock.font_color,
        boxColor: clock.box_color,
        showBox: clock.show_box,
        margin: clock.margin,
        alignTop: clock.position.startsWith('top'),
        offsetX: clock.offset_x,
        offsetY: clock.offset_y,
      });
    }

    const text = this.overlays.text;
    if (!unifiedCanvas && text.enabled && text.text.trim()) {
      if (text.marquee) {
        ctx.save();
        ctx.font = `700 ${text.font_size}px ${overlayFontFamily()}`;
        ctx.textBaseline = 'top';
        const textWidth = ctx.measureText(text.text).width;
        const speed = Math.max(10, text.speed || 90);
        const span = this.width + textWidth;
        const x = this.width - (((nowMs / 1000) * speed) % span);
        const y = text.position.startsWith('top')
          ? text.margin + (text.offset_y ?? 0)
          : Math.max(text.margin, this.height - Math.round(text.font_size * 1.3) - text.margin) +
            (text.offset_y ?? 0);
        if (text.show_box) {
          const box = parseColor(text.box_color, { r: 0, g: 0, b: 0, a: 0.45 });
          ctx.fillStyle = rgba(box);
          ctx.fillRect(0, y - 6, this.width, Math.round(text.font_size * 1.3) + 8);
        }
        ctx.fillStyle = rgba(parseColor(text.font_color, { r: 255, g: 255, b: 255, a: 1 }));
        ctx.fillText(text.text, x, y);
        ctx.restore();
      } else {
        drawBoxedText(ctx, text.text, text.position, {
          width: this.width,
          height: this.height,
          fontSize: text.font_size,
          fontColor: text.font_color,
          boxColor: text.box_color,
          showBox: text.show_box,
          margin: text.margin,
          alignTop: text.position.startsWith('top'),
          offsetX: text.offset_x,
          offsetY: text.offset_y,
        });
      }
    }

    if (!unifiedCanvas && this.settings.earnings.overlay_enabled && this.earningsText) {
      drawBoxedText(ctx, this.earningsText, this.settings.earnings.overlay_position, {
        width: this.width,
        height: this.height,
        fontSize: this.settings.earnings.overlay_font_size,
        fontColor: this.settings.earnings.overlay_font_color,
        boxColor: this.settings.earnings.overlay_box_color,
        showBox: this.settings.earnings.overlay_show_box,
        margin: this.settings.earnings.overlay_margin,
        alignTop: this.settings.earnings.overlay_position.startsWith('top'),
        offsetX: this.settings.earnings.overlay_offset_x,
        offsetY: this.settings.earnings.overlay_offset_y,
      });
    }

    // Z4: Version badge & local media remaining-time countdown
    const version = this.overlays.version;
    if (version?.enabled) {
      const hint = version.show_update_hint && version.update_hint ? ` · ${version.update_hint}` : '';
      drawBoxedText(ctx, `${version.prefix}${VERSION}${hint}`, version.position, {
        width: this.width,
        height: this.height,
        fontSize: version.font_size,
        fontColor: version.font_color,
        boxColor: version.box_color,
        showBox: version.show_box,
        margin: version.margin,
        alignTop: version.position.startsWith('top'),
        offsetX: version.offset_x,
        offsetY: version.offset_y,
      });
    }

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

    // Z5: Logo overlay
    const logo = this.overlays.logo;
    if (logo?.enabled && this.logoImage) {
      const logoWidth = Math.max(32, Math.min(logo.width, this.width));
      const ratio =
        this.logoImage.width > 0 && this.logoImage.height > 0
          ? this.logoImage.height / this.logoImage.width
          : 1;
      const logoHeight = Math.max(1, Math.round(logoWidth * ratio));
      const margin = Math.max(0, logo.margin);
      const x = logo.position.endsWith('right') ? this.width - logoWidth - margin : margin;
      const y = logo.position.startsWith('top') ? margin : this.height - logoHeight - margin;
      ctx.save();
      ctx.globalAlpha = Math.max(0, Math.min(1, logo.opacity));
      ctx.drawImage(
        this.logoImage,
        x + logo.offset_x,
        y + logo.offset_y,
        logoWidth,
        logoHeight,
      );
      ctx.restore();
    }

    // Z5.5: Studio Pro Multi-Layer stack (#105)
    this.lastLayerStats =
      layers.length > 0
        ? this.layerRenderer.render(ctx, layers, layerCtx)
        : { activeLayers: 0, renderedLayers: 0, cachedLayers: 0 };

    // Z6: Active timed alert / one-shot trigger
    if (this.activeTrigger) {
      const { entry, startedAtMs, endsAtMs } = this.activeTrigger;
      const fadeMs = Math.max(0, entry.fade_ms || 0);
      let fadeAlpha = 1;
      if (fadeMs > 0) {
        const elapsed = nowMs - startedAtMs;
        const left = endsAtMs - nowMs;
        if (elapsed < fadeMs) fadeAlpha = Math.min(fadeAlpha, elapsed / fadeMs);
        if (left < fadeMs) fadeAlpha = Math.min(fadeAlpha, left / fadeMs);
      }
      this.drawMediaItem(entry, nowMs, startedAtMs, Math.max(0, Math.min(1, fadeAlpha)));
    }

    // Z7: TokTracker live gift alert popup (#106)
    const activeGift = this.giftAlerts.getActive();
    if (activeGift && this.overlays.gift_alerts?.enabled) {
      const iconUrl = activeGift.event.gift_icon_url;
      drawGiftAlertCard(ctx, {
        width: this.width,
        height: this.height,
        config: this.overlays.gift_alerts,
        active: activeGift,
        nowMs,
        icon: iconUrl ? this.giftIconCache.get(iconUrl) : null,
      });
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

    const frameIntervalMs = 1000 / this.fps;
    const now = performance.now();
    // Catch up smoothly after transient pipe/RTMP stalls without dropping PTS slots;
    // only reset the origin after an extreme (> 30s) blockage.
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
          // Worker booting or disabled: use synchronous frame (or cached frame while booting).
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
    this.chatEngine?.stop();
  }
}
