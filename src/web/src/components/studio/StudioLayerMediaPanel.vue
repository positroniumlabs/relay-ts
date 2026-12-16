<script setup lang="ts">
import { computed, ref } from 'vue';
import { api, errorMessage } from '@/src/api/client';
import type { OverlayLayer, OverlayMediaEntry } from '@/src/api/types';
import { useStore } from '@/src/composables/useStore';
import { useToast } from '@/src/composables/useToast';

const props = defineProps<{
  layer: OverlayLayer;
}>();

const { store, applyOverlayMedia, refreshOverlayMedia } = useStore();
const { pushToast } = useToast();

const mediaUploadInput = ref<HTMLInputElement | null>(null);
const uploadingMedia = ref(false);
const busyMediaId = ref<string | null>(null);

const mediaEntries = computed(() => store.overlayMedia?.entries ?? []);

const selectedAsset = computed<OverlayMediaEntry | null>(() => {
  const id = props.layer.media_id ?? '';
  if (!id || id === 'logo.png') return null;
  return mediaEntries.value.find((e) => e.id === id) ?? null;
});

async function onMediaFileSelected(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  uploadingMedia.value = true;
  try {
    const res = await api.overlayMedia.upload(file);
    applyOverlayMedia(res.state);
    props.layer.media_id = res.entry.id;
    pushToast(`„${res.entry.name}“ hochgeladen und zugewiesen.`, 'success');
  } catch (error) {
    pushToast(errorMessage(error), 'error');
  } finally {
    uploadingMedia.value = false;
  }
}

async function renameAsset(entry: OverlayMediaEntry, name: string): Promise<void> {
  const trimmed = name.trim();
  if (!trimmed || trimmed === entry.name) return;
  busyMediaId.value = entry.id;
  try {
    const res = await api.overlayMedia.update(entry.id, { name: trimmed });
    applyOverlayMedia(res.state);
  } catch (error) {
    pushToast(errorMessage(error), 'error');
    await refreshOverlayMedia();
  } finally {
    busyMediaId.value = null;
  }
}

async function deleteMediaAsset(entry: OverlayMediaEntry): Promise<void> {
  busyMediaId.value = entry.id;
  try {
    const res = await api.overlayMedia.remove(entry.id, true);
    applyOverlayMedia(res.state);
    if (props.layer.media_id === entry.id) {
      props.layer.media_id = '';
    }
    pushToast(`Asset „${entry.name}“ gelöscht.`, 'success');
  } catch (error) {
    pushToast(errorMessage(error), 'error');
  } finally {
    busyMediaId.value = null;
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

    <div class="studio-grid">
      <div class="field">
        <label for="layer-media-source">Bild- / GIF-Asset</label>
        <select id="layer-media-source" v-model="layer.media_id">
          <option value="">Kein Asset ausgewählt</option>
          <option value="logo.png">System-Logo (logo.png)</option>
          <option v-for="entry in mediaEntries" :key="entry.id" :value="entry.id">
            {{ entry.name }} ({{ entry.animated ? 'GIF' : 'Bild' }}, {{ entry.width }}×{{ entry.height }})
          </option>
        </select>
      </div>
      <div class="field">
        <label for="layer-media-fit">Einpassung</label>
        <select id="layer-media-fit" v-model="layer.media_fit">
          <option value="contain">Contain (vollständig)</option>
          <option value="cover">Cover (ausfüllend)</option>
          <option value="fill">Strecken (fill)</option>
        </select>
      </div>
    </div>

    <div class="layers-media-bar">
      <button
        type="button"
        class="btn btn-primary btn-sm"
        :disabled="uploadingMedia"
        @click="mediaUploadInput?.click()"
      >
        {{ uploadingMedia ? 'Lädt hoch…' : '+ Neues Bild / GIF hochladen' }}
      </button>
      <router-link to="/media?view=alerts" class="btn btn-ghost btn-sm">
        Zu Media-Alerts →
      </router-link>
    </div>

    <p v-if="mediaEntries.length === 0" class="field-hint">
      Noch keine Medien-Assets hochgeladen. Position, Größe, Z-Index und Sichtbarkeit dieser Ebene werden direkt über den Studio-Canvas gesteuert.
    </p>

    <div v-if="mediaEntries.length > 0" class="layers-media-grid" role="list" aria-label="Verfügbare Medien-Assets">
      <div
        v-for="entry in mediaEntries"
        :key="entry.id"
        role="listitem"
        class="layers-media-card"
        :class="{ 'is-selected': layer.media_id === entry.id }"
        @click="layer.media_id = entry.id"
      >
        <img
          :src="api.overlayMedia.fileUrl(entry.id)"
          :alt="entry.name"
          class="layers-media-thumb"
        />
        <div class="layers-media-meta">
          <strong>{{ entry.name }}</strong>
          <span class="mono muted">
            {{ entry.animated ? 'GIF' : 'IMG' }} · {{ entry.width }}×{{ entry.height }}
          </span>
        </div>
      </div>
    </div>

    <div v-if="selectedAsset" class="studio-grid" style="margin-top: 4px">
      <div class="field">
        <label for="om-name">Asset-Name</label>
        <input
          id="om-name"
          :value="selectedAsset.name"
          type="text"
          maxlength="80"
          @change="renameAsset(selectedAsset, ($event.target as HTMLInputElement).value)"
        />
      </div>
      <div class="field" style="align-self: end">
        <button
          type="button"
          class="btn btn-danger btn-sm"
          :disabled="busyMediaId === selectedAsset.id"
          @click="deleteMediaAsset(selectedAsset)"
        >
          Asset löschen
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
