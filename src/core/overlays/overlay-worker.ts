import type { LongBet } from '../../shared/longbets.js';
import { basename, join } from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';
import { loadImage } from '@napi-rs/canvas';
import pino from 'pino';
import type { Settings } from '../config/schema.js';
import type { GiftAlertEvent } from '../earnings/gift-feed.js';
import type { ChatbotLeaderboardEntry, ChatbotToastInput } from '../chatbot/types.js';
import type { StreamState } from '../events.js';
import type { ChatQueueInput, ChatEarningsCard } from './chat-engine.js';
import type { ChatMessage } from './chat-service.js';
import type {
  LayerChatMetrics,
  LayerEarningsMetrics,
  LayerLastGiftInfo,
  LayerMediaPlaybackInfo,
  LayerSilvesterBarometer,
  LayerStreamTelemetry,
  VideoRect,
} from './layer-renderer.js';
import type { OverlayMediaStore } from './media-store.js';
import type {
  MediaAlertEntry,
  OverlayMediaAsset,
  OverlayMediaTriggerState,
} from './media-types.js';
import type { PauseSituation } from './pause-screen.js';
import type { ShutdownCountdownSnapshot } from '../supervisor/shutdown-countdown.js';
import type { MultiViewState } from '../multiview/schema.js';
import type { MatchSnapshot } from '../earnings/match.js';
import type { SilvesterBurstEvent } from './silvester-renderer.js';
import { UnifiedOverlayEngine } from './unified-overlay-engine.js';

export interface OverlayWorkerInitData {
  sab: SharedArrayBuffer;
  ctrl: SharedArrayBuffer;
  width: number;
  height: number;
  settings: Settings;
  overlays: Settings['overlays'];
  logoPath?: string;
  mediaDir?: string;
  mediaEntries?: OverlayMediaAsset[];
  ffmpegBin?: string;
  ffprobeBin?: string;
  initialState?: OverlayWorkerStateSnapshot;
}

export interface OverlayWorkerStateSnapshot {
  streamer: { name: string; tiktok: string; status: string } | null;
  messages: ChatMessage[];
  chatbotMessages: Array<{ toast: ChatbotToastInput; receivedAtMs: number }>;
  longBets?: LongBet[];
  chatbotLeaderboard?: ChatbotLeaderboardEntry[];
  silvesterBarometer?: LayerSilvesterBarometer | null;
  earningsCard: ChatEarningsCard | null;
  earningsSnapshot: LayerEarningsMetrics | null;
  earningsText: string;
  queue: ChatQueueInput | null;
  viewers: number | null;
  music: { name: string; paused: boolean } | null;
  soundboardSfx: string | null;
  chatMetrics: LayerChatMetrics | null;
  lastGift: LayerLastGiftInfo | null;
  mediaInfo: LayerMediaPlaybackInfo | null;
  mediaCountdownEndMs: number | null;
  shutdownCountdown: ShutdownCountdownSnapshot | null;
  match?: MatchSnapshot | null;
  multiview?: MultiViewState | null;
  streamContext: {
    streamState: StreamState;
    pauseSituation: PauseSituation | null;
    mediaPlaying: boolean;
    sessionStartedAtMs: number | null;
    title: string;
  };
  videoRect: VideoRect | null;
  telemetry: LayerStreamTelemetry | null;
}

export type OverlayWorkerInboundMessage =
  | { type: 'updateConfig'; settings: Settings; overlays: Settings['overlays'] }
  | { type: 'setBuffer'; sab: SharedArrayBuffer; ctrl: SharedArrayBuffer; width: number; height: number }
  | { type: 'setLogoPath'; logoPath?: string }
  | { type: 'setStreamer'; streamer: { name: string; tiktok: string; status: string } | null }
  | { type: 'setMessages'; messages: ChatMessage[] }
  | { type: 'addMessage'; message: ChatMessage }
  | { type: 'setEarningsCard'; card: ChatEarningsCard | null }
  | { type: 'setEarningsSnapshot'; snapshot: LayerEarningsMetrics | null }
  | { type: 'setEarningsText'; text: string }
  | { type: 'setQueue'; queue: ChatQueueInput | null }
  | { type: 'setViewers'; count: number | null }
  | { type: 'setMusic'; music: { name: string; paused: boolean } | null }
  | { type: 'setSoundboardSfx'; sfx: string | null }
  | { type: 'setChatMetrics'; metrics: LayerChatMetrics | null }
  | { type: 'setLastGift'; gift: LayerLastGiftInfo | null }
  | { type: 'setMediaPlaybackInfo'; info: LayerMediaPlaybackInfo | null }
  | { type: 'setMediaCountdown'; endMs: number | null }
  | { type: 'setShutdownCountdown'; snapshot: ShutdownCountdownSnapshot | null }
  | { type: 'setMatch'; snapshot: MatchSnapshot | null }
  | { type: 'setMultiView'; state: MultiViewState | null }
  | {
      type: 'setStreamContext';
      next: {
        streamState?: StreamState;
        pauseSituation?: PauseSituation | null;
        mediaPlaying?: boolean;
        sessionStartedAtMs?: number | null;
        title?: string;
      };
    }
  | {
      type: 'runtimeState';
      videoRect?: VideoRect | null;
      telemetry?: LayerStreamTelemetry | null;
    }
  | { type: 'mediaEntries'; entries: OverlayMediaAsset[] }
  | { type: 'invalidateMedia'; id?: string; entries?: OverlayMediaAsset[] }
  | { type: 'triggerAlert'; requestId: number; alert: MediaAlertEntry; asset: OverlayMediaAsset }
  | { type: 'stopTriggers' }
  | { type: 'triggerGiftAlert'; requestId: number; event: GiftAlertEvent; nowMs: number }
  | { type: 'triggerChatbotToast'; toast: ChatbotToastInput; nowMs: number }
  | { type: 'triggerSilvesterBurst'; burst: SilvesterBurstEvent }
  | { type: 'setSilvesterBarometer'; barometer: LayerSilvesterBarometer | null }
  | { type: 'setLongBets'; entries: LongBet[] }
  | { type: 'setChatbotLeaderboard'; entries: ChatbotLeaderboardEntry[] }
  | { type: 'stop' };

class WorkerMediaStore {
  private readonly dir: string;
  private entries: OverlayMediaAsset[];

  constructor(dir: string, entries: OverlayMediaAsset[] = []) {
    this.dir = dir;
    this.entries = entries;
  }

  setEntries(entries: OverlayMediaAsset[]): void {
    this.entries = entries;
  }

  list(): OverlayMediaAsset[] {
    return this.entries;
  }

  get(id: string): OverlayMediaAsset | undefined {
    return this.entries.find((entry) => entry.id === id);
  }

  assetPath(entry: OverlayMediaAsset): string {
    return join(this.dir, basename(entry.filename));
  }
}

const SLOTS = 3;

function createSlotViews(sab: SharedArrayBuffer, width: number, height: number): Buffer[] {
  const frameBytes = width * height * 4;
  const views: Buffer[] = [];
  for (let i = 0; i < SLOTS; i += 1) {
    views.push(Buffer.from(sab, i * frameBytes, frameBytes));
  }
  return views;
}

if (parentPort && workerData) {
  const init = workerData as OverlayWorkerInitData;
  const port = parentPort;
  const logger = pino({ level: 'warn' });

  let ctrl = new Int32Array(init.ctrl);
  let slotViews = createSlotViews(init.sab, init.width, init.height);
  const mediaStore = init.mediaDir
    ? new WorkerMediaStore(init.mediaDir, init.mediaEntries ?? [])
    : undefined;

  let currentVideoRect: VideoRect | null = init.initialState?.videoRect ?? null;
  let currentTelemetry: LayerStreamTelemetry = init.initialState?.telemetry ?? {};

  const engine = new UnifiedOverlayEngine({
    settings: init.settings,
    overlays: init.overlays,
    logger,
    mediaStore: mediaStore as unknown as OverlayMediaStore | undefined,
    ffmpegBin: init.ffmpegBin,
    ffprobeBin: init.ffprobeBin,
    worker: false,
    onMediaStateChange: () => {
      port.postMessage({ type: 'mediaStateChange' });
    },
    onUnderlayFrame: (rgba) => {
      if (rgba === null) {
        port.postMessage({ type: 'underlayFrame', frame: null });
      } else {
        const copy = Buffer.from(rgba);
        port.postMessage({ type: 'underlayFrame', frame: copy }, [copy.buffer]);
      }
    },
    getVideoRect: () => currentVideoRect,
    getTelemetry: () => currentTelemetry,
  });

  if (init.initialState) {
    const st = init.initialState;
    if (st.streamer) engine.setStreamer(st.streamer);
    if (st.messages.length > 0) engine.setMessages(st.messages);
    for (const { toast, receivedAtMs } of st.chatbotMessages) {
      engine.triggerChatbotToast(toast, receivedAtMs);
    }
    if (st.longBets?.length) {
      engine.setLongBets(st.longBets);
    }
    if (st.chatbotLeaderboard?.length) {
      engine.setChatbotLeaderboard(st.chatbotLeaderboard);
    }
    if (st.silvesterBarometer) {
      engine.setSilvesterBarometer(st.silvesterBarometer);
    }
    engine.setEarningsCard(st.earningsCard);
    engine.setEarningsSnapshot(st.earningsSnapshot);
    if (st.earningsText) engine.setEarningsText(st.earningsText);
    engine.setQueue(st.queue);
    engine.setViewers(st.viewers);
    engine.setMusic(st.music);
    engine.setSoundboardSfx(st.soundboardSfx);
    engine.setChatMetrics(st.chatMetrics);
    engine.setLastGift(st.lastGift);
    engine.setMediaPlaybackInfo(st.mediaInfo);
    engine.setMediaCountdownEndMs(st.mediaCountdownEndMs);
    engine.setShutdownCountdown(st.shutdownCountdown ?? null);
    engine.setMatch(st.match ?? null);
    engine.setMultiView(st.multiview ?? null);
    engine.setStreamContext(st.streamContext);
  }

  const loadLogoFromPath = (logoPath?: string) => {
    if (!logoPath) return;
    void loadImage(logoPath)
      .then((img) => {
        engine.setLogoImage(img);
      })
      .catch(() => {
        engine.setLogoImage(undefined);
      });
  };
  loadLogoFromPath(init.logoPath);

  let stopped = false;
  let renderTimer: NodeJS.Timeout | undefined;
  let lastPushedFrame: Buffer | null = null;
  let lastPerfSentAt = 0;

  const findFreeSlot = (): number => {
    const active = Atomics.load(ctrl, 0);
    for (let s = 0; s < SLOTS; s += 1) {
      if (s !== active && Atomics.load(ctrl, 1 + s) === 0) {
        return s;
      }
    }
    return -1;
  };

  const renderTick = () => {
    if (stopped) return;
    try {
      const frame = engine.renderFrame(Date.now());
      const slotView = slotViews[0];
      if (frame !== lastPushedFrame && slotView && frame.length === slotView.length) {
        const freeSlot = findFreeSlot();
        if (freeSlot >= 0) {
          frame.copy(slotViews[freeSlot]!);
          Atomics.store(ctrl, 0, freeSlot);
          lastPushedFrame = frame;
        }
      }
      const now = Date.now();
      if (now - lastPerfSentAt >= 1000) {
        lastPerfSentAt = now;
        port.postMessage({ type: 'perf', stats: engine.getLayerStats() });
      }
    } catch {
      // Keep render loop resilient across transient canvas/media state updates
    }
    if (!stopped) {
      const fps = Math.max(5, Math.min(30, engine.panel.fps || 10));
      const delayMs = Math.max(15, Math.round(1000 / fps));
      renderTimer = setTimeout(renderTick, delayMs);
    }
  };

  port.on('message', (msg: OverlayWorkerInboundMessage) => {
    switch (msg.type) {
      case 'updateConfig':
        engine.updateConfig(msg.settings, msg.overlays);
        lastPushedFrame = null;
        break;
      case 'setBuffer':
        ctrl = new Int32Array(msg.ctrl);
        slotViews = createSlotViews(msg.sab, msg.width, msg.height);
        lastPushedFrame = null;
        break;
      case 'setLogoPath':
        loadLogoFromPath(msg.logoPath);
        break;
      case 'setStreamer':
        engine.setStreamer(msg.streamer);
        break;
      case 'setMessages':
        engine.setMessages(msg.messages);
        break;
      case 'addMessage':
        engine.addMessage(msg.message);
        break;
      case 'setEarningsCard':
        engine.setEarningsCard(msg.card);
        break;
      case 'setEarningsSnapshot':
        engine.setEarningsSnapshot(msg.snapshot);
        break;
      case 'setEarningsText':
        engine.setEarningsText(msg.text);
        break;
      case 'setQueue':
        engine.setQueue(msg.queue);
        break;
      case 'setViewers':
        engine.setViewers(msg.count);
        break;
      case 'setMusic':
        engine.setMusic(msg.music);
        break;
      case 'setSoundboardSfx':
        engine.setSoundboardSfx(msg.sfx);
        break;
      case 'setChatMetrics':
        engine.setChatMetrics(msg.metrics);
        break;
      case 'setLastGift':
        engine.setLastGift(msg.gift);
        break;
      case 'setMediaPlaybackInfo':
        engine.setMediaPlaybackInfo(msg.info);
        break;
      case 'setMediaCountdown':
        engine.setMediaCountdownEndMs(msg.endMs);
        break;
      case 'setShutdownCountdown':
        engine.setShutdownCountdown(msg.snapshot);
        break;
      case 'setMatch':
        engine.setMatch(msg.snapshot);
        break;
      case 'setMultiView':
        engine.setMultiView(msg.state);
        break;
      case 'setStreamContext':
        engine.setStreamContext(msg.next);
        break;
      case 'runtimeState':
        if (msg.videoRect !== undefined) {
          currentVideoRect = msg.videoRect;
          engine.markDirty();
        }
        if (msg.telemetry !== undefined) {
          currentTelemetry = msg.telemetry ?? {};
          engine.markDirty();
        }
        break;
      case 'mediaEntries':
        mediaStore?.setEntries(msg.entries);
        engine.markDirty();
        break;
      case 'invalidateMedia':
        if (msg.entries) mediaStore?.setEntries(msg.entries);
        engine.invalidateMedia(msg.id);
        break;
      case 'triggerAlert':
        void engine
          .triggerAlert(msg.alert, msg.asset)
          .then((result: OverlayMediaTriggerState) => {
            port.postMessage({ type: 'triggerResult', requestId: msg.requestId, result });
          })
          .catch((error: unknown) => {
            port.postMessage({
              type: 'triggerError',
              requestId: msg.requestId,
              message: error instanceof Error ? error.message : String(error),
            });
          });
        break;
      case 'stopTriggers':
        engine.stopTriggers();
        break;
      case 'triggerGiftAlert': {
        const accepted = engine.triggerGiftAlert(msg.event, msg.nowMs);
        port.postMessage({ type: 'giftAlertResult', requestId: msg.requestId, accepted });
        break;
      }
      case 'triggerChatbotToast':
        engine.triggerChatbotToast(msg.toast, msg.nowMs);
        break;
      case 'triggerSilvesterBurst':
        engine.triggerSilvesterBurst(msg.burst);
        break;
      case 'setSilvesterBarometer':
        engine.setSilvesterBarometer(msg.barometer);
        break;
      case 'setLongBets':
        engine.setLongBets(msg.entries);
        break;
      case 'setChatbotLeaderboard':
        engine.setChatbotLeaderboard(msg.entries);
        break;
      case 'stop':
        stopped = true;
        if (renderTimer) clearTimeout(renderTimer);
        engine.stop();
        port.close();
        process.exit(0);
    }
  });

  renderTick();
  port.postMessage({ type: 'ready' });
}
