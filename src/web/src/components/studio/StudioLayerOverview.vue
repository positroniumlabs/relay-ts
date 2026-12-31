<script setup lang="ts">
import { computed } from 'vue';
import type {
  OverlayLayer,
  OverlayLayerKind,
  OverlayLayerStats,
  OverlayLayerVisibility,
  StreamerOverlays,
} from '@/src/api/types';
import type { Section } from '@/src/overlay-studio';

const KIND_BADGES: Record<OverlayLayerKind, string> = {
  video: 'Video',
  card: 'Karte',
  text: 'Text',
  ticker: 'Ticker',
  progress_bar: 'Goal',
  countdown: 'Timer',
  video_frame: 'Rahmen',
  media: 'Medien',
  status_hud: 'Status',
  autolive_hud: 'AutoLive',
  shutdown_countdown: 'Abschalt-Timer',
  earnings_hud: 'Einnahmen',
  music_hud: 'Musik',
  queue_hud: 'Queue',
  match_hud: 'Match',
  chat: 'Chat',
  chatbot: 'Chatbot',
  chatbot_longbets: 'Langzeitwetten',
  chatbot_leaderboard: 'Rangliste',
  gift_alerts: 'Gift-Alerts',
  silvester_effects: 'Silvester-FX',
  silvester_countdown: 'Silvester-Counter',
};

const VISIBILITY_BADGES: Record<OverlayLayerVisibility, string> = {
  always: 'Immer',
  live: 'Live',
  paused: 'Pause',
  manual_pause: 'Man. Pause',
  disconnect: 'Reconnect',
  offline: 'Offline',
  streamer_selected: 'Streamer',
  auto_live_enabled: 'AutoLive',
  shutdown_countdown_active: 'Countdown',
  music_playing: 'Musik',
  music_paused: 'Musik-Pause',
  soundboard_active: 'Audio',
  media_playing: 'Video',
  queue_active: 'Regie',
  recording: 'REC',
  chat_active: 'Chat',
  gift_received: 'Gifts',
  earnings_available: 'Einnahmen',
  in_match: 'Match aktiv',
};

const props = defineProps<{
  draft: StreamerOverlays;
  activeSection: Section;
  selectedLayerId: string | null;
  selectedLayerIds: string[];
  layerStats: OverlayLayerStats | null;
}>();

const emit = defineEmits<{
  (e: 'selectSection', section: Section): void;
  (e: 'selectLayer', id: string, multi: boolean): void;
  (e: 'addKind', kind: OverlayLayerKind): void;
  (e: 'addQuickPreset', preset: 'clock' | 'logo' | 'earnings'): void;
  (e: 'duplicate', id: string): void;
  (e: 'remove', id: string): void;
  (e: 'moveZ', id: string, direction: 'up' | 'down'): void;
}>();

const orderedProLayers = computed(() =>
  [...(props.draft.layers ?? [])].sort((a, b) => b.z_index - a.z_index),
);

function onClickProLayer(layer: OverlayLayer, event: MouseEvent): void {
  emit('selectLayer', layer.id, event.shiftKey);
  emit('selectSection', 'layers');
}
</script>

<template>
  <section class="card studio-layer-overview" aria-label="Ebenen-Übersicht">
    <div class="card-head studio-overview-head">
      <div>
        <h2 class="card-title">Ebenen-Übersicht</h2>
        <p class="card-sub">
          {{ orderedProLayers.length }} Pro-Ebene(n)
          <template v-if="layerStats">
            · {{ layerStats.activeLayers }} aktiv · {{ layerStats.lastRenderMs.toFixed(1) }} ms
          </template>
        </p>
      </div>
      <div class="studio-overview-add">
        <button type="button" class="btn btn-primary btn-sm" @click="$emit('addKind', 'card'); $emit('selectSection', 'layers')">
          + Karte
        </button>
        <button type="button" class="btn btn-secondary btn-sm" @click="$emit('addKind', 'video'); $emit('selectSection', 'layers')">
          + Video / PiP
        </button>
        <button type="button" class="btn btn-secondary btn-sm" @click="$emit('addKind', 'text'); $emit('selectSection', 'layers')">
          + Text
        </button>
        <button type="button" class="btn btn-secondary btn-sm" @click="$emit('addKind', 'progress_bar'); $emit('selectSection', 'layers')">
          + Goal
        </button>
        <button type="button" class="btn btn-secondary btn-sm" @click="$emit('addKind', 'ticker'); $emit('selectSection', 'layers')">
          + Ticker
        </button>
        <button type="button" class="btn btn-secondary btn-sm" @click="$emit('addKind', 'countdown'); $emit('selectSection', 'layers')">
          + Timer
        </button>
        <button type="button" class="btn btn-secondary btn-sm" @click="$emit('addKind', 'shutdown_countdown'); $emit('selectSection', 'layers')">
          + Abschalt-Timer
        </button>
        <button type="button" class="btn btn-secondary btn-sm" @click="$emit('addKind', 'video_frame'); $emit('selectSection', 'layers')">
          + Rahmen
        </button>
        <button type="button" class="btn btn-secondary btn-sm" @click="$emit('addKind', 'media'); $emit('selectSection', 'layers')">
          + Medien
        </button>
        <button type="button" class="btn btn-ghost btn-sm" @click="$emit('addKind', 'status_hud'); $emit('selectSection', 'layers')">
          + Status
        </button>
        <button type="button" class="btn btn-ghost btn-sm" @click="$emit('addKind', 'earnings_hud'); $emit('selectSection', 'layers')">
          + Einnahmen-HUD
        </button>
        <button type="button" class="btn btn-ghost btn-sm" @click="$emit('addKind', 'music_hud'); $emit('selectSection', 'layers')">
          + Musik
        </button>
        <button type="button" class="btn btn-ghost btn-sm" @click="$emit('addKind', 'queue_hud'); $emit('selectSection', 'layers')">
          + Queue
        </button>
        <button type="button" class="btn btn-ghost btn-sm" @click="$emit('addKind', 'match_hud'); $emit('selectSection', 'layers')">
          + Match
        </button>
        <button type="button" class="btn btn-ghost btn-sm" @click="$emit('addKind', 'chat'); $emit('selectSection', 'layers')">
          + Chat
        </button>
        <button type="button" class="btn btn-ghost btn-sm" @click="$emit('addKind', 'chatbot'); $emit('selectSection', 'layers')">
          + Chatbot
        </button>
        <button type="button" class="btn btn-ghost btn-sm" @click="$emit('addKind', 'chatbot_leaderboard'); $emit('selectSection', 'layers')">
          + Rangliste
        </button>
        <button type="button" class="btn btn-ghost btn-sm" @click="$emit('addKind', 'chatbot_longbets'); $emit('selectSection', 'layers')">
          + Langzeitwetten
        </button>
        <button type="button" class="btn btn-ghost btn-sm" @click="$emit('addKind', 'gift_alerts'); $emit('selectSection', 'layers')">
          + Gift-Alerts
        </button>
        <button type="button" class="btn btn-ghost btn-sm" @click="$emit('addKind', 'silvester_countdown'); $emit('selectSection', 'layers')">
          + Silvester-Counter
        </button>
        <button type="button" class="btn btn-ghost btn-sm" @click="$emit('addKind', 'silvester_effects'); $emit('selectSection', 'layers')">
          + Silvester-Effekte
        </button>
        <button type="button" class="btn btn-ghost btn-sm" @click="$emit('addQuickPreset', 'clock'); $emit('selectSection', 'layers')">
          + Uhr
        </button>
        <button type="button" class="btn btn-ghost btn-sm" @click="$emit('addQuickPreset', 'logo'); $emit('selectSection', 'layers')">
          + Logo
        </button>
        <button type="button" class="btn btn-ghost btn-sm" @click="$emit('addQuickPreset', 'earnings'); $emit('selectSection', 'layers')">
          + Einnahmen
        </button>
      </div>
    </div>

    <div class="studio-overview-body">
      <div v-if="orderedProLayers.length > 0" class="studio-overview-list" role="list" aria-label="Pro-Ebenen">
        <div
          v-for="layer in orderedProLayers"
          :key="layer.id"
          role="listitem"
          class="studio-overview-row"
          :class="{
            'is-selected':
              activeSection === 'layers' &&
              (selectedLayerId === layer.id || selectedLayerIds.includes(layer.id)),
            'is-off': !layer.enabled,
          }"
          @click="onClickProLayer(layer, $event)"
        >
          <button
            type="button"
            class="btn btn-ghost btn-sm"
            :title="layer.enabled ? 'Ausblenden' : 'Einblenden'"
            @click.stop="layer.enabled = !layer.enabled"
          >
            {{ layer.enabled ? '👁' : '🚫' }}
          </button>
          <button
            type="button"
            class="btn btn-ghost btn-sm"
            :title="layer.locked ? 'Entsperren' : 'Sperren'"
            @click.stop="layer.locked = !layer.locked"
          >
            {{ layer.locked ? '🔒' : '🔓' }}
          </button>
          <span class="badge tone-info">{{ KIND_BADGES[layer.kind] }}</span>
          <span class="studio-overview-name">{{ layer.name }}</span>
          <span v-if="layer.visible_when !== 'always'" class="muted small">{{ VISIBILITY_BADGES[layer.visible_when] ?? layer.visible_when }}</span>
          <div class="studio-overview-actions">
            <button type="button" class="btn btn-ghost btn-sm" title="Nach vorn" @click.stop="$emit('moveZ', layer.id, 'up')">
              ↑
            </button>
            <button type="button" class="btn btn-ghost btn-sm" title="Nach hinten" @click.stop="$emit('moveZ', layer.id, 'down')">
              ↓
            </button>
            <button type="button" class="btn btn-ghost btn-sm" title="Duplizieren" @click.stop="$emit('duplicate', layer.id)">
              ⧉
            </button>
            <button type="button" class="btn btn-ghost btn-sm" title="Löschen" @click.stop="$emit('remove', layer.id)">
              ✕
            </button>
          </div>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.studio-layer-overview {
  padding: 10px 12px;
}

.studio-overview-head {
  gap: 8px;
  margin-bottom: 8px;
}

.studio-overview-add {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.studio-overview-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.studio-overview-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 240px;
  overflow-y: auto;
}

.studio-overview-row {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 6px;
  border: 1px solid var(--border);
  border-radius: var(--radius-control, 3px);
  background: var(--surface-2, var(--bg));
  cursor: pointer;
}

.studio-overview-row.is-selected {
  border-color: var(--accent);
  background: color-mix(in srgb, var(--accent) 14%, transparent);
}

.studio-overview-row.is-off {
  opacity: 0.55;
}

.studio-overview-name {
  flex: 1;
  min-width: 0;
  font-size: 0.84rem;
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.studio-overview-actions {
  display: flex;
  align-items: center;
  gap: 2px;
}

.studio-core-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  padding-top: 4px;
  border-top: 1px solid var(--border);
}

.studio-core-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 8px;
  font-size: 0.78rem;
  border: 1px solid var(--border);
  border-radius: var(--radius-pill, 3px);
  background: var(--surface-2, var(--bg));
  cursor: pointer;
}

.studio-core-pill.is-active {
  border-color: var(--accent);
}

.studio-core-pill.is-enabled .studio-core-eye,
.studio-core-pill.is-enabled .studio-core-dot {
  color: var(--success, #22c55e);
}

.studio-core-eye {
  background: transparent;
  border: 0;
  padding: 0;
  color: inherit;
  cursor: pointer;
  font: inherit;
}

/* Keep the selectable name visible when the toolbar fills a narrow inspector. */
@media (max-width: 720px) {
  .studio-overview-row {
    flex-wrap: wrap;
  }

  .studio-overview-name {
    order: -1;
    flex: 0 0 100%;
    padding-block: 4px;
  }

  .studio-overview-actions {
    flex-wrap: wrap;
  }
}
</style>
