<script setup lang="ts">
import { computed } from 'vue';
import type {
  EarningsSettings,
  OverlayLayer,
  OverlayLayerKind,
  OverlayLayerStats,
  OverlayLayerVisibility,
  OverlayMediaEntry,
  StreamerOverlays,
  VideoLayout,
} from '@/src/api/types';
import type { Section } from '@/src/overlay-studio';

interface CoreModuleRow {
  section: Section;
  label: string;
  tag: string;
  enabled: boolean;
  canToggle: boolean;
  promotable?: 'clock' | 'text' | 'earnings';
}

const KIND_BADGES: Record<OverlayLayerKind, string> = {
  card: 'Karte',
  text: 'Text',
  ticker: 'Ticker',
  progress_bar: 'Goal',
  countdown: 'Timer',
  video_frame: 'Rahmen',
  media: 'Medien',
};

const VISIBILITY_BADGES: Record<OverlayLayerVisibility, string> = {
  always: 'Immer',
  live: 'Live',
  paused: 'Pause',
  manual_pause: 'Man. Pause',
  disconnect: 'Reconnect',
  offline: 'Offline',
  streamer_selected: 'Streamer',
  music_playing: 'Musik',
  music_paused: 'Musik-Pause',
  soundboard_active: 'Audio',
  media_playing: 'Video',
  queue_active: 'Regie',
  recording: 'REC',
  chat_active: 'Chat',
  gift_received: 'Gifts',
  earnings_available: 'TokTracker',
};

const props = defineProps<{
  draft: StreamerOverlays;
  earnings: EarningsSettings | null;
  videoLayout: VideoLayout | null;
  mediaEntries: OverlayMediaEntry[];
  activeSection: Section;
  selectedLayerId: string | null;
  selectedLayerIds: string[];
  layerStats: OverlayLayerStats | null;
}>();

const emit = defineEmits<{
  (e: 'selectSection', section: Section): void;
  (e: 'selectLayer', id: string, multi: boolean): void;
  (e: 'addKind', kind: OverlayLayerKind): void;
  (e: 'duplicate', id: string): void;
  (e: 'remove', id: string): void;
  (e: 'moveZ', id: string, direction: 'up' | 'down'): void;
  (e: 'toggleCoreModule', section: Section): void;
  (e: 'promoteCoreModule', target: 'clock' | 'text' | 'earnings'): void;
}>();

const orderedProLayers = computed(() =>
  [...(props.draft.layers ?? [])].sort((a, b) => b.z_index - a.z_index),
);

const coreModules = computed<CoreModuleRow[]>(() => {
  const c = props.draft.chat;
  return [
    {
      section: 'video',
      label: 'Video-Layout',
      tag: props.videoLayout?.enabled ? `${props.videoLayout.scale}%` : 'Vollbild',
      enabled: Boolean(props.videoLayout?.enabled),
      canToggle: Boolean(props.videoLayout),
    },
    {
      section: 'chat',
      label: 'Chat-Panel',
      tag: c.layout_mode ?? 'standard',
      enabled: Boolean(c.enabled && c.chat_monitor_enabled !== false),
      canToggle: true,
    },
    {
      section: 'status',
      label: 'Statusleiste',
      tag: 'HUD',
      enabled: Boolean(c.enabled && c.top_banner_enabled !== false),
      canToggle: true,
    },
    {
      section: 'queue',
      label: 'Regie-Queue',
      tag: 'HUD',
      enabled: Boolean(c.enabled && c.queue_enabled),
      canToggle: true,
    },
    {
      section: 'logo',
      label: 'Logo',
      tag: `${props.draft.logo.width}px`,
      enabled: Boolean(props.draft.logo.enabled),
      canToggle: true,
    },
    {
      section: 'clock',
      label: 'Uhrzeit (Klassik)',
      tag: 'Legacy',
      enabled: Boolean(props.draft.clock.enabled),
      canToggle: true,
      promotable: 'clock',
    },
    {
      section: 'text',
      label: 'Text (Klassik)',
      tag: 'Legacy',
      enabled: Boolean(props.draft.text.enabled),
      canToggle: true,
      promotable: 'text',
    },
    {
      section: 'earnings',
      label: 'Einnahmen-Text',
      tag: 'Legacy',
      enabled: Boolean(props.earnings?.overlay_enabled),
      canToggle: Boolean(props.earnings),
      promotable: 'earnings',
    },
    {
      section: 'crt',
      label: 'CRT Nachtsicht',
      tag: props.draft.crt?.preset ?? 'nvg_green',
      enabled: Boolean(props.draft.crt?.enabled),
      canToggle: Boolean(props.draft.crt),
    },
    {
      section: 'gift_alerts',
      label: 'Gift Alerts',
      tag: `ab ${props.draft.gift_alerts?.min_coins ?? 1} Coins`,
      enabled: Boolean(props.draft.gift_alerts?.enabled),
      canToggle: Boolean(props.draft.gift_alerts),
    },
    {
      section: 'version',
      label: 'Version-Badge',
      tag: 'HUD',
      enabled: Boolean(props.draft.version?.enabled),
      canToggle: Boolean(props.draft.version),
    },
  ];
});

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
        <button type="button" class="btn btn-secondary btn-sm" @click="$emit('addKind', 'video_frame'); $emit('selectSection', 'layers')">
          + Rahmen
        </button>
        <button type="button" class="btn btn-secondary btn-sm" @click="$emit('addKind', 'media'); $emit('selectSection', 'layers')">
          + Medien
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

      <div class="studio-core-chips" role="list" aria-label="Basis-Module">
        <div
          v-for="mod in coreModules"
          :key="mod.section"
          role="listitem"
          class="studio-core-pill"
          :class="{ 'is-active': activeSection === mod.section, 'is-enabled': mod.enabled }"
          @click="$emit('selectSection', mod.section)"
        >
          <button
            v-if="mod.canToggle"
            type="button"
            class="studio-core-eye"
            :title="mod.enabled ? `${mod.label} ausblenden` : `${mod.label} einblenden`"
            @click.stop="$emit('toggleCoreModule', mod.section)"
          >
            {{ mod.enabled ? '●' : '○' }}
          </button>
          <span v-else class="studio-core-dot" aria-hidden="true">{{ mod.enabled ? '●' : '○' }}</span>
          <span class="studio-core-label">{{ mod.label }}</span>
          <button
            v-if="mod.promotable"
            type="button"
            class="studio-core-promote"
            title="Als frei platzierbare Pro-Ebene übernehmen"
            @click.stop="$emit('promoteCoreModule', mod.promotable)"
          >
            → Pro
          </button>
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
  max-height: 185px;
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

.studio-core-eye,
.studio-core-promote {
  background: transparent;
  border: 0;
  padding: 0;
  color: inherit;
  cursor: pointer;
  font: inherit;
}

.studio-core-promote {
  font-size: 0.72rem;
  color: var(--accent);
  font-weight: 600;
  padding-left: 3px;
  border-left: 1px solid var(--border);
}
</style>
