<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { api, errorMessage } from '@/src/api/client';
import type { MediaAlertEntry, MediaAlertPatch, OverlayMediaEntry } from '@/src/api/types';
import { confirmAction } from '@/src/composables/useConfirm';
import { useStore } from '@/src/composables/useStore';
import { useToast } from '@/src/composables/useToast';

const {
  store,
  applyOverlayMedia,
  applyOverlayAlerts,
  refreshOverlayMedia,
  refreshOverlayAlerts,
} = useStore();
const { pushToast } = useToast();

const uploadInput = ref<HTMLInputElement | null>(null);
const uploading = ref(false);
const busyId = ref<string | null>(null);
const selectedAlertId = ref<string | null>(null);

const assets = computed<OverlayMediaEntry[]>(() => store.overlayMedia?.entries ?? []);
const alerts = computed<MediaAlertEntry[]>(() => store.overlayAlerts?.alerts ?? []);
const activeTrigger = computed(() => store.overlayAlerts?.active_trigger ?? null);
const queuedCount = computed(() => store.overlayAlerts?.queued_count ?? 0);
const soundboardPads = computed(() => store.soundboard?.sounds ?? []);

const selectedAlert = computed<MediaAlertEntry | null>(() => {
  if (selectedAlertId.value) {
    const found = alerts.value.find((a) => a.id === selectedAlertId.value);
    if (found) return found;
  }
  return alerts.value[0] ?? null;
});

onMounted(async () => {
  await Promise.allSettled([refreshOverlayMedia(), refreshOverlayAlerts()]);
});

async function onFileSelected(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  uploading.value = true;
  try {
    const uploadRes = await api.overlayMedia.upload(file);
    applyOverlayMedia(uploadRes.state);
    const alertRes = await api.overlayAlerts.create({
      name: uploadRes.entry.name,
      asset_id: uploadRes.entry.id,
      duration_ms: Math.max(2500, uploadRes.entry.duration_ms || 3500),
    });
    applyOverlayAlerts(alertRes.state);
    selectedAlertId.value = alertRes.alert.id;
    pushToast(`Media-Alert „${alertRes.alert.name}“ erstellt.`, 'success');
  } catch (error) {
    pushToast(errorMessage(error), 'error');
  } finally {
    uploading.value = false;
  }
}

async function createAlertFromAsset(asset: OverlayMediaEntry): Promise<void> {
  busyId.value = `asset:${asset.id}`;
  try {
    const res = await api.overlayAlerts.create({
      name: asset.name,
      asset_id: asset.id,
      duration_ms: Math.max(2500, asset.duration_ms || 3500),
    });
    applyOverlayAlerts(res.state);
    selectedAlertId.value = res.alert.id;
    pushToast(`Alert „${res.alert.name}“ angelegt.`, 'success');
  } catch (error) {
    pushToast(errorMessage(error), 'error');
  } finally {
    busyId.value = null;
  }
}

async function patchAlert(id: string, patch: MediaAlertPatch): Promise<void> {
  busyId.value = id;
  try {
    const res = await api.overlayAlerts.update(id, patch);
    applyOverlayAlerts(res.state);
  } catch (error) {
    pushToast(errorMessage(error), 'error');
    await refreshOverlayAlerts();
  } finally {
    busyId.value = null;
  }
}

async function triggerAlert(alert: MediaAlertEntry): Promise<void> {
  busyId.value = alert.id;
  try {
    const res = await api.overlayAlerts.trigger(alert.id);
    applyOverlayAlerts(res.state);
  } catch (error) {
    pushToast(errorMessage(error), 'error');
  } finally {
    busyId.value = null;
  }
}

async function stopActiveAlert(): Promise<void> {
  try {
    const res = await api.overlayAlerts.stop();
    applyOverlayAlerts(res.state);
    pushToast('Laufender Media-Alert gestoppt.', 'info');
  } catch (error) {
    pushToast(errorMessage(error), 'error');
  }
}

async function deleteAlert(alert: MediaAlertEntry): Promise<void> {
  const ok = await confirmAction(`Media-Alert „${alert.name}“ löschen?`, {
    title: 'Media-Alert löschen',
    confirmLabel: 'Löschen',
    tone: 'danger',
  });
  if (!ok) return;
  busyId.value = alert.id;
  try {
    const res = await api.overlayAlerts.remove(alert.id);
    applyOverlayAlerts(res.state);
    if (selectedAlertId.value === alert.id) {
      selectedAlertId.value = res.state.alerts[0]?.id ?? null;
    }
    pushToast(`Media-Alert „${alert.name}“ gelöscht.`, 'success');
  } catch (error) {
    pushToast(errorMessage(error), 'error');
  } finally {
    busyId.value = null;
  }
}
</script>

<template>
  <div class="media-alerts-page">
    <input
      ref="uploadInput"
      class="sr-only"
      type="file"
      accept=".png,.jpg,.jpeg,.webp,.gif,.svg,image/*"
      @change="onFileSelected"
    />

    <section class="card">
      <div class="card-head alerts-head">
        <div>
          <h2 class="card-title">One-Shot Media-Alerts</h2>
          <p class="card-sub">
            Zeitlich begrenzte GIF/Bild-Popups mit optionalem Soundboard-Pad — unabhängig von deinen Studio-Ebenen.
          </p>
        </div>
        <div class="alerts-actions">
          <span v-if="activeTrigger" class="badge tone-success">
            Live: {{ activeTrigger.name }}{{ queuedCount > 0 ? ` (+${queuedCount} in Queue)` : '' }}
          </span>
          <button
            v-if="activeTrigger"
            type="button"
            class="btn btn-secondary btn-sm"
            @click="stopActiveAlert"
          >
            Alert stoppen
          </button>
          <button
            type="button"
            class="btn btn-primary btn-sm"
            :disabled="uploading"
            @click="uploadInput?.click()"
          >
            {{ uploading ? 'Lädt hoch…' : '+ GIF / Bild als Alert hochladen' }}
          </button>
        </div>
      </div>

      <p v-if="alerts.length === 0" class="muted" style="margin-top: 8px">
        Noch keine Media-Alerts angelegt. Lade ein GIF/Bild hoch oder wähle unten ein vorhandenes Medien-Asset aus.
      </p>

      <div v-else class="alerts-grid" role="list" aria-label="Media-Alerts">
        <div
          v-for="item in alerts"
          :key="item.id"
          role="listitem"
          class="alert-card"
          :class="{
            'is-selected': selectedAlert?.id === item.id,
            'is-live': activeTrigger?.id === item.id,
          }"
          @click="selectedAlertId = item.id"
        >
          <img
            :src="api.overlayMedia.fileUrl(item.asset_id)"
            :alt="item.name"
            class="alert-thumb"
          />
          <div class="alert-meta">
            <strong>{{ item.name }}</strong>
            <span class="mono muted">
              {{ (item.duration_ms / 1000).toFixed(1) }}s · {{ item.width_pct }}%
            </span>
          </div>
          <button
            type="button"
            class="btn btn-xs"
            :class="activeTrigger?.id === item.id ? 'btn-primary' : 'btn-secondary'"
            :disabled="busyId === item.id"
            @click.stop="triggerAlert(item)"
          >
            ▶
          </button>
        </div>
      </div>

      <div v-if="selectedAlert" class="alerts-editor studio-grid">
        <div class="field">
          <label for="ma-name">Name</label>
          <input
            id="ma-name"
            :value="selectedAlert.name"
            type="text"
            maxlength="80"
            @change="patchAlert(selectedAlert.id, { name: ($event.target as HTMLInputElement).value })"
          />
        </div>
        <div class="field">
          <label for="ma-asset">Bild / GIF Asset</label>
          <select
            id="ma-asset"
            :value="selectedAlert.asset_id"
            @change="patchAlert(selectedAlert.id, { asset_id: ($event.target as HTMLSelectElement).value })"
          >
            <option v-for="asset in assets" :key="asset.id" :value="asset.id">
              {{ asset.name }} ({{ asset.animated ? 'GIF' : 'Bild' }})
            </option>
          </select>
        </div>
        <div class="field">
          <label for="ma-x">Position X (%)</label>
          <input
            id="ma-x"
            :value="selectedAlert.position_x"
            type="number"
            min="0"
            max="100"
            @change="patchAlert(selectedAlert.id, { position_x: Number(($event.target as HTMLInputElement).value) })"
          />
        </div>
        <div class="field">
          <label for="ma-y">Position Y (%)</label>
          <input
            id="ma-y"
            :value="selectedAlert.position_y"
            type="number"
            min="0"
            max="100"
            @change="patchAlert(selectedAlert.id, { position_y: Number(($event.target as HTMLInputElement).value) })"
          />
        </div>
        <div class="field">
          <label for="ma-w">Breite (%)</label>
          <input
            id="ma-w"
            :value="selectedAlert.width_pct"
            type="number"
            min="2"
            max="100"
            @change="patchAlert(selectedAlert.id, { width_pct: Number(($event.target as HTMLInputElement).value) })"
          />
        </div>
        <div class="field">
          <label for="ma-op">Deckkraft (0–1)</label>
          <input
            id="ma-op"
            :value="selectedAlert.opacity"
            type="number"
            min="0.05"
            max="1"
            step="0.05"
            @change="patchAlert(selectedAlert.id, { opacity: Number(($event.target as HTMLInputElement).value) })"
          />
        </div>
        <div class="field">
          <label for="ma-dur">Dauer (ms)</label>
          <input
            id="ma-dur"
            :value="selectedAlert.duration_ms"
            type="number"
            min="250"
            max="120000"
            step="250"
            @change="patchAlert(selectedAlert.id, { duration_ms: Number(($event.target as HTMLInputElement).value) })"
          />
        </div>
        <div class="field">
          <label for="ma-loops">GIF-Wiederholungen (0 = unbegrenzt)</label>
          <input
            id="ma-loops"
            :value="selectedAlert.loop_count"
            type="number"
            min="0"
            max="100"
            @change="patchAlert(selectedAlert.id, { loop_count: Number(($event.target as HTMLInputElement).value) })"
          />
        </div>
        <div class="field">
          <label for="ma-fade">Fade (ms)</label>
          <input
            id="ma-fade"
            :value="selectedAlert.fade_ms"
            type="number"
            min="0"
            max="5000"
            step="50"
            @change="patchAlert(selectedAlert.id, { fade_ms: Number(($event.target as HTMLInputElement).value) })"
          />
        </div>
        <div class="field">
          <label for="ma-pad">Soundboard-Pad Kopplung</label>
          <select
            id="ma-pad"
            :value="selectedAlert.soundboard_pad_id ?? ''"
            @change="patchAlert(selectedAlert.id, { soundboard_pad_id: ($event.target as HTMLSelectElement).value || null })"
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
            :disabled="busyId === selectedAlert.id"
            @click="deleteAlert(selectedAlert)"
          >
            Alert löschen
          </button>
        </div>
      </div>
    </section>

    <section v-if="assets.length > 0" class="card" style="margin-top: 14px">
      <div class="card-head">
        <div>
          <h2 class="card-title">Vorhandene Medien-Assets</h2>
          <p class="card-sub">
            Aus Studio-Uploads wiederverwenden und mit einem Klick als Alert anlegen.
          </p>
        </div>
      </div>
      <div class="alerts-grid">
        <div v-for="asset in assets" :key="asset.id" class="alert-card">
          <img :src="api.overlayMedia.fileUrl(asset.id)" :alt="asset.name" class="alert-thumb" />
          <div class="alert-meta">
            <strong>{{ asset.name }}</strong>
            <span class="mono muted">{{ asset.animated ? 'GIF' : 'IMG' }} · {{ asset.width }}×{{ asset.height }}</span>
          </div>
          <button
            type="button"
            class="btn btn-secondary btn-xs"
            :disabled="busyId === `asset:${asset.id}`"
            @click="createAlertFromAsset(asset)"
          >
            + Alert
          </button>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.media-alerts-page {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.alerts-head {
  gap: 12px;
}

.alerts-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.alerts-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
  gap: 8px;
  margin-top: 10px;
}

.alert-card {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px;
  border: 1px solid var(--border);
  border-radius: var(--radius-control, 3px);
  background: var(--surface-2, var(--bg));
  cursor: pointer;
}

.alert-card.is-selected {
  border-color: var(--accent);
  background: color-mix(in srgb, var(--accent) 14%, transparent);
}

.alert-card.is-live {
  border-color: var(--success, #22c55e);
}

.alert-thumb {
  width: 40px;
  height: 40px;
  object-fit: contain;
  background: #000;
  border-radius: 2px;
  flex-shrink: 0;
}

.alert-meta {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  font-size: 0.82rem;
}

.alert-meta strong {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.alerts-editor {
  margin-top: 14px;
  padding-top: 14px;
  border-top: 1px solid var(--border);
}
</style>
