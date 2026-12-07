<script setup lang="ts">
import { computed, ref } from 'vue';
import { api, errorMessage } from '@/src/api/client';
import type { OverlayLayer, OverlayMediaEntry, OverlayMediaPatch } from '@/src/api/types';
import { useStore } from '@/src/composables/useStore';
import { useToast } from '@/src/composables/useToast';

const props = defineProps<{
  layerId: string;
  layerName: string;
  layers: OverlayLayer[];
  selectedMediaId?: string | null;
}>();

const emit = defineEmits<{
  (e: 'update:selectedMediaId', id: string | null): void;
}>();

const { store, applyOverlayMedia, refreshOverlayMedia } = useStore();
const { pushToast } = useToast();

const mediaUploadInput = ref<HTMLInputElement | null>(null);
const uploadingMedia = ref(false);
const uploadMediaMode = ref<'pinned' | 'alert'>('pinned');
const busyMediaId = ref<string | null>(null);

const mediaEntries = computed(() => store.overlayMedia?.entries ?? []);
const soundboardPads = computed(() => store.soundboard?.sounds ?? []);
const activeTriggerId = computed(() => store.overlayMedia?.active_trigger?.id ?? null);
const unifiedMediaLayers = computed(() =>
  [...props.layers]
    .filter((l) => l.kind === 'media' && !l.media_id)
    .sort((a, b) => a.z_index - b.z_index),
);
const defaultUnifiedMediaId = computed(() => unifiedMediaLayers.value[0]?.id ?? null);

function mediaBelongsToLayer(entry: OverlayMediaEntry, targetLayerId: string): boolean {
  const list = unifiedMediaLayers.value;
  if (entry.layer_id && list.some((l) => l.id === entry.layer_id)) {
    return entry.layer_id === targetLayerId;
  }
  return targetLayerId === defaultUnifiedMediaId.value;
}

function ownerLayerLabel(entry: OverlayMediaEntry): string {
  const list = unifiedMediaLayers.value;
  const matched =
    (entry.layer_id ? list.find((l) => l.id === entry.layer_id) : undefined) ?? list[0];
  return matched?.name ?? 'Medien';
}

const entriesInSelectedLayer = computed(() =>
  mediaEntries.value.filter((entry) => mediaBelongsToLayer(entry, props.layerId)),
);

const entriesOutsideSelectedLayer = computed(() =>
  mediaEntries.value.filter((entry) => !mediaBelongsToLayer(entry, props.layerId)),
);

const selectedMediaEntry = computed<OverlayMediaEntry | null>(() => {
  const explicit = mediaEntries.value.find((e) => e.id === props.selectedMediaId);
  if (explicit) return explicit;
  return entriesInSelectedLayer.value[0] ?? null;
});

async function onMediaFileSelected(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  uploadingMedia.value = true;
  try {
    const res = await api.overlayMedia.upload(file, {
      mode: uploadMediaMode.value,
      layer_id: props.layerId,
    });
    if (uploadMediaMode.value === 'pinned' && !res.entry.visible) {
      const shown = await api.overlayMedia.show(res.entry.id);
      applyOverlayMedia(shown.state);
    } else {
      applyOverlayMedia(res.state);
    }
    emit('update:selectedMediaId', res.entry.id);
    pushToast(`„${res.entry.name}“ hochgeladen.`, 'success');
  } catch (error) {
    pushToast(errorMessage(error), 'error');
  } finally {
    uploadingMedia.value = false;
  }
}

async function patchMediaEntry(id: string, patch: OverlayMediaPatch): Promise<void> {
  busyMediaId.value = id;
  try {
    const res = await api.overlayMedia.update(id, patch);
    applyOverlayMedia(res.state);
  } catch (error) {
    pushToast(errorMessage(error), 'error');
    await refreshOverlayMedia();
  } finally {
    busyMediaId.value = null;
  }
}

async function triggerMediaEntry(entry: OverlayMediaEntry): Promise<void> {
  busyMediaId.value = entry.id;
  try {
    const res =
      entry.mode === 'pinned'
        ? entry.visible
          ? await api.overlayMedia.hide(entry.id)
          : await api.overlayMedia.show(entry.id)
        : await api.overlayMedia.trigger(entry.id);
    applyOverlayMedia(res.state);
  } catch (error) {
    pushToast(errorMessage(error), 'error');
  } finally {
    busyMediaId.value = null;
  }
}

async function deleteMediaAsset(entry: OverlayMediaEntry): Promise<void> {
  busyMediaId.value = entry.id;
  try {
    const res = await api.overlayMedia.remove(entry.id);
    applyOverlayMedia(res.state);
    if (props.selectedMediaId === entry.id) emit('update:selectedMediaId', null);
    pushToast(`„${entry.name}“ gelöscht.`, 'success');
  } catch (error) {
    pushToast(errorMessage(error), 'error');
  } finally {
    busyMediaId.value = null;
  }
}

async function stopAllMedia(): Promise<void> {
  try {
    const res = await api.overlayMedia.stop();
    applyOverlayMedia(res.state);
    pushToast('Alle Overlay-Medien ausgeblendet.', 'success');
  } catch (error) {
    pushToast(errorMessage(error), 'error');
  }
}
</script>

<template>
  <div class="layers-media-panel">
    <input
      ref="mediaUploadInput"
      class="sr-only"
      type="file"
      accept=".png,.jpg,.jpeg,.webp,.gif,.svg,image/*"
      @change="onMediaFileSelected"
    />

    <div class="layers-media-bar">
      <select v-model="uploadMediaMode" aria-label="Standard-Modus beim Upload" style="max-width: 200px">
        <option value="pinned">Als Pinned (dauerhaft)</option>
        <option value="alert">Als Alert (One-Shot)</option>
      </select>
      <button
        type="button"
        class="btn btn-primary btn-sm"
        :disabled="uploadingMedia"
        @click="mediaUploadInput?.click()"
      >
        {{ uploadingMedia ? 'Lädt hoch…' : '+ GIF / Bild hochladen' }}
      </button>
      <button
        v-if="mediaEntries.length > 0"
        type="button"
        class="btn btn-ghost btn-sm"
        @click="stopAllMedia"
      >
        Alle ausblenden
      </button>
    </div>

    <p v-if="entriesInSelectedLayer.length === 0" class="field-hint">
      Noch keine Medien in „{{ layerName }}“. Lade oben ein GIF/Bild hoch oder ordne unten bestehende Medien zu.
    </p>

    <div v-if="entriesInSelectedLayer.length > 0" class="layers-media-grid" role="list" aria-label="Medien in dieser Ebene">
      <div
        v-for="entry in entriesInSelectedLayer"
        :key="entry.id"
        role="listitem"
        class="layers-media-card"
        :class="{
          'is-selected': selectedMediaEntry?.id === entry.id,
          'is-live': entry.visible || activeTriggerId === entry.id,
        }"
        @click="emit('update:selectedMediaId', entry.id)"
      >
        <img
          :src="api.overlayMedia.fileUrl(entry.id)"
          :alt="entry.name"
          class="layers-media-thumb"
        />
        <div class="layers-media-meta">
          <strong>{{ entry.name }}</strong>
          <span class="mono muted">
            {{ entry.animated ? 'GIF' : 'IMG' }} · {{ entry.mode === 'pinned' ? 'PINNED' : `${Math.round(entry.duration_ms / 1000)}s` }}
          </span>
        </div>
        <button
          type="button"
          class="btn btn-xs"
          :class="entry.visible || activeTriggerId === entry.id ? 'btn-primary' : 'btn-secondary'"
          :disabled="busyMediaId === entry.id"
          @click.stop="triggerMediaEntry(entry)"
        >
          {{ entry.mode === 'pinned' ? (entry.visible ? 'Aus' : 'Ein') : '▶' }}
        </button>
      </div>
    </div>

    <div v-if="entriesOutsideSelectedLayer.length > 0" class="layers-media-other">
      <p class="field-hint">Weitere hochgeladene Medien (andere Ebenen):</p>
      <div class="layers-media-grid" role="list" aria-label="Weitere hochgeladene Medien">
        <div
          v-for="entry in entriesOutsideSelectedLayer"
          :key="entry.id"
          role="listitem"
          class="layers-media-card"
          :class="{ 'is-selected': selectedMediaEntry?.id === entry.id }"
          @click="emit('update:selectedMediaId', entry.id)"
        >
          <img
            :src="api.overlayMedia.fileUrl(entry.id)"
            :alt="entry.name"
            class="layers-media-thumb"
          />
          <div class="layers-media-meta">
            <strong>{{ entry.name }}</strong>
            <span class="mono muted">{{ ownerLayerLabel(entry) }}</span>
          </div>
          <button
            type="button"
            class="btn btn-secondary btn-xs"
            :disabled="busyMediaId === entry.id"
            title="Diesem Medien-Layer zuordnen"
            @click.stop="patchMediaEntry(entry.id, { layer_id: layerId })"
          >
            → Hierher
          </button>
        </div>
      </div>
    </div>

    <div v-if="selectedMediaEntry" class="studio-grid">
      <div class="field">
        <label for="om-name">Name</label>
        <input
          id="om-name"
          :value="selectedMediaEntry.name"
          type="text"
          @change="patchMediaEntry(selectedMediaEntry.id, { name: ($event.target as HTMLInputElement).value })"
        />
      </div>
      <div v-if="unifiedMediaLayers.length > 1" class="field">
        <label for="om-layer">Medien-Ebene</label>
        <select
          id="om-layer"
          :value="selectedMediaEntry.layer_id && unifiedMediaLayers.some((l) => l.id === selectedMediaEntry?.layer_id) ? selectedMediaEntry.layer_id : (defaultUnifiedMediaId ?? '')"
          @change="patchMediaEntry(selectedMediaEntry.id, { layer_id: ($event.target as HTMLSelectElement).value || null })"
        >
          <option v-for="ml in unifiedMediaLayers" :key="ml.id" :value="ml.id">
            {{ ml.name }}
          </option>
        </select>
      </div>
      <div class="field">
        <label for="om-mode">Modus</label>
        <select
          id="om-mode"
          :value="selectedMediaEntry.mode"
          @change="patchMediaEntry(selectedMediaEntry.id, { mode: ($event.target as HTMLSelectElement).value as 'pinned' | 'alert' })"
        >
          <option value="pinned">Pinned (dauerhaft im Medien-Layer)</option>
          <option value="alert">Alert (zeitlich begrenzt)</option>
        </select>
      </div>
      <div class="field">
        <label for="om-width">Breite (px)</label>
        <input
          id="om-width"
          :value="selectedMediaEntry.render_width"
          type="range"
          min="48"
          max="1280"
          step="8"
          @change="patchMediaEntry(selectedMediaEntry.id, { render_width: Number(($event.target as HTMLInputElement).value) })"
        />
        <p class="field-hint mono">{{ selectedMediaEntry.render_width }} px</p>
      </div>
      <div class="field">
        <label for="om-opacity">Deckkraft (%)</label>
        <input
          id="om-opacity"
          :value="selectedMediaEntry.opacity"
          type="range"
          min="0"
          max="1"
          step="0.05"
          @change="patchMediaEntry(selectedMediaEntry.id, { opacity: Number(($event.target as HTMLInputElement).value) })"
        />
        <p class="field-hint mono">{{ Math.round(selectedMediaEntry.opacity * 100) }} %</p>
      </div>
      <div class="field">
        <label for="om-x">Position X (%)</label>
        <input
          id="om-x"
          :value="selectedMediaEntry.position_x"
          type="range"
          min="0"
          max="100"
          step="1"
          @change="patchMediaEntry(selectedMediaEntry.id, { position_x: Number(($event.target as HTMLInputElement).value) })"
        />
        <p class="field-hint mono">{{ selectedMediaEntry.position_x }} %</p>
      </div>
      <div class="field">
        <label for="om-y">Position Y (%)</label>
        <input
          id="om-y"
          :value="selectedMediaEntry.position_y"
          type="range"
          min="0"
          max="100"
          step="1"
          @change="patchMediaEntry(selectedMediaEntry.id, { position_y: Number(($event.target as HTMLInputElement).value) })"
        />
        <p class="field-hint mono">{{ selectedMediaEntry.position_y }} %</p>
      </div>
      <div v-if="selectedMediaEntry.mode === 'alert'" class="field">
        <label for="om-dur">Dauer (ms)</label>
        <input
          id="om-dur"
          :value="selectedMediaEntry.duration_ms"
          type="number"
          min="250"
          max="120000"
          step="250"
          @change="patchMediaEntry(selectedMediaEntry.id, { duration_ms: Number(($event.target as HTMLInputElement).value) })"
        />
      </div>
      <div class="field">
        <label for="om-pad">Soundboard-Pad Kopplung</label>
        <select
          id="om-pad"
          :value="selectedMediaEntry.soundboard_pad_id ?? ''"
          @change="patchMediaEntry(selectedMediaEntry.id, { soundboard_pad_id: ($event.target as HTMLSelectElement).value || null })"
        >
          <option value="">Keine Verknüpfung</option>
          <option v-for="pad in soundboardPads" :key="pad.id" :value="pad.id">
            {{ pad.name }} ({{ pad.kind.toUpperCase() }})
          </option>
        </select>
      </div>
      <div class="field" style="align-self: end">
        <button
          type="button"
          class="btn btn-danger btn-sm"
          :disabled="busyMediaId === selectedMediaEntry.id"
          @click="deleteMediaAsset(selectedMediaEntry)"
        >
          Medium löschen
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.layers-media-panel {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.layers-media-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.layers-media-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(175px, 1fr));
  gap: 6px;
  max-height: 220px;
  overflow-y: auto;
}

.layers-media-card {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px;
  border: 1px solid var(--border);
  border-radius: var(--radius-control, 3px);
  background: var(--surface-2, var(--bg));
  cursor: pointer;
}

.layers-media-card.is-selected {
  border-color: var(--accent);
  background: color-mix(in srgb, var(--accent) 14%, transparent);
}

.layers-media-card.is-live {
  border-color: var(--success, #22c55e);
}

.layers-media-thumb {
  width: 36px;
  height: 36px;
  object-fit: contain;
  background: #000;
  border-radius: 2px;
  flex-shrink: 0;
}

.layers-media-meta {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  font-size: 0.78rem;
}

.layers-media-meta strong {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
</style>
