<script setup lang="ts">
import { computed, ref } from 'vue';
import { api, errorMessage } from '@/src/api/client';
import { useStore } from '@/src/composables/useStore';
import { useToast } from '@/src/composables/useToast';
import type { OverlayMediaEntry, OverlayMediaPatch } from '@/src/api/types';

const props = defineProps<{
  panelId: string;
  tabId: string;
  selectedId?: string | null;
}>();

const emit = defineEmits<{
  'update:selectedId': [id: string | null];
}>();

const { store, applyOverlayMedia, refreshOverlayMedia } = useStore();
const { pushToast } = useToast();

const uploading = ref(false);
const busyId = ref<string | null>(null);
const localSelectedId = ref<string | null>(null);
const uploadMode = ref<'alert' | 'pinned'>('alert');
const fileInput = ref<HTMLInputElement | null>(null);

const effectiveSelectedId = computed(() =>
  props.selectedId !== undefined ? props.selectedId : localSelectedId.value,
);

function selectItem(id: string | null): void {
  localSelectedId.value = id;
  emit('update:selectedId', id);
}

const entries = computed(() => store.overlayMedia?.entries ?? []);
const soundboardPads = computed(() => store.soundboard?.sounds ?? []);
const activeTriggerId = computed(() => store.overlayMedia?.active_trigger?.id ?? null);
const selectedEntry = computed<OverlayMediaEntry | null>(
  () => entries.value.find((e) => e.id === effectiveSelectedId.value) ?? entries.value[0] ?? null,
);

async function onFileSelected(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  uploading.value = true;
  try {
    const res = await api.overlayMedia.upload(file, { mode: uploadMode.value });
    applyOverlayMedia(res.state);
    selectItem(res.entry.id);
    pushToast(`„${res.entry.name}“ hochgeladen.`, 'success');
  } catch (error) {
    pushToast(errorMessage(error), 'error');
  } finally {
    uploading.value = false;
  }
}

async function patchEntry(id: string, patch: OverlayMediaPatch): Promise<void> {
  busyId.value = id;
  try {
    const res = await api.overlayMedia.update(id, patch);
    applyOverlayMedia(res.state);
  } catch (error) {
    pushToast(errorMessage(error), 'error');
    await refreshOverlayMedia();
  } finally {
    busyId.value = null;
  }
}

async function triggerItem(entry: OverlayMediaEntry): Promise<void> {
  busyId.value = entry.id;
  try {
    if (entry.mode === 'pinned') {
      const res = entry.visible
        ? await api.overlayMedia.hide(entry.id)
        : await api.overlayMedia.show(entry.id);
      applyOverlayMedia(res.state);
    } else {
      const res = await api.overlayMedia.trigger(entry.id);
      applyOverlayMedia(res.state);
    }
  } catch (error) {
    pushToast(errorMessage(error), 'error');
  } finally {
    busyId.value = null;
  }
}

async function removeEntry(entry: OverlayMediaEntry): Promise<void> {
  busyId.value = entry.id;
  try {
    const res = await api.overlayMedia.remove(entry.id);
    applyOverlayMedia(res.state);
    if (effectiveSelectedId.value === entry.id) selectItem(null);
    pushToast(`„${entry.name}“ gelöscht.`, 'success');
  } catch (error) {
    pushToast(errorMessage(error), 'error');
  } finally {
    busyId.value = null;
  }
}

async function stopAll(): Promise<void> {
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
  <div
    :id="panelId"
    role="tabpanel"
    :aria-labelledby="tabId"
    tabindex="0"
    class="studio-body"
  >
    <div class="media-upload-bar">
      <select v-model="uploadMode" aria-label="Standard-Modus beim Upload">
        <option value="alert">Als Alert (One-Shot)</option>
        <option value="pinned">Als Pinned-Layer (Dauerhaft)</option>
      </select>
      <input
        ref="fileInput"
        type="file"
        accept=".png,.jpg,.jpeg,.webp,.gif,.svg,image/*"
        class="sr-only"
        @change="onFileSelected"
      />
      <button
        type="button"
        class="btn btn-primary btn-sm"
        :disabled="uploading"
        @click="fileInput?.click()"
      >
        {{ uploading ? 'Lädt hoch…' : '+ GIF / Bild hochladen' }}
      </button>
      <button
        v-if="entries.length > 0"
        type="button"
        class="btn btn-ghost btn-sm"
        @click="stopAll"
      >
        Alle ausblenden
      </button>
    </div>

    <div v-if="entries.length === 0" class="muted empty-hint">
      Noch keine GIFs oder Bilder hochgeladen. Änderungen werden live ohne Sink-Neustart eingeblendet.
    </div>

    <div v-else class="media-grid">
      <div class="media-list" role="list">
        <div
          v-for="entry in entries"
          :key="entry.id"
          class="media-item"
          :class="{
            selected: selectedEntry?.id === entry.id,
            live: entry.visible || activeTriggerId === entry.id,
          }"
          role="listitem"
          @click="selectItem(entry.id)"
        >
          <img
            :src="api.overlayMedia.fileUrl(entry.id)"
            :alt="entry.name"
            class="media-thumb"
          />
          <div class="media-meta">
            <strong>{{ entry.name }}</strong>
            <span class="mono muted">
              {{ entry.animated ? 'ANIM' : 'IMG' }} · {{ entry.mode === 'pinned' ? 'PINNED' : `${Math.round(entry.duration_ms / 1000)}s` }}
            </span>
          </div>
          <button
            type="button"
            class="btn btn-xs"
            :class="entry.visible || activeTriggerId === entry.id ? 'btn-primary' : 'btn-secondary'"
            :disabled="busyId === entry.id"
            @click.stop="triggerItem(entry)"
          >
            {{ entry.mode === 'pinned' ? (entry.visible ? 'Aus' : 'Ein') : '▶' }}
          </button>
        </div>
      </div>

      <div v-if="selectedEntry" class="studio-grid media-editor">
        <div class="field">
          <label for="om-name">Name</label>
          <input
            id="om-name"
            :value="selectedEntry.name"
            type="text"
            @change="patchEntry(selectedEntry.id, { name: ($event.target as HTMLInputElement).value })"
          />
        </div>
        <div class="field">
          <label for="om-mode">Modus</label>
          <select
            id="om-mode"
            :value="selectedEntry.mode"
            @change="patchEntry(selectedEntry.id, { mode: ($event.target as HTMLSelectElement).value as 'pinned' | 'alert' })"
          >
            <option value="alert">Alert (zeitlich begrenzt)</option>
            <option value="pinned">Pinned-Layer (dauerhaft)</option>
          </select>
        </div>
        <div class="field">
          <label for="om-width">Breite (px)</label>
          <input
            id="om-width"
            :value="selectedEntry.render_width"
            type="range"
            min="48"
            max="1280"
            step="8"
            @change="patchEntry(selectedEntry.id, { render_width: Number(($event.target as HTMLInputElement).value) })"
          />
          <p class="field-hint mono">{{ selectedEntry.render_width }} px</p>
        </div>
        <div class="field">
          <label for="om-opacity">Deckkraft (%)</label>
          <input
            id="om-opacity"
            :value="selectedEntry.opacity"
            type="range"
            min="0"
            max="1"
            step="0.05"
            @change="patchEntry(selectedEntry.id, { opacity: Number(($event.target as HTMLInputElement).value) })"
          />
          <p class="field-hint mono">{{ Math.round(selectedEntry.opacity * 100) }} %</p>
        </div>
        <div class="field">
          <label for="om-x">Position X (%)</label>
          <input
            id="om-x"
            :value="selectedEntry.position_x"
            type="range"
            min="0"
            max="100"
            step="1"
            @change="patchEntry(selectedEntry.id, { position_x: Number(($event.target as HTMLInputElement).value) })"
          />
          <p class="field-hint mono">{{ selectedEntry.position_x }} %</p>
        </div>
        <div class="field">
          <label for="om-y">Position Y (%)</label>
          <input
            id="om-y"
            :value="selectedEntry.position_y"
            type="range"
            min="0"
            max="100"
            step="1"
            @change="patchEntry(selectedEntry.id, { position_y: Number(($event.target as HTMLInputElement).value) })"
          />
          <p class="field-hint mono">{{ selectedEntry.position_y }} %</p>
        </div>
        <div v-if="selectedEntry.mode === 'alert'" class="field">
          <label for="om-dur">Dauer (ms)</label>
          <input
            id="om-dur"
            :value="selectedEntry.duration_ms"
            type="number"
            min="250"
            max="120000"
            step="250"
            @change="patchEntry(selectedEntry.id, { duration_ms: Number(($event.target as HTMLInputElement).value) })"
          />
        </div>
        <div class="field">
          <label for="om-pad">Soundboard-Pad Kopplung</label>
          <select
            id="om-pad"
            :value="selectedEntry.soundboard_pad_id ?? ''"
            @change="patchEntry(selectedEntry.id, { soundboard_pad_id: ($event.target as HTMLSelectElement).value || null })"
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
            :disabled="busyId === selectedEntry.id"
            @click="removeEntry(selectedEntry)"
          >
            Medium löschen
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.media-upload-bar {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
  margin-bottom: 12px;
}
.empty-hint {
  font-size: 12px;
  padding: 12px 0;
}
.media-grid {
  display: grid;
  grid-template-columns: minmax(210px, 1fr) 2fr;
  gap: 12px;
}
.media-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: 360px;
  overflow-y: auto;
}
.media-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  border: 1px solid var(--border);
  border-radius: var(--radius-control);
  background: var(--surface-2);
  cursor: pointer;
}
.media-item.selected {
  border-color: var(--accent);
}
.media-item.live {
  background: var(--accent-soft);
}
.media-thumb {
  width: 36px;
  height: 36px;
  object-fit: contain;
  background: #000;
  border-radius: 2px;
  flex-shrink: 0;
}
.media-meta {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  font-size: 11px;
}
.media-meta strong {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
@media (max-width: 720px) {
  .media-grid {
    grid-template-columns: 1fr;
  }
}
</style>
