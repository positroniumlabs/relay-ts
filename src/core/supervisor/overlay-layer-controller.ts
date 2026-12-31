import type { LongBet } from '../../shared/longbets.js';
import type { Logger } from 'pino';
import type { OverlayLayer, Settings, StreamerConfig } from '../config/schema.js';
import type { EventBus, StatusSnapshot } from '../events.js';
import type { SettingsService } from '../store/settings-service.js';
import type { AsyncLock } from '../../utils/process.js';
import { getOverlayPerfStats } from '../metrics.js';
import {
  createOverlayLayer,
  deleteOverlayLayer,
  importOverlayLayers,
  mergeOverlayLayerPatch,
  reorderOverlayLayers,
} from '../overlays/layer-ops.js';
import { resolveEffectiveGiftAlertConfig } from '../overlays/gift-alert-renderer.js';
import type { MediaAlertStore } from '../overlays/alert-store.js';
import type { OverlayMediaStore } from '../overlays/media-store.js';
import type { OverlayScene, SceneStore } from '../overlays/scene-store.js';
import type { GiftAlertEvent } from '../earnings/gift-feed.js';
import type { ChatbotLeaderboardEntry, ChatbotToastInput } from '../chatbot/types.js';
import type { SoundboardEngine } from '../soundboard/engine.js';
import type { OverlayRuntime } from './overlay-runtime.js';

export interface OverlayLayerControllerHost {
  lock: AsyncLock;
  settingsService: SettingsService;
  scenes: SceneStore;
  overlayMediaStore: OverlayMediaStore;
  mediaAlertStore: MediaAlertStore;
  soundboardEngine: SoundboardEngine;
  bus: EventBus;
  logger: Logger;
  getSettings: () => Settings;
  getActiveStreamer: () => StreamerConfig | null;
  getOverlayRuntime: () => OverlayRuntime | undefined;
  setApplyingScene: (applying: boolean) => void;
  applySettingsLocked: (next: Settings, previous: Settings) => Promise<StatusSnapshot>;
  buildStatus: () => StatusSnapshot;
}

/**
 * Coordinates scene activation, persistent overlay layer CRUD, overlay media
 * triggers, and gift alerts + linked soundboard effects for the Supervisor.
 */
export class OverlayLayerController {
  constructor(private readonly host: OverlayLayerControllerHost) {}

  async activateScene(id: string): Promise<{ scene: OverlayScene; status: StatusSnapshot }> {
    return this.host.lock.run(async () => {
      const scene = this.host.scenes.require(id);
      const current = this.host.settingsService.get();
      const overlays = structuredClone(scene.overlays);
      // Preserve live chat API key so activating a sanitized scene never wipes it.
      overlays.chat.api_key = current.overlays.chat.api_key;
      const { previous, next } = this.host.settingsService.update({
        overlays,
      });
      this.host.setApplyingScene(true);
      let status: StatusSnapshot;
      try {
        this.host.scenes.setActiveId(scene.id);
        status = await this.host.applySettingsLocked(next, previous);
      } finally {
        this.host.setApplyingScene(false);
      }
      this.host.bus.emit({
        type: 'scene',
        data: { active_scene_id: scene.id, active_scene_name: scene.name },
      });
      return { scene, status: this.host.buildStatus() ?? status };
    });
  }

  getMediaState() {
    const base = this.host.getOverlayRuntime()!.getMediaLiveState();
    const usage: Record<string, { layers: number; scenes: number; alerts: number }> = {};
    const ensure = (id: string) => {
      usage[id] ??= { layers: 0, scenes: 0, alerts: 0 };
      return usage[id]!;
    };
    for (const layer of this.getLayers()) {
      if (layer.kind === 'media' && layer.media_id) {
        ensure(layer.media_id).layers += 1;
      }
    }
    for (const scene of this.host.scenes.list()) {
      for (const layer of scene.overlays.layers ?? []) {
        if (layer.kind === 'media' && layer.media_id) {
          ensure(layer.media_id).scenes += 1;
        }
      }
    }
    for (const alert of this.host.mediaAlertStore.list()) {
      ensure(alert.asset_id).alerts += 1;
    }
    return { ...base, usage };
  }

  getAlertsState() {
    return this.host.getOverlayRuntime()!.getAlertsLiveState();
  }

  getLayers(): OverlayLayer[] {
    return this.host.settingsService.get().overlays.layers ?? [];
  }

  getLayerStats() {
    return this.host.getOverlayRuntime()?.engine?.getLayerStats() ?? getOverlayPerfStats();
  }

  private async saveLayersLocked(layers: OverlayLayer[]): Promise<OverlayLayer[]> {
    const current = this.host.settingsService.get();
    const { previous, next } = this.host.settingsService.update({
      overlays: { ...current.overlays, layers },
    });
    await this.host.applySettingsLocked(next, previous);
    return next.overlays.layers;
  }

  async createEntry(
    input: Record<string, unknown>,
  ): Promise<{ layer: OverlayLayer; layers: OverlayLayer[] }> {
    return this.host.lock.run(async () => {
      const { layer, layers } = createOverlayLayer(this.getLayers(), input);
      const saved = await this.saveLayersLocked(layers);
      return {
        layer: saved.find((item) => item.id === layer.id) ?? layer,
        layers: saved,
      };
    });
  }

  async patchEntry(
    id: string,
    patch: Record<string, unknown>,
  ): Promise<{ layer: OverlayLayer; layers: OverlayLayer[] }> {
    return this.host.lock.run(async () => {
      const { layer, layers } = mergeOverlayLayerPatch(this.getLayers(), id, patch);
      const saved = await this.saveLayersLocked(layers);
      return {
        layer: saved.find((item) => item.id === layer.id) ?? layer,
        layers: saved,
      };
    });
  }

  async removeEntry(id: string): Promise<OverlayLayer[]> {
    return this.host.lock.run(async () => {
      const layers = deleteOverlayLayer(this.getLayers(), id);
      return this.saveLayersLocked(layers);
    });
  }

  async reorderById(ids: string[]): Promise<OverlayLayer[]> {
    return this.host.lock.run(async () => {
      const layers = reorderOverlayLayers(this.getLayers(), ids);
      return this.saveLayersLocked(layers);
    });
  }

  async importPack(
    incoming: unknown[],
    mode: 'replace' | 'merge',
  ): Promise<OverlayLayer[]> {
    return this.host.lock.run(async () => {
      const layers = importOverlayLayers(this.getLayers(), incoming, mode);
      return this.saveLayersLocked(layers);
    });
  }

  async triggerAlert(id: string) {
    return this.host.getOverlayRuntime()!.triggerAlert(id);
  }

  stopMediaTriggers(): void {
    this.host.getOverlayRuntime()!.stopMediaTriggers();
  }

  invalidateMedia(id?: string): void {
    this.host.getOverlayRuntime()!.invalidateMedia(id);
  }

  triggerGiftAlert(event: GiftAlertEvent): void {
    const runtime = this.host.getOverlayRuntime();
    runtime?.triggerGiftAlert(event);
    this.host.bus.emit({ type: 'gift_alert', data: event });

    const settings = this.host.getSettings();
    const silvesterFxLayers = (settings.overlays.layers ?? []).filter(
      (layer) => layer.enabled && layer.kind === 'silvester_effects' && layer.silvester_gift_fireworks !== false,
    );
    if (silvesterFxLayers.length > 0) {
      const minCoins = Math.min(...silvesterFxLayers.map((l) => l.silvester_gift_min_coins ?? 50));
      if (event.is_test || event.coins >= minCoins) {
        const who = event.display_name || event.user;
        const countStr = Math.max(1, event.combo_count || event.count || 1);
        runtime?.triggerSilvesterBurst({
          id: `gift-fx-${event.id || Date.now()}`,
          kind: event.coins >= 500 ? 'mega_salvo' : 'firework',
          label: `🎆 ${who}: ${countStr}× ${event.gift}`,
          count: event.coins >= 500 ? 6 : event.coins >= 200 ? 3 : 1,
          triggeredAtMs: Date.now(),
        });
      }
    }
    const cfg = resolveEffectiveGiftAlertConfig(settings.overlays);
    const soundId = cfg?.soundboard_sound_id?.trim();
    if (
      cfg?.enabled &&
      soundId &&
      settings.soundboard.enabled &&
      (event.is_test || event.coins >= cfg.min_coins)
    ) {
      void this.host.soundboardEngine.play(soundId, { target: 'sfx' }).catch((err) => {
        this.host.logger.debug(
          { err, soundId },
          'Gift-Alert Soundboard-Effekt konnte nicht abgespielt werden',
        );
      });
    }
  }

  triggerChatbotToast(toast: ChatbotToastInput): void {
    const runtime = this.host.getOverlayRuntime();
    runtime?.triggerChatbotToast(toast);
  }

  triggerSilvesterBurst(burst: import('../overlays/silvester-renderer.js').SilvesterBurstEvent): void {
    const runtime = this.host.getOverlayRuntime();
    runtime?.triggerSilvesterBurst(burst);
  }

  setSilvesterBarometer(
    barometer: import('../overlays/layer-templates.js').LayerSilvesterBarometer | null,
  ): void {
    const runtime = this.host.getOverlayRuntime();
    runtime?.setSilvesterBarometer(barometer);
  }

  setLongBets(entries: readonly LongBet[]): void {
    const runtime = this.host.getOverlayRuntime();
    runtime?.setLongBets(entries);
  }
  setChatbotLeaderboard(entries: readonly ChatbotLeaderboardEntry[]): void {
    const runtime = this.host.getOverlayRuntime();
    runtime?.setChatbotLeaderboard(entries);
  }

  triggerTestGiftAlert(input?: {
    streamer?: string;
    user?: string;
    gift?: string;
    count?: number;
    coins?: number;
  }): GiftAlertEvent {
    const active = this.host.getActiveStreamer();
    const nowIso = new Date().toISOString();
    const count = Math.max(1, Math.round(input?.count ?? 1));
    const coins = Math.max(1, Math.round(input?.coins ?? 1000));
    const event: GiftAlertEvent = {
      id: `test-gift-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      streamer_username:
        input?.streamer?.replace(/^@/, '').trim() || active?.tiktok.replace(/^@/, '') || 'beispiel',
      streamer_display_name: active?.name ?? 'Beispiel-Streamer',
      user: input?.user?.replace(/^@/, '').trim() || 'MaxLive',
      display_name: input?.user?.trim() || 'Max Live',
      gift: input?.gift?.trim() || 'Galaxy',
      gift_id: 7121,
      gift_icon_url: null,
      count,
      combo_count: count,
      diamond_count: Math.max(1, Math.round(coins / Math.max(1, count))),
      coins,
      group_id: null,
      created_at: nowIso,
      is_test: true,
    };
    this.triggerGiftAlert(event);
    return event;
  }
}
